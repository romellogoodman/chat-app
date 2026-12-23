// window.chatAppDesktop: the page's one way into the desktop app (types in bridge.d.ts). Its being
// there tells the page it's inside the app (src/app/layout.tsx sets data-desktop on <html>).
// Sandboxed preload, so CommonJS and only electron's renderer modules. Every call is checked again
// in main.mjs; this side only shapes arguments.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const versionArg = process.argv.find((arg) => arg.startsWith("--chat-app-version="));
const send = (channel, ...args) => ipcRenderer.send(`chat:${channel}`, ...args);
const invoke = (channel, ...args) => ipcRenderer.invoke(`chat:${channel}`, ...args);

// Subscriptions: main holds events (prompt links, screenshots) until a page listens for them, and
// sends menu actions as keystrokes to pages that don't listen, so it's told when listening starts
// and stops.
const listeners = new Map(); // channel → Set<callback>
function subscribe(channel, callback) {
  if (typeof callback !== "function") throw new TypeError("Pass a function.");
  let set = listeners.get(channel);
  if (!set) {
    set = new Set();
    listeners.set(channel, set);
    ipcRenderer.on(`chat:${channel}`, (_event, payload) => {
      for (const cb of [...set]) {
        try {
          cb(payload);
        } catch (error) {
          console.error(error);
        }
      }
    });
  }
  set.add(callback);
  if (set.size === 1) send("subscribe", channel, true);
  return () => {
    if (set.delete(callback) && set.size === 0) send("subscribe", channel, false);
  };
}

contextBridge.exposeInMainWorld("chatAppDesktop", {
  platform: process.platform,
  version: versionArg ? versionArg.slice("--chat-app-version=".length) : "",

  setBadge: (text) => send("set-badge", text == null ? null : String(text)),

  getPathForFile: (file) => webUtils.getPathForFile(file),
  pickAttachments: () => invoke("pick-attachments"),

  saveFile: (name, text) => invoke("save-file", String(name), String(text)),
  openChatsFile: () => invoke("open-chats-file"),
  saveBytes: (name, bytes) => {
    if (!ArrayBuffer.isView(bytes)) throw new TypeError("Pass a Uint8Array.");
    return invoke("save-bytes", String(name), new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  },
  openImportFile: () => invoke("open-import-file"),

  getSecret: (name) => invoke("get-secret", String(name)),
  setSecret: (name, value) => invoke("set-secret", String(name), value == null ? null : String(value)),

  onMenuAction: (cb) => subscribe("menu-action", cb),
  setThemeSource: (source) => send("set-theme-source", String(source)),

  setBusy: (busy) => send("set-busy", Boolean(busy)),

  modelServers: () => invoke("model-servers"),
  startModelServer: (id) => invoke("start-model-server", String(id)),
  stopModelServer: (id) => invoke("stop-model-server", String(id)),

  onOpenPrompt: (cb) => subscribe("open-prompt", cb),
  onOpenFiles: (cb) => subscribe("open-files", cb),

  quickEntryShortcut: () => invoke("quick-entry-shortcut"),
  quickSubmit: (text) => send("quick-submit", String(text)),
  quickRecentChats: () => invoke("quick-recent-chats"),
  quickReply: (chatId, text) => invoke("quick-reply", String(chatId), String(text)),
  onQuickReply: (cb) => subscribe("quick-reply", cb),
  quickHide: () => send("quick-hide"),
  quickResize: (height) => send("quick-resize", Number(height)),
  onQuickShown: (cb) => {
    if (typeof cb !== "function") throw new TypeError("Pass a function.");
    const listener = () => cb();
    ipcRenderer.on("chat:quick-shown", listener);
    return () => ipcRenderer.off("chat:quick-shown", listener);
  },

  // Dictate anywhere: the switch and Accessibility (Settings), and the pill's page (BASE/dictate).
  dictateAnywhere: () => invoke("dictate-anywhere"),
  setDictateAnywhere: (on) => invoke("set-dictate-anywhere", Boolean(on)),
  openAccessibilitySettings: () => invoke("open-accessibility-settings"),
  onDictateAnywhereStatus: (cb) => {
    if (typeof cb !== "function") throw new TypeError("Pass a function.");
    const listener = (_event, status) => cb(status);
    ipcRenderer.on("chat:dictate-status", listener);
    return () => ipcRenderer.off("chat:dictate-status", listener);
  },
  onDictate: (cb) => {
    if (typeof cb !== "function") throw new TypeError("Pass a function.");
    const listener = (_event, command) => cb(command);
    ipcRenderer.on("chat:dictate", listener);
    return () => ipcRenderer.off("chat:dictate", listener);
  },
  dictateDone: (take, result) =>
    send("dictate-done", Number(take), {
      ...(typeof result?.text === "string" && { text: result.text }),
      ...(typeof result?.error === "string" && { error: result.error }),
    }),

  finderServices: () => invoke("finder-services"),
  setFinderServices: (on) => invoke("set-finder-services", Boolean(on)),

  openWindow: (chatId) => send("open-window", chatId == null ? null : String(chatId)),

  find: (text, opts) =>
    send("find", String(text), {
      forward: opts?.forward === undefined ? undefined : Boolean(opts.forward),
      findNext: opts?.findNext === undefined ? undefined : Boolean(opts.findNext),
    }),
  stopFind: () => send("stop-find"),
  onFindResult: (cb) => subscribe("find-result", cb),

  captureScreen: () => invoke("capture-screen"),
  onScreenshot: (cb) => subscribe("screenshot", cb),

  askMicrophone: () => invoke("ask-microphone"),

  checkForUpdates: () => invoke("check-for-updates"),
  installUpdate: () => invoke("install-update"),

  pickProjectFolder: (projectId) => invoke("pick-project-folder", String(projectId)),
  projectFolder: (projectId) => invoke("project-folder", String(projectId)),
  forgetProjectFolder: (projectId) => invoke("forget-project-folder", String(projectId)),
  listProjectFiles: (projectId) => invoke("list-project-files", String(projectId)),
  readProjectFile: (projectId, relPath) => invoke("read-project-file", String(projectId), String(relPath)),
  openProjectFolder: (projectId) => invoke("open-project-folder", String(projectId)),

  agentPreflight: (projectId, model) => invoke("agent-preflight", String(projectId), model),
  startAgent: (chatId, options) => invoke("agent-start", String(chatId), options),
  agentRunning: (chatId) => invoke("agent-running", String(chatId)),
  agentState: (chatId) => invoke("agent-state", String(chatId)),
  setAgentNetwork: (chatId, allowed) => invoke("agent-network", String(chatId), allowed === true),
  sendToAgent: (chatId, message) => invoke("agent-prompt", String(chatId), String(message)),
  answerApproval: (chatId, requestId, value) =>
    invoke("agent-answer", String(chatId), String(requestId), value == null ? null : String(value)),
  answerQuestion: (chatId, requestId, text) => invoke("agent-reply", String(chatId), String(requestId), String(text)),
  abortAgent: (chatId) => invoke("agent-abort", String(chatId)),
  stopAgent: (chatId) => invoke("agent-stop", String(chatId)),
  onAgentEvent: (cb) => subscribe("agent-event", cb),
  agentCheckpoint: (chatId, projectId) => invoke("agent-checkpoint", String(chatId), String(projectId)),
  agentChanges: (projectId, sha, end) =>
    invoke("agent-changes", String(projectId), String(sha), end == null ? undefined : String(end)),
  agentUndo: (projectId, sha, dryRun) => invoke("agent-undo", String(projectId), String(sha), dryRun !== false),
  openProjectPath: (projectId, relPath, reveal) =>
    invoke("open-project-path", String(projectId), String(relPath), Boolean(reveal)),

  // Chats and projects in userData/chats.db. Changes from other windows come as they're saved,
  // whether or not anything listens, so they aren't held.
  db: {
    load: () => invoke("db-load"),
    save: (changes, pictures) => invoke("db-save", changes, pictures ?? []),
    pictures: (hashes) => invoke("db-pictures", Array.from(hashes, String)),
    onChange: (cb) => {
      if (typeof cb !== "function") throw new TypeError("Pass a function.");
      const listener = (_event, changes) => cb(changes);
      ipcRenderer.on("chat:db-change", listener);
      return () => ipcRenderer.off("chat:db-change", listener);
    },
  },

  // Sync with the person's own Postgres. The connection string goes to main and stays there.
  sync: {
    status: () => invoke("sync-status"),
    test: (url) => invoke("sync-test", String(url)),
    connect: (url) => invoke("sync-connect", String(url)),
    disconnect: () => invoke("sync-disconnect"),
    now: () => invoke("sync-now"),
    onStatus: (cb) => {
      if (typeof cb !== "function") throw new TypeError("Pass a function.");
      const listener = (_event, status) => cb(status);
      ipcRenderer.on("chat:sync-status", listener);
      return () => ipcRenderer.off("chat:sync-status", listener);
    },
  },
});
