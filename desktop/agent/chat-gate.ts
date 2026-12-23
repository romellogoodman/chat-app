// chat-gate: the pi extension Chat loads into every agent it runs (desktop/lib/agent.mjs).
// pi has no approvals of its own; this asks before tools that change things and keeps writes in
// the project folder.
//
// - `write` and `edit` to a path that resolves outside CHAT_GATE_ROOT (symlinks included) are
//   blocked outright. Inside, the path is rewritten to the absolute path checked here, so pi
//   writes exactly where the check looked.
// - Depending on CHAT_GATE_MODE, `write`, `edit` and `bash` ask first through ctx.ui.select, which
//   in RPC mode is an extension_ui_request on stdout that Chat shows as an approval card:
//     ask   (default) ask before every write, edit and shell command
//     edits           writes and edits inside the folder go ahead; shell commands ask
//     all             nothing asks (writes outside the folder are still blocked)
// - "Allow in this chat" holds for the rest of this process, per kind (edits / shell); the page
//   also keeps it on the chat and passes it back in CHAT_GATE_ALLOWED on the next start.
//
// - `bash` is replaced by pi's own bash tool with a spawn hook that runs each command under macOS
//   `sandbox-exec`: it reads broadly, writes only inside the folder and temp/cache folders, can't
//   read Chat's pi folder (CHAT_GATE_PRIVATE: keys), and has no network unless the file
//   CHAT_GATE_NET_FILE says "1" (the chat's "Allow network", written by the app; read per command,
//   so it takes effect on the next one). CHAT_GATE_SANDBOX=0, or no sandbox-exec, runs it plain.
//
// Approvals are a guard; the sandbox is what holds a shell command to the folder.
//
// - `ask_user` lets the model ask the person one question. It goes through ctx.ui.input, never
//   ui.select: Chat only draws an approval card for a select with TITLE_PREFIX, so nothing the
//   model writes can become one, and an answer is only ever text in this tool's result. It can't
//   allow an edit or a command, and no mode answers it.
//
// A model making the same call over and over gets a line added to the result saying so
// (nudgeRepeats). Nothing is ever blocked for it.
// Imports beyond Node's are only the ones pi maps to its own copy, so it runs from any folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";

export const OPTIONS = ["Allow once", "Allow in this chat", "Deny"] as const;
export const TITLE_PREFIX = "chat-gate:";
export const ASK_PREFIX = "chat-ask:";
export const ASK_TOOL = "ask_user";

type ToolCallEvent = { toolName: string; toolCallId: string; input: Record<string, unknown> };
type Ctx = {
  cwd?: string;
  ui: {
    select(title: string, options: string[]): Promise<string | undefined>;
    input(title: string, placeholder?: string, opts?: { signal?: AbortSignal }): Promise<string | undefined>;
  };
};
type Api = RepeatApi & {
  on(event: "tool_call", handler: (event: ToolCallEvent, ctx: Ctx) => Promise<unknown>): void;
  registerTool(tool: unknown): void;
};

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The counts of identical calls in a row at which the model is told. */
const REPEATS = [3, 5, 8];

/** JSON with every object's keys in order, so the same arguments always read the same. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v,
  );
}

/** Counts identical tool calls (same tool, same arguments) in a row. `call` returns the note for
 *  the model when the count reaches one of REPEATS; `reset` starts over, when the person speaks. */
export function repeatCounter() {
  let last = "";
  let count = 0;
  return {
    call(tool: string, args: unknown) {
      const key = canonical([tool, args]);
      count = key === last ? count + 1 : 1;
      last = key;
      if (!REPEATS.includes(count)) return undefined;
      return `[Note from Chat: you have now made this same ${tool} call ${count} times in a row. Repeating it won't give a different result. Try something else, or tell the person what is blocking you.]`;
    },
    reset() {
      last = "";
      count = 0;
    },
  };
}

type Message = { role: string; toolCallId?: string; content?: unknown };
type RepeatApi = {
  on(event: "tool_execution_start", handler: (event: { toolCallId: string; toolName: string; args: unknown }) => void): void;
  on(event: "message_start" | "message_end", handler: (event: { message: Message }) => unknown): void;
};

/** Adds the note to the result the model reads. Not on `tool_result`: pi skips that for calls that
 *  were refused or malformed, the likeliest ones to be repeated. Every call starts and ends in a
 *  result message. */
export function nudgeRepeats(pi: RepeatApi) {
  const counter = repeatCounter();
  const calls = new Map<string, { tool: string; args: unknown }>();
  pi.on("tool_execution_start", (event) => void calls.set(event.toolCallId, { tool: event.toolName, args: event.args }));
  pi.on("message_start", ({ message }) => {
    if (message.role === "user") counter.reset();
  });
  pi.on("message_end", ({ message }) => {
    const call = message.role === "toolResult" ? calls.get(message.toolCallId ?? "") : undefined;
    if (!call) return undefined;
    calls.delete(message.toolCallId!);
    const note = counter.call(call.tool, call.args);
    if (!note || !Array.isArray(message.content)) return undefined;
    return { message: { ...message, content: [...message.content, { type: "text", text: note }] } };
  });
}

/** The model's words as the card may show them: no control or direction-changing characters (they
 *  can reorder what's on screen), and no longer than a card can hold. */
function plain(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Small models send a list as a string, or one answer on its own. */
function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // one answer
  }
  return [value];
}

/** The `ask_user` tool: kept short, since every word of it costs a small model context. */
export const askTool = {
  name: ASK_TOOL,
  label: "Ask",
  description: "Ask the person one question and wait for the answer. Use only when you can't sensibly decide yourself.",
  parameters: {
    type: "object",
    properties: {
      question: { type: "string" },
      options: { type: "array", items: { type: "string" }, description: "2-4 short suggested answers" },
    },
    required: ["question"],
  },
  // Nothing else in the same turn runs while the person is being asked.
  executionMode: "sequential",
  prepareArguments(args: unknown) {
    const given = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    return { ...given, options: asList(given.options).map((o) => (typeof o === "string" ? o : JSON.stringify(o))) };
  },
  async execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: Ctx) {
    const result = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
    const question = plain(params.question, 1000);
    if (!question) throw new Error("No question given.");
    const options = [...new Set(asList(params.options).map((o) => plain(o, 200)))].filter(Boolean).slice(0, 4);
    const reply = await ctx.ui.input(ASK_PREFIX + JSON.stringify({ toolCallId, question, options }), "", { signal });
    let answer: { answer?: unknown; instead?: unknown } = {};
    try {
      answer = JSON.parse(reply ?? "{}");
    } catch {
      // not Chat's reply: no answer
    }
    if (typeof answer.answer === "string") return result(`The person answered: ${answer.answer}`);
    if (answer.instead) return result("The person didn't answer the question. They sent you a message instead; it comes next.");
    return result("The person didn't answer.");
  },
};

function realRoot() {
  const root = process.env.CHAT_GATE_ROOT || process.cwd();
  return fs.realpathSync(root);
}

/** The absolute path `p` names, with symlinks in its existing part resolved. */
function resolveReal(p: string, cwd: string) {
  let raw = p.normalize("NFC").replace(/^@/, "");
  if (raw === "~" || raw.startsWith("~/")) raw = path.join(os.homedir(), raw.slice(1));
  const abs = path.resolve(cwd, raw);
  // Walk up to the nearest part that exists, resolve it, and put the rest back on.
  let head = abs;
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(head), ...rest);
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return abs;
      rest.unshift(path.basename(head));
      head = parent;
    }
  }
}

function inside(root: string, target: string) {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** A path as an SBPL string literal. */
function sb(p: string) {
  return JSON.stringify(p);
}

function real(p: string) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** The sandbox profile for one command: writes in the folder and temp/cache folders only. */
export function sandboxProfile(root: string, { network, privateDir }: { network: boolean; privateDir?: string }) {
  const home = os.homedir();
  const writable = [
    root,
    real(os.tmpdir()),
    "/private/tmp",
    "/private/var/folders",
    path.join(home, ".npm"),
    path.join(home, ".cache"),
    path.join(home, "Library", "Caches"),
  ];
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${writable.map((d) => `(subpath ${sb(d)})`).join(" ")} (regex #"^/dev/(null|zero|tty|dtracehelper|fd/)"))`,
    ...(privateDir ? [`(deny file-read* file-write* (subpath ${sb(real(privateDir))}))`] : []),
    // No exception for DNS: lookups through mDNSResponder would be a way out too.
    ...(network ? [] : ["(deny network*)"]),
  ].join("\n");
}

function quote(s: string) {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function networkAllowed() {
  const file = process.env.CHAT_GATE_NET_FILE;
  if (!file) return false;
  try {
    return fs.readFileSync(file, "utf8").trim() === "1";
  } catch {
    return false;
  }
}

/** pi's bash, with each command run inside sandbox-exec. */
function sandboxBash(pi: Api, root: string) {
  if (process.env.CHAT_GATE_SANDBOX === "0" || process.platform !== "darwin" || !fs.existsSync(SANDBOX_EXEC)) return;
  const privateDir = process.env.CHAT_GATE_PRIVATE || undefined;
  pi.registerTool(
    createBashToolDefinition(root, {
      spawnHook: ({ command, cwd, env }) => {
        const profile = sandboxProfile(root, { network: networkAllowed(), privateDir });
        return { command: `exec ${SANDBOX_EXEC} -p ${quote(profile)} /bin/bash -c ${quote(command)}`, cwd, env };
      },
    }),
  );
}

export default function chatGate(pi: Api) {
  const root = realRoot();
  sandboxBash(pi, root);
  nudgeRepeats(pi);
  pi.registerTool(askTool);
  const mode = process.env.CHAT_GATE_MODE === "all" || process.env.CHAT_GATE_MODE === "edits" ? process.env.CHAT_GATE_MODE : "ask";
  // Kinds the person already allowed for this chat (kept on the chat by the page).
  const allowed = new Set<"edits" | "bash">(
    (process.env.CHAT_GATE_ALLOWED ?? "").split(",").filter((k): k is "edits" | "bash" => k === "edits" || k === "bash"),
  );

  pi.on("tool_call", async (event, ctx) => {
    const tool = event.toolName;
    let shown: string | undefined;
    if (tool === "write" || tool === "edit") {
      const given = event.input.path;
      if (typeof given !== "string" || !given) return { block: true, reason: "No path given." };
      const target = resolveReal(given, ctx.cwd || root);
      if (!inside(root, target)) {
        return {
          block: true,
          reason: `${given} is outside the project folder (${root}). Chat only lets the agent write inside it.`,
        };
      }
      event.input.path = target;
      shown = path.relative(root, target) || ".";
    } else if (tool !== "bash") {
      return undefined;
    }

    if (mode === "all") return undefined;
    const kind = tool === "bash" ? "bash" : "edits";
    if (mode === "edits" && kind === "edits") return undefined;
    if (allowed.has(kind)) return undefined;

    const request = {
      toolCallId: event.toolCallId,
      tool,
      ...(shown !== undefined && { path: shown }),
      ...(tool === "bash" && { command: String(event.input.command ?? "") }),
    };
    const choice = await ctx.ui.select(TITLE_PREFIX + JSON.stringify(request), [...OPTIONS]);
    if (choice === "Allow in this chat") {
      allowed.add(kind);
      return undefined;
    }
    if (choice === "Allow once") return undefined;
    return { block: true, reason: choice === "Deny" ? "The person said no to this." : "Stopped before it ran." };
  });
}
