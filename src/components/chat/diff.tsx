"use client";
// A unified diff as rows: hunk headers, then each line with its line number, added lines green,
// removed lines red. Used by edit cards; the Review pane's, with comments, is review-diff.tsx.
import { diffRows } from "@/lib/diff";

export { countDiff } from "@/lib/diff";

export function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 font-mono text-xs tabular-nums">
      <span className="text-emerald-700 dark:text-emerald-400">+{added}</span>{" "}
      <span className="text-red-600 dark:text-red-400">−{removed}</span>
    </span>
  );
}

export const tone = {
  add: "bg-emerald-500/12 text-emerald-800 dark:text-emerald-300",
  del: "bg-red-500/12 text-red-700 dark:text-red-300",
  ctx: "",
};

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
                className={tone[r.kind]}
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
