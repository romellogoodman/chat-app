// The Chat Dictation helper process (helper/ChatDictation.swift): started, spoken to in JSON lines
// over stdin/stdout, and its events handed on. No Electron here, so tests drive it with plain Node
// (desktop/test/dictate.test.mjs).
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";

/** Inside a bundle path: `<…>/Chat Dictation.app` → its executable. */
export function helperExecutable(bundle) {
  return path.join(bundle, "Contents", "MacOS", "chat-dictation");
}

/**
 * Starts the helper at `exe`. `onEvent(msg)` gets every line that isn't an answer ({event: …});
 * `onExit(code, signal)` once, when it stops for any reason. `request(cmd, params, ms)` resolves
 * with the helper's answer or rejects (an error answer, a timeout, or the helper gone).
 */
export function startHelper({ exe, args = [], env, onEvent = () => {}, onExit = () => {}, onLog = () => {} }) {
  const child = spawn(exe, args, { stdio: ["pipe", "pipe", "pipe"], env: env ?? process.env });
  const pending = new Map(); // id → { resolve, reject, timer }
  let nextId = 1;
  let gone = false;

  const finish = (error) => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pending.clear();
  };

  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return onLog(`unreadable line from the helper: ${line.slice(0, 200)}`);
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.ok === false) reject(new Error(String(msg.error ?? "The helper refused.")));
      else resolve(msg);
      return;
    }
    if (typeof msg.event === "string") onEvent(msg);
  });
  readline.createInterface({ input: child.stderr }).on("line", (line) => onLog(line.slice(0, 500)));
  // A write after the helper died; `exit` says what happened.
  child.stdin.on("error", () => {});

  child.on("error", (error) => {
    if (gone) return;
    gone = true;
    finish(error);
    onExit(null, null, error);
  });
  child.on("exit", (code, signal) => {
    if (gone) return;
    gone = true;
    finish(new Error("The dictation helper stopped."));
    onExit(code, signal);
  });

  return {
    get pid() {
      return child.pid;
    },
    get running() {
      return !gone;
    },
    request(cmd, params = {}, ms = 2000) {
      if (gone) return Promise.reject(new Error("The dictation helper isn't running."));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`The dictation helper didn't answer ${cmd}.`));
        }, ms);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ ...params, id, cmd }) + "\n");
      });
    },
    /** Closes its stdin (it exits on its own), and kills it if it hasn't after a second. */
    stop() {
      if (gone) return;
      child.stdin.end();
      setTimeout(() => {
        if (!gone) child.kill();
      }, 1000).unref?.();
    },
  };
}
