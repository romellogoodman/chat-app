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
// - Abort stops the current run and keeps the process; stop closes stdin, then SIGTERM after a
//   grace period, then SIGKILL.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const GATE_TITLE = "chat-gate:";
const STOP_GRACE_MS = 3000;
const KILL_AFTER_MS = 6000;
/** The most text of one tool result passed to the page. */
const RESULT_MAX_CHARS = 64_000;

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

/** Writes <agentDir>/models.json with one provider, "chat", for the chat's server and model. */
export function writeModelsConfig(agentDir, { baseUrl, apiKey, model, contextWindow }) {
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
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
            contextWindow: contextWindow || 32768,
            maxTokens: 8192,
          },
        ],
      },
    },
  };
  const file = path.join(agentDir, "models.json");
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  return file;
}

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
      return { type: "error", text: `The chat-gate extension failed: ${record.error}` };
    case "response":
      return record.success === false && record.command !== "parse"
        ? { type: "error", text: `${record.command}: ${record.error}` }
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
   *   env?: Record<string, string>, onEvent: (chatId: string, event: object) => void }} options
   */
  constructor({ piPath, agentDir, sessionDir, gateSource, env = {}, onEvent }) {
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

  /** Chats whose agent is waiting for an approval. */
  waiting() {
    return [...this.agents].filter(([, a]) => a.pendingUi.size > 0).map(([id]) => id);
  }

  /**
   * Starts pi for a chat (stopping one already there).
   * @param {string} chatId
   * @param {{ folder: string, model: { baseUrl: string, apiKey?: string, model: string, contextWindow?: number },
   *   instructions?: string, sessionFile?: string, mode?: "ask" | "edits" | "all",
   *   allowed?: ("edits" | "bash")[] }} options
   */
  start(chatId, { folder, model, instructions, sessionFile, mode = "ask", allowed = [] }) {
    if (this.agents.has(chatId)) this.stop(chatId);
    fs.mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
    writeModelsConfig(this.agentDir, model);
    const args = ["--mode", "rpc", "--no-extensions", "--no-approve", "--no-skills", "--no-prompt-templates", "--no-mcp", "--offline"];
    if (this.gateSource) {
      const gate = path.join(this.agentDir, "chat-gate.ts");
      fs.writeFileSync(gate, this.gateSource);
      args.push("--extension", gate);
    }
    args.push("--provider", "chat", "--model", model.model, "--session-dir", this.sessionDir);
    if (sessionFile && isInside(this.sessionDir, sessionFile) && fs.existsSync(sessionFile)) args.push("--session", sessionFile);
    if (instructions?.trim()) {
      const dir = path.join(this.agentDir, "instructions");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${chatId}.md`);
      fs.writeFileSync(file, instructions);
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
        ELECTRON_RUN_AS_NODE: "",
      },
    });
    const agent = {
      child,
      folder,
      running: false,
      pendingUi: new Set(),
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
      if (record.type === "agent_start" && !agent.running) {
        agent.running = true;
        agent.runStart = Date.now();
        agent.tools = 0;
      }
      if (record.type === "tool_execution_start") agent.tools++;
      if (record.type === "extension_ui_request" && record.method === "select") agent.pendingUi.add(record.id);
      let event = toPageEvent(record);
      if (event?.type === "approval" && event.toolCallId) agent.asked.set(event.requestId, event.toolCallId);
      if (event?.type === "tool-end") event = { ...event, allowed: allowedBy(agent, event) };
      if (event?.type === "start") event = { ...event, at: agent.runStart };
      if (event?.type === "settled") {
        event = { ...event, ms: agent.runStart ? Date.now() - agent.runStart : 0, tools: agent.tools };
      }
      if (event) emit(event);
      if (record.type === "agent_settled") {
        agent.running = false;
        agent.pendingUi.clear();
        this.request(chatId, { type: "get_state" }).then((r) => {
          if (r?.success && r.data?.sessionFile) emit({ type: "session", sessionFile: r.data.sessionFile, sessionId: r.data.sessionId });
        });
      }
    });
    child.stdout.on("data", (chunk) => lines.push(chunk));
    child.stdout.on("end", () => lines.end());
    child.stderr.on("data", (chunk) => {
      agent.stderr = (agent.stderr + chunk.toString()).slice(-8000);
    });
    child.stdin.on("error", () => {}); // a closed pipe after exit
    child.on("error", (error) => {
      emit({ type: "error", text: `Couldn't start pi: ${error.message}` });
    });
    child.on("exit", (code, signal) => {
      if (this.agents.get(chatId) === agent) this.agents.delete(chatId);
      for (const resolve of agent.waiters.values()) resolve(null);
      emit({ type: "exit", code, signal, ...(code && { stderr: agent.stderr.trim().slice(-2000) }) });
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

  /** Sends a message: a new prompt when idle, or a steer while a run is going. */
  async prompt(chatId, message) {
    const agent = this.agents.get(chatId);
    if (!agent) throw new Error("This chat's agent isn't running.");
    const command = agent.running ? { type: "steer", message } : { type: "prompt", message };
    const response = await this.request(chatId, command);
    if (!response) throw new Error("The agent stopped.");
    if (!response.success) throw new Error(response.error || "pi didn't take the message.");
    return { disposition: response.data?.disposition ?? (agent.running ? "queued" : "started") };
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
    return this.write(chatId, value === null ? { type: "extension_ui_response", id: requestId, cancelled: true } : { type: "extension_ui_response", id: requestId, value });
  }

  /** Stops the current run; the process stays for the next message. */
  abort(chatId) {
    const agent = this.agents.get(chatId);
    if (!agent) return false;
    // Questions still open would hold the run: cancel them first.
    for (const id of [...agent.pendingUi]) this.answer(chatId, id, null);
    this.write(chatId, { type: "abort" });
    return true;
  }

  /** Ends the process: close stdin, then SIGTERM, then SIGKILL. Resolves when it has exited. */
  stop(chatId) {
    const agent = this.agents.get(chatId);
    if (!agent) return Promise.resolve();
    this.agents.delete(chatId);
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
        for (const id of agent.pendingUi) this.write(chatId, { type: "extension_ui_response", id, cancelled: true });
        this.write(chatId, { type: "abort" });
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
