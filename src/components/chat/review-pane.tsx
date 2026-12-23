"use client";
// Review an agent run's changes: a pane beside the thread with each changed file's diff between the
// run's two checkpoints (runs saved without the second: since the first), and the Undo confirmation
// that lists what goes back.
import { useEffect, useState } from "react";
import { ExternalLink, FileMinus, FilePlus, FileText, FolderOpen, Pencil, Undo2, X } from "lucide-react";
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
import type { Message } from "@/lib/types";
import { Counts, countDiff, Diff, splitPatch } from "./diff";

// git's own words go after a plain sentence, on a "Details:" line.
const errorLine = "text-sm break-words whitespace-pre-wrap text-destructive";

function clock(t: number) {
  return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function ReviewPane({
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
  const [files, setFiles] = useState<{ path: string; patch: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!sha) return;
    let live = true;
    window.chatAppDesktop?.agentChanges?.(projectId, sha, end?.sha).then(
      (c) => live && setFiles(splitPatch(c.patch)),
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
        {files?.length === 0 && (
          <p className="text-sm text-muted-foreground">{end ? "This run changed no files." : "No changes since the checkpoint."}</p>
        )}
        {files?.map((f) => (
          <div key={f.path} className="overflow-hidden rounded-xl bg-background shadow-[0_0_0_1px_var(--raise-line)]">
            <div className="flex items-center gap-2.5 px-3 py-2 text-sm">
              {/^new file mode/m.test(f.patch) ? (
                <FilePlus aria-label="Added" className="size-4 shrink-0 text-faint" />
              ) : /^deleted file mode/m.test(f.patch) ? (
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
              <Counts {...countDiff(f.patch)} />
            </div>
            <div className="border-t border-foreground/6 py-1">
              <Diff patch={f.patch} />
            </div>
          </div>
        ))}
      </div>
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
