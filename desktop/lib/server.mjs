// The app's one server: attach to a chat-app already answering on PORT, else start the checkout's
// production build (`next start`) with Electron's own Node, so no node needs to be on PATH.
// The app only ever stops a server it started itself.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

// A fixed port keeps the page's origin, and so its localStorage (settings, and chats from before
// userData/chats.db until the page moves them), the same every launch.
export const PORT = Number(process.env.CHAT_APP_PORT) || 4848;
export const BASE = `http://127.0.0.1:${PORT}`;

const here = path.dirname(new URL(import.meta.url).pathname);
export const ROOT =
  process.env.CHAT_APP_ROOT ||
  (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(here, "..", "checkout.json"), "utf8")).root;
    } catch {
      return path.resolve(here, "..", ".."); // running from the checkout (npm start)
    }
  })();

export const LOG = path.join(os.homedir(), "Library", "Logs", "chat-app-server.log");

export async function probe() {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok && (await res.json()).chatApp === true;
  } catch {
    return false;
  }
}

async function portTaken() {
  try {
    await fetch(`${BASE}/`, { signal: AbortSignal.timeout(800) });
    return true;
  } catch {
    return false;
  }
}

let own = null;

// The Node to run the server with. Run as Node, the app's main binary still lives in the app bundle,
// so macOS counts it as a second app and gives it a Dock icon ("exec"). The bundled helper app is
// marked LSUIElement, so the same Electron run as Node there stays out of the Dock.
function nodeBinary() {
  if (process.platform !== "darwin") return process.execPath;
  const name = path.basename(process.execPath);
  const helper = path.join(path.dirname(process.execPath), "..", "Frameworks", `${name} Helper.app`, "Contents", "MacOS", `${name} Helper`);
  return fs.existsSync(helper) ? helper : process.execPath;
}

export async function ensureServer() {
  if (await probe()) return { started: false };
  if (await portTaken()) throw new Error(`Something other than chat-app is using port ${PORT}.`);
  if (!fs.existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
    throw new Error(`No production build in ${ROOT}. Run \`npm run build\` there first.`);
  }
  const next = createRequire(path.join(ROOT, "package.json")).resolve("next/dist/bin/next");
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const log = fs.openSync(LOG, "w");
  own = spawn(nodeBinary(), [next, "start", "-H", "127.0.0.1", "-p", String(PORT)], {
    cwd: ROOT,
    detached: true, // its own process group, so quitting stops it and its children together
    stdio: ["ignore", log, log],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NEXT_TELEMETRY_DISABLED: "1", CHAT_APP_PROXY: "1" },
  });
  own.unref();
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await probe()) return { started: true };
    if (own.exitCode !== null) break;
  }
  stopOwnServer();
  throw new Error(`The server didn't start. See ${LOG}.`);
}

export function stopOwnServer() {
  if (!own) return;
  try {
    process.kill(-own.pid, "SIGTERM");
  } catch {
    // already gone
  }
  own = null;
}
