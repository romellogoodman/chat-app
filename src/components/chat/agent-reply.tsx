"use client";
// An agent's reply: its steps in order, the work between two texts folded into one line, an approval
// card on the step waiting for one, and after the run a card with what changed in the folder.
import { createContext, memo, use, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Check,
  ChevronRight,
  Clock,
  CircleSlash,
  Eye,
  FileText,
  FolderOpen,
  Globe,
  Hand,
  LoaderCircle,
  MessageCircleQuestion,
  Pencil,
  ShieldAlert,
  SquareTerminal,
  Undo2,
  X,
} from "lucide-react";
import type { AgentAnswer } from "../../../desktop/bridge";
import { answerApproval, answerQuestion, setAgentNetwork, subscribeRuns, unreadSteers, workingReplyId } from "@/lib/agent";
import { CANT_OPEN_FOLDER, cantOpenFile } from "@/lib/messages";
import { groupSteps, liveWords, summarize, type Tool } from "@/lib/step-groups";
import type { AgentStep, ApprovalMode, Message } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Counts, countDiff, Diff } from "./diff";
import { Reasoning } from "./reasoning";

/** What agent cards need from the screen around them. */
export type AgentUI = {
  chatId: string;
  projectId?: string;
  /** The folder's path, for "in ~/code/…". */
  folder?: string;
  mode: ApprovalMode;
  allowed: ("edits" | "bash")[];
  /** Shell commands may reach the network. */
  network: boolean;
  onReview: (messageId: string) => void;
  onUndo: (messageId: string) => void;
  /** Says why something here couldn't be done, on the line under the message box. */
  onNotice: (message: string) => void;
};
export const AgentUIContext = createContext<AgentUI | null>(null);

const card = "rounded-xl bg-well text-sm shadow-[0_0_0_1px_var(--raise-line)]";

export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** /private/tmp → /tmp, macOS's per-user temp folder → $TMPDIR, the home folder → ~. */
function tidy(p: string) {
  return p
    .replace(/^\/private\/(tmp|var|etc)(?=\/|$)/, "/$1")
    .replace(/^\/var\/folders\/[^/]+\/[^/]+\/T(?=\/|$)/, "$TMPDIR")
    .replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
}

/** Keeps the start and the last two parts of a long path. */
function clipPath(p: string, max = 56) {
  if (p.length <= max) return p;
  const parts = p.split("/");
  const tail = parts.slice(-2).join("/");
  return tail.length + 4 >= max ? `…/${parts.at(-1)}` : `${parts[0] || "/"}${parts[0] ? "/" : ""}…/${tail}`;
}

/** Text (an error, say) with the project folder's absolute path taken out of the paths in it. */
function inFolder(text: string, folder?: string) {
  if (!folder) return text;
  const root = folder.replace(/\/+$/, "");
  const forms = [...new Set([root, root.replace(/^\/private(?=\/(tmp|var)\/)/, ""), root.startsWith("/tmp/") || root.startsWith("/var/") ? "/private" + root : root])];
  return forms.reduce((t, f) => t.split(f + "/").join(""), text);
}

/** A path as people want to read it: relative inside the project's folder, else shortened. */
export function shortPath(p?: string, folder?: string) {
  if (!p) return "";
  const path = tidy(p);
  if (folder) {
    const root = tidy(folder).replace(/\/+$/, "");
    if (path === root) return ".";
    if (path.startsWith(root + "/")) return path.slice(root.length + 1);
  }
  return clipPath(path);
}

function str(v: unknown) {
  return typeof v === "string" ? v : "";
}

function AllowedTag({ step }: { step: Tool }) {
  const ui = use(AgentUIContext);
  const kind = step.name === "bash" ? "bash" : "edits";
  const label =
    step.allowed === "once"
      ? "Allowed once"
      : step.allowed === "chat"
        ? "Allowed in this chat"
        : step.allowed === "auto"
          ? ui?.allowed.includes(kind)
            ? "Allowed in this chat"
            : ui?.mode === "all" || (ui?.mode === "edits" && kind === "edits")
              ? "Allowed by mode"
              : "Allowed"
          : step.allowed === "denied"
            ? "Denied"
            : step.allowed === "cancelled"
              ? "Stopped"
              : step.allowed === "blocked"
                ? "Blocked: outside the folder"
                : null;
  if (!label) return null;
  const bad = step.allowed === "denied" || step.allowed === "blocked" || step.allowed === "cancelled";
  return (
    <span className={cn("flex shrink-0 items-center gap-1 text-xs", bad ? "text-destructive" : "text-faint")}>
      {bad ? <X className="size-3" /> : <Check className="size-3" />}
      {label}
    </span>
  );
}

function ToolLine({ step }: { step: Tool }) {
  // read, ls, grep, find…: one quiet line.
  const ui = use(AgentUIContext);
  const path = str(step.args?.path) ? shortPath(str(step.args?.path), ui?.folder) : str(step.args?.pattern) || str(step.args?.command);
  const lines = step.status === "done" && step.name === "read" ? (step.output?.split("\n").length ?? 0) : 0;
  const [open, setOpen] = useState(false);
  return (
    <div className="text-sm">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex max-w-full items-center gap-2 rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Eye className="size-4 shrink-0 text-faint" />
        <span className="shrink-0 capitalize">{step.name}</span>
        {path && <span className="truncate font-mono text-[13px] text-foreground">{path}</span>}
        {lines > 0 && <span className="shrink-0 text-faint">· {lines} lines</span>}
        {step.status === "error" && <span className="shrink-0 text-destructive">· failed</span>}
        {step.status === "interrupted" && <span className="shrink-0 text-faint">· interrupted</span>}
        {(step.status === "running" || step.status === "pending") && <span className="shrink-0 text-faint">…</span>}
      </button>
      {open && step.output && (
        <pre className={cn(card, "mt-1.5 max-h-64 overflow-auto px-3 py-2 font-mono text-[12.5px] whitespace-pre-wrap text-muted-foreground")}>
          {step.output}
        </pre>
      )}
    </div>
  );
}

function BashCard({ step }: { step: Tool }) {
  const running = step.status === "running";
  const [open, setOpen] = useState(false);
  const output = step.output?.trimEnd() ?? "";
  const showOutput = running || open || step.status === "error";
  return (
    <div className={card}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <SquareTerminal className="size-4 shrink-0 text-faint" />
        <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{str(step.args?.command)}</span>
        <AllowedTag step={step} />
        <span className="shrink-0 text-xs text-faint">
          {running
            ? "running…"
            : step.status === "interrupted"
              ? "interrupted"
              : step.exitCode !== undefined || step.status !== "error"
              ? `exit ${step.exitCode ?? 0}${step.ms ? ` · ${duration(step.ms)}` : ""}`
              : ""}
        </span>
      </button>
      {showOutput && output && (
        <pre className="max-h-64 overflow-auto border-t border-foreground/6 px-3 py-2 font-mono text-[12.5px] whitespace-pre-wrap text-muted-foreground">
          {output}
        </pre>
      )}
    </div>
  );
}

function EditCard({ step }: { step: Tool }) {
  const ui = use(AgentUIContext);
  const path = shortPath(str(step.args?.path), ui?.folder);
  // A write has no patch: show the file's new text as added lines.
  const patch =
    step.patch ??
    (step.name === "write" && typeof step.args?.content === "string"
      ? "@@ -0,0 +1 @@\n" + (step.args.content as string).split("\n").map((l) => "+" + l).join("\n")
      : "");
  const counts = countDiff(patch);
  const failed = step.status === "error";
  return (
    <div className={cn(card, "overflow-hidden")}>
      <div className="flex items-center gap-2.5 px-3 py-2">
        <Pencil className="size-4 shrink-0 text-faint" />
        <span className="shrink-0 text-muted-foreground">
          {step.status === "running" || step.status === "pending"
            ? step.name === "write"
              ? "Writing"
              : "Editing"
            : step.status === "interrupted"
              ? step.name === "write"
                ? "Didn't finish writing"
                : "Didn't finish editing"
              : failed
                ? step.name === "write"
                  ? "Couldn't write"
                  : "Couldn't edit"
                : step.name === "write"
                  ? "Wrote"
                  : "Edited"}
        </span>
        <span title={str(step.args?.path)} className="min-w-0 flex-1 truncate font-mono text-[13px]">
          {path}
        </span>
        <AllowedTag step={step} />
        {patch && !failed && <Counts {...counts} />}
      </div>
      {failed && step.output ? (
        <p className="border-t border-foreground/6 px-3 py-2 text-[13px] text-destructive">
          {inFolder(step.output, ui?.folder)}
        </p>
      ) : (
        patch && (
          <div className="border-t border-foreground/6 py-1">
            <Diff patch={patch} max={60} />
          </div>
        )
      )}
    </div>
  );
}

/** How long an approval card is up before Enter can allow it. */
const ALLOW_AFTER_MS = 600;

/** "Run a shell command?" / "Edit store.ts?" with Allow once, Allow in this chat, Deny. */
function ApprovalCard({ step, messageId }: { step: Tool; messageId: string }) {
  const ui = use(AgentUIContext);
  const ref = useRef<HTMLDivElement>(null);
  const [sent, setSent] = useState(false);
  const shownAt = useRef(Infinity);
  useEffect(() => {
    shownAt.current = performance.now();
    ref.current?.focus({ preventScroll: true });
  }, []);
  if (!ui || !step.approval) return null;
  const answer = (value: AgentAnswer) => {
    if (sent) return;
    setSent(true);
    void answerApproval(ui.chatId, messageId, step.id, step.approval!.requestId, value);
  };
  const bash = step.name === "bash";
  const path = shortPath(str(step.args?.path), ui.folder);
  const edits = Array.isArray(step.args?.edits) ? (step.args.edits as { oldText?: string; newText?: string }[]) : [];
  const preview =
    step.name === "edit"
      ? edits
          .map((e) =>
            [
              "@@ edit @@",
              ...str(e.oldText).split("\n").map((l) => "-" + l),
              ...str(e.newText).split("\n").map((l) => "+" + l),
            ].join("\n"),
          )
          .join("\n")
      : step.name === "write"
        ? "@@ new text @@\n" + str(step.args?.content).split("\n").map((l) => "+" + l).join("\n")
        : "";
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="group"
      aria-label="Waiting for you"
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          // The card takes the focus as it appears: an Enter meant for something else (the answer
          // to a question just before, say) must not allow anything.
          if (e.repeat || performance.now() - shownAt.current < ALLOW_AFTER_MS) return;
          answer("Allow once");
        }
        if (e.key === "Escape") {
          e.preventDefault();
          answer("Deny");
        }
      }}
      className="rounded-2xl bg-card p-4 shadow-[0_0_0_1px_var(--raise-line),0_4px_20px_var(--lift)] outline-none"
    >
      <div className="flex items-center gap-2.5">
        <Hand className="size-[18px] shrink-0 text-amber-600 dark:text-amber-400" />
        <span title={bash ? undefined : str(step.args?.path)} className="min-w-0 flex-1 truncate text-[15px] font-medium">
          {bash ? "Run a shell command?" : step.name === "write" ? `Write ${path}?` : `Edit ${path}?`}
        </span>
        {ui.folder && (
          <span title={ui.folder} className="max-w-[40%] shrink-0 truncate text-xs text-faint">
            in {clipPath(tidy(ui.folder), 32)}
          </span>
        )}
      </div>
      {bash ? (
        <pre className="mt-3 overflow-x-auto rounded-lg bg-well px-3 py-2 font-mono text-[13px] whitespace-pre-wrap">
          {str(step.args?.command)}
        </pre>
      ) : (
        preview && (
          <div className="mt-3 max-h-56 overflow-auto rounded-lg bg-well py-1">
            <Diff patch={preview} max={80} />
          </div>
        )
      )}
      {bash && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <p className="flex-1 text-xs text-muted-foreground">
            Runs sandboxed: it can read your files but write only in this folder and temp folders
            {ui.network ? "." : ", with no network."}
          </p>
          <label className="flex cursor-default items-center gap-1.5 text-xs text-muted-foreground has-checked:text-foreground">
            <input
              type="checkbox"
              checked={ui.network}
              onChange={(e) => setAgentNetwork(ui.chatId, e.target.checked)}
              className="size-3.5 accent-primary dark:scheme-dark"
            />
            <Globe className="size-3.5" /> Allow network
          </label>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={sent}
          // Not the second click of a double click that began on whatever was here before.
          onClick={(e) => e.detail < 2 && answer("Allow once")}
          className="h-9 rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
        >
          Allow once
        </button>
        <button
          type="button"
          disabled={sent}
          onClick={(e) => e.detail < 2 && answer("Allow in this chat")}
          className="h-9 rounded-full px-3.5 text-sm shadow-[0_0_0_1px_var(--raise-line)] outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
        >
          Allow in this chat
        </button>
        <button
          type="button"
          disabled={sent}
          onClick={() => answer("Deny")}
          className="h-9 rounded-full px-3.5 text-sm text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
        >
          Deny
        </button>
        <span className="flex-1" />
        <span className="text-xs text-faint">↵ allow once · esc deny</span>
      </div>
    </div>
  );
}

/** The agent's question, with its suggested answers and a box for the person's own. Everything the
 *  model wrote is plain text under a heading of ours, and nothing here looks like, or is, an
 *  approval. */
function QuestionCard({ step, messageId }: { step: Tool; messageId: string }) {
  const ui = use(AgentUIContext);
  const [own, setOwn] = useState("");
  const [sent, setSent] = useState(false);
  const asked = step.question!;
  if (!ui) return null;
  const send = (text: string) => {
    if (sent || !text.trim()) return;
    setSent(true);
    void answerQuestion(ui.chatId, messageId, step.id, asked.requestId!, text.trim());
  };
  return (
    <div
      role="group"
      aria-label="Question from the agent"
      className="rounded-2xl bg-card p-4 shadow-[0_0_0_1px_var(--raise-line),0_4px_20px_var(--lift)]"
    >
      <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
        <MessageCircleQuestion className="size-[18px] shrink-0 text-faint" />
        Question from the agent
      </div>
      <p className="mt-2 max-h-56 overflow-y-auto text-[15px] break-words whitespace-pre-wrap">{asked.question}</p>
      {asked.options.length > 0 && (
        <div className="mt-3 flex flex-col items-start gap-1.5">
          {asked.options.map((option) => (
            <button
              key={option}
              type="button"
              disabled={sent}
              onClick={(e) => e.detail < 2 && send(option)}
              className="max-w-full rounded-2xl px-3.5 py-1.5 text-left text-sm break-words shadow-[0_0_0_1px_var(--raise-line)] outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
            >
              {option}
            </button>
          ))}
        </div>
      )}
      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(own);
        }}
      >
        <textarea
          rows={1}
          value={own}
          maxLength={20_000}
          aria-label="Your answer"
          placeholder={asked.options.length ? "Or answer in your own words" : "Your answer"}
          onChange={(e) => setOwn(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!e.repeat) send(own);
          }}
          className="field-sizing-content max-h-40 min-h-9 min-w-0 flex-1 resize-none rounded-lg bg-well px-3 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        />
        <button
          type="submit"
          disabled={sent || !own.trim()}
          className="h-9 rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
        >
          Send
        </button>
      </form>
    </div>
  );
}

/** What was asked and what came back. */
function AskedCard({ step }: { step: Tool }) {
  const question = step.question?.question ?? str(step.args?.question);
  const output = step.output ?? "";
  const answered = output.startsWith(ANSWERED) ? output.slice(ANSWERED.length) : null;
  const outcome =
    answered !== null
      ? null
      : step.status === "running" || step.status === "pending"
        ? step.question
          ? "Sending your answer…"
          : "Writing a question…"
        : step.status === "interrupted"
          ? "Not answered: the run was interrupted."
          : output.includes("sent you a message")
            ? "You sent a message instead."
            : "Not answered.";
  return (
    <div className={cn(card, "px-3 py-2")}>
      <div className="flex items-start gap-2.5">
        <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-faint" />
        <div className="min-w-0 flex-1">
          {question && <p className="max-h-40 overflow-y-auto break-words whitespace-pre-wrap text-muted-foreground">{question}</p>}
          <p className={cn("mt-1 break-words whitespace-pre-wrap", outcome !== null && "text-faint")}>
            {outcome ?? (
              <>
                <span className="text-faint">You answered: </span>
                {answered}
              </>
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
/** How the tool words an answer (desktop/agent/chat-gate.ts). */
const ANSWERED = "The person answered: ";

// Memoized: a run's events replace only the step they're about.
const ToolStep = memo(function ToolStep({ step, messageId }: { step: Tool; messageId: string }) {
  if (step.name === "ask_user") {
    const open = step.question?.requestId && step.status === "running";
    return open ? <QuestionCard step={step} messageId={messageId} /> : <AskedCard step={step} />;
  }
  if (step.approval) return <ApprovalCard step={step} messageId={messageId} />;
  if (step.name === "bash") return <BashCard step={step} />;
  if (step.name === "edit" || step.name === "write") return <EditCard step={step} />;
  return <ToolLine step={step} />;
});

function Thought({ text, thinking }: { text: string; thinking: boolean }) {
  return <Reasoning text={text} thinking={thinking} />;
}

/** Opening a fold at the end of a thread must not scroll its line away (the thread follows what
 *  grows). This observer is newer than the thread's, so it runs after it, before the paint. */
function holdInPlace(line: HTMLElement) {
  const message = line.closest("[data-message]");
  let scroller = line.parentElement;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  if (!message || !scroller) return;
  const top = line.getBoundingClientRect().top;
  const observer = new ResizeObserver(() => {
    observer.disconnect();
    scroller.scrollTop += line.getBoundingClientRect().top - top;
  });
  observer.observe(message);
}

type WorkProps = {
  /** A stretch of steps between two texts, none of which needs the person. */
  steps: AgentStep[];
  /** The index of the first, in the message. */
  first: number;
  messageId: string;
  /** The agent is on this stretch. */
  live: boolean;
  /** Its last step is thinking that is still arriving. */
  thinking: boolean;
  open: boolean;
  onOpen: (first: number, open: boolean) => void;
};

/** The one line a stretch of work folds into. Closed, its steps aren't mounted. Thinking alone
 *  draws as it always has: it is one line already. */
const Work = memo(
  function Work({ steps, first, messageId, live, thinking, open, onOpen }: WorkProps) {
    const folder = use(AgentUIContext)?.folder;
    const tools = steps.some((s) => s.type === "tool");
    const shown = (path: string) => shortPath(path, folder);
    const words = !tools ? null : live ? liveWords(steps, shown) : { now: "", done: summarize(steps, shown) };
    return (
      <div
        className="flex flex-col gap-3"
        // Thinking opened while it was alone stays open once tools join it.
        onClickCapture={(e) => {
          const trigger = !tools && (e.target as Element).closest("button[aria-expanded]");
          if (trigger) onOpen(first, trigger.getAttribute("aria-expanded") !== "true");
        }}
      >
        {words && (
          <button
            type="button"
            aria-expanded={open}
            onClick={(e) => {
              holdInPlace(e.currentTarget);
              onOpen(first, !open);
            }}
            className="flex max-w-full items-center gap-2 self-start rounded-md text-left text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <ChevronRight className={cn("size-4 shrink-0 text-faint transition-transform motion-reduce:transition-none", open && "rotate-90")} />
            {live ? (
              <>
                <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin text-faint motion-reduce:animate-none" />
                <span className="min-w-0 truncate text-foreground">{words.now}</span>
                {/* A long command gives way before the counts do. */}
                {words.done && <span className="max-w-[45%] shrink-0 truncate text-faint">{words.done}</span>}
              </>
            ) : (
              <span className="min-w-0 truncate">{words.done}</span>
            )}
          </button>
        )}
        {(!tools || open) && (
          <div className={cn("flex flex-col gap-3", tools && "border-l-2 border-foreground/10 pl-3.5")}>
            {steps.map((s, i) =>
              s.type === "thinking" ? (
                <Thought key={i} text={s.text} thinking={thinking && i === steps.length - 1} />
              ) : s.type === "tool" ? (
                <ToolStep key={s.id} step={s} messageId={messageId} />
              ) : null,
            )}
          </div>
        )}
      </div>
    );
  },
  // The list is made afresh on every event; only a changed step is a reason to redraw.
  (a, b) =>
    a.live === b.live &&
    a.thinking === b.thinking &&
    a.open === b.open &&
    a.first === b.first &&
    a.messageId === b.messageId &&
    a.onOpen === b.onOpen &&
    a.steps.length === b.steps.length &&
    a.steps.every((s, i) => s === b.steps[i]),
);

function clock(t: number) {
  return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** After a run: the files it changed, Review / Open in Finder / Undo. */
function ChangesCard({ message }: { message: Message }) {
  const ui = use(AgentUIContext);
  const run = message.run!;
  const files = run.changes ?? [];
  const edited = message.steps?.some((s) => s.type === "tool" && (s.name === "edit" || s.name === "write") && s.status === "done");
  if (run.checkpoint === null && edited) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <ShieldAlert className="size-4 shrink-0 text-faint" />{" "}
        {run.checkpointFailed
          ? "Chat couldn't save a checkpoint, so these changes can't be undone from Chat."
          : "This folder isn't a git repository, so these changes can't be undone from Chat."}
      </p>
    );
  }
  if (!files.length) return null;
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="rounded-2xl bg-card p-4 shadow-[0_0_0_1px_var(--raise-line),0_4px_20px_var(--lift)]">
      <div className="flex items-center gap-2 text-sm">
        <span className="font-medium">
          {files.length} {files.length === 1 ? "file" : "files"} changed
        </span>
        <Counts added={added} removed={removed} />
        <span className="flex-1" />
        {run.undone ? (
          <span className="text-xs text-faint">Undone</span>
        ) : (
          run.checkpoint && (
            <span className="flex items-center gap-1 text-xs text-faint">
              <Clock className="size-3.5" /> checkpoint {clock(run.checkpoint.at)}
            </span>
          )
        )}
      </div>
      <ul className="mt-2">
        {files.map((f) => (
          <li key={f.path} className="flex items-center gap-2 py-1 text-sm">
            <FileText className="size-4 shrink-0 text-faint" />
            <button
              type="button"
              onClick={() =>
                ui?.projectId &&
                void window.chatAppDesktop?.openProjectPath?.(ui.projectId, f.path).catch(() => ui.onNotice(cantOpenFile(f.path)))
              }
              className="min-w-0 flex-1 truncate text-left font-mono text-[13px] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {f.path}
            </button>
            {f.status !== "modified" && <span className="text-xs text-faint">{f.status}</span>}
            <Counts added={f.added} removed={f.removed} />
          </li>
        ))}
      </ul>
      {/* Review stays after an undo: comments not sent yet are in there. */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => ui?.onReview(message.id)}
          className="flex h-9 items-center gap-1.5 rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Eye className="size-4" /> Review changes
        </button>
        <button
          type="button"
          onClick={() =>
            ui?.projectId && void window.chatAppDesktop?.openProjectFolder?.(ui.projectId).catch(() => ui.onNotice(CANT_OPEN_FOLDER))
          }
          className="flex h-9 items-center gap-1.5 rounded-full px-3.5 text-sm shadow-[0_0_0_1px_var(--raise-line)] outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <FolderOpen className="size-4" /> Open in Finder
        </button>
        {run.checkpoint && !run.undone && (
          <button
            type="button"
            onClick={() => ui?.onUndo(message.id)}
            className="flex h-9 items-center gap-1.5 rounded-full px-3 text-sm text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Undo2 className="size-4" /> Undo to checkpoint
          </button>
        )}
      </div>
    </div>
  );
}

/** Where a reply stands in a run that's going: "writing" (its events still arrive, even with a
 *  steer below it), "queued" (answering a message the agent hasn't read yet), or neither. */
function useRunPlace(messageId: string) {
  const chatId = use(AgentUIContext)?.chatId ?? "";
  return useSyncExternalStore(
    subscribeRuns,
    () => (workingReplyId(chatId) === messageId ? "writing" : unreadSteers(chatId).some((s) => s.replyId === messageId) ? "queued" : null),
    () => null,
  );
}

export function AgentSteps({
  message,
  streaming,
  renderText,
}: {
  message: Message;
  streaming: boolean;
  renderText: (text: string, last: boolean, key: number) => React.ReactNode;
}) {
  const steps = message.steps ?? [];
  const lastText = steps.findLastIndex((s) => s.type === "text");
  const place = useRunPlace(message.id);
  const running = place === "writing" || (streaming && place !== "queued");
  const blocks = groupSteps(steps);
  // Nothing on screen says the agent is busy: no steps yet, or the last one is a failed one.
  const last = steps.at(-1);
  const waiting = running && (!last || (last.type === "tool" && blocks.at(-1)?.kind === "step" && (last.status === "error" || last.status === "done")));
  // Steps whose line the person opened. By step, so a line stays open as more join it, and both
  // halves stay open if one of them fails and splits it.
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  const stepsNow = useRef(steps);
  useEffect(() => {
    stepsNow.current = steps;
  });
  const onOpen = useCallback((first: number, open: boolean) => {
    const block = groupSteps(stepsNow.current).find((b) => b.kind === "work" && b.indexes[0] === first);
    if (block?.kind !== "work") return;
    setOpened((was) => {
      const next = new Set(was);
      for (const i of block.indexes) if (open) next.add(i);
      else next.delete(i);
      return next;
    });
  }, []);
  return (
    <div className="flex flex-col gap-3">
      {waiting && (
        <p role="status" className="text-sm text-faint">
          {message.run?.checkpoint === undefined ? "Starting the agent…" : "Working…"}
        </p>
      )}
      {place === "queued" && (
        <p role="status" className="flex items-center gap-1.5 text-sm text-faint">
          <Clock className="size-3.5" /> Waiting: the agent reads this after its current step.
        </p>
      )}
      {blocks.map((block) => {
        if (block.kind === "work") {
          const first = block.indexes[0];
          const work = block.indexes.map((i) => steps[i]);
          const atEnd = block.indexes.at(-1) === steps.length - 1;
          return (
            <Work
              key={first}
              steps={work}
              first={first}
              messageId={message.id}
              live={running && (block === blocks.at(-1) || work.some((s) => s.type === "tool" && (s.status === "running" || s.status === "pending")))}
              thinking={running && atEnd}
              open={block.indexes.some((i) => opened.has(i))}
              onOpen={onOpen}
            />
          );
        }
        const s = steps[block.index];
        return s.type === "text" ? (
          renderText(s.text, running && block.index === lastText, block.index)
        ) : s.type === "notice" ? (
          <p key={block.index} className="flex items-center gap-1.5 text-sm text-faint">
            <ChevronRight className="size-3.5" /> {s.text}
          </p>
        ) : s.type === "tool" ? (
          <ToolStep key={s.id} step={s} messageId={message.id} />
        ) : null;
      })}
      {!running && message.run?.interrupted && (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <CircleSlash className="size-3.5 text-faint" /> Interrupted: Chat or its agent stopped before this run finished.
        </p>
      )}
      {!running && !place && message.run && <ChangesCard message={message} />}
    </div>
  );
}
