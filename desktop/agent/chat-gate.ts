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
// This is a guard, not a sandbox: an allowed shell command can do anything the user can.
// Standalone on purpose: no imports beyond Node's, so it runs from any folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const OPTIONS = ["Allow once", "Allow in this chat", "Deny"] as const;
export const TITLE_PREFIX = "chat-gate:";

type ToolCallEvent = { toolName: string; toolCallId: string; input: Record<string, unknown> };
type Ctx = { cwd?: string; ui: { select(title: string, options: string[]): Promise<string | undefined> } };
type Api = { on(event: "tool_call", handler: (event: ToolCallEvent, ctx: Ctx) => Promise<unknown>): void };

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

export default function chatGate(pi: Api) {
  const root = realRoot();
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
