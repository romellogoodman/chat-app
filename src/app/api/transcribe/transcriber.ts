// The warm transcriber's process (scripts/whisper-server.py, ported from orcc's
// whisper-process.mjs): started when Dictate is pressed, kept loaded while takes come, stopped after
// IDLE_MS without one. One per server: the handle lives on globalThis, so a `next dev` hot reload
// finds the running process instead of starting another. It talks JSON lines over stdin/stdout and
// exits when its stdin closes, so it never outlives the server. When it crashes the waiting
// requests fail (the route falls back to the one-shot script) and the next request starts a new one.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { idleMs, MAX_PENDING } from "@/lib/whisper";

type Request = { file: string; from?: number; prompt?: string };
export type Result = { text: string; segments: [number, number, string][]; duration: number };

/** Thrown when MAX_PENDING requests are already waiting. */
export class BusyError extends Error {}
/** The process failed (didn't start, crashed, hung, was stopped), not the request: worth the fallback. */
export class StoppedError extends Error {}

// (turbopackIgnore: the scripts run from the checkout; they aren't traced into the build.)
export const SCRIPTS = path.join(/* turbopackIgnore: true */ process.cwd(), "scripts");

/** PATH with the places uv and ffmpeg are installed: the desktop app's server gets a bare one. */
export function toolPath() {
  const home = os.homedir();
  const extra = [path.join(home, ".local/bin"), path.join(home, ".cargo/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  return [...(process.env.PATH ?? "").split(":"), ...extra].filter(Boolean).join(":");
}

/** Where a command is on toolPath(), or null. */
export function which(cmd: string) {
  for (const dir of toolPath().split(":")) {
    const p = path.join(dir, cmd);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}

type Waiting = { resolve: (r: Result) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> };

function createTranscriber(options: { command: string; args: string[]; idleMs: number; readyTimeoutMs?: number; requestTimeoutMs?: number }) {
  const { command, args, readyTimeoutMs = 300_000, requestTimeoutMs = 120_000 } = options;
  let proc: ChildProcess | null = null;
  let ready: Promise<void> | null = null;
  const pending = new Map<number, Waiting>();
  let nextId = 1;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let stderr = "";
  // The idle clock runs only once the process said it's ready, so a slow load isn't stopped as idle.
  let loaded = false;

  function armIdle() {
    clearTimeout(idle);
    if (proc && loaded && !pending.size) idle = setTimeout(() => stop("idle"), options.idleMs);
  }

  function stop(why: string) {
    clearTimeout(idle);
    const p = proc;
    if (!p) return;
    proc = null;
    ready = null;
    for (const [, w] of pending) {
      clearTimeout(w.timer);
      w.reject(new StoppedError(`transcriber stopped (${why})`));
    }
    pending.clear();
    p.stdin?.end();
    p.kill("SIGTERM");
  }

  function start() {
    stderr = "";
    loaded = false;
    const p = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PATH: toolPath() } });
    proc = p;
    let buffer = "";
    let onReady: () => void = () => {};
    let onFail: (e: Error) => void = () => {};
    ready = new Promise<void>((resolve, reject) => {
      onReady = resolve;
      onFail = reject;
    });
    ready.catch(() => {}); // a warm-up nobody waits on mustn't be an unhandled rejection
    const readyTimer = setTimeout(() => {
      onFail(new StoppedError("transcriber took too long to load"));
      if (proc === p) stop("load timeout");
    }, readyTimeoutMs);

    p.stdout?.setEncoding("utf8");
    p.stdout?.on("data", (data: string) => {
      buffer += data;
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        let msg: { ready?: boolean; id?: number; error?: string } & Partial<Result>;
        try {
          msg = JSON.parse(line);
        } catch {
          continue; // not ours: the protocol is JSON objects only
        }
        if (msg.ready) {
          clearTimeout(readyTimer);
          onReady();
          if (proc === p) {
            loaded = true;
            armIdle();
          }
          continue;
        }
        const w = pending.get(msg.id ?? -1);
        if (!w) continue;
        pending.delete(msg.id!);
        clearTimeout(w.timer);
        if (msg.error) w.reject(new Error(msg.error));
        else w.resolve({ text: msg.text ?? "", segments: msg.segments ?? [], duration: msg.duration ?? 0 });
        if (proc === p) armIdle();
      }
    });
    p.stderr?.setEncoding("utf8");
    p.stderr?.on("data", (data: string) => {
      stderr = (stderr + data).slice(-2000);
    });
    const gone = (why: string) => {
      clearTimeout(readyTimer);
      onFail(new StoppedError(`transcriber ${why}: ${stderr.trim().split("\n").pop() ?? ""}`.trim()));
      if (proc === p) stop(why);
    };
    p.on("error", (e) => gone(`failed to start (${e.message})`));
    p.on("exit", (code, signal) => gone(`exited (${signal ?? code})`));
    p.stdin?.on("error", () => {});
  }

  /** Starts the process if it isn't running, and restarts the idle clock. */
  function warm() {
    if (!proc) start();
    if (!pending.size) armIdle();
    return ready!;
  }

  async function transcribe(req: Request): Promise<Result> {
    if (pending.size >= MAX_PENDING) throw new BusyError("transcriber busy");
    const loading = warm();
    const p = proc;
    clearTimeout(idle);
    const id = nextId++;
    const result = new Promise<Result>((resolve, reject) => {
      const waiting: Waiting = { resolve, reject };
      pending.set(id, waiting);
      // The request's clock starts once the process is ready; loading has its own.
      loading.then(
        () => {
          if (pending.get(id) !== waiting) return;
          waiting.timer = setTimeout(() => {
            pending.delete(id);
            reject(new StoppedError("transcription timed out"));
            if (proc === p) stop("request timeout");
          }, requestTimeoutMs);
        },
        () => {},
      );
    });
    p?.stdin?.write(`${JSON.stringify({ id, file: req.file, from: req.from ?? 0, prompt: req.prompt ?? "" })}\n`);
    return result;
  }

  return { warm, transcribe, stop };
}

/** The slow path: scripts/transcribe.py loads the model for this one file (~2-3 s). */
export function oneShot(file: string, from: number, prompt: string) {
  const args = ["run", "--quiet", "--script", path.join(/* turbopackIgnore: true */ SCRIPTS, "transcribe.py"), file, "--json", "--from", String(from)];
  if (prompt) args.push("--prompt", prompt);
  return runJson(which("uv") ?? "uv", args);
}

function runJson(command: string, args: string[]) {
  return new Promise<Result>((resolve, reject) => {
    const p = spawn(command, args, { env: { ...process.env, PATH: toolPath() } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => p.kill("SIGTERM"), 180_000);
    p.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    p.stderr.setEncoding("utf8").on("data", (d: string) => (stderr = (stderr + d).slice(-2000)));
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(stderr.trim().split("\n").pop() || `exited ${code}`));
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(`unreadable transcript: ${stdout.slice(0, 200)}`));
      }
    });
  });
}

type Transcriber = ReturnType<typeof createTranscriber>;
const g = globalThis as { __chatAppWhisper?: Transcriber };

/** The server's one warm transcriber (made on first use; survives hot reloads). */
export function whisper() {
  if (!g.__chatAppWhisper) {
    const t = createTranscriber({
      command: which("uv") ?? "uv",
      args: ["run", "--quiet", "--script", path.join(/* turbopackIgnore: true */ SCRIPTS, "whisper-server.py")],
      idleMs: idleMs(process.env.CHAT_APP_WHISPER_IDLE_MS),
    });
    g.__chatAppWhisper = t;
    process.once("exit", () => t.stop("server exit"));
  }
  return g.__chatAppWhisper;
}

/** Why this machine can't transcribe, or null when it can (uv and ffmpeg are installed). */
export function unavailable() {
  if (process.platform !== "darwin") return "Local dictation runs on a Mac (mlx-audio).";
  if (!which("uv")) return "Local dictation needs uv (https://docs.astral.sh/uv/).";
  if (!which("ffmpeg")) return "Local dictation needs ffmpeg (brew install ffmpeg).";
  return null;
}
