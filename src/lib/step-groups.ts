// An agent's reply folds its work: each stretch of steps between two pieces of text becomes one
// line ("Edited 2 files · read 6 files"). Worked out from `message.steps` when drawing; nothing
// new is saved.
import type { AgentStep } from "./types";

export type Tool = Extract<AgentStep, { type: "tool" }>;

/** What the reply draws, in order. Indexes are into `message.steps`, which only grows. */
export type StepBlock =
  | { kind: "text" | "step"; index: number }
  /** Work that can fold away: finished or running tools, and thinking. */
  | { kind: "work"; indexes: number[] };

/** Steps the person has to see: waiting for them, asked of them, failed, refused or cut off. */
export function staysVisible(step: AgentStep) {
  if (step.type !== "tool") return step.type === "notice";
  return (
    Boolean(step.approval) ||
    step.name === "ask_user" ||
    step.status === "error" ||
    step.status === "interrupted" ||
    Boolean(step.exitCode) ||
    step.allowed === "denied" ||
    step.allowed === "blocked" ||
    step.allowed === "cancelled"
  );
}

/** A step that stays visible ends the line before it, so everything reads in the order it
 *  happened. Empty text and thinking draw nothing and split nothing. */
export function groupSteps(steps: AgentStep[]): StepBlock[] {
  const blocks: StepBlock[] = [];
  steps.forEach((step, index) => {
    if ((step.type === "text" || step.type === "thinking") && !step.text.trim()) return;
    if (step.type === "text") return blocks.push({ kind: "text", index });
    if (staysVisible(step)) return blocks.push({ kind: "step", index });
    const last = blocks.at(-1);
    if (last?.kind === "work") last.indexes.push(index);
    else blocks.push({ kind: "work", indexes: [index] });
  });
  return blocks;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const firstLine = (s: string) => s.trim().split("\n")[0];

type Kind = "edit" | "write" | "bash" | "read" | "search" | "ls" | "other";
const kindOf = (name: string): Kind =>
  name === "grep" || name === "find" ? "search" : name === "edit" || name === "write" || name === "bash" || name === "read" || name === "ls" ? name : "other";

/** Changes first: they're what someone looks for. */
const ORDER: Kind[] = ["edit", "write", "bash", "read", "search", "ls", "other"];
const WORDS: Record<Kind, (n: number) => string> = {
  edit: (n) => `edited ${n} ${n === 1 ? "file" : "files"}`,
  write: (n) => `wrote ${n} ${n === 1 ? "file" : "files"}`,
  bash: (n) => `ran ${n} ${n === 1 ? "command" : "commands"}`,
  read: (n) => `read ${n} ${n === 1 ? "file" : "files"}`,
  search: (n) => `searched ${n === 1 ? "once" : `${n} times`}`,
  ls: (n) => `listed ${n} ${n === 1 ? "folder" : "folders"}`,
  other: (n) => `used ${n} ${n === 1 ? "tool" : "tools"}`,
};

/** One step in words: "Read store.ts", or with `now`, "Reading store.ts". */
function stepWords(step: Tool, shown: (path: string) => string, now = false) {
  const path = str(step.args?.path) && shown(str(step.args?.path));
  const say = (doing: string, did: string, what: string) => (what ? `${now ? doing : did} ${what}` : `${now ? doing : did}`);
  switch (kindOf(step.name)) {
    case "edit":
      return say("Editing", "Edited", path || "a file");
    case "write":
      return say("Writing", "Wrote", path || "a file");
    case "bash":
      return say("Running", "Ran", firstLine(str(step.args?.command)) || "a command");
    case "read":
      return say("Reading", "Read", path || "a file");
    case "search":
      return say("Searching", "Searched", str(step.args?.pattern) ? `for ${str(step.args?.pattern)}` : "");
    case "ls":
      return say("Listing", "Listed", path || "a folder");
    default:
      return say("Using", "Used", step.name);
  }
}

/** What a stretch of work did. A lone tool is named; more are counted, a file once however often
 *  it was touched. Thinking isn't named. "" when there are no tools. */
export function summarize(steps: AgentStep[], shown: (path: string) => string = (p) => p) {
  const tools = steps.filter((s): s is Tool => s.type === "tool");
  if (tools.length === 1) return stepWords(tools[0], shown);
  const counts = new Map<Kind, Set<string>>();
  for (const step of tools) {
    const kind = kindOf(step.name);
    const file = kind === "edit" || kind === "write" || kind === "read" || kind === "ls" ? str(step.args?.path) : "";
    if (!counts.has(kind)) counts.set(kind, new Set());
    counts.get(kind)!.add(file || step.id);
  }
  const words = ORDER.flatMap((kind) => (counts.has(kind) ? [WORDS[kind](counts.get(kind)!.size)] : [])).join(" · ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The line of a stretch the agent is still on: what it's doing now, then what it has done. */
export function liveWords(steps: AgentStep[], shown: (path: string) => string = (p) => p) {
  const going = steps.findLast((s): s is Tool => s.type === "tool" && (s.status === "running" || s.status === "pending"));
  const now = going ? `${stepWords(going, shown, true)}…` : steps.at(-1)?.type === "thinking" ? "Thinking…" : "Working…";
  const done = summarize(steps.filter((s) => s !== going && !(s.type === "tool" && (s.status === "running" || s.status === "pending"))), shown);
  return { now, done };
}
