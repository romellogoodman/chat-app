// The main-process side of agent chats: pi runs through lib/agent.mjs, checkpoints and diffs
// through lib/git.mjs. The page names a chat and a project; the folder always comes from the
// app's own allow-list (lib/projects.mjs), never from the page. Events go only to the window that
// started the chat's agent.
//
// While an agent works by itself the Mac is kept from sleeping (the display still may). That ends
// when its run does, on Stop, and also while it waits for an approval or an answer: a question left
// overnight shouldn't keep the Mac up, and the card is still there when it wakes.
import { app, BrowserWindow, Notification, powerSaveBlocker, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { AgentRunner, findPi, INSTALL_HINT, setNetwork } from "./agent.mjs";
import { keepAwake, lookingAt, noticeFor } from "./agent-notices.mjs";
import { changes, checkpoint, gitInfo, undo } from "./git.mjs";
import { loginShellPath } from "./model-servers.mjs";
import { folderFor, isInside, PROJECT_ID } from "./projects.mjs";

const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;
// A request not in the form the app expects. It can reach the screen (as desktop/main.mjs).
const NOT_ALLOWED = "Chat couldn't do that: the request wasn't in a form it accepts. Reload the window and try again.";
const MODES = ["ask", "edits", "all"];
const ANSWERS = ["Allow once", "Allow in this chat", "Deny"];
/** The longest answer to an agent's question. */
const ANSWER_MAX = 20_000;

let runner = null;
let piPath;
/** chatId → the window that started it */
const owners = new Map();
/** Incognito chats that have started an agent. */
const incognito = new Set();
/** Chats whose page was reloaded or crashed mid-run: their run was stopped, and isn't "busy". */
const abandoned = new Set();
/** Kept until clicked or closed, or their click handlers can be collected with them. */
const shown = new Set();
/** Opens a window on a chat (main.mjs), for a notification whose window has gone. */
let openChat = () => {};
let channel = null;
const awake = keepAwake(powerSaveBlocker);

async function pi() {
  if (piPath === undefined) piPath = findPi(await loginShellPath());
  return piPath;
}

async function getRunner(send) {
  if (runner) return runner;
  const found = await pi();
  if (!found) throw new Error(`pi isn't installed. Install it with: ${INSTALL_HINT}`);
  runner = new AgentRunner({
    piPath: found,
    agentDir: path.join(app.getPath("userData"), "pi-agent"),
    sessionDir: path.join(app.getPath("userData"), "agent-sessions"),
    gateSource: fs.readFileSync(path.join(import.meta.dirname, "..", "agent", "chat-gate.ts"), "utf8"),
    env: { PATH: await loginShellPath() },
    onState: () => awake.set(runner.working()),
    onEvent(chatId, event) {
      const win = owners.get(chatId);
      if (win && !win.isDestroyed()) send(win, "agent-event", { chatId, event });
      notify(chatId, win, event);
      if (event.type === "settled" || event.type === "exit") quietIfNoneWaiting();
      if (event.type === "exit") owners.delete(chatId);
    },
  });
  return runner;
}

/**
 * A notification when an agent finishes, fails or needs the person, unless they're looking at that
 * chat. When it needs them and no window of Chat is in front, a Dock badge and a bounce too.
 */
function notify(chatId, win, event) {
  const body = noticeFor(event);
  if (!body) return;
  const focused = BrowserWindow.getFocusedWindow();
  const looking = lookingAt({
    focused: Boolean(focused && focused === win),
    url: focused?.webContents.getURL() ?? "",
    chatId,
    incognito: incognito.has(chatId),
  });
  if (looking) return;
  if (!focused && (event.type === "approval" || event.type === "question")) {
    app.dock?.setBadge(String(runner?.waiting().length || "•"));
    app.dock?.bounce("informational");
  }
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: "Chat", body });
  shown.add(n);
  n.on("close", () => shown.delete(n));
  n.on("click", () => {
    shown.delete(n);
    show(chatId, win);
  });
  n.show();
}

/** Brings the chat's window forward and opens the chat in it. An incognito chat has no address:
 *  its window is only brought forward, and a closed one has nothing to show. */
function show(chatId, win) {
  app.focus({ steal: true });
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (!incognito.has(chatId)) channel?.(win, "agent-event", { chatId, event: { type: "open" } });
  } else if (!incognito.has(chatId)) openChat(chatId);
}

function quietIfNoneWaiting() {
  if (!runner?.waiting().length && !BrowserWindow.getFocusedWindow()) app.dock?.setBadge("");
}

function chatId(id) {
  if (typeof id !== "string" || !CHAT_ID.test(id)) throw new Error(NOT_ALLOWED);
  return id;
}

function folderOf(projectId) {
  if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) throw new Error(NOT_ALLOWED);
  const folder = folderFor(projectId);
  if (!folder) throw new Error("This project has no folder on this Mac. Choose one in the project's settings.");
  return folder;
}

function modelOf(raw) {
  if (!raw || typeof raw !== "object") throw new Error(NOT_ALLOWED);
  const { baseUrl, apiKey = "", model, contextWindow } = raw;
  const provider = raw.provider === "anthropic" ? "anthropic" : "openai";
  if (typeof baseUrl !== "string" || !/^https?:\/\//.test(baseUrl) || baseUrl.length > 500) throw new Error("Bad server address.");
  if (typeof model !== "string" || !model || model.length > 256) throw new Error("Choose a model first, from the model menu in the message box."); // as src/lib/messages.ts
  if (typeof apiKey !== "string" || apiKey.length > 4096) throw new Error(NOT_ALLOWED);
  const ctx = Number.isInteger(contextWindow) && contextWindow > 0 && contextWindow <= 4_194_304 ? contextWindow : undefined;
  return { provider, baseUrl, apiKey, model, contextWindow: ctx };
}

/** What the server says about loaded models (LM Studio's /api/v0/models), or null. */
async function loadedModels(baseUrl) {
  try {
    const origin = new URL(baseUrl).origin;
    const res = await fetch(`${origin}/api/v0/models`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    const json = await res.json();
    return Array.isArray(json?.data) ? json.data : null;
  } catch {
    return null;
  }
}

/** Is a chat's agent busy (for the quit guard)? */
export function agentsBusy() {
  return Boolean(runner && [...owners.keys()].some((id) => runner.running(id)));
}

export function stopAllAgents() {
  return runner?.stopAll();
}

/** Stops the agents a closed window started. */
export function windowClosed(win) {
  for (const [id, owner] of owners) {
    if (owner === win) {
      owners.delete(id);
      void runner?.stop(id);
    }
  }
}

/**
 * A window's page was reloaded or crashed. The new page can't follow the old one's runs: they're
 * stopped (open approvals and questions cancelled, which allows nothing), and the page marks them
 * interrupted.
 */
export function windowReloaded(win) {
  for (const [id, owner] of owners) {
    if (owner !== win || !runner?.running(id)) continue;
    abandoned.add(id);
    void runner.abort(id);
  }
}

export function registerAgents({ handle, send, open }) {
  openChat = open;
  channel = send;
  handle("agent-preflight", async (_win, projectId, rawModel) => {
    const found = await pi();
    let folder = null;
    let git = { repo: false };
    try {
      folder = folderOf(projectId);
      git = await gitInfo(folder);
    } catch {
      // no folder: said by folder: null
    }
    let context = null;
    let larger = [];
    try {
      const model = modelOf(rawModel);
      const loaded = model.provider === "anthropic" ? null : await loadedModels(model.baseUrl);
      if (loaded) {
        const llms = loaded.filter((m) => m.type !== "embeddings");
        const mine = llms.find((m) => m.id === model.model);
        context = mine ? (mine.loaded_context_length ?? mine.max_context_length ?? null) : null;
        larger = llms
          .filter((m) => m.state === "loaded" && m.id !== model.model && (m.loaded_context_length ?? 0) > (context ?? 0))
          .map((m) => ({ id: m.id, context: m.loaded_context_length }));
      }
    } catch {
      // no model chosen
    }
    return { pi: found, installHint: INSTALL_HINT, folder, git, context, larger };
  });

  handle("agent-start", async (win, id, options) => {
    chatId(id);
    if (!options || typeof options !== "object") throw new Error(NOT_ALLOWED);
    const folder = folderOf(options.projectId);
    const model = modelOf(options.model);
    const mode = MODES.includes(options.mode) ? options.mode : "ask";
    const allowed = Array.isArray(options.allowed) ? options.allowed.filter((k) => k === "edits" || k === "bash") : [];
    const network = options.network === true;
    const instructions = typeof options.instructions === "string" ? options.instructions.slice(0, 200_000) : "";
    const r = await getRunner(send);
    const sessionDir = path.join(app.getPath("userData"), "agent-sessions");
    const sessionFile =
      typeof options.sessionFile === "string" && isInside(sessionDir, path.resolve(options.sessionFile)) ? options.sessionFile : undefined;
    owners.set(id, win);
    abandoned.delete(id);
    if (options.private === true) incognito.add(id);
    return r.start(id, { folder, model, instructions, sessionFile, mode, allowed, network });
  });

  handle("agent-running", (_win, id) => Boolean(runner?.has(chatId(id))));
  /** Whether the chat's pi is up, and whether it's in the middle of a run. */
  handle("agent-state", (_win, id) => ({ alive: Boolean(runner?.has(chatId(id))), busy: Boolean(runner?.running(id)) && !abandoned.has(id) }));
  /** "Allow network" for the chat's shell commands; chat-gate reads it before each one. */
  handle("agent-network", (_win, id, allowed) => {
    if (typeof allowed !== "boolean") throw new Error(NOT_ALLOWED);
    setNetwork(path.join(app.getPath("userData"), "pi-agent"), chatId(id), allowed);
    return allowed;
  });

  handle("agent-prompt", async (win, id, message) => {
    chatId(id);
    if (typeof message !== "string" || !message.trim() || message.length > 200_000) throw new Error(NOT_ALLOWED);
    if (!runner?.has(id)) throw new Error("This chat's agent isn't running.");
    owners.set(id, win); // events follow the window the chat is used in
    abandoned.delete(id);
    return runner.prompt(id, message);
  });

  handle("agent-answer", (_win, id, requestId, value) => {
    chatId(id);
    if (typeof requestId !== "string" || requestId.length > 200) throw new Error(NOT_ALLOWED);
    if (value !== null && !ANSWERS.includes(value)) throw new Error(NOT_ALLOWED);
    const ok = runner?.answer(id, requestId, value) ?? false;
    quietIfNoneWaiting();
    return ok;
  });

  /** The person's answer to a question: text for the model, never an approval. */
  handle("agent-reply", (_win, id, requestId, text) => {
    chatId(id);
    if (typeof requestId !== "string" || requestId.length > 200) throw new Error(NOT_ALLOWED);
    if (typeof text !== "string" || !text.trim() || text.length > ANSWER_MAX) throw new Error(NOT_ALLOWED);
    const ok = runner?.reply(id, requestId, text) ?? false;
    quietIfNoneWaiting();
    return ok;
  });

  handle("agent-abort", (_win, id) => runner?.abort(chatId(id)) ?? []);
  handle("agent-stop", async (_win, id) => {
    owners.delete(chatId(id));
    await runner?.stop(id);
  });

  // Review changes: a checkpoint before a run and after it, the diff between, and undo.
  handle("agent-checkpoint", async (_win, id, projectId) => {
    const folder = folderOf(projectId);
    const info = await gitInfo(folder);
    if (!info.repo) return null;
    return checkpoint(folder, chatId(id));
  });
  handle("agent-changes", async (_win, projectId, sha, end) => changes(folderOf(projectId), sha, end ?? undefined));
  handle("agent-undo", async (_win, projectId, sha, dryRun) => undo(folderOf(projectId), sha, { dryRun: dryRun !== false }));

  /** Opens one file of the project (a path relative to its folder) in its default app. */
  handle("open-project-path", async (_win, projectId, rel, reveal) => {
    const folder = fs.realpathSync(folderOf(projectId));
    if (typeof rel !== "string" || rel.length > 4096) throw new Error(NOT_ALLOWED);
    const abs = path.resolve(folder, rel || ".");
    if (!isInside(folder, abs)) throw new Error("That's outside the project folder.");
    if (reveal) return shell.showItemInFolder(abs);
    const error = await shell.openPath(abs);
    if (error) throw new Error(error);
  });
}
