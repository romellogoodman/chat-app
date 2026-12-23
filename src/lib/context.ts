// Fitting a project into the model's context window. Local models often have 4–32k tokens, so a
// send carries only what fits, in this order:
//   1. the project's instructions, always;
//   2. pinned files, smallest first (so one big file can't crowd out the rest), each cut at a cap;
//   3. a list of the other files by name and size, so the model can ask for one, in a small fixed
//      share of the window;
// stopping at the budget (projectRoom). Both come from the window, not from how long the
// conversation is: local servers reuse their work on a prompt only as far as it starts the same as
// the last one, so this text must not change from turn to turn. Tokens are estimated as
// characters ÷ 4 (no server reports counts before a send).
import type { Settings } from "./types";

export const DEFAULT_CONTEXT_TOKENS = 8192;
export const CONTEXT_CHOICES = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 1048576];
/** The most one file may take, in characters, before it's cut. */
const FILE_CAP_CHARS = 32_000;

export function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

// What model servers say their models' limits are, by server and model id ("*" for "the loaded
// model"). Filled each time a model list is read (listModels in src/lib/client.ts); kept in memory
// only, because a local server's answer changes when a model is loaded again with another size.
type Server = Pick<Settings, "provider" | "baseUrl">;
const reported = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
const limitKey = (s: Server, model: string) => `${s.provider}\n${s.baseUrl.trim().replace(/\/+$/, "")}\n${model || "*"}`;

/** Records the limits in a server's model list. */
export function noteModelLimits(server: Server, models: { id: string; loaded?: boolean; context?: number }[]) {
  const next = new Map<string, number>();
  for (const m of models) if (m.context) next.set(limitKey(server, m.id), m.context);
  // With no model chosen the server answers with a loaded one: the smallest limit among them is safe.
  const loaded = models.filter((m) => m.loaded && m.context).map((m) => m.context!);
  if (loaded.length) next.set(limitKey(server, ""), Math.min(...loaded));
  const prefix = limitKey(server, "").slice(0, -1);
  let changed = false;
  for (const key of [...reported.keys()])
    if (key.startsWith(prefix) && !next.has(key)) {
      reported.delete(key);
      changed = true;
    }
  for (const [key, n] of next)
    if (reported.get(key) !== n) {
      reported.set(key, n);
      changed = true;
    }
  if (!changed) return;
  version += 1;
  for (const l of listeners) l();
}

/** For useSyncExternalStore: redraw when a server reports new limits. */
export function subscribeModelLimits(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const modelLimitsVersion = () => version;

/** The limit the server reported for the current model, if it reported one. */
export function reportedContextLength(settings: Server & Pick<Settings, "model">) {
  return reported.get(limitKey(settings, settings.model));
}

/** The current model's context length: the one set in Settings (per model), else the one its
 *  server reports, else the default. */
export function contextLength(settings: Server & Pick<Settings, "model" | "contextLengths">) {
  return settings.contextLengths?.[settings.model || "*"] ?? reportedContextLength(settings) ?? DEFAULT_CONTEXT_TOKENS;
}

/** Room kept free for the reply. */
export function replyRoom(context: number) {
  return Math.min(2048, Math.floor(context / 4));
}

/** What a project may use: the window, minus the reply's room, the prompts, and a quarter kept for
 *  the conversation (the least `respond` in chat-app.tsx leaves it). */
export function projectRoom(context: number, promptTokens: number) {
  return Math.max(0, context - replyRoom(context) - Math.floor(context / 4) - promptTokens);
}

/** The most the list of file names may take: about 8% of the window (some 50 names at 8k, 200 at
 *  32k). Pinned files come first and may leave it less. */
export function listRoom(context: number) {
  return Math.floor(context * 0.08);
}

export type ContextSource = {
  /** A name, or a path relative to the project folder. */
  name: string;
  size: number;
  pinned: boolean;
  /** The file's text; null if it can't be read now. */
  load: () => Promise<string | null>;
};

export type ContextItem = {
  name: string;
  size: number;
  pinned: boolean;
  /** sent: its text went in. listed: by name only. left: not even its name fit. */
  status: "sent" | "listed" | "left";
  /** Tokens its text took (sent) or would take (estimated from its size otherwise). */
  tokens: number;
  /** A pinned file whose text couldn't be read now (moved, deleted, no longer text): left out for
   *  that reason, not for want of room. */
  unreadable?: true;
};

export type ContextPlan = {
  /** Every file, with what happened to it. */
  items: ContextItem[];
  /** The project's name and instructions. */
  instructionsTokens: number;
  /** The system text to send; "" when the project adds nothing. */
  text: string;
  files: number;
  /** Pinned files whose text went in (some may be cut). */
  sent: string[];
  /** Files whose text didn't go in (unpinned, or over budget). */
  left: string[];
  /** Files left out of the name list too, because even that didn't fit. */
  unlisted: number;
  tokens: number;
  budget: number;
};

function kb(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
}

export async function planContext({
  name,
  instructions,
  sources,
  budget,
  listBudget = Infinity,
}: {
  name: string;
  instructions: string;
  sources: ContextSource[];
  /** Tokens the project may use. */
  budget: number;
  /** Tokens the list of names may use, out of `budget`. */
  listBudget?: number;
}): Promise<ContextPlan> {
  const parts: string[] = [];
  let tokens = 0;
  const take = (text: string) => {
    parts.push(text);
    tokens += estimateTokens(text) + 1;
  };

  const head = instructions.trim() ? `Project: ${name}\n\n${instructions.trim()}` : `Project: ${name}`;
  take(head);
  const instructionsTokens = tokens;
  const sentTokens = new Map<string, number>();

  const sent: string[] = [];
  const left: string[] = [];
  const unreadable = new Set<string>();
  const pinned = sources.filter((s) => s.pinned).sort((a, b) => a.size - b.size);
  const blocks: string[] = [];
  for (const source of pinned) {
    const text = await source.load();
    if (text === null) {
      left.push(source.name);
      unreadable.add(source.name);
      continue;
    }
    const cut = text.length > FILE_CAP_CHARS;
    const body = cut ? text.slice(0, FILE_CAP_CHARS) + "\n[… truncated]" : text;
    const block = `<file name="${source.name}"${cut ? ' truncated="true"' : ""}>\n${body}\n</file>`;
    const cost = estimateTokens(block) + 1;
    if (tokens + cost > budget) {
      left.push(source.name);
      continue;
    }
    blocks.push(block);
    tokens += cost;
    sent.push(source.name);
    sentTokens.set(source.name, cost);
  }
  if (blocks.length) parts.push(`Project files:\n\n${blocks.join("\n\n")}`);

  // The rest, by name, as far as they fit: pinned ones that didn't go in first.
  // Sets, because a folder can list 2,000 files.
  const went = new Set(sent);
  const out = new Set(left);
  const rest = sources.filter((s) => !went.has(s.name)).sort((a, b) => Number(b.pinned) - Number(a.pinned));
  for (const s of rest) if (!out.has(s.name)) left.push(s.name);
  let unlisted = 0;
  const listedNames = new Set<string>();
  if (rest.length) {
    const header = "Other files in this project (not included; ask for one by name if you need it):";
    const more = (n: number) => `- … and ${n} more`;
    const lines = rest.map((s) => `- ${s.name} (${kb(s.size)})`);
    const costs = lines.map((l) => estimateTokens(l) + 1);
    const room = Math.min(listBudget, budget - tokens) - estimateTokens(`${header}\n`) - 1;
    let fit = lines.length;
    // Not all of them: keep room to say how many are missing.
    if (costs.reduce((n, c) => n + c, 0) > room) {
      let used = estimateTokens(more(lines.length)) + 1;
      for (fit = 0; fit < lines.length && used + costs[fit] <= room; fit++) used += costs[fit];
    }
    unlisted = lines.length - fit;
    for (const s of rest.slice(0, fit)) listedNames.add(s.name);
    if (fit) take([header, ...lines.slice(0, fit), ...(unlisted ? [more(unlisted)] : [])].join("\n"));
  }

  const empty = !instructions.trim() && !sources.length;
  const items: ContextItem[] = sources.map((s) => ({
    name: s.name,
    size: s.size,
    pinned: s.pinned,
    status: sentTokens.has(s.name) ? "sent" : listedNames.has(s.name) ? "listed" : "left",
    tokens: sentTokens.get(s.name) ?? Math.ceil(s.size / 4),
    ...(unreadable.has(s.name) && { unreadable: true as const }),
  }));
  return {
    items,
    instructionsTokens: empty ? 0 : instructionsTokens,
    text: empty ? "" : parts.join("\n\n"),
    files: sources.length,
    sent,
    left,
    unlisted,
    tokens: empty ? 0 : tokens,
    budget,
  };
}

/** "5.2k" */
export function shortTokens(n: number) {
  if (n >= 1024 * 1024 && n % (1024 * 1024) === 0) return `${n / (1024 * 1024)}M`;
  if (n >= 1024 && n % 1024 === 0) return `${n / 1024}k`; // context sizes: 8192 → "8k"
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
}
