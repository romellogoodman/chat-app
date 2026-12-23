"use client";
// Review an agent run's changes: a pane beside the thread with each changed file's diff between the
// run's two checkpoints (runs saved without the second: since the first), and the Undo confirmation
// that lists what goes back. Comments on the diff's lines go to the message box together.
import { useCallback, useEffect, useState } from "react";
import { ExternalLink, FileMinus, FilePlus, FileText, FolderOpen, MessageSquarePlus, Pencil, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { actions } from "@/lib/store";
import { bridgeText, withDetails } from "@/lib/messages";
import { countRows, diffRows, type Row, splitPatch, wholeLines } from "@/lib/diff";
import { getDraft, insertIntoDraft, shownDraftKey } from "@/lib/drafts";
import { clearSent, commentMessage, getComments, locate, runKey, type Sent, useComments } from "@/lib/review-comments";
import type { Message } from "@/lib/types";
import { Counts } from "./diff";
import { ReviewDiff } from "./review-diff";

// git's own words go after a plain sentence, on a "Details:" line.
const errorLine = "text-sm break-words whitespace-pre-wrap text-destructive";

const NO_ROWS: Row[] = [];

// Cards out of sight aren't laid out, so a long review doesn't slow every keystroke on the page.
const card =
  "overflow-hidden rounded-xl bg-background shadow-[0_0_0_1px_var(--raise-line)] [contain-intrinsic-size:auto_300px] [content-visibility:auto]";

function clock(t: number) {
  return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

type ChangedFile = {
  path: string;
  rows: Row[];
  added: number;
  removed: number;
  isNew: boolean;
  isDeleted: boolean;
  /** Why there are no lines, when there aren't any. */
  empty: string;
};

type Changes = { files: ChangedFile[]; truncated: boolean; missing: string[] };

function readChanges(c: { patch: string; truncated: boolean; files: { path: string }[] }): Changes {
  const files = splitPatch(c.truncated ? wholeLines(c.patch) : c.patch).map(({ path, patch }) => {
    const rows = diffRows(patch);
    const isNew = /^new file mode/m.test(patch);
    const isDeleted = /^deleted file mode/m.test(patch);
    const empty = /^Binary files /m.test(patch)
      ? "Binary file: there are no lines to show."
      : isNew || isDeleted
        ? "The file is empty."
        : "No lines changed, only the file's permissions.";
    return { path, rows, ...countRows(rows), isNew, isDeleted, empty };
  });
  const have = new Set(files.map((f) => f.path));
  return { files, truncated: c.truncated, missing: c.truncated ? c.files.map((f) => f.path).filter((p) => !have.has(p)) : [] };
}

/** The saved comments of one run, in the order their lines appear. */
function savedComments(key: string, files: ChangedFile[]) {
  const comments = getComments(key);
  const order = [...new Set([...files.map((f) => f.path), ...Object.keys(comments)])];
  return order.flatMap((path) => {
    const rows = files.find((f) => f.path === path)?.rows ?? [];
    return (comments[path] ?? [])
      .filter((c) => c.text)
      .map((c) => {
        const at = locate(rows, c.lines);
        const sent: Sent & { id: number; row: number } = {
          id: c.id,
          path,
          // Where they are now: an older run is compared with the folder, which moves on.
          lines: at ? rows.slice(at[0], at[1] + 1) : c.lines,
          fileDeleted: c.fileDeleted,
          text: c.text,
          gone: !at,
          row: at?.[0] ?? rows.length,
        };
        return sent;
      })
      .sort((a, b) => a.row - b.row);
  });
}

const plural = (n: number) => (n === 1 ? "1 comment" : `${n} comments`);

export function ReviewPane(props: {
  projectId: string;
  message: Message;
  onClose: () => void;
  onUndo: () => void;
}) {
  // A new run starts the pane afresh: no other run's diff or notes show for a moment.
  return <Review key={runKey(props.message.id, props.message.run?.checkpoint?.sha)} {...props} />;
}

function Review({
  projectId,
  message,
  onClose,
  onUndo,
}: {
  projectId: string;
  message: Message;
  onClose: () => void;
  onUndo: () => void;
}) {
  const sha = message.run?.checkpoint?.sha;
  const end = message.run?.end;
  const [changes, setChanges] = useState<Changes | null>(null);
  const [error, setError] = useState<string | null>(null);
  const files = changes?.files;
  const key = runKey(message.id, sha);
  const comments = useComments(key);
  const count = Object.values(comments).reduce((n, list) => n + list.filter((c) => c.text).length, 0);
  // Read out, and shown once the comments have gone to the message box.
  const [said, setSaid] = useState("");
  const [sent, setSent] = useState("");
  const say = useCallback((text: string) => {
    setSaid(text);
    setSent("");
  }, []);

  const addToMessage = () => {
    const draft = shownDraftKey();
    const list = savedComments(key, files ?? []);
    const text = commentMessage(list, { ended: Boolean(end), undone: message.run?.undone });
    if (draft) insertIntoDraft(draft, text);
    // Only cleared once they're really in the box.
    if (!draft || !getDraft(draft).endsWith(text)) {
      setSent("");
      return setError("Chat couldn't put your comments in the message box. They're still here. Try again.");
    }
    clearSent(key, list.map((c) => c.id));
    setError(null);
    const writing = Object.values(getComments(key)).flat().filter((c) => c.draft?.trim()).length;
    const result = `Added ${plural(list.length)} to your message. Nothing is sent until you press Send.${
      writing ? ` ${plural(writing)} you haven't saved stayed here.` : ""
    }`;
    setSaid(result);
    setSent(result);
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
      if (box) box.scrollTop = box.scrollHeight;
    });
  };
  useEffect(() => {
    if (!sha) return;
    let live = true;
    window.chatAppDesktop?.agentChanges?.(projectId, sha, end?.sha).then(
      (c) => live && setChanges(readChanges(c)),
      (e) => live && setError(withDetails("Chat couldn't load these changes.", bridgeText(e))),
    );
    return () => {
      live = false;
    };
  }, [projectId, sha, end?.sha, message.run?.undone]);

  // A file or folder that won't open (moved, deleted) says so where this pane's errors go.
  const failed = (what: string) => (e: unknown) => setError(withDetails(`Chat couldn't open ${what}. It may have been moved or deleted.`, bridgeText(e)));
  const open = (path: string) => void window.chatAppDesktop?.openProjectPath?.(projectId, path).then(() => setError(null), failed(path));
  const openFolder = () => void window.chatAppDesktop?.openProjectFolder?.(projectId).then(() => setError(null), failed("the folder"));
  return (
    <aside className="flex h-full w-[min(540px,48%)] shrink-0 flex-col bg-sidebar" aria-label="Changes">
      <div className="flex h-[52px] shrink-0 items-center gap-2 px-4">
        <span className="text-sm font-medium">Changes</span>
        {message.run?.checkpoint && (
          <span className="text-xs text-faint">
            {end ? `in the run at ${clock(message.run.checkpoint.at)}` : `since checkpoint ${clock(message.run.checkpoint.at)}`}
          </span>
        )}
        <span className="flex-1" />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close changes"
          className="flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4">
        {error && (
          <p role="alert" className={errorLine}>
            {error}
          </p>
        )}
        {message.run?.undone && (
          <p className="text-sm text-muted-foreground">These changes were undone.</p>
        )}
        {changes?.truncated && (
          <p className="text-sm text-muted-foreground">
            These changes are too big to show in full.
            {changes.missing.length > 0 && ` Open these in your editor: ${changes.missing.join(", ")}`}
          </p>
        )}
        {files?.some((f) => f.rows.length > 0) && (
          <p className="text-xs text-muted-foreground">Click a line number to comment. Drag or Shift+click for several lines.</p>
        )}
        {files?.length === 0 && (
          <p className="text-sm text-muted-foreground">{end ? "This run changed no files." : "No changes since the checkpoint."}</p>
        )}
        {files?.map((f) => (
          <div key={f.path} className={card}>
            <div className="flex items-center gap-2.5 px-3 py-2 text-sm">
              {f.isNew ? (
                <FilePlus aria-label="Added" className="size-4 shrink-0 text-faint" />
              ) : f.isDeleted ? (
                <FileMinus aria-label="Deleted" className="size-4 shrink-0 text-faint" />
              ) : (
                <Pencil className="size-4 shrink-0 text-faint" />
              )}
              <button
                type="button"
                onClick={() => open(f.path)}
                className="min-w-0 flex-1 truncate text-left font-mono text-[13px] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {f.path}
              </button>
              <Counts added={f.added} removed={f.removed} />
            </div>
            <div className="border-t border-foreground/6 py-1">
              {f.rows.length === 0 && <p className="px-3 py-1 text-xs text-muted-foreground">{f.empty}</p>}
              <ReviewDiff runKey={key} path={f.path} rows={f.rows} comments={comments[f.path]} fileDeleted={f.isDeleted} onSay={say} />
            </div>
          </div>
        ))}
        {/* Comments on files the diff no longer has. */}
        {files &&
          Object.keys(comments)
            .filter((path) => !files.some((f) => f.path === path))
            .map((path) => (
              <div key={path} className="overflow-hidden rounded-xl bg-background py-1 shadow-[0_0_0_1px_var(--raise-line)]">
                <p className="truncate px-3 py-1 font-mono text-[13px]">{path}</p>
                <ReviewDiff runKey={key} path={path} rows={NO_ROWS} comments={comments[path]} onSay={say} />
              </div>
            ))}
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
      {(count > 0 || sent) && (
        <div className="shrink-0 px-4 pt-3">
          {count > 0 ? (
            <Button size="sm" className="w-full" onClick={addToMessage} disabled={!changes && !error}>
              <MessageSquarePlus /> Add {plural(count)} to message
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">{sent}</p>
          )}
        </div>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-3">
        <Button variant="outline" size="sm" onClick={() => files?.[0] && open(files[0].path)} disabled={!files?.length}>
          <ExternalLink /> Open in editor
        </Button>
        <Button variant="outline" size="sm" onClick={openFolder}>
          <FolderOpen /> Open in Finder
        </Button>
        <span className="flex-1" />
        {sha && !message.run?.undone && (
          <Button variant="outline" size="sm" onClick={onUndo} className="text-destructive">
            <Undo2 /> Undo to checkpoint
          </Button>
        )}
      </div>
    </aside>
  );
}

/** "Undo to the checkpoint?": lists the files (a dry run) before anything is overwritten. */
export function UndoDialog({
  chatId,
  projectId,
  message,
  onOpenChange,
}: {
  chatId: string;
  projectId: string;
  message: Message | null;
  onOpenChange: (open: boolean) => void;
}) {
  const sha = message?.run?.checkpoint?.sha;
  const [plan, setPlan] = useState<{ path: string; action: "restore" | "delete" }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!sha) return;
    let live = true;
    window.chatAppDesktop?.agentUndo?.(projectId, sha, true).then(
      (r) => live && setPlan(r.files),
      (e) => live && setError(withDetails("Chat couldn't work out what Undo would change.", bridgeText(e))),
    );
    return () => {
      live = false;
    };
  }, [projectId, sha]);

  const counts = new Map(message?.run?.changes?.map((f) => [f.path, f]));
  const undo = async () => {
    if (!sha || !message) return;
    setBusy(true);
    try {
      await window.chatAppDesktop!.agentUndo!(projectId, sha, false);
      actions.updateChat(chatId, (c) => ({
        ...c,
        messages: c.messages.map((m) => (m.id === message.id ? { ...m, run: { ...m.run!, undone: true } } : m)),
      }));
      onOpenChange(false);
    } catch (e) {
      setError(withDetails("Chat couldn't undo these changes.", bridgeText(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(message)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Undo to the checkpoint?</DialogTitle>
          <DialogDescription>
            {message?.run?.checkpoint
              ? `These files go back to how they were at ${clock(message.run.checkpoint.at)}, before this run. Changes made to them since, by later runs or by you, are undone too.`
              : ""}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className={errorLine}>
            {error}
          </p>
        )}
        {plan && plan.length === 0 && <p className="text-sm text-muted-foreground">Nothing has changed since the checkpoint.</p>}
        {plan && plan.length > 0 && (
          <ul className="max-h-60 overflow-y-auto">
            {plan.map((f) => {
              const c = counts.get(f.path);
              return (
                <li key={f.path} className="flex items-center gap-2 py-1 text-sm">
                  <FileText className="size-4 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{f.path}</span>
                  {f.action === "delete" ? (
                    <span className="text-xs text-faint">deleted</span>
                  ) : (
                    c && <Counts added={c.added} removed={c.removed} />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy || !plan?.length} onClick={() => void undo()}>
            Undo changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
