// Dictate anywhere (Settings › Shortcuts, off by default): hold Right Option in any app, speak, let
// go, and the words are typed where the cursor is; hold Right Option and Shift to ask Chat to write
// instead. The pieces:
//   - helper/ChatDictation.swift (Chat Dictation.app): the key, the selection, the paste
//   - lib/dictate-helper.mjs: that process; lib/dictate-flow.mjs: one take, event by event
//   - here: the switch (prefs.json), the helper's life, and the pill: a small panel window on
//     BASE/dictate (src/components/chat/dictate-hud.tsx) near the bottom of the screen that records
//     and transcribes. It never takes focus, so the app in front stays in front for the paste.
import { app, BrowserWindow, screen, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { createDictateFlow } from "./dictate-flow.mjs";
import { helperExecutable, startHelper } from "./dictate-helper.mjs";
import { prefs } from "./store.mjs";

const PREF = "dictateAnywhere";
/** CHAT_DICTATION_DEBUG=1: the helper's events and each take's outcome (never its words) in the log. */
const debug = Boolean(process.env.CHAT_DICTATION_DEBUG);
const WIDTH = 480;
const HEIGHT = 76;
/** From the bottom of the screen's usable area to the pill's window. */
const BOTTOM = 28;
const ACCESSIBILITY_PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
export const DICTATE_SHORTCUT = { dictate: "Right ⌥", ask: "Right ⌥ ⇧" };

let options = null; // { url, ready, webPreferences, here }
let win = null;
let loaded = null;
let helper = null;
let trusted = null; // null until the helper says
let listening = false;
let problem = null;
let restartDelay = 1000;
let restartTimer = null;
let onStatus = () => {};

/** Where the helper is: inside the packaged app's Resources, or helper-build/ in the checkout. */
function helperBundle() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "Chat Dictation.app")
    : path.join(options.here, "helper-build", "Chat Dictation.app");
}

const available = () => process.platform === "darwin" && fs.existsSync(helperExecutable(helperBundle()));
const isOn = () => prefs.get(PREF, false) === true;

export function isDictateHud(w) {
  return w !== null && w === win;
}

export function dictateStatus() {
  return {
    on: isOn(),
    available: available(),
    trusted: isOn() ? trusted : null,
    listening: isOn() && listening,
    shortcut: DICTATE_SHORTCUT,
    ...(problem && { problem }),
  };
}

// ── The pill ───────────────────────────────────────────────────────────────────────────────────

function createHud() {
  win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false, // the page draws the pill's
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false, // never the key window: the app in front keeps the cursor
    skipTaskbar: true,
    type: "panel",
    alwaysOnTop: true,
    // Recording and transcribing go on while the window is hidden or behind others.
    webPreferences: { ...options.webPreferences, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  // A panel shows over full-screen apps as it is; letting Electron switch the process type
  // (its default) knocks Chat out of the Dock: no running dot once the windows close.
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.setIgnoreMouseEvents(true);
  win.on("closed", () => {
    win = null;
    loaded = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  // A crashed page can't finish its take.
  win.webContents.on("render-process-gone", () => {
    flow.reset();
    win?.destroy();
  });
  loaded = options
    .ready()
    .then(() => win.loadURL(options.url))
    .catch((error) => {
      loaded = null;
      throw error;
    });
}

const hud = {
  show() {
    if (!win) createHud();
    // Bottom-centre of the screen under the pointer.
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    win.setBounds({
      x: Math.round(workArea.x + (workArea.width - WIDTH) / 2),
      y: Math.round(workArea.y + workArea.height - HEIGHT - BOTTOM),
      width: WIDTH,
      height: HEIGHT,
    });
    win.showInactive();
  },
  hide() {
    if (win?.isVisible()) win.hide();
  },
  send(command) {
    // Held until the page has loaded; the first press after turning it on may wait for it.
    const target = win;
    Promise.resolve(loaded)
      .then(() => {
        if (target && !target.isDestroyed()) target.webContents.send("chat:dictate", command);
      })
      .catch(() => {});
  },
};

const flow = createDictateFlow({
  helper: {
    request: (cmd, params, ms) => (helper ? helper.request(cmd, params, ms) : Promise.reject(new Error("not running"))),
  },
  hud,
});

// ── The helper ─────────────────────────────────────────────────────────────────────────────────

function changed() {
  onStatus(dictateStatus());
}

function startHelperProcess() {
  if (helper || !isOn()) return;
  if (!available()) {
    problem = "This copy of Chat was built without its dictation helper. Build it with npm run helper in desktop/.";
    return changed();
  }
  problem = null;
  const started = Date.now();
  helper = startHelper({
    exe: helperExecutable(helperBundle()),
    // Testing only (agent_docs/desktop.md): run under the launching app's Accessibility grant.
    args: process.env.CHAT_DICTATION_NO_DISCLAIM ? ["--no-disclaim"] : [],
    onEvent(msg) {
      if (debug) console.log(`chat-dictation: ${JSON.stringify(msg)}`);
      if (msg.event === "ready" || msg.event === "trust") {
        trusted = msg.trusted === true;
        listening = msg.listening === true;
        restartDelay = 1000;
        return changed();
      }
      flow.onEvent(msg);
    },
    onLog: (line) => console.warn(`chat-dictation: ${line}`),
    onExit(code, signal, error) {
      helper = null;
      listening = false;
      flow.reset();
      if (!isOn()) return changed();
      // Crashed or killed: start again, waiting longer each time it fails soon after starting.
      if (Date.now() - started > 60_000) restartDelay = 1000;
      problem = error ? `The dictation helper couldn't start: ${error.message}` : null;
      console.warn(`chat-dictation: stopped (${code ?? signal ?? error?.message}); restarting in ${restartDelay / 1000}s`);
      clearTimeout(restartTimer);
      restartTimer = setTimeout(startHelperProcess, restartDelay);
      restartDelay = Math.min(restartDelay * 2, 60_000);
      changed();
    },
  });
}

function stopHelperProcess() {
  clearTimeout(restartTimer);
  flow.reset();
  helper?.stop();
  helper = null;
  trusted = null;
  listening = false;
}

// ── Set up, switch, Accessibility ──────────────────────────────────────────────────────────────

/** `url`: the pill's page; `ready()`: resolves once the server answers; `webPreferences`: the main
 *  windows'; `here`: desktop/; `onStatus(status)`: called when the status changes. */
export function setUpDictateAnywhere(opts) {
  options = opts;
  onStatus = opts.onStatus ?? onStatus;
  if (!isOn()) return;
  startHelperProcess();
  // Load the pill's page ahead of time, so the first press records at once.
  setTimeout(() => {
    if (isOn() && !win) createHud();
    loaded?.catch(() => {});
  }, 2000);
}

export async function setDictateAnywhere(on) {
  if (on === isOn()) return dictateStatus();
  prefs.set(PREF, on);
  if (!on) {
    stopHelperProcess();
    win?.destroy();
    return dictateStatus();
  }
  startHelperProcess();
  if (!win) createHud();
  loaded?.catch(() => {});
  // Turning it on is the moment to ask: macOS adds Chat Dictation to the Accessibility list and
  // shows its dialog (once; after that only System Settings changes it).
  await new Promise((r) => setTimeout(r, 400));
  const answer = await helper?.request("prompt", {}, 3000).catch(() => null);
  if (answer) trusted = answer.trusted === true;
  return dictateStatus();
}

/** Puts Chat Dictation in the list (asking once) and opens Privacy & Security › Accessibility. */
export async function openAccessibilitySettings() {
  await helper?.request("prompt", {}, 3000).catch(() => null);
  await shell.openExternal(ACCESSIBILITY_PANE);
}

/** From the pill's page: take `take` is done (see lib/dictate-flow.mjs). */
export function dictateDone(take, result) {
  if (debug) console.log(`chat-dictation: done ${take} ${result.error ? `error: ${result.error}` : `${result.text?.length ?? 0} characters`}`);
  return flow.done(take, result);
}

export function stopDictateAnywhere() {
  stopHelperProcess();
}
