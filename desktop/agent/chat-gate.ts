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
// Imports beyond Node's are only the ones pi maps to its own copy, so it runs from any folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";

export const OPTIONS = ["Allow once", "Allow in this chat", "Deny"] as const;
export const TITLE_PREFIX = "chat-gate:";

type ToolCallEvent = { toolName: string; toolCallId: string; input: Record<string, unknown> };
type Ctx = { cwd?: string; ui: { select(title: string, options: string[]): Promise<string | undefined> } };
type Model = { contextWindow?: number; maxTokens?: number };
type Api = {
  on(event: "tool_call", handler: (event: ToolCallEvent, ctx: Ctx) => Promise<unknown>): void;
  on(event: "before_provider_request", handler: (event: { payload: unknown }, ctx: { model?: Model }) => unknown): void;
  registerTool(tool: unknown): void;
};

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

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

/** Below this window, pi's own answer limit can come to almost nothing (see answerRoom). */
const SMALL_WINDOW = 32768;

/** pi asks for no more than the window less the prompt less 4096 tokens to spare, which on a small
 *  model is next to nothing (one token on a 4k window). Compaction already keeps the model's
 *  maxTokens free there, so ask for that. Returns the changed request, or nothing to leave it. */
export function answerRoom(payload: unknown, model?: Model) {
  if (!model?.maxTokens || !model.contextWindow || model.contextWindow >= SMALL_WINDOW) return undefined;
  const request = payload as Record<string, unknown>;
  for (const key of ["max_completion_tokens", "max_tokens"]) {
    const asked = request?.[key];
    if (typeof asked === "number" && asked < model.maxTokens) return { ...request, [key]: model.maxTokens };
  }
  return undefined;
}

export default function chatGate(pi: Api) {
  pi.on("before_provider_request", (event, ctx) => answerRoom(event.payload, ctx.model));
  const root = realRoot();
  sandboxBash(pi, root);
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
