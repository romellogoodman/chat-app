// Reading git's unified diffs: a file's rows with their line numbers, and a whole patch split by
// file. Pure, for the diff components and the review comments.

export type Row = {
  kind: "hunk" | "add" | "del" | "ctx";
  /** The line's number: in the old file for a removed line, in the new one otherwise. */
  n?: number;
  /** For a removed line: the number in the new file of the line that now sits where it was. */
  at?: number;
  text: string;
};

/** One file's rows from a unified diff (headers like ---/+++/diff/index are dropped). */
export function diffRows(patch: string): Row[] {
  const rows: Row[] = [];
  let oldN = 0;
  let newN = 0;
  // Headers only come before the first hunk. Inside one, "+++i" is an added "++i".
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(,0)?/.exec(line);
      // A made-up hunk (an approval's preview) has no line numbers: show none.
      oldN = m ? Number(m[1]) : NaN;
      // "+7,0" means nothing is left, after line 7: the removed lines sat before line 8.
      newN = m ? Number(m[2]) + (m[3] ? 1 : 0) : NaN;
      inHunk = true;
      rows.push({ kind: "hunk", text: line });
    } else if (line.startsWith("diff ")) {
      inHunk = false;
    } else if (!inHunk && /^(---|\+\+\+|index |new file|deleted file|similarity|rename |Binary)/.test(line)) {
      continue;
    } else if (line.startsWith("+")) {
      rows.push({ kind: "add", n: newN++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", n: oldN++, at: newN, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "ctx", n: newN++, text: line.slice(1) });
      oldN++;
    }
  }
  return rows;
}

export function countRows(rows: Row[]) {
  let added = 0;
  let removed = 0;
  for (const r of rows) {
    if (r.kind === "add") added++;
    if (r.kind === "del") removed++;
  }
  return { added, removed };
}

export const countDiff = (patch: string) => countRows(diffRows(patch));

const ESCAPES: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

/** git wraps a name holding quotes, backslashes or control characters in "…" with C escapes. */
function unquote(name: string) {
  if (!name.startsWith('"') || !name.endsWith('"')) return name;
  return name
    .slice(1, -1)
    .replace(/\\([0-7]{3}|.)/g, (_, e: string) => (e.length === 3 ? String.fromCharCode(parseInt(e, 8)) : (ESCAPES[e] ?? e)));
}

/** The file one chunk of a patch is about. */
function chunkPath(chunk: string) {
  const header = chunk.split(/^@@/m, 1)[0];
  // "+++ b/name" says it outright (a deleted file has only "--- a/name"). git ends a name that
  // has spaces with a tab.
  for (const mark of [/^\+\+\+ (.+)$/m, /^--- (.+)$/m]) {
    const name = mark.exec(header)?.[1].replace(/\t$/, "");
    if (name && name !== "/dev/null") return unquote(name).slice(2);
  }
  // Binary and empty files have neither. Without renames both halves of this line are one name.
  const both = /^diff --git (.+)$/m.exec(header)?.[1];
  if (!both) return "file";
  return unquote(both.slice((both.length + 1) / 2)).slice(2);
}

/** A whole multi-file patch split by file: [{ path, patch }]. */
export function splitPatch(patch: string) {
  const files: { path: string; patch: string }[] = [];
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    if (chunk.trim()) files.push({ path: chunkPath(chunk), patch: chunk });
  }
  return files;
}

/** A patch that was cut off at a size limit, without the half line it ends on. */
export const wholeLines = (patch: string) => patch.slice(0, patch.lastIndexOf("\n") + 1);
