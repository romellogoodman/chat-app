// Pure helpers for rendering markdown in pieces; no React here so a script can test them.

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^([-*+]|\d{1,9}[.)])(\s|$)/;

/**
 * Splits markdown into top-level blocks that parse the same apart as together, so a streaming
 * reply only re-parses its last block. Splits only at a blank line outside a code fence that is
 * followed by an unindented line, and never between items of one list. Text with reference-style
 * definitions stays whole, since a definition can be used from any block.
 */
export function splitBlocks(text: string): string[] {
  if (/^ {0,3}\[[^\]]+\]:/m.test(text)) return [text];
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  let afterBlank = false;
  let hasList = false;
  for (const line of text.split("\n")) {
    const f = FENCE.exec(line);
    if (fence) {
      current.push(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1])
        fence = null;
      continue;
    }
    if (line.trim() === "") {
      current.push(line);
      afterBlank = true;
      continue;
    }
    const isList = LIST_ITEM.test(line);
    if (afterBlank && current.length && !/^\s/.test(line) && !(isList && hasList)) {
      blocks.push(current.join("\n"));
      current = [];
      hasList = false;
    }
    afterBlank = false;
    if (f) fence = f[1];
    if (isList) hasList = true;
    current.push(line);
  }
  blocks.push(current.join("\n"));
  return blocks;
}

/**
 * Whether `block` ends inside a code fence that hasn't closed yet (a reply still writing its code).
 * Returns the line (0-based) the open fence starts on, or -1.
 */
export function openFenceLine(block: string): number {
  let fence: string | null = null;
  let start = -1;
  const lines = block.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i]);
    if (!f) continue;
    if (!fence) {
      fence = f[1];
      start = i;
    } else if (f[1][0] === fence[0] && f[1].length >= fence.length && lines[i].trim() === f[1]) {
      fence = null;
    }
  }
  return fence ? start : -1;
}

/** A fenced code block's text and where it sits in the markdown (`start`..`end` are the body's
 *  character offsets, its last newline left out). `open`: the fence hasn't closed yet. */
export type CodeFence = { lang: string; body: string; start: number; end: number; open: boolean };

/** The fenced code blocks of `text`, in order, the last one perhaps still being written. */
export function codeFences(text: string): CodeFence[] {
  const out: CodeFence[] = [];
  let fence: string | null = null;
  let lang = "";
  let start = 0;
  let at = 0;
  for (const line of text.split("\n")) {
    const f = FENCE.exec(line);
    if (!fence) {
      if (f) {
        fence = f[1];
        lang = line.slice(f[0].length).trim().split(/\s+/)[0] ?? "";
        start = at + line.length + 1;
      }
    } else if (f && f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) {
      const end = Math.max(start, at - 1);
      out.push({ lang, body: text.slice(start, end), start, end, open: false });
      fence = null;
    }
    at += line.length + 1;
  }
  if (fence && start <= text.length) out.push({ lang, body: text.slice(start), start, end: text.length, open: true });
  return out;
}

/** Blocks longer than this leave the chat for the side panel (src/components/chat/text-panel.tsx). */
export const LONG_BLOCK_LINES = 15;
