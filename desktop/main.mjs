// Chat's desktop shell: windows on the checkout's Next.js server (lib/server.mjs), plus the
// desktop-only features the page reaches through window.chatAppDesktop (preload.cjs, typed in
// bridge.d.ts). Every IPC message is checked here: it must come from the top frame of one of our
// windows showing BASE, with arguments of the expected types.
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  session,
  shell,
  systemPreferences,
} from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { agentsBusy, registerAgents, stopAllAgents, windowClosed, windowReloaded } from "./lib/agents-main.mjs";
import { attachContextMenu } from "./lib/context-menu.mjs";
import { chatsDb, closeChatsDb, registerChatsDb } from "./lib/db-main.mjs";
import {
  dictateDone,
  dictateStatus,
  isDictateHud,
  openAccessibilitySettings,
  setDictateAnywhere,
  setUpDictateAnywhere,
  stopDictateAnywhere,
} from "./lib/dictate-anywhere.mjs";
import { MODEL_SERVER_IDS, modelServers, startModelServer, stopModelServer, stopOwnModelServers } from "./lib/model-servers.mjs";
import { captureScreen } from "./lib/screenshot.mjs";
import { checkQuickReply, isPromptText, RECENT_CHATS } from "./lib/quick-send.mjs";
import { getSecret, SECRET_NAME, setSecret } from "./lib/secrets.mjs";
import { closeSync, registerSync } from "./lib/sync-main.mjs";
import { forwardBase } from "./lib/port-forward.mjs";
import { BASE, ensureServer, PORT, stopOwnServer } from "./lib/server.mjs";
import { folderFor, forgetFolder, listFolder, PROJECT_ID, readInside, setFolder } from "./lib/projects.mjs";
import { hideQuickEntry, isQuickEntry, prepareQuickEntry, quickEntryShortcut, resizeQuickEntry, setUpQuickEntry } from "./lib/quick-entry.mjs";
import { installServices, removeServices, servicesInstalled } from "./lib/services.mjs";
import { prefs } from "./lib/store.mjs";
import { checkForUpdates, downloadAndInstall } from "./lib/updates.mjs";
import { claimWindowState, trackWindowState } from "./lib/window-state.mjs";

const execFileAsync = promisify(execFile);
const here = import.meta.dirname;
const DEV_ICON = path.join(here, "build", "icon-dev.png");
const ORIGIN = new URL(BASE).origin;
const SCHEME = "chat";
const SCREENSHOT_HOTKEY = "CommandOrControl+Shift+2";
const MENU_ACTIONS = ["new-chat", "settings", "toggle-sidebar", "find", "open-chat-window"];
// The packaged app's id (electron-builder.yml): what Finder's Send to Chat opens files with.
const APP_ID = "com.romellogoodman.chat";

// The installed app and `npm start` share userData, and so one single-instance lock: a second copy
// only brings the first forward. CHAT_APP_USER_DATA gives a dev copy its own folder to run alongside.
if (process.env.CHAT_APP_USER_DATA) app.setPath("userData", path.resolve(process.env.CHAT_APP_USER_DATA));

// Testing only (agent_docs/desktop.md): CHAT_APP_FAKE_MIC=<file.wav> records that file instead of
// the microphone, and never asks macOS for it.
const FAKE_MIC = process.env.CHAT_APP_FAKE_MIC;
if (FAKE_MIC) {
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  app.commandLine.appendSwitch("use-file-for-fake-audio-capture", path.resolve(FAKE_MIC));
  app.commandLine.appendSwitch("disable-features", "AudioServiceSandbox"); // so it can read the file
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// ── Windows ────────────────────────────────────────────────────────────────────────────────────

/** Our windows, each with what its page has told us: busy streaming, which events it listens to. */
const windows = new Map(); // BrowserWindow → { busy: boolean, subs: Set<string> }
let lastFocused = null;
let quitting = false;

function target() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && windows.has(focused)) return focused;
  if (lastFocused && windows.has(lastFocused)) return lastFocused;
  return windows.keys().next().value ?? null;
}

function createWindow() {
  const { slot, bounds, maximized, fullScreen } = claimWindowState();
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 480,
    minHeight: 400,
    show: false,
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 18, y: 20 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#181818" : "#f9f9f9",
    webPreferences: webPreferences(),
  });
  windows.set(win, { busy: false, subs: new Set() });
  trackWindowState(win, slot);
  attachContextMenu(win);
  win.once("ready-to-show", () => {
    if (maximized) win.maximize();
    if (fullScreen) win.setFullScreen(true);
    win.show();
  });
  win.on("focus", () => (lastFocused = win));
  win.on("close", (event) => confirmCloseWhileBusy(win, event));
  win.on("closed", () => {
    windowClosed(win);
    windows.delete(win);
    if (lastFocused === win) lastFocused = null;
  });

  const wc = win.webContents;
  // A previewed page (src/lib/html-frame.ts) is kept offline by its policy, which doesn't cover
  // WebRTC. The app uses none, so its packets are turned off here.
  wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  // A fresh page load forgets what the old page said.
  const forget = () => {
    windows.set(win, { busy: false, subs: new Set() });
    windowReloaded(win);
  };
  wc.on("did-navigate", forget);
  wc.on("render-process-gone", forget);
  wc.on("found-in-page", (_event, result) => {
    if (result.finalUpdate) send(win, "find-result", { matches: result.matches, active: result.activeMatchOrdinal });
  });

  // Links to anywhere else open in the browser.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url) && !url.startsWith(BASE)) shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (event, url) => {
    if (!url.startsWith(BASE)) {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  return win;
}

function webPreferences() {
  return {
    preload: path.join(here, "preload.cjs"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: true,
    additionalArguments: [`--chat-app-version=${app.getVersion()}`],
  };
}

let serverReady = null;

function ensureReady() {
  serverReady ??= ensureServer()
    .then((server) => {
      // Port taken by something else: the server runs elsewhere, the windows still show BASE.
      if (server.port !== PORT) {
        console.warn(`[chat-app] port ${PORT} is taken; the server runs on ${server.port}`);
        forwardBase(BASE, server.port);
      }
      return server;
    })
    .catch((error) => {
      serverReady = null; // let the next window try again
      throw error;
    });
  return serverReady;
}

async function loadInto(win, url) {
  const ready = ensureReady();
  // Show a waiting page if the server takes more than a moment.
  const slow = setTimeout(() => win.loadFile(path.join(here, "lib", "starting.html")), 300);
  try {
    await ready;
    clearTimeout(slow);
    await win.loadURL(url);
  } catch (error) {
    clearTimeout(slow);
    await win.loadFile(path.join(here, "lib", "error.html"));
    win.webContents.executeJavaScript(`document.getElementById("m").textContent = ${JSON.stringify(String(error.message))}`);
    win.show();
  }
}

/** Shows the most recent window, or opens one if there are none. */
function bringUp() {
  const existing = target();
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing;
  }
  const win = createWindow();
  loadInto(win, BASE + "/");
  return win;
}

const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;

function openWindow(chatId) {
  const win = createWindow();
  loadInto(win, chatId ? `${BASE}/?chat=${encodeURIComponent(chatId)}` : `${BASE}/`);
  return win;
}

// ── Talking to pages ───────────────────────────────────────────────────────────────────────────

function send(win, channel, payload) {
  if (!win.isDestroyed()) win.webContents.send(`chat:${channel}`, payload);
}

/** Events a page may not be listening for yet (it's still loading): held until it subscribes. */
const pending = { "open-prompt": [], "quick-reply": [], "open-files": [], screenshot: [] };

function deliver(channel, payload, win = target() ?? bringUp()) {
  if (windows.get(win)?.subs.has(channel)) send(win, channel, payload);
  else pending[channel].push(payload);
}

function flush(win, channel) {
  const queue = pending[channel];
  if (!queue) return;
  while (queue.length) send(win, channel, queue.shift());
}

// Keys the page already handles itself; used when a page isn't listening for menu actions.
const FALLBACK_KEYS = {
  "new-chat": { keyCode: "O", modifiers: ["shift"] },
  "toggle-sidebar": { keyCode: "B", modifiers: [] },
  settings: { keyCode: ",", modifiers: [] },
  search: { keyCode: "K", modifiers: [] },
};

/** Back (-1) or Forward (1) through the page's own history (it adds an entry for each page it
 *  opens: Projects, a project, a chat), never off the app's own pages. */
function step(delta) {
  const history = target()?.webContents.navigationHistory;
  if (!history) return;
  const entry = history.getEntryAtIndex(history.getActiveIndex() + delta);
  if (!entry?.url.startsWith(BASE)) return;
  if (delta < 0) history.goBack();
  else history.goForward();
}

function menuAction(action) {
  const win = target();
  if (!win) {
    if (action === "new-chat" || action === "open-chat-window") bringUp();
    return;
  }
  if (windows.get(win).subs.has("menu-action")) return send(win, "menu-action", action);
  if (action === "open-chat-window") return openWindow();
  const key = FALLBACK_KEYS[action];
  if (key) {
    const mod = process.platform === "darwin" ? "cmd" : "control";
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: key.keyCode, modifiers: [mod, ...key.modifiers] });
  }
}

// ── IPC: narrow, typed, and only from our own pages ────────────────────────────────────────────

function senderWindow(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !(windows.has(win) || isQuickEntry(win) || isDictateHud(win))) return null;
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return null;
  try {
    if (new URL(frame.url).origin !== ORIGIN) return null;
  } catch {
    return null;
  }
  return win;
}

function on(channel, handler) {
  ipcMain.on(`chat:${channel}`, (event, ...args) => {
    const win = senderWindow(event);
    if (win) handler(win, ...args);
  });
}

// A request the app won't take (from a window it doesn't know, or not in the form it expects).
// It can reach the screen, so it is a sentence a person can act on.
const NOT_ALLOWED = "Chat couldn't do that: the request wasn't in a form it accepts. Reload the window and try again.";

function handle(channel, handler) {
  ipcMain.handle(`chat:${channel}`, (event, ...args) => {
    const win = senderWindow(event);
    if (!win) throw new Error(NOT_ALLOWED);
    return handler(win, ...args);
  });
}

const isBool = (v) => typeof v === "boolean";
const optionalBool = (v) => v === undefined || isBool(v);

// 1 · Dock badge, cleared when any of our windows comes forward.
on("set-badge", (_win, text) => {
  if (!app.dock) return;
  if (text === null || text === "") return app.dock.setBadge("");
  if (typeof text !== "string" || text.length > 16) return;
  app.dock.setBadge(text);
  if (!BrowserWindow.getFocusedWindow()) app.dock.bounce("informational");
});
app.on("browser-window-focus", () => app.dock?.setBadge(""));

// 4 · Secrets. Names starting "app." are main's own (the sync connection string): never a page's.
const pageSecret = (name) => typeof name === "string" && SECRET_NAME.test(name) && !name.startsWith("app.");
handle("get-secret", (_win, name) => {
  if (!pageSecret(name)) throw new Error("Bad secret name.");
  return getSecret(name);
});
handle("set-secret", (_win, name, value) => {
  if (!pageSecret(name)) throw new Error("Bad secret name.");
  if (value !== null && typeof value !== "string") throw new Error("A secret must be a string or null.");
  return setSecret(name, value);
});

// 5 · Theme, and which events the page listens for.
on("set-theme-source", (_win, source) => {
  if (!["system", "light", "dark"].includes(source)) return;
  nativeTheme.themeSource = source;
  for (const win of windows.keys()) win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#181818" : "#f9f9f9");
});
on("subscribe", (win, channel, listening) => {
  if (!windows.has(win)) return;
  if (!["menu-action", "open-prompt", "quick-reply", "open-files", "screenshot", "find-result", "agent-event"].includes(channel) || !isBool(listening)) return;
  const { subs } = windows.get(win);
  if (listening) {
    subs.add(channel);
    flush(win, channel);
  } else {
    subs.delete(channel);
  }
});

// 6 · Busy flag for the quit guard.
on("set-busy", (win, busy) => {
  if (isBool(busy) && windows.has(win)) windows.get(win).busy = busy;
});

// 7 · Model servers.
handle("model-servers", () => modelServers());
handle("start-model-server", (_win, id) => {
  if (!MODEL_SERVER_IDS.includes(id)) throw new Error("Unknown model server.");
  return startModelServer(id);
});
handle("stop-model-server", (_win, id) => {
  if (!MODEL_SERVER_IDS.includes(id)) throw new Error("Unknown model server.");
  return stopModelServer(id);
});

// 9 · More windows.
on("open-window", (_win, chatId) => {
  if (chatId === undefined || chatId === null || chatId === "") openWindow();
  else if (typeof chatId === "string" && CHAT_ID.test(chatId)) openWindow(chatId);
});

// 10 · Find in page.
on("find", (win, text, opts) => {
  if (typeof text !== "string" || text.length === 0 || text.length > 1000) return;
  const options = opts && typeof opts === "object" ? opts : {};
  if (!optionalBool(options.forward) || !optionalBool(options.findNext)) return;
  win.webContents.findInPage(text, { forward: options.forward ?? true, findNext: options.findNext ?? false });
});
on("stop-find", (win) => win.webContents.stopFindInPage("clearSelection"));

// 11 · Screenshots.
function bringForward(win) {
  app.focus({ steal: true });
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}
handle("capture-screen", async (win) => {
  const dataUrl = await captureScreen();
  bringForward(win);
  return dataUrl;
});
async function screenshotHotkey() {
  const dataUrl = await captureScreen().catch(() => null);
  if (!dataUrl) return;
  const win = target() ?? bringUp();
  bringForward(win);
  deliver("screenshot", dataUrl);
}

// 2 · Attach: macOS's open dialog, files and folders together (a page's <input type=file> can't
// take folders). The page passes nothing; every path comes from the dialog the user just answered.
// Files come back with their bytes (the page reads them like a dropped file); folders with their
// path and top-level names.
const ATTACH_MAX_BYTES = 20 * 1024 * 1024;
const FOLDER_MAX_ENTRIES = 200;
/** Files and folders by path, as the page attaches them: files with their bytes, folders with
 *  their top-level names. Only paths the person chose (a dialog, Finder, the Dock) come here. */
async function readPicks(paths) {
  const out = [];
  for (const p of paths.slice(0, 20)) {
    const name = path.basename(p);
    try {
      const info = await fs.stat(p);
      if (info.isDirectory()) {
        const dirents = await fs.readdir(p, { withFileTypes: true });
        const names = dirents.map((d) => (d.isDirectory() ? `${d.name}/` : d.name)).sort((a, b) => a.localeCompare(b));
        out.push({ kind: "folder", name, path: p, entries: names.slice(0, FOLDER_MAX_ENTRIES), more: Math.max(0, names.length - FOLDER_MAX_ENTRIES) });
      } else if (!info.isFile()) {
        out.push({ kind: "refused", name, reason: "isn't a file" });
      } else if (info.size > ATTACH_MAX_BYTES) {
        out.push({ kind: "refused", name, reason: `is over ${ATTACH_MAX_BYTES / 1024 / 1024} MB` });
      } else {
        out.push({ kind: "file", name, size: info.size, bytes: new Uint8Array(await fs.readFile(p)) });
      }
    } catch {
      out.push({ kind: "refused", name, reason: "can't be read" });
    }
  }
  return out;
}

handle("pick-attachments", async (win) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: "Attach files or folders",
    buttonLabel: "Attach",
    properties: ["openFile", "openDirectory", "multiSelections"],
  });
  if (canceled) return [];
  return readPicks(filePaths);
});

// 3 · Chat files: export and import through macOS's save and open dialogs. The page passes a file
// name and the text; where it goes is whatever the person picks in the dialog.
const CHATS_FILE_MAX_BYTES = 200 * 1024 * 1024;
handle("save-file", async (win, name, text) => {
  if (typeof name !== "string" || typeof text !== "string") throw new Error(NOT_ALLOWED);
  const base = path.basename(name).slice(-200);
  const ext = path.extname(base).toLowerCase();
  if (ext !== ".json" && ext !== ".md") throw new Error("Only .json and .md files.");
  if (Buffer.byteLength(text) > CHATS_FILE_MAX_BYTES) throw new Error("Too large to save.");
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath("downloads"), base),
    filters: [ext === ".md" ? { name: "Markdown", extensions: ["md"] } : { name: "JSON", extensions: ["json"] }],
  });
  if (canceled || !filePath) return null;
  await fs.writeFile(filePath, text, "utf8");
  return path.basename(filePath);
});

// A ChatGPT or Claude data export comes as a .zip (pictures and all, sometimes gigabytes); only its
// conversations.json is read, with macOS's own unzip. The sentences match the website's
// (src/lib/importers/zip.ts, src/lib/files.ts).
async function conversationsFromZip(file) {
  const run = (args) => execFileAsync("/usr/bin/unzip", args, { maxBuffer: CHATS_FILE_MAX_BYTES, encoding: "utf8" });
  let listing;
  try {
    listing = (await run(["-Z1", file])).stdout;
  } catch {
    throw new Error("This .zip file is damaged or isn't a zip file.");
  }
  const entry = listing
    .split("\n")
    .filter((name) => (name === "conversations.json" || name.endsWith("/conversations.json")) && !name.startsWith("__MACOSX/"))
    .sort((a, b) => a.split("/").length - b.split("/").length)[0];
  if (!entry) throw new Error("This .zip file has no conversations.json in it. Import the .zip that ChatGPT or Claude sent you, as it came.");
  try {
    return (await run(["-p", file, entry.replace(/[[\]*?\\]/g, "\\$&")])).stdout;
  } catch (error) {
    if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("This .zip file's conversations.json is too large to import.");
    throw new Error("Chat couldn't read conversations.json from this .zip file. Unzip it yourself, then import the conversations.json inside.");
  }
}

handle("open-chats-file", async (win) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: "Import chats",
    message: "A chats file from Chat, or a ChatGPT or Claude data export (.zip or conversations.json)",
    buttonLabel: "Import",
    properties: ["openFile"],
    filters: [{ name: "Chats", extensions: ["json", "zip"] }],
  });
  if (canceled || !filePaths[0]) return null;
  const file = filePaths[0];
  if (path.extname(file).toLowerCase() === ".zip") return { name: path.basename(file), text: await conversationsFromZip(file) };
  if ((await fs.stat(file)).size > CHATS_FILE_MAX_BYTES) throw new Error("This file is too large to import.");
  return { name: path.basename(file), text: await fs.readFile(file, "utf8") };
});

// Chat's own export is a .zip (chats.json and its pictures), saved and opened as bytes: the page
// writes it and reads it. ChatGPT and Claude .zips still go through conversationsFromZip.
const CHATS_ZIP_MAX_BYTES = 2 ** 31 - 1; // fs.readFile's most
handle("save-bytes", async (win, name, bytes) => {
  if (typeof name !== "string" || !ArrayBuffer.isView(bytes)) throw new Error(NOT_ALLOWED);
  const base = path.basename(name).slice(-200);
  if (path.extname(base).toLowerCase() !== ".zip") throw new Error("Only .zip files.");
  if (bytes.byteLength > CHATS_ZIP_MAX_BYTES) throw new Error("Too large to save.");
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath("downloads"), base),
    filters: [{ name: "Zip archive", extensions: ["zip"] }],
  });
  if (canceled || !filePath) return null;
  await fs.writeFile(filePath, bytes);
  return path.basename(filePath);
});

handle("open-import-file", async (win) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: "Import chats",
    message: "A chats file from Chat (.zip or .json), or a ChatGPT or Claude data export (.zip or conversations.json)",
    buttonLabel: "Import",
    properties: ["openFile"],
    filters: [{ name: "Chats", extensions: ["json", "zip"] }],
  });
  if (canceled || !filePaths[0]) return null;
  const file = filePaths[0];
  const name = path.basename(file);
  const { size } = await fs.stat(file);
  if (path.extname(file).toLowerCase() === ".zip") {
    let listing = "";
    try {
      listing = (await execFileAsync("/usr/bin/unzip", ["-Z1", file], { maxBuffer: 64 * 1024 * 1024, encoding: "utf8" })).stdout;
    } catch {
      throw new Error("This .zip file is damaged or isn't a zip file.");
    }
    if (!listing.split("\n").includes("chats.json")) return { name, text: await conversationsFromZip(file) };
    if (size > CHATS_ZIP_MAX_BYTES) throw new Error("This file is too large to import.");
    return { name, bytes: new Uint8Array(await fs.readFile(file)) };
  }
  if (size > CHATS_FILE_MAX_BYTES) throw new Error("This file is too large to import.");
  return { name, text: await fs.readFile(file, "utf8") };
});

// 16 · Quick entry (lib/quick-entry.mjs): the floating box sends its words here; they start a new
// chat in the main window, or go to a recent one the person picked in the box, and are sent.
on("quick-submit", (win, text) => {
  if (!isQuickEntry(win) || !isPromptText(text)) return;
  hideQuickEntry();
  bringForward(target() ?? bringUp());
  deliver("open-prompt", { prompt: text, send: true });
});
handle("quick-recent-chats", (win) => {
  if (!isQuickEntry(win)) throw new Error(NOT_ALLOWED);
  return chatsDb().recentPlainChats(RECENT_CHATS);
});
// False: the chat has gone since the box listed it, and the box keeps the words.
handle("quick-reply", (win, chatId, text) => {
  const result = isQuickEntry(win) ? checkQuickReply(chatsDb(), chatId, text) : null;
  if (!result) throw new Error(NOT_ALLOWED);
  if (result === "gone") return false;
  hideQuickEntry();
  // A window with a reply streaming first: if the chat is replying there, only that window knows
  // to put these words in line behind it.
  const to = [...windows].find(([, state]) => state.busy)?.[0] ?? target() ?? bringUp();
  bringForward(to);
  deliver("quick-reply", { chatId, text }, to);
  return true;
});
on("quick-hide", (win) => {
  if (isQuickEntry(win)) hideQuickEntry();
});
on("quick-resize", (win, height) => {
  if (isQuickEntry(win)) resizeQuickEntry(height);
});
handle("quick-entry-shortcut", () => quickEntryShortcut());

// 20 · Dictate anywhere (lib/dictate-anywhere.mjs): the switch and Accessibility from Settings, and
// each take's result from the pill's page.
handle("dictate-anywhere", () => dictateStatus());
handle("set-dictate-anywhere", (_win, on) => {
  if (!isBool(on)) throw new Error(NOT_ALLOWED);
  return setDictateAnywhere(on);
});
handle("open-accessibility-settings", () => openAccessibilitySettings());
const DICTATE_TEXT_MAX = 100_000;
on("dictate-done", (win, take, result) => {
  if (!isDictateHud(win) || !Number.isInteger(take) || !result || typeof result !== "object") return;
  const { text, error } = result;
  if (text !== undefined && (typeof text !== "string" || text.length > DICTATE_TEXT_MAX)) return;
  if (error !== undefined && typeof error !== "string") return;
  void dictateDone(take, { text, error });
});

// 17 · Finder: Send to Chat (lib/services.mjs adds the Quick Actions; files arrive as open-file,
// text as a chat:// prompt link), and files dropped on the Dock icon or opened with Chat.
handle("finder-services", () => servicesInstalled(APP_ID));
handle("set-finder-services", async (_win, on) => {
  if (!isBool(on)) throw new Error(NOT_ALLOWED);
  await (on ? installServices(APP_ID) : removeServices(APP_ID));
  return servicesInstalled(APP_ID);
});

// macOS sends one open-file per item; gather the ones that arrive together into one draft.
let openedPaths = [];
let openedTimer = null;
function openFiles(paths) {
  openedPaths.push(...paths);
  clearTimeout(openedTimer);
  openedTimer = setTimeout(async () => {
    const batch = openedPaths.splice(0);
    const picks = await readPicks(batch);
    bringForward(target() ?? bringUp());
    deliver("open-files", picks);
  }, 150);
}

// 12 · Microphone.
handle("ask-microphone", async () => {
  if (process.platform !== "darwin" || FAKE_MIC) return true;
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "granted") return true;
  if (status === "not-determined") return systemPreferences.askForMediaAccess("microphone");
  return false; // denied or restricted: only System Settings can change it
});

function allowPermissions() {
  const fromUs = (url) => {
    try {
      return new URL(url).origin === ORIGIN;
    } catch {
      return false;
    }
  };
  const ALLOWED = new Set(["media", "notifications", "clipboard-sanitized-write", "clipboard-read", "fullscreen"]);
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (!fromUs(details.requestingUrl ?? wc.getURL()) || !ALLOWED.has(permission)) return callback(false);
    if (permission === "media") return callback((details.mediaTypes ?? []).every((type) => type === "audio"));
    callback(true);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (!fromUs(requestingOrigin) || !ALLOWED.has(permission)) return false;
    return permission !== "media" || details.mediaType !== "video";
  });
}

// 13 · Updates.
handle("check-for-updates", () => checkForUpdates());
// From Settings › App: the same download and restart as the menu's dialog.
handle("install-update", () => downloadAndInstall());

async function checkForUpdatesFromMenu() {
  const result = await checkForUpdates();
  const parent = target() ?? undefined;
  if (result.state === "available") {
    const { response } = await dialog.showMessageBox(parent, {
      type: "info",
      message: `Chat ${result.version} is available.`,
      detail: `You have ${app.getVersion()}.`,
      buttons: ["Download and Restart", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) {
      downloadAndInstall().catch((error) =>
        dialog.showMessageBox(target() ?? undefined, { type: "error", message: "The update didn't install.", detail: String(error?.message ?? error) }),
      );
    }
    return;
  }
  const messages = {
    "none-configured": ["Updates aren't set up for this copy of Chat.", "info"],
    "up-to-date": [`Chat ${app.getVersion()} is the newest version.`, "info"],
    error: ["Couldn't check for updates.", "warning"],
  };
  const [message, type] = messages[result.state];
  await dialog.showMessageBox(parent, { type, message, detail: result.message ?? "" });
}

// 14 · Project folders: picked in the open dialog, remembered in userData/projects.json (the page
// names a project, never a path), and read only inside the folder.
function projectFolder(projectId) {
  if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) throw new Error(NOT_ALLOWED);
  return folderFor(projectId);
}
handle("pick-project-folder", async (win, projectId) => {
  if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) throw new Error(NOT_ALLOWED);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: "Choose the project's folder",
    buttonLabel: "Choose",
    properties: ["openDirectory", "createDirectory"],
  });
  if (canceled || !filePaths[0]) return null;
  const folder = await fs.realpath(filePaths[0]);
  if (folder === "/" || folder === app.getPath("home")) throw new Error("Pick a folder inside your home folder, not all of it.");
  setFolder(projectId, folder);
  return folder;
});
handle("project-folder", (_win, projectId) => projectFolder(projectId));
handle("forget-project-folder", (_win, projectId) => {
  if (projectFolder(projectId)) forgetFolder(projectId);
});
handle("list-project-files", async (_win, projectId) => {
  const folder = projectFolder(projectId);
  if (!folder) throw new Error("This project has no folder on this Mac.");
  return { folder, ...(await listFolder(folder)) };
});
handle("read-project-file", async (_win, projectId, rel) => {
  const folder = projectFolder(projectId);
  if (!folder) throw new Error("This project has no folder on this Mac.");
  return readInside(folder, rel);
});
handle("open-project-folder", async (_win, projectId) => {
  const folder = projectFolder(projectId);
  if (!folder) throw new Error("This project has no folder on this Mac.");
  const error = await shell.openPath(folder);
  if (error) throw new Error(error);
});

// 15 · Agent chats (pi), approvals, checkpoints and review: lib/agents-main.mjs.
registerAgents({ handle, send, open: openWindow });

// 18 · Chats and projects in userData/chats.db (SQLite): lib/db-main.mjs.
registerChatsDb({ handle, send, windows });

// 19 · Sync with the person's own Postgres: lib/sync-main.mjs → lib/sync.mjs.
registerSync({ handle, send, windows });

// ── Quit guard ─────────────────────────────────────────────────────────────────────────────────

const askBeforeClosing = () => prefs.get("confirmQuitWhileBusy", true);
let asking = false;

async function confirmBusy(parent, message) {
  asking = true;
  try {
    const { response, checkboxChecked } = await dialog.showMessageBox(parent, {
      type: "warning",
      message,
      detail: "The reply stops where it is.",
      buttons: ["Cancel", message.startsWith("Quit") ? "Quit" : "Close"],
      defaultId: 0,
      cancelId: 0,
      checkboxLabel: "Don't ask again",
    });
    if (response === 1 && checkboxChecked) prefs.set("confirmQuitWhileBusy", false);
    return response === 1;
  } finally {
    asking = false;
  }
}

// Killed from outside (kill, a closing terminal): quit properly, so what the app started stops too.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.once(signal, () => app.quit());

app.on("before-quit", (event) => {
  if (quitting) return;
  const busy = [...windows].some(([, state]) => state.busy) || agentsBusy();
  if (!busy || !askBeforeClosing()) {
    quitting = true;
    return;
  }
  event.preventDefault();
  if (asking) return;
  confirmBusy(target() ?? undefined, "Quit while a reply is still coming in?").then((quit) => {
    if (!quit) return;
    quitting = true;
    app.quit();
  });
});

const closingAnyway = new WeakSet();
function confirmCloseWhileBusy(win, event) {
  if (quitting || closingAnyway.has(win) || !windows.get(win)?.busy || !askBeforeClosing()) return;
  event.preventDefault();
  if (asking) return;
  confirmBusy(win, "Close this window while a reply is still coming in?").then((close) => {
    if (!close || win.isDestroyed()) return;
    closingAnyway.add(win);
    win.close();
  });
}

// ── Menu ───────────────────────────────────────────────────────────────────────────────────────

function buildMenu() {
  const mac = process.platform === "darwin";
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac
        ? [
            {
              label: app.name,
              submenu: [
                { role: "about" },
                { label: "Check for Updates…", click: () => checkForUpdatesFromMenu() },
                { type: "separator" },
                { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => menuAction("settings") },
                { type: "separator" },
                { role: "services" },
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                { role: "quit" },
              ],
            },
          ]
        : []),
      {
        label: "File",
        submenu: [
          // ⌘⇧O still works: the page handles it (chat-app.tsx), as it does on the website, where ⌘N is the browser's.
          { label: "New Chat", accelerator: "CmdOrCtrl+N", click: () => menuAction("new-chat") },
          { label: "New Window", accelerator: "CmdOrCtrl+Shift+N", click: () => openWindow() },
          { label: "Open Chat in New Window", click: () => menuAction("open-chat-window") },
          { type: "separator" },
          { label: "Export Chats…", click: () => menuAction("export-chats") },
          { label: "Import Chats…", click: () => menuAction("import-chats") },
          { type: "separator" },
          { role: "close" },
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "pasteAndMatchStyle" },
          { role: "delete" },
          { role: "selectAll" },
          { type: "separator" },
          { label: "Find…", accelerator: "CmdOrCtrl+F", click: () => menuAction("find") },
          { label: "Search Chats…", accelerator: "CmdOrCtrl+K", click: () => menuAction("search") },
        ],
      },
      {
        label: "View",
        submenu: [
          { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", click: () => menuAction("toggle-sidebar") },
          { type: "separator" },
          { label: "Back", accelerator: "CmdOrCtrl+[", click: () => step(-1) },
          { label: "Forward", accelerator: "CmdOrCtrl+]", click: () => step(1) },
          { type: "separator" },
          { role: "reload" },
          { role: "forceReload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      { role: "windowMenu" },
    ]),
  );
}

// ── Prompt links: chat://new?prompt=…&model=… ──────────────────────────────────────────────────

function parsePromptLink(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== `${SCHEME}:` || url.hostname !== "new") return null;
  const prompt = (url.searchParams.get("prompt") ?? "").slice(0, 100_000);
  const model = url.searchParams.get("model");
  return model && model.length <= 256 ? { prompt, model } : { prompt };
}

function openPromptLink(raw) {
  const link = parsePromptLink(raw);
  if (!link) return false;
  if (app.isReady()) bringForward(bringUp());
  deliver("open-prompt", link);
  return true;
}

const linkInArgv = (argv) => argv.find((arg) => typeof arg === "string" && arg.startsWith(`${SCHEME}:`));

// Before ready on purpose: macOS sends the link or files that launched the app as early events.
const earlyLinks = [];
const earlyFiles = [];
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) return;
  if (app.isReady()) openFiles([filePath]);
  else earlyFiles.push(filePath);
});
app.on("open-url", (event, url) => {
  event.preventDefault();
  if (app.isReady()) openPromptLink(url);
  else earlyLinks.push(url);
});

app.on("second-instance", (_event, argv) => {
  const link = linkInArgv(argv);
  if (link && openPromptLink(link)) return;
  bringForward(bringUp());
});

// ── Start ──────────────────────────────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  if (!app.isPackaged) app.dock?.setIcon(nativeImage.createFromPath(DEV_ICON));
  // Only a packaged app can own chat:// on macOS (the scheme must be in its Info.plist).
  if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME);
  allowPermissions();
  buildMenu();
  if (!globalShortcut.register(SCREENSHOT_HOTKEY, screenshotHotkey)) {
    console.warn(`chat-app: ${SCREENSHOT_HOTKEY} is taken by another app; screenshots only from the page.`);
  }
  setUpQuickEntry({
    url: `${BASE}/quick`,
    ready: ensureReady,
    webPreferences: webPreferences(),
  });
  bringUp();
  for (const url of [...earlyLinks.splice(0), linkInArgv(process.argv)].filter(Boolean)) openPromptLink(url);
  if (earlyFiles.length) openFiles(earlyFiles.splice(0));
  setUpDictateAnywhere({
    url: `${BASE}/dictate`,
    ready: ensureReady,
    webPreferences: webPreferences(),
    here,
    onStatus: (status) => {
      for (const win of windows.keys()) send(win, "dictate-status", status);
    },
  });
  // Load the quick entry box once the main window is up, so ⌥Space shows it at once.
  setTimeout(() => prepareQuickEntry()?.catch(() => {}), 1500);
  app.on("activate", () => {
    if (windows.size === 0) bringUp();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  stopOwnModelServers();
  stopDictateAnywhere();
  void stopAllAgents();
  stopOwnServer();
  closeSync();
  closeChatsDb();
});
