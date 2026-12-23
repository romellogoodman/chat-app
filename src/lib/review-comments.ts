// Comments on the lines of an agent run's diff, until they're put in the message box. Kept in
// memory only, so closing the review pane or changing chats keeps them and nothing about an
// incognito chat reaches disk.
import { useSyncExternalStore } from "react";
import type { Row } from "./diff";

export type Line = Pick<Row, "kind" | "n" | "at" | "text">;

export type Comment = {
  id: number;
  path: string;
  /** The lines as they were when picked: how they're found again, and quoted if they're gone. */
  lines: Line[];
  /** The run deleted the whole file. */
  fileDeleted?: boolean;
  /** What was saved; "" for one still being written for the first time. */
  text: string;
  /** What's in the open box; absent when the box is closed. */
  draft?: string;
};

/** One run's comments, by file. */
export type Comments = Record<string, Comment[]>;

export const runKey = (messageId: string, sha?: string) => `${messageId}:${sha ?? ""}`;

// ---- where comments sit in a diff ----

/** The rows a pick covers: between the two, without leaving the hunk the first is in. */
export function pickRange(rows: Row[], anchor: number, to: number): [number, number] {
  const step = to < anchor ? -1 : 1;
  let end = anchor;
  while (end !== to && rows[end + step] && rows[end + step].kind !== "hunk") end += step;
  return step < 0 ? [end, anchor] : [anchor, end];
}

/** Where a comment's lines are now: exactly, else the nearest rows reading the same. */
export function locate(rows: Row[], lines: Line[]): [number, number] | null {
  let best: number | null = null;
  let off = Infinity;
  for (let i = 0; i + lines.length <= rows.length; i++) {
    if (!lines.every((l, j) => rows[i + j].kind === l.kind && rows[i + j].text === l.text)) continue;
    const d = Math.abs((rows[i].n ?? 0) - (lines[0].n ?? 0));
    if (d < off) [best, off] = [i, d];
  }
  return best === null ? null : [best, best + lines.length - 1];
}

/** "line 12", "lines 10 to 14", "removed line 8": for labels and announcements. */
export function lineName(lines: Line[]) {
  const kept = lines.filter((l) => l.kind !== "del");
  const some = kept.length ? kept : lines;
  const first = some[0]?.n;
  const last = some.at(-1)?.n;
  const removed = kept.length ? "" : "removed ";
  return first === last ? `${removed}line ${first}` : `${removed}lines ${first} to ${last}`;
}

// ---- the message ----

const LINE_CHARS = 160;
const QUOTE_HEAD = 6;
const QUOTE_TAIL = 2;

function trim(text: string) {
  const line = text.replace(/\r$/, "");
  return line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…` : line;
}

function quote(lines: Line[], marked: boolean) {
  const mark = { add: "+", del: "-", ctx: " ", hunk: "" };
  let shown = lines.map((l) => (marked ? mark[l.kind] : "") + trim(l.text));
  if (shown.length > QUOTE_HEAD + QUOTE_TAIL + 1)
    shown = [...shown.slice(0, QUOTE_HEAD), `… (${shown.length - QUOTE_HEAD - QUOTE_TAIL} more lines)`, ...shown.slice(-QUOTE_TAIL)];
  const body = shown.join("\n");
  const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${body}\n${fence}`;
}

/** Where the lines are, in words a model with nothing else to go on can follow. */
function place(lines: Line[], fileDeleted?: boolean) {
  const removed = lines.filter((l) => l.kind === "del").length;
  const added = lines.filter((l) => l.kind === "add").length;
  const one = lines.length === 1;
  if (removed === lines.length) {
    const was = `${lineName(lines).replace("removed ", "")} before the run`;
    if (fileDeleted) return { where: `${was} (the whole file was deleted)`, marked: false };
    const at = lines[0].at;
    const now = at ? `, just above what is now line ${at}` : "";
    return { where: `${was} (${one ? "this line was" : "these lines were"} removed${now})`, marked: false };
  }
  if (removed)
    return { where: `${lineName(lines)} (in the quote, lines starting with - were removed and with + were added)`, marked: true };
  const what = added === lines.length ? " (added)" : added ? " (partly added)" : " (not changed)";
  return { where: `${lineName(lines)}${what}`, marked: false };
}

/** A file name on one line, whatever is in it. */
const safeName = (path: string) => (/[\x00-\x1f]/.test(path) ? JSON.stringify(path) : path);

export type Sent = { path: string; lines: Line[]; fileDeleted?: boolean; text: string; gone?: boolean };

/** All the comments as one message. `ended`: the run has a second checkpoint, so its line numbers
 *  are settled; without one they're the folder's, whenever it was looked at. */
export function commentMessage(comments: Sent[], { ended, undone }: { ended: boolean; undone?: boolean }) {
  const numbers = ended
    ? "Line numbers are the file's, as it was right after that run."
    : "Line numbers may have moved since, so go by the quoted lines.";
  const intro = [
    `${comments.length === 1 ? "A comment" : "Comments"} on the changes you made. ${numbers}`,
    ...(undone ? ["Those changes have since been undone: the files are back as they were before the run."] : []),
  ].join(" ");
  const items = comments.map((c, i) => {
    const { where, marked } = place(c.lines, c.fileDeleted);
    const gone = c.gone ? " (these lines are no longer in the diff)" : "";
    return `Comment ${i + 1}: ${safeName(c.path)}, ${where}${gone}\n${quote(c.lines, marked)}\n${c.text.trim()}`;
  });
  return [intro, ...items].join("\n\n");
}

// ---- the store ----

const NONE: Comments = {};
const runs = new Map<string, Comments>();
const listeners = new Set<() => void>();
let nextId = 1;

export const getComments = (key: string) => runs.get(key) ?? NONE;

/** Replaces one file's list; the other files keep theirs, so their diffs don't redraw. */
function setFile(key: string, path: string, list: Comment[]) {
  const next = { ...getComments(key) };
  if (list.length) next[path] = list;
  else delete next[path];
  runs.set(key, next);
  listeners.forEach((l) => l());
}

const fileList = (key: string, path: string) => getComments(key)[path] ?? [];

/** Opens a box for a new comment. Boxes opened and left empty go. */
export function startComment(key: string, path: string, lines: Line[], extra?: { fileDeleted?: boolean; draft?: string }) {
  for (const [p, list] of Object.entries(getComments(key))) {
    const kept = list.filter((c) => c.text || c.draft?.trim());
    if (kept.length !== list.length) setFile(key, p, kept);
  }
  const comment: Comment = { id: nextId++, path, lines, fileDeleted: extra?.fileDeleted, text: "", draft: extra?.draft ?? "" };
  setFile(key, path, [...fileList(key, path), comment]);
  return comment.id;
}

/** Remembers what's in an open box. Silent: typing must not redraw the diff. */
export function typeComment(key: string, path: string, id: number, draft: string) {
  const comment = fileList(key, path).find((c) => c.id === id);
  if (comment) comment.draft = draft;
}

function change(key: string, path: string, id: number, to: (c: Comment) => Comment | null) {
  setFile(
    key,
    path,
    fileList(key, path).flatMap((c) => (c.id === id ? (to(c) ?? []) : c)),
  );
}

export const editComment = (key: string, path: string, id: number) => change(key, path, id, (c) => ({ ...c, draft: c.text }));

export const moveComment = (key: string, path: string, id: number, lines: Line[]) => change(key, path, id, (c) => ({ ...c, lines }));

/** Saving an empty box removes a new comment and leaves a saved one as it was. */
export function saveComment(key: string, path: string, id: number) {
  change(key, path, id, (c) => {
    const text = c.draft?.trim() || c.text;
    return text ? { ...c, text, draft: undefined } : null;
  });
}

export function cancelComment(key: string, path: string, id: number) {
  change(key, path, id, (c) => (c.text ? { ...c, draft: undefined } : null));
}

export function removeComment(key: string, path: string, id: number) {
  change(key, path, id, () => null);
}

/** Puts back a comment that was deleted or thrown away. */
export function restoreComment(key: string, comment: Comment) {
  const list = fileList(key, comment.path).filter((c) => c.id !== comment.id);
  setFile(
    key,
    comment.path,
    [...list, comment].sort((a, b) => a.id - b.id),
  );
}

/** Takes away the saved comments once they're in the message box. A box still open stays. */
export function clearSent(key: string, ids: number[]) {
  const sent = new Set(ids);
  for (const [path, list] of Object.entries(getComments(key))) {
    const kept = list.filter((c) => !sent.has(c.id));
    if (kept.length !== list.length) setFile(key, path, kept);
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useComments(key: string) {
  return useSyncExternalStore(subscribe, () => getComments(key), () => NONE);
}
