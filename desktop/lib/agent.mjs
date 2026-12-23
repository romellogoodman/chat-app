// Agent chats: pi (https://pi.dev, `@earendil-works/pi-coding-agent`) run as a child process in
// RPC mode, one per chat, in the project's folder. No Electron here, so a plain Node script can
// drive it (main.mjs wires it to windows).
//
// - pi is found on the login shell's PATH (a Dock-launched app gets a bare one) or under nvm. Its
//   own folder goes first on the child's PATH, since `pi` is a `#!/usr/bin/env node` script that
//   needs a recent Node.
// - Chat owns pi's config: PI_CODING_AGENT_DIR is <userData>/pi-agent, whose models.json is written
//   from Chat's provider settings before each start (provider "chat"), and sessions go to
//   <userData>/agent-sessions. The person's own ~/.pi is never read or written.
// - `-ne -e chat-gate.ts --no-approve`: only our extension loads (desktop/agent/chat-gate.ts, which
//   asks before edits, writes and shell commands); a repo's own .pi/ settings don't.
// - stdout is JSONL split on LF only (readline would also split on U+2028/U+2029 inside strings).
// - A message sent while a run is going is a steer: pi queues it and echoes it as a user message
//   when the model is about to read it, which the page hears as "steer-read".
// - The model's questions (chat-gate's ask_user) arrive as pi's `input` requests; approvals are
//   `select` requests. They are kept and answered apart, so neither can stand in for the other.
//   A message sent while a question is open closes it: the model reads the message next.
// - Abort empties pi's queue (returning what was never read), stops the current run and keeps the
//   process; stop closes stdin, then SIGTERM after a grace period, then SIGKILL.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// What the page shows for a failure: one plain sentence, then the raw text on its own "Details:"
// line, cut to a length a person might read (as withDetails in src/lib/messages.ts).
const DETAILS_MAX = 600;
function details(plain, raw) {
  const text = String(raw ?? "").trim();
  if (!text) return plain;
  return `${plain}\nDetails: ${text.length > DETAILS_MAX ? `${text.slice(0, DETAILS_MAX).trimEnd()}…` : text}`;
}
const HOME = os.homedir();
const GATE_TITLE = "chat-gate:";
const ASK_TITLE = "chat-ask:";
const STOP_GRACE_MS = 3000;
const KILL_AFTER_MS = 6000;
/** How long Stop waits for pi to hand back its queue before stopping the run anyway. */
const CLEAR_QUEUE_MS = 2000;
/** The most text of one tool result passed to the page. */
const RESULT_MAX_CHARS = 64_000;
/** The context window taken for a model whose size isn't known. */
const DEFAULT_WINDOW = 32768;
/** pi's CONTEXT_SAFETY_TOKENS, and the window from which it no longer matters (see marginFor). */
const PI_MARGIN = 4096;
const SMALL_WINDOW = 32768;

export const INSTALL_HINT = "npm i -g @earendil-works/pi-coding-agent";

/** Where pi might be: the login PATH, then nvm's Node versions (newest first), then Homebrew. */
export function piCandidates(loginPath = process.env.PATH ?? "") {
  const dirs = loginPath.split(":").filter(Boolean);
  const nvm = path.join(HOME, ".nvm", "versions", "node");
  try {
    const versions = fs
      .readdirSync(nvm)
      .filter((v) => /^v\d+/.test(v))
      .sort((a, b) => compareVersions(b, a));
    for (const v of versions) dirs.push(path.join(nvm, v, "bin"));
  } catch {
    // no nvm
  }
  dirs.push("/opt/homebrew/bin", "/usr/local/bin", path.join(HOME, ".local", "bin"));
  return [...new Set(dirs)].map((d) => path.join(d, "pi"));
}

function compareVersions(a, b) {
  const pa = a.slice(1).split(".").map(Number);
  const pb = b.slice(1).split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** The pi executable, or null. */
export function findPi(loginPath) {
  for (const file of piCandidates(loginPath)) {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      // keep looking
    }
  }
  return null;
}

/**
 * How much of a model's context window pi should keep free, how much of the conversation
 * compaction should keep, and how long an answer may be. pi's defaults (16384 free, 20000 kept,
 * answers of 8192) need a large window: on a 32k one compaction would keep more than it starts at.
 * From about 66k up this gives those defaults back.
 */
export function contextBudget(contextWindow = DEFAULT_WINDOW) {
  const reserveTokens = Math.min(16384, Math.floor(contextWindow / 4));
  // Under half of where compaction starts, so there's room to work again after it.
  const keepRecentTokens = Math.min(20000, Math.floor((contextWindow - reserveTokens) * 0.4));
  return { reserveTokens, keepRecentTokens, maxTokens: Math.min(8192, reserveTokens) };
}

/**
 * pi asks a model for at most its window less the prompt less 4096 tokens to spare. On a small
 * model that's next to nothing (one token on a 4k window, summaries for compaction included), so
 * pi is told the window is that much larger. The reserve grows with it: compaction starts where it
 * would have. From SMALL_WINDOW up there's room anyway.
 */
function marginFor(contextWindow) {
  return contextWindow < SMALL_WINDOW ? PI_MARGIN : 0;
}

/** Puts the model's compaction settings in pi's settings.json, leaving the rest of it as it is. */
function writeCompaction(agentDir, model, { reserveTokens, keepRecentTokens }) {
  const file = path.join(agentDir, "settings.json");
  const settings = readObject(file);
  const compaction = objectOr(settings.compaction);
  const modelOverrides = objectOr(compaction.modelOverrides);
  modelOverrides[`chat/${model}`] = { reserveTokens, keepRecentTokens };
  writeAtomic(file, { ...settings, compaction: { ...compaction, modelOverrides } });
}

const objectOr = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

function readObject(file) {
  try {
    return objectOr(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return {}; // none yet, or unreadable
  }
}

/** Written whole or not at all (0600): another chat's pi may be reading it. */
function writeAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}

/**
 * Writes pi's model config into <agentDir> and returns the provider to start pi with.
 * - OpenAI-compatible servers: models.json with one provider, "chat", for the chat's server and model.
 * - Anthropic: pi's built-in "anthropic" provider (it knows the models, and takes ids it doesn't
 *   know as custom ones); the key goes in auth.json (0600), never on the command line or in logs.
 *   A non-default address goes in models.json as the provider's baseUrl.
 * The agent's shell commands can't read <agentDir> (chat-gate's sandbox), so the keys stay out of
 * their reach.
 */
export function writeModelsConfig(agentDir, { provider = "openai", baseUrl, apiKey, model, contextWindow }) {
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const file = path.join(agentDir, "models.json");
  if (provider === "anthropic") {
    if (!apiKey) throw new Error("Add your Anthropic API key in Settings › Model."); // as src/lib/messages.ts
    const custom = baseUrl && !/^https:\/\/api\.anthropic\.com\/?$/.test(baseUrl);
    const config = { providers: custom ? { anthropic: { baseUrl: baseUrl.replace(/\/+$/, "") } } : {} };
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    writeAuth(agentDir, { anthropic: { type: "api_key", key: apiKey } });
    return { provider: "anthropic", model };
  }
  const window = contextWindow || DEFAULT_WINDOW;
  const budget = contextBudget(window);
  const margin = marginFor(window);
  const config = {
    providers: {
      chat: {
        baseUrl,
        api: "openai-completions",
        // Local servers ignore it, but pi wants one.
        apiKey: apiKey || "chat-app",
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
        models: [
          {
            id: model,
            name: model,
            reasoning: true,
            input: ["text"],
            contextWindow: window + margin,
            maxTokens: budget.maxTokens,
          },
        ],
      },
    },
  };
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  writeCompaction(agentDir, model, { ...budget, reserveTokens: budget.reserveTokens + margin });
  return { provider: "chat", model };
}

/** Merges entries into <agentDir>/auth.json (0600). Other chats' pi may still be reading the file,
 *  so an entry is replaced, never removed. */
function writeAuth(agentDir, entries) {
  const file = path.join(agentDir, "auth.json");
  writeAtomic(file, { ...readObject(file), ...entries });
}

/** Where a chat's "Allow network" lives: a file chat-gate reads before each shell command. */
export function networkFile(agentDir, chatId) {
  return path.join(agentDir, "network", `${chatId}`);
}

/** Turns network for a chat's shell commands on or off (takes effect on its next command). */
export function setNetwork(agentDir, chatId, allowed) {
  const file = networkFile(agentDir, chatId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (allowed) fs.writeFileSync(file, "1\n", { mode: 0o600 });
  else fs.rmSync(file, { force: true });
}

/** Said to the model, so a failed download or write outside the folder makes sense to it. */
const SANDBOX_NOTE =
  "Shell commands run in a macOS sandbox: they can read files, but write only inside the project folder and temp folders, and reach the network only while the person allows it in Chat. If a command fails with \"Operation not permitted\" or can't connect, that's why: say so instead of working around it.";

/** Splits a byte stream into LF-terminated records (an optional CR before the LF is dropped). */
export function lineSplitter(onLine) {
  let buffer = "";
  const decoder = new TextDecoder();
  return {
    push(chunk) {
      buffer += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line) onLine(line);
      }
    },
    end() {
      buffer += decoder.decode();
      if (buffer.trim()) onLine(buffer);
      buffer = "";
    },
  };
}

function clip(text) {
  return typeof text === "string" && text.length > RESULT_MAX_CHARS
    ? text.slice(0, RESULT_MAX_CHARS) + `\n[… ${text.length - RESULT_MAX_CHARS} more characters]`
    : text;
}

/** The text of a message's content, as pi joins it. */
function textContent(content) {
  if (typeof content === "string") return content;
  return Array.isArray(content)
    ? content
        .filter((c) => c?.type === "text")
        .map((c) => c.text)
        .join("")
    : "";
}

/** A tool result trimmed for the page: its text, and an edit's patch. */
function trimResult(result) {
  if (!result || typeof result !== "object") return undefined;
  const text = Array.isArray(result.content)
    ? result.content
        .filter((c) => c?.type === "text")
        .map((c) => c.text)
        .join("\n")
    : "";
  const details = result.details && typeof result.details === "object" ? result.details : {};
  return {
    text: clip(text),
    ...(typeof details.patch === "string" && { patch: clip(details.patch) }),
    ...(typeof details.exitCode === "number" && { exitCode: details.exitCode }),
  };
}

/** An assistant message from pi reduced to what the page shows. */
function trimMessage(message) {
  if (!message || message.role !== "assistant") return undefined;
  const content = Array.isArray(message.content) ? message.content : [];
  return {
    content: content
      .map((c) =>
        c.type === "text"
          ? { type: "text", text: c.text }
          : c.type === "thinking"
            ? { type: "thinking", text: c.thinking ?? c.text ?? "" }
            : c.type === "toolCall"
              ? { type: "toolCall", id: c.id, name: c.name, args: c.arguments }
              : null,
      )
      .filter(Boolean),
    stopReason: message.stopReason,
    ...(message.errorMessage && { error: message.errorMessage }),
    ...(message.usage && { usage: { input: message.usage.input, output: message.usage.output } }),
  };
}

/**
 * Turns one pi record into the event the page gets (or null to drop it). The page's types are in
 * desktop/bridge.d.ts (AgentEvent).
 */
export function toPageEvent(record) {
  switch (record.type) {
    case "agent_start":
      return { type: "start" };
    case "agent_settled":
      return { type: "settled", aborted: Boolean(record.aborted) };
    case "message_update": {
      const e = record.assistantMessageEvent ?? {};
      if (e.type === "text_delta") return { type: "text", index: e.contentIndex, delta: e.delta };
      if (e.type === "thinking_delta") return { type: "thinking", index: e.contentIndex, delta: e.delta };
      if (e.type === "toolcall_start") return { type: "tool-call", id: e.id, name: e.toolName };
      return null;
    }
    case "message_start":
      return record.message?.role === "assistant" ? { type: "message-start" } : null;
    case "message_end": {
      const message = trimMessage(record.message);
      return message ? { type: "message", message } : null;
    }
    case "tool_execution_start":
      return { type: "tool-start", id: record.toolCallId, name: record.toolName, args: record.args };
    case "tool_execution_update":
      return { type: "tool-update", id: record.toolCallId, result: trimResult(record.partialResult) };
    case "tool_execution_end":
      return {
        type: "tool-end",
        id: record.toolCallId,
        name: record.toolName,
        result: trimResult(record.result),
        isError: Boolean(record.isError),
      };
    case "auto_retry_start":
      return { type: "notice", text: `Retrying (${record.attempt} of ${record.maxAttempts}): ${record.errorMessage ?? ""}` };
    case "compaction_start":
      return { type: "notice", text: "Compacting the conversation to fit the model's context…" };
    case "extension_error":
      return { type: "error", text: details("The part of the agent that asks for your approval failed.", record.error) };
    case "response":
      return record.success === false && record.command !== "parse"
        ? { type: "error", text: details("The agent couldn't do what Chat asked of it.", `${record.command}: ${record.error}`) }
        : null;
    case "extension_ui_request": {
      if (record.method === "select" && typeof record.title === "string" && record.title.startsWith(GATE_TITLE)) {
        let request = {};
        try {
          request = JSON.parse(record.title.slice(GATE_TITLE.length));
        } catch {
          // shown without details
        }
        return { type: "approval", requestId: record.id, ...request, options: record.options };
      }
      if (record.method === "input" && typeof record.title === "string" && record.title.startsWith(ASK_TITLE)) {
        let asked = {};
        try {
          asked = JSON.parse(record.title.slice(ASK_TITLE.length)) ?? {};
        } catch {
          // shown without a question; the person can still answer or stop
        }
        return {
          type: "question",
          requestId: record.id,
          toolCallId: String(asked.toolCallId ?? ""),
          question: String(asked.question ?? ""),
          options: Array.isArray(asked.options) ? asked.options.filter((o) => typeof o === "string") : [],
        };
      }
      if (record.method === "notify") return { type: "notice", text: String(record.message ?? "") };
      return null;
    }
    default:
      return null;
  }
}

/**
 * One pi process per chat. `onEvent(chatId, event)` gets page events (see toPageEvent) plus
 * { type: "session", sessionFile } after each run and { type: "exit", code, signal, stderr }.
 */
export class AgentRunner {
  /**
   * @param {{ piPath: string, agentDir: string, sessionDir: string, gateSource?: string,
   *   env?: Record<string, string>, onEvent: (chatId: string, event: object) => void,
   *   onState?: () => void }} options `onState`: working() or waiting() may have changed.
   */
  constructor({ piPath, agentDir, sessionDir, gateSource, env = {}, onEvent, onState = () => {} }) {
    this.onState = onState;
    this.piPath = piPath;
    this.agentDir = agentDir;
    this.sessionDir = sessionDir;
    this.gateSource = gateSource;
    this.env = env;
    this.onEvent = onEvent;
    /** chatId → { child, folder, running, pendingUi: Set<string>, nextId, waiters: Map } */
    this.agents = new Map();
  }

  has(chatId) {
    return this.agents.has(chatId);
  }

  running(chatId) {
    return Boolean(this.agents.get(chatId)?.running);
  }

  /** Chats whose agent is waiting for an approval or an answer. */
  waiting() {
    return [...this.agents].filter(([, a]) => a.pendingUi.size > 0 || a.questions.size > 0).map(([id]) => id);
  }

  /** Whether any agent is at work by itself: in a run, not stopped, and not waiting for a person. */
  working() {
    return [...this.agents.values()].some((a) => (a.running || a.prompting) && !a.stopped && !a.pendingUi.size && !a.questions.size);
  }

  /**
   * Starts pi for a chat (stopping one already there).
   * @param {string} chatId
   * @param {{ folder: string, model: { baseUrl: string, apiKey?: string, model: string, contextWindow?: number },
   *   instructions?: string, sessionFile?: string, mode?: "ask" | "edits" | "all",
   *   allowed?: ("edits" | "bash")[], network?: boolean, sandbox?: boolean }} options
   */
  start(chatId, { folder, model, instructions, sessionFile, mode = "ask", allowed = [], network = false, sandbox = process.platform === "darwin" }) {
    if (this.agents.has(chatId)) this.stop(chatId);
    fs.mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
    const use = writeModelsConfig(this.agentDir, model);
    setNetwork(this.agentDir, chatId, network);
    const args = ["--mode", "rpc", "--no-extensions", "--no-approve", "--no-skills", "--no-prompt-templates", "--no-mcp", "--offline"];
    if (this.gateSource) {
      const gate = path.join(this.agentDir, "chat-gate.ts");
      fs.writeFileSync(gate, this.gateSource);
      args.push("--extension", gate);
    }
    args.push("--provider", use.provider, "--model", use.model, "--session-dir", this.sessionDir);
    if (sessionFile && isInside(this.sessionDir, sessionFile) && fs.existsSync(sessionFile)) args.push("--session", sessionFile);
    const told = [instructions?.trim(), this.gateSource && sandbox ? SANDBOX_NOTE : ""].filter(Boolean).join("\n\n");
    if (told) {
      const dir = path.join(this.agentDir, "instructions");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${chatId}.md`);
      fs.writeFileSync(file, told);
      args.push("--append-system-prompt", file);
    }

    const PATH = [path.dirname(this.piPath), this.env.PATH ?? process.env.PATH ?? ""].filter(Boolean).join(":");
    const child = spawn(this.piPath, args, {
      cwd: folder,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...this.env,
        PATH,
        PI_CODING_AGENT_DIR: this.agentDir,
        PI_SKIP_VERSION_CHECK: "1",
        PI_OFFLINE: "1",
        CHAT_GATE_ROOT: folder,
        CHAT_GATE_MODE: mode,
        CHAT_GATE_ALLOWED: allowed.filter((k) => k === "edits" || k === "bash").join(","),
        CHAT_GATE_SANDBOX: sandbox ? "1" : "0",
        CHAT_GATE_NET_FILE: networkFile(this.agentDir, chatId),
        CHAT_GATE_PRIVATE: this.agentDir,
        ELECTRON_RUN_AS_NODE: "",
      },
    });
    const agent = {
      child,
      folder,
      running: false,
      /** The first message is with pi, but it hasn't said the run started. */
      prompting: false,
      /** That message, until pi echoes it: its echo isn't a steer being read. */
      promptEcho: null,
      /** Steers pi hasn't read yet. */
      steers: [],
      pendingUi: new Set(),
      /** requestIds of the model's questions still open. */
      questions: new Set(),
      /** Stop was pressed (or the process is being ended): nothing to announce. */
      stopped: false,
      /** The model's last answer was an error. */
      failed: false,
      nextId: 1,
      waiters: new Map(),
      stderr: "",
      /** toolCallId → how it was let through ("once" | "chat" | "denied" | "cancelled"), from answers. */
      decisions: new Map(),
      /** requestId → toolCallId, for approvals still open. */
      asked: new Map(),
      runStart: 0,
      tools: 0,
    };
    this.agents.set(chatId, agent);

    const emit = (event) => this.onEvent(chatId, event);
    const lines = lineSplitter((line) => {
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        return; // not protocol
      }
      if (record.type === "response" && record.id && agent.waiters.has(record.id)) {
        const resolve = agent.waiters.get(record.id);
        agent.waiters.delete(record.id);
        resolve(record);
      }
      if (record.type === "agent_start") agent.prompting = false;
      if (record.type === "message_start" && record.message?.role === "user") {
        const text = textContent(record.message.content);
        if (text === agent.promptEcho) agent.promptEcho = null;
        else if (agent.steers.includes(text)) {
          agent.steers.splice(agent.steers.indexOf(text), 1);
          emit({ type: "steer-read", text });
        }
      }
      // A steer that arrived as the run was ending: pi holds it until the next prompt. Send it on
      // as that prompt, so to the page it's still the one run.
      if (record.type === "agent_settled" && !record.aborted && agent.steers.length) {
        void this.resume(chatId);
        return;
      }
      if (record.type === "agent_start" && !agent.running) {
        agent.failed = false;
        agent.running = true;
        agent.runStart = Date.now();
        agent.tools = 0;
      }
      if (record.type === "tool_execution_start") agent.tools++;
      if (record.type === "message_end" && record.message?.role === "assistant") agent.failed = record.message.stopReason === "error";
      if (record.type === "extension_ui_request" && record.method === "select") agent.pendingUi.add(record.id);
      let event = toPageEvent(record);
      if (event?.type === "question") {
        agent.questions.add(event.requestId);
        // A message is already on its way, written before this could be seen: it goes first.
        if (agent.steers.length) {
          this.dismiss(chatId);
          event = null;
        }
      }
      if (event?.type === "approval" && event.toolCallId) agent.asked.set(event.requestId, event.toolCallId);
      if (event?.type === "tool-end") event = { ...event, allowed: allowedBy(agent, event) };
      if (event?.type === "start") event = { ...event, at: agent.runStart };
      if (event?.type === "settled") {
        event = {
          ...event,
          ms: agent.runStart ? Date.now() - agent.runStart : 0,
          tools: agent.tools,
          failed: agent.failed,
          stopped: agent.stopped,
        };
      }
      if (event) emit(event);
      if (record.type === "agent_settled") {
        agent.running = false;
        agent.prompting = false;
        agent.steers = [];
        agent.pendingUi.clear();
        agent.questions.clear();
        this.request(chatId, { type: "get_state" }).then((r) => {
          if (r?.success && r.data?.sessionFile) emit({ type: "session", sessionFile: r.data.sessionFile, sessionId: r.data.sessionId });
        });
      }
      this.onState();
    });
    child.stdout.on("data", (chunk) => lines.push(chunk));
    child.stdout.on("end", () => lines.end());
    child.stderr.on("data", (chunk) => {
      agent.stderr = (agent.stderr + chunk.toString()).slice(-8000);
    });
    child.stdin.on("error", () => {}); // a closed pipe after exit
    child.on("error", (error) => {
      emit({ type: "error", text: details("Chat couldn't start the agent (pi).", error.message) });
      // It never ran, so no "exit" follows.
      if (child.pid !== undefined) return;
      if (this.agents.get(chatId) === agent) this.agents.delete(chatId);
      for (const resolve of agent.waiters.values()) resolve(null);
      this.onState();
    });
    child.on("exit", (code, signal) => {
      if (this.agents.get(chatId) === agent) this.agents.delete(chatId);
      for (const resolve of agent.waiters.values()) resolve(null);
      emit({
        type: "exit",
        code,
        signal,
        busy: agent.running || agent.prompting,
        stopped: agent.stopped,
        ...(code && { stderr: agent.stderr.trim().slice(-DETAILS_MAX) }),
      });
      this.onState();
    });
    return { pid: child.pid };
  }

  /** Writes one command; resolves with its response (or null if the process ends first). */
  request(chatId, command) {
    const agent = this.agents.get(chatId);
    if (!agent || agent.child.exitCode !== null) return Promise.resolve(null);
    const id = `chat-${agent.nextId++}`;
    return new Promise((resolve) => {
      agent.waiters.set(id, resolve);
      agent.child.stdin.write(JSON.stringify({ ...command, id }) + "\n");
    });
  }

  write(chatId, record) {
    const agent = this.agents.get(chatId);
    if (!agent || agent.child.exitCode !== null || agent.child.stdin.destroyed) return false;
    agent.child.stdin.write(JSON.stringify(record) + "\n");
    return true;
  }

  /** Sends the steers a finished run never read as the next one's messages. */
  async resume(chatId) {
    const agent = this.agents.get(chatId);
    if (!agent) return;
    const [first, ...rest] = agent.steers;
    await this.request(chatId, { type: "clear_queue" });
    const response = await this.request(chatId, { type: "prompt", message: first });
    if (response?.success) {
      for (const message of rest) await this.request(chatId, { type: "steer", message });
      return;
    }
    // It can't go on: the run is over after all.
    agent.running = false;
    agent.steers = [];
    this.onEvent(chatId, { type: "settled", aborted: false, ms: Date.now() - agent.runStart, tools: agent.tools, failed: true, stopped: agent.stopped });
    this.onState();
  }

  /** Sends a message: a new prompt when idle, or a steer while a run is going. */
  async prompt(chatId, message) {
    const agent = this.agents.get(chatId);
    if (!agent) throw new Error("This chat's agent isn't running.");
    const steering = agent.running || agent.prompting;
    agent.stopped = false;
    if (steering) agent.steers.push(message);
    else {
      agent.prompting = true;
      agent.promptEcho = message;
    }
    this.onState();
    const response = await this.request(chatId, { type: steering ? "steer" : "prompt", message });
    if (!response?.success) {
      if (steering) {
        const i = agent.steers.indexOf(message);
        if (i !== -1) agent.steers.splice(i, 1);
      } else {
        agent.prompting = false;
        agent.promptEcho = null;
      }
      this.onState();
      if (!response) throw new Error("The agent stopped before it took your message. Send it again to restart it.");
      throw new Error(details("The agent didn't take your message. Send it again.", response.error));
    }
    // pi has the message queued: close an open question so the model gets to it.
    if (steering) this.dismiss(chatId);
    return { disposition: response.data?.disposition ?? (steering ? "queued" : "started") };
  }

  /** Answers an approval card with one of chat-gate's options (or cancels it with null). */
  answer(chatId, requestId, value) {
    const agent = this.agents.get(chatId);
    if (!agent?.pendingUi.has(requestId)) return false;
    agent.pendingUi.delete(requestId);
    const toolCallId = agent.asked.get(requestId);
    if (toolCallId) {
      agent.asked.delete(requestId);
      agent.decisions.set(
        toolCallId,
        value === "Allow once" ? "once" : value === "Allow in this chat" ? "chat" : value === null ? "cancelled" : "denied",
      );
    }
    const sent = this.write(chatId, value === null ? { type: "extension_ui_response", id: requestId, cancelled: true } : { type: "extension_ui_response", id: requestId, value });
    this.onState();
    return sent;
  }

  /** The person's own words for an open question. They are only ever the tool's result. */
  reply(chatId, requestId, text) {
    return this.closeQuestion(chatId, requestId, { value: JSON.stringify({ answer: text }) });
  }

  /** Closes every open question because the person sent a message instead. */
  dismiss(chatId) {
    for (const id of [...(this.agents.get(chatId)?.questions ?? [])]) {
      this.closeQuestion(chatId, id, { value: JSON.stringify({ instead: true }) });
    }
  }

  closeQuestion(chatId, requestId, response) {
    const agent = this.agents.get(chatId);
    if (!agent?.questions.delete(requestId)) return false;
    const sent = this.write(chatId, { type: "extension_ui_response", id: requestId, ...response });
    this.onState();
    return sent;
  }

  /**
   * Stops the current run; the process stays for the next message. Resolves to the steers pi never
   * read, oldest first. The queue is emptied first: abort alone would leave them in it, to be sent
   * along with whatever comes next.
   */
  async abort(chatId) {
    const agent = this.agents.get(chatId);
    if (!agent) return [];
    agent.stopped = true;
    this.onState();
    let timer;
    const cleared = await Promise.race([
      this.request(chatId, { type: "clear_queue" }),
      new Promise((resolve) => (timer = setTimeout(resolve, CLEAR_QUEUE_MS, null))),
    ]);
    clearTimeout(timer);
    const unread = cleared?.success ? [...(cleared.data?.steering ?? []), ...(cleared.data?.followUp ?? [])] : [...agent.steers];
    agent.steers = [];
    // Questions still open would hold the run: cancel them first.
    for (const id of [...agent.pendingUi]) this.answer(chatId, id, null);
    for (const id of [...agent.questions]) this.closeQuestion(chatId, id, { cancelled: true });
    this.write(chatId, { type: "abort" });
    return unread;
  }

  /** Ends the process: close stdin, then SIGTERM, then SIGKILL. Resolves when it has exited. */
  stop(chatId) {
    const agent = this.agents.get(chatId);
    if (!agent) return Promise.resolve();
    agent.stopped = true;
    this.agents.delete(chatId);
    this.onState();
    const { child } = agent;
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const term = setTimeout(() => child.kill("SIGTERM"), STOP_GRACE_MS);
      const kill = setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS);
      child.once("exit", () => {
        clearTimeout(term);
        clearTimeout(kill);
        resolve();
      });
      if (agent.running) {
        // Not this.write: the chat is already off the list.
        const say = (record) => child.stdin.destroyed || child.stdin.write(JSON.stringify(record) + "\n");
        for (const id of [...agent.pendingUi, ...agent.questions]) say({ type: "extension_ui_response", id, cancelled: true });
        say({ type: "abort" });
      }
      child.stdin.end();
    });
  }

  stopAll() {
    return Promise.all([...this.agents.keys()].map((id) => this.stop(id)));
  }
}

const GATED = new Set(["edit", "write", "bash"]);

/** How a finished tool was let through: asked and answered, allowed without asking (the chat's
 *  mode or an earlier "in this chat"), blocked by the folder rule, or not gated at all. */
function allowedBy(agent, event) {
  const decided = agent.decisions.get(event.id);
  if (decided) {
    agent.decisions.delete(event.id);
    return decided;
  }
  if (!GATED.has(event.name)) return "not-gated";
  if (event.isError && /outside the project folder/.test(event.result?.text ?? "")) return "blocked";
  return "auto";
}

function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}
