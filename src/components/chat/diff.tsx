"use client";
// A unified diff as rows: hunk headers, then each line with its line number, added lines green,
// removed lines red. Used by edit cards and the Review pane.

type Row = { kind: "hunk" | "add" | "del" | "ctx"; n?: number; text: string };

/** One file's rows from a unified diff (headers like ---/+++/diff/index are dropped). */
export function diffRows(patch: string): Row[] {
  const rows: Row[] = [];
  let oldN = 0;
  let newN = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      // A made-up hunk (an approval's preview) has no line numbers: show none.
      oldN = m ? Number(m[1]) : NaN;
      newN = m ? Number(m[2]) : NaN;
      rows.push({ kind: "hunk", text: line });
    } else if (/^(---|\+\+\+|diff |index |new file|deleted file|similarity|rename |Binary)/.test(line)) {
      continue;
    } else if (line.startsWith("+")) {
      rows.push({ kind: "add", n: newN++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", n: oldN++, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "ctx", n: newN++, text: line.slice(1) });
      oldN++;
    }
  }
  return rows;
}

export function countDiff(patch: string) {
  let added = 0;
  let removed = 0;
  for (const r of diffRows(patch)) {
    if (r.kind === "add") added++;
    if (r.kind === "del") removed++;
  }
  return { added, removed };
}

/** A whole multi-file patch split by file: [{ path, patch }]. */
export function splitPatch(patch: string) {
  const files: { path: string; patch: string }[] = [];
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    if (!chunk.trim()) continue;
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk);
    files.push({ path: m ? m[2] : "file", patch: chunk });
  }
  return files;
}

export function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 font-mono text-xs tabular-nums">
      <span className="text-emerald-700 dark:text-emerald-400">+{added}</span>{" "}
      <span className="text-red-600 dark:text-red-400">−{removed}</span>
    </span>
  );
}

export function Diff({ patch, max = 400 }: { patch: string; max?: number }) {
  const rows = diffRows(patch);
  const shown = rows.slice(0, max);
  return (
    <div className="overflow-x-auto font-mono text-[12.5px] leading-[20px]">
      <table className="w-full border-collapse">
        <tbody>
          {shown.map((r, i) =>
            r.kind === "hunk" ? (
              <tr key={i}>
                <td colSpan={3} className="px-3 text-faint">
                  {r.text}
                </td>
              </tr>
            ) : (
              <tr
                key={i}
                className={
                  r.kind === "add"
                    ? "bg-emerald-500/12 text-emerald-800 dark:text-emerald-300"
                    : r.kind === "del"
                      ? "bg-red-500/12 text-red-700 dark:text-red-300"
                      : ""
                }
              >
                <td className="w-10 pr-2 pl-3 text-right align-top text-faint select-none">{Number.isNaN(r.n) ? "" : r.n}</td>
                <td className="w-4 align-top select-none">{r.kind === "add" ? "+" : r.kind === "del" ? "-" : ""}</td>
                <td className="pr-3 whitespace-pre">{r.text}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      {rows.length > max && <p className="px-3 py-1 text-faint">… {rows.length - max} more lines</p>}
    </div>
  );
}
