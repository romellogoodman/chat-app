"use client";
// One file's diff in the Review pane, with comments on its lines: press a line number to write
// one under that line; drag, Shift+click or Shift+arrows pick a range. The table has one tab stop
// and the arrows move between lines. Rows are memoized and only the open box holds what's typed,
// so a long diff doesn't redraw as someone writes.
import { Fragment, memo, useId, useMemo, useRef, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { Row } from "@/lib/diff";
import { note } from "@/lib/notices";
import {
  cancelComment,
  type Comment,
  editComment,
  lineName,
  locate,
  moveComment,
  pickRange,
  removeComment,
  restoreComment,
  saveComment,
  startComment,
  typeComment,
} from "@/lib/review-comments";
import { cn } from "@/lib/utils";
import { tone } from "./diff";

/** Lines shown at first, and added by each "Show more". */
const PAGE = 400;
const NO_COMMENTS: Comment[] = [];

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

const Line = memo(function Line({
  row,
  index,
  id,
  selected,
  tabbable,
}: {
  row: Row;
  index: number;
  id: string;
  selected: boolean;
  tabbable: boolean;
}) {
  if (row.kind === "hunk")
    return (
      <tr data-row={index}>
        <td colSpan={3} className="px-3 text-faint">
          {row.text}
        </td>
      </tr>
    );
  return (
    <tr data-row={index} className={cn(tone[row.kind], selected && "bg-primary/15 dark:bg-primary/25")}>
      <td className="w-10 p-0 text-right align-top text-faint select-none">
        <button
          type="button"
          data-line={index}
          tabIndex={tabbable ? 0 : -1}
          aria-label={`Comment on ${row.kind === "del" ? "removed line" : "line"} ${row.n}`}
          aria-describedby={id}
          className="group/line relative block h-5 w-full min-w-10 cursor-pointer pr-2 pl-3 text-right outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {row.n}
          <MessageSquarePlus
            aria-hidden
            className="absolute top-[3px] left-0.5 size-3.5 opacity-0 group-hover/line:opacity-100 group-focus-visible/line:opacity-100"
          />
        </button>
      </td>
      <td className="w-4 align-top select-none">{row.kind === "add" ? "+" : row.kind === "del" ? "-" : ""}</td>
      <td id={id} className="pr-3 whitespace-pre">
        {row.text}
      </td>
    </tr>
  );
});

/** The box a comment is written in. It alone redraws as the person types. */
function Editor({
  comment,
  label,
  autoFocus,
  onType,
  onSave,
  onCancel,
}: {
  comment: Comment;
  label: string;
  autoFocus: boolean;
  onType: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(comment.draft ?? "");
  return (
    <div className="space-y-2">
      <Textarea
        autoFocus={autoFocus}
        aria-label={label}
        placeholder="Say what to change"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onType(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (text.trim()) onSave();
          }
        }}
        className="max-h-48 min-h-16 bg-background text-sm"
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" onClick={onSave} disabled={!text.trim()}>
          Save comment
        </Button>
      </div>
    </div>
  );
}

export const ReviewDiff = memo(function ReviewDiff({
  runKey,
  path,
  rows,
  comments = NO_COMMENTS,
  fileDeleted,
  onSay,
}: {
  runKey: string;
  path: string;
  rows: Row[];
  comments?: Comment[];
  fileDeleted?: boolean;
  /** Tells screen readers what just happened. */
  onSay: (text: string) => void;
}) {
  const id = useId();
  const table = useRef<HTMLTableElement>(null);
  const [limit, setLimit] = useState(PAGE);
  /** Lines being picked, by row. */
  const [picked, setPicked] = useState<[number, number] | null>(null);
  /** The line in the tab order. */
  const [current, setCurrent] = useState(-1);
  /** The box to put the cursor in: one just opened, not one that was there when the pane opened. */
  const [opened, setOpened] = useState<number | null>(null);
  /** Where a range starts, and the box it opened, which Shift+click stretches. */
  const anchor = useRef<number | null>(null);
  const stretching = useRef<number | null>(null);

  const places = useMemo(() => new Map(comments.map((c) => [c.id, locate(rows, c.lines)])), [rows, comments]);
  const under = new Map<number, Comment[]>();
  const gone: Comment[] = [];
  const marked = new Set<number>();
  let last = 0;
  for (const c of comments) {
    const at = places.get(c.id);
    if (!at) {
      gone.push(c);
      continue;
    }
    under.set(at[1], [...(under.get(at[1]) ?? []), c]);
    last = Math.max(last, at[1] + 1);
    if (c.draft !== undefined) for (let i = at[0]; i <= at[1]; i++) marked.add(i);
  }
  // A diff read again can leave the tab stop on nothing.
  const tabStop = rows[current] && rows[current].kind !== "hunk" ? current : rows.findIndex((r) => r.kind !== "hunk");
  // A comment past the cut still has to show.
  const shown = Math.max(limit, last);

  const button = (index: number) => table.current?.querySelector<HTMLButtonElement>(`[data-line="${index}"]`);
  const backTo = (c: Comment) => {
    const at = places.get(c.id);
    if (at) requestAnimationFrame(() => button(at[1])?.focus());
  };

  const open = (from: number, to: number, stretch = false) => {
    const lines = rows.slice(from, to + 1).map(({ kind, n, at, text }) => ({ kind, n, at, text }));
    const box = comments.find((c) => c.id === stretching.current);
    let target: number;
    if (stretch && box && !box.text) {
      target = box.id;
      moveComment(runKey, path, box.id, lines);
    } else {
      const same = comments.find((c) => c.draft !== undefined && places.get(c.id)?.join() === `${from},${to}`);
      target = same?.id ?? startComment(runKey, path, lines, { fileDeleted });
    }
    stretching.current = target;
    setOpened(target);
    setPicked(null);
    onSay(`Writing a comment on ${lineName(lines)}.`);
    // A box that only moved is already mounted, so it isn't focused by appearing.
    requestAnimationFrame(() => table.current?.querySelector<HTMLTextAreaElement>(`[data-comment="${target}"] textarea`)?.focus());
  };

  const lineAt = (target: EventTarget) => {
    const el = (target as Element).closest?.("[data-line]");
    return el ? Number(el.getAttribute("data-line")) : null;
  };

  const onClick = (e: React.MouseEvent) => {
    const i = lineAt(e.target);
    if (i === null) return;
    setCurrent(i);
    if (e.shiftKey && anchor.current !== null) return open(...pickRange(rows, anchor.current, i), true);
    if (picked && i >= picked[0] && i <= picked[1]) return open(...picked);
    anchor.current = i;
    open(i, i);
  };

  // A mouse drag down the numbers (or across the lines, once started there) picks a range. A
  // press and release on one number is left to onClick.
  const onPointerDown = (e: React.PointerEvent) => {
    const from = lineAt(e.target);
    if (from === null || e.pointerType !== "mouse" || e.button !== 0 || e.shiftKey) return;
    e.preventDefault(); // No text selection while dragging.
    let end = from;
    const over = (move: PointerEvent) => {
      const row = (move.target as Element).closest?.("tr[data-row]");
      if (!row || !table.current?.contains(row)) return;
      const range = pickRange(rows, from, Number(row.getAttribute("data-row")));
      end = range[0] === from ? range[1] : range[0];
      setPicked(end === from ? null : range);
    };
    const up = () => {
      window.removeEventListener("pointerover", over);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (end === from) return;
      anchor.current = from;
      setCurrent(end);
      open(...pickRange(rows, from, end));
    };
    window.addEventListener("pointerover", over);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = lineAt(e.target);
    if (i === null) return;
    if (e.key === "Escape" && picked) {
      e.preventDefault();
      e.stopPropagation();
      return setPicked(null);
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const step = e.key === "ArrowUp" ? -1 : 1;
    let next = i + step;
    // Picking stays in the hunk; moving steps over its header.
    if (rows[next]?.kind === "hunk") {
      if (e.shiftKey) return;
      next += step;
    }
    if (!rows[next] || next >= shown) return;
    if (e.shiftKey) {
      if (!picked) anchor.current = i;
      const range = pickRange(rows, anchor.current!, next);
      setPicked(range);
      onSay(`${capital(lineName(rows.slice(range[0], range[1] + 1)))} picked. Press Enter to comment.`);
    } else setPicked(null);
    setCurrent(next);
    button(next)?.focus();
  };

  const box = (c: Comment, missing?: boolean) => {
    const name = lineName(c.lines);
    const finish = (text: string) => {
      setOpened(null);
      onSay(text);
      backTo(c);
    };
    const save = () => {
      saveComment(runKey, path, c.id);
      finish(`Comment saved on ${name}.`);
    };
    const cancel = () => {
      // What was typed isn't lost to one stray Escape.
      const typed = c.draft?.trim() && c.draft.trim() !== c.text;
      const was = { ...c };
      cancelComment(runKey, path, c.id);
      if (typed) note("Comment discarded.", { label: "Undo", run: () => restoreComment(runKey, was) });
      finish("Comment closed.");
    };
    const remove = () => {
      removeComment(runKey, path, c.id);
      note("Comment deleted.", { label: "Undo", run: () => restoreComment(runKey, c) });
      finish(`Comment on ${name} deleted.`);
    };
    return (
      <div key={c.id} data-comment={c.id} className="rounded-lg bg-well px-3 py-2 text-sm leading-5 text-foreground">
        <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">
            {capital(name)}
            {missing && ": no longer in the diff"}
          </span>
          {c.draft === undefined && (
            <>
              <Button
                variant="ghost"
                size="xs"
                aria-label={`Edit comment on ${name}`}
                onClick={() => {
                  editComment(runKey, path, c.id);
                  setOpened(c.id);
                }}
              >
                Edit
              </Button>
              <Button variant="ghost" size="xs" aria-label={`Delete comment on ${name}`} onClick={remove}>
                Delete
              </Button>
            </>
          )}
        </div>
        {missing && (
          <pre className="mb-2 overflow-x-auto font-mono text-[12.5px] text-muted-foreground">
            {c.lines.map((l) => l.text).join("\n")}
          </pre>
        )}
        {c.draft === undefined ? (
          <p className="break-words whitespace-pre-wrap">{c.text}</p>
        ) : (
          <Editor
            comment={c}
            label={`Comment on ${path}, ${name}`}
            autoFocus={opened === c.id}
            onType={(text) => typeComment(runKey, path, c.id, text)}
            onSave={save}
            onCancel={cancel}
          />
        )}
      </div>
    );
  };

  return (
    // A size container, so comments stay as wide as the card while long lines scroll sideways.
    <div className="@container overflow-x-auto font-mono text-[12.5px] leading-[20px]">
      {/* Without rows there are only comments whose lines are gone. */}
      <table
        ref={table}
        hidden={!rows.length}
        aria-label={`Changes in ${path}`}
        aria-describedby={`${id}-keys`}
        className="w-full border-collapse"
        onClick={onClick}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      >
        <tbody>
          {rows.slice(0, shown).map((r, i) => (
            <Fragment key={i}>
              <Line
                row={r}
                index={i}
                id={`${id}-${i}`}
                selected={marked.has(i) || Boolean(picked && i >= picked[0] && i <= picked[1])}
                tabbable={i === tabStop}
              />
              {under.has(i) && (
                <tr>
                  <td colSpan={3} className="p-0">
                    <div className="sticky left-0 w-[100cqw] space-y-2 px-3 py-2 font-sans whitespace-normal">
                      {under.get(i)!.map((c) => box(c))}
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p id={`${id}-keys`} hidden>
        Arrow keys move between lines. Shift with arrow keys picks several. Enter writes a comment.
      </p>
      {rows.length > shown && (
        <div className="px-3 py-1 font-sans">
          <Button variant="ghost" size="xs" onClick={() => setLimit(shown + PAGE)}>
            Show more lines ({rows.length - shown} left)
          </Button>
        </div>
      )}
      {gone.length > 0 && <div className="space-y-2 px-3 py-2 font-sans">{gone.map((c) => box(c, true))}</div>}
    </div>
  );
});
