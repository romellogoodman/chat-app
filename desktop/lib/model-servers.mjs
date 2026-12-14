// Local model servers the app can start and stop: Ollama (`ollama serve`) and LM Studio
// (`lms server start|stop`). llama.cpp is listed too, but only watched: `llama-server` needs a model
// to start with, so it's started from Terminal. A Dock-launched app gets a bare PATH, so the binaries are looked up on
// the PATH of the user's login shell, plus the places their installers put them.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
export const MODEL_SERVER_IDS = ["ollama", "lmstudio", "llamacpp"];

const SERVERS = {
  ollama: {
    name: "Ollama",
    bin: "ollama",
    extra: ["/opt/homebrew/bin", "/usr/local/bin", "/Applications/Ollama.app/Contents/Resources"],
    port: 11434,
  },
  lmstudio: {
    name: "LM Studio",
    bin: "lms",
    extra: [path.join(HOME, ".lmstudio", "bin"), "/opt/homebrew/bin", "/usr/local/bin"],
    port: 1234,
  },
  llamacpp: {
    name: "llama.cpp",
    bin: "llama-server",
    extra: ["/opt/homebrew/bin", "/usr/local/bin"],
    port: 8080,
  },
};

const LOG_DIR = path.join(HOME, "Library", "Logs");

let shellPath = null;
/** PATH as the user's login shell sets it (asked once, then cached). */
export function loginShellPath() {
  shellPath ??= new Promise((resolve) => {
    const shell = process.env.SHELL || "/bin/zsh";
    execFile(
      shell,
      ["-ilc", 'printf "__CHAT_PATH__%s__CHAT_END__" "$PATH"'],
      { timeout: 5000, env: { ...process.env, TERM: "dumb" } },
      (_error, stdout) => {
        const found = /__CHAT_PATH__(.*?)__CHAT_END__/s.exec(String(stdout ?? ""))?.[1];
        resolve(found || process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin");
      },
    );
  });
  return shellPath;
}

async function findBinary(id) {
  const { bin, extra } = SERVERS[id];
  const dirs = [...(await loginShellPath()).split(":"), ...extra];
  for (const dir of dirs) {
    if (!dir) continue;
    const file = path.join(dir, bin);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      // keep looking
    }
  }
  return null;
}

async function run(file, args, timeout = 30000) {
  const PATH = await loginShellPath();
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, env: { ...process.env, PATH } }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim()));
      else resolve(String(stdout));
    });
  });
}

async function port(id) {
  if (id === "lmstudio") {
    const lms = await findBinary(id);
    if (lms) {
      try {
        const status = JSON.parse(await run(lms, ["server", "status", "--json"], 5000));
        if (Number.isInteger(status?.port)) return status.port;
      } catch {
        // fall back to the default port
      }
    }
  }
  return SERVERS[id].port;
}

async function answers(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

const started = new Map(); // id → { child?: ChildProcess }

export async function modelServers() {
  return Promise.all(
    MODEL_SERVER_IDS.map(async (id) => {
      const baseUrl = `http://localhost:${await port(id)}/v1`;
      const [bin, running] = await Promise.all([findBinary(id), answers(baseUrl)]);
      return {
        id,
        name: SERVERS[id].name,
        installed: bin !== null,
        running,
        startedByApp: started.has(id) && running,
        baseUrl,
      };
    }),
  );
}

async function waitUntilAnswering(id, child, seconds = 45) {
  for (let i = 0; i < seconds * 4; i++) {
    if (await answers(`http://localhost:${await port(id)}/v1`)) return;
    if (child && child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${SERVERS[id].name} didn't start. See ${path.join(LOG_DIR, `chat-app-${id}.log`)}.`);
}

export async function startModelServer(id) {
  const { name } = SERVERS[id];
  if (await answers(`http://localhost:${await port(id)}/v1`)) return; // already up
  if (id === "llamacpp") {
    throw new Error("llama.cpp starts with a model: run llama-server -m path/to/model.gguf --port 8080 in Terminal.");
  }
  const bin = await findBinary(id);
  if (!bin) throw new Error(`${name} isn't installed (no \`${SERVERS[id].bin}\` on your shell's PATH).`);
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const logFile = path.join(LOG_DIR, `chat-app-${id}.log`);
  if (id === "ollama") {
    const log = fs.openSync(logFile, "a");
    const child = spawn(bin, ["serve"], {
      detached: true, // its own process group, so stopping it stops its runners too
      stdio: ["ignore", log, log],
      env: { ...process.env, PATH: await loginShellPath() },
    });
    fs.closeSync(log);
    child.unref();
    started.set(id, { child });
    child.on("exit", () => {
      if (started.get(id)?.child === child) started.delete(id);
    });
    try {
      await waitUntilAnswering(id, child);
    } catch (error) {
      await stopModelServer(id).catch(() => {});
      throw error;
    }
  } else {
    const out = await run(bin, ["server", "start"], 60000);
    fs.appendFileSync(logFile, out);
    started.set(id, {});
    await waitUntilAnswering(id, null);
  }
}

export async function stopModelServer(id) {
  if (id === "llamacpp") throw new Error("Chat didn't start llama.cpp, so it won't stop it. Stop it where it runs (Control-C in Terminal).");
  if (id === "ollama") {
    const child = started.get(id)?.child;
    if (!child) throw new Error("Chat didn't start Ollama, so it won't stop it. Quit it from its menu bar icon.");
    started.delete(id);
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      return; // already gone
    }
    for (let i = 0; i < 20 && child.exitCode === null && child.signalCode === null; i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    return;
  }
  const bin = await findBinary(id);
  if (!bin) throw new Error("LM Studio isn't installed.");
  await run(bin, ["server", "stop"]);
  started.delete(id);
}

/** On quit: stop the servers the app itself spawned (Ollama). LM Studio's own daemon keeps running. */
export function stopOwnModelServers() {
  const child = started.get("ollama")?.child;
  if (!child) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // gone
  }
  started.delete("ollama");
}
