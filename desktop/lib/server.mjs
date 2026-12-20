// The app's one server: attach to a chat-app already answering on PORT, else start the checkout's
// production build (`next start`) with Electron's own Node, so no node needs to be on PATH.
// When something else holds PORT, the server runs on a free port instead and the windows still
// show BASE: lib/port-forward.mjs sends their requests on (main.mjs). The app only ever stops a
// server it started itself.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";

// A fixed address keeps the page's origin, and so its localStorage (settings) and IndexedDB, the
// same every launch, whatever port the server really ends up on.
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
// The port a server started on when PORT was taken, so the next launch can find it again.
const PORT_FILE = path.join(os.homedir(), "Library", "Logs", "chat-app-server.port");

function lastPort() {
  try {
    const port = Number(fs.readFileSync(PORT_FILE, "utf8"));
    return Number.isInteger(port) && port > 0 && port !== PORT ? port : null;
  } catch {
    return null;
  }
}

const at = (port) => `http://127.0.0.1:${port}`;

export async function probe(port = PORT) {
  try {
    const res = await fetch(`${at(port)}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok && (await res.json()).chatApp === true;
  } catch {
    return false;
  }
}

/** Whether something answers HTTP on `port` (a server bound to another address may not stop a bind). */
async function answers(port) {
  try {
    await fetch(`${at(port)}/`, { signal: AbortSignal.timeout(800) });
    return true;
  } catch {
    return false;
  }
}

/** Whether nothing listens on 127.0.0.1:`port` (0: any port the system picks; resolves to it). */
function freePort(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(null));
    server.listen(port, "127.0.0.1", () => {
      const { port: got } = server.address();
      server.close(() => resolve(got));
    });
  });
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

/**
 * Makes sure a chat-app answers, and says on which port: PORT when it's free or already ours, else
 * one the system picks (logged, so the server log says where it went).
 */
export async function ensureServer() {
  if (await probe()) return { started: false, port: PORT };
  const last = lastPort();
  if (last && (await probe(last))) return { started: false, port: last };
  const port = ((await answers(PORT)) ? null : await freePort(PORT)) ?? (await freePort(0));
  if (!port) throw new Error("Chat couldn't find a free port for its server.");
  if (!fs.existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
    throw new Error(`No production build in ${ROOT}. Run \`npm run build\` there first.`);
  }
  const next = createRequire(path.join(ROOT, "package.json")).resolve("next/dist/bin/next");
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const log = fs.openSync(LOG, "w");
  own = spawn(nodeBinary(), [next, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: ROOT,
    detached: true, // its own process group, so quitting stops it and its children together
    stdio: ["ignore", log, log],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NEXT_TELEMETRY_DISABLED: "1", CHAT_APP_PROXY: "1" },
  });
  own.unref();
  process.once("exit", stopOwnServer); // however main ends, the server goes with it
  try {
    if (port === PORT) fs.rmSync(PORT_FILE, { force: true });
    else fs.writeFileSync(PORT_FILE, String(port));
  } catch {}
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await probe(port)) return { started: true, port };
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
