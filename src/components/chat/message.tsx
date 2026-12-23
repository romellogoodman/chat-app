"use client";
import { lazy, memo, Suspense, use, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pencil,
  RotateCcw,
  Split,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Message } from "@/lib/types";
import { cn, copyText } from "@/lib/utils";
import { versionCount, versionIndex } from "@/lib/versions";
import { isToolPart } from "@/lib/gen-ui/parts";
import { WidgetHostContext } from "@/components/gen-ui/context";
import { ToolPartView } from "@/components/gen-ui/tool-part";
import { SentAttachments } from "./attachments";
import { Reasoning } from "./reasoning";
import { AgentSteps, AgentUIContext, duration } from "./agent-reply";
import { subscribeRuns, workingReplyId } from "@/lib/agent";

// The markdown renderer (react-markdown, remark-gfm, highlight.js) is the largest part of the page's
// JavaScript and the first screen doesn't need it, so it loads on its own; ChatApp preloads it once
// the page is idle.
const loadMarkdown = () => import("./markdown");
const Markdown = lazy(() => loadMarkdown().then((m) => ({ default: m.Markdown })));
export function preloadMarkdown() {
  void loadMarkdown();
}

/** What can be done to a plain chat's messages besides copying them. */
export type MessageActions = {
  /** Incognito: an edit of an earlier message leaves this chat, which forgets it. */
  incognito: boolean;
  /** Saves an edited message and asks for a reply; says why if it can't. */
  edit: (messageId: string, text: string) => string | null;
  branch: (messageId: string) => void;
  showVersion: (messageId: string, index: number) => void;
};

// Hidden while this chat replies (Thread sets data-replying).
const notWhileReplying = "group-data-replying/thread:invisible";

function IconAction({
  label,
  onClick,
  disabled,
  className,
  ref,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  ref?: React.Ref<HTMLButtonElement>;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            ref={ref}
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            className={cn(
              "flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-35 disabled:hover:bg-transparent",
              className,
            )}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A sent message being rewritten, where it stands. Enter saves, Esc cancels. */
function Editor({
  text,
  note,
  canBeEmpty,
  onSave,
  onCancel,
}: {
  text: string;
  /** Which of the two things saving will do. */
  note: string;
  /** It has attachments, so it can go without words. */
  canBeEmpty: boolean;
  /** Says why if it can't be saved. */
  onSave: (text: string) => string | null;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [why, setWhy] = useState<string | null>(null);
  const composing = useRef(false);
  const empty = !draft.trim() && !canBeEmpty;
  const save = () => {
    if (!empty) setWhy(onSave(draft.trim()));
  };
  return (
    <form
      className="w-full rounded-[20px] bg-muted px-4 py-3 focus-within:ring-2 focus-within:ring-ring/50"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }}
    >
      <textarea
        autoFocus
        aria-label="Edit message"
        value={draft}
        onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
        onChange={(e) => {
          setDraft(e.target.value);
          setWhy(null);
        }}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          save();
        }}
        className="block max-h-80 min-h-12 w-full resize-none bg-transparent text-base leading-normal outline-none [field-sizing:content]"
      />
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-xs text-muted-foreground" role={why ? "alert" : undefined}>
          {why ?? note}
        </p>
        <button type="button" className={actionButton} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" disabled={empty} className={cn(actionButton, "disabled:opacity-40", notWhileReplying)}>
          Save
        </button>
      </div>
    </form>
  );
}

const actionButton =
  "h-7 rounded-lg bg-background px-2.5 text-[13px] font-medium ring-1 ring-foreground/10 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50";

/**
 * Why a reply failed: the plain sentence, the buttons that fix it, and the server's or tool's own
 * words folded under Details. The words come as one string (src/lib/messages.ts): the plain part,
 * then "The server said: …" or a "Details: …" line.
 */
function ReplyError({ error, onRetry, onSettings }: { error: string; onRetry?: () => void; onSettings?: () => void }) {
  const cut = error.search(/\s(?:The server said|Details): /);
  const plain = cut < 0 ? error : error.slice(0, cut);
  const details = cut < 0 ? "" : error.slice(cut).replace(/^\s(?:The server said|Details): /, "");
  // A sentence that points at Settings gets the button that goes there.
  const settings = onSettings && plain.includes("Settings ›");
  return (
    <div role="alert" className="mt-1 flex items-start gap-2 rounded-xl bg-destructive/8 px-3.5 py-2.5 text-sm">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <p className="break-words whitespace-pre-wrap">{plain}</p>
        {(settings || onRetry) && (
          <div className="mt-2 flex gap-2">
            {settings && (
              <button className={actionButton} onClick={() => onSettings()}>
                Open Settings
              </button>
            )}
            {onRetry && (
              <button className={actionButton} onClick={onRetry}>
                Try again
              </button>
            )}
          </div>
        )}
        {details && (
          <details className="mt-2 text-[13px] text-muted-foreground">
            <summary className="w-fit cursor-pointer rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
              Details
            </summary>
            <p className="mt-1 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{details}</p>
          </details>
        )}
      </div>
    </div>
  );
}

/** An agent can still be writing a reply that isn't the last message: one sent while it works
 *  waits below until it's read. */
function useStillWorking(message: Message) {
  const chatId = use(AgentUIContext)?.chatId;
  return useSyncExternalStore(
    subscribeRuns,
    () => Boolean(message.run && chatId && workingReplyId(chatId) === message.id),
    () => false,
  );
}

// Memoized: while a reply streams, only that message's props change, so the rest of the thread
// skips rendering.
export const MessageView = memo(function MessageView({
  message,
  streaming,
  onRetry,
  onSettings,
  actions,
  lastSent,
}: {
  message: Message;
  streaming: boolean;
  onRetry?: () => void;
  onSettings?: () => void;
  actions?: MessageActions;
  /** The last message the person sent: editing it changes this chat. */
  lastSent?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const working = useStillWorking(message);
  const editButton = useRef<HTMLButtonElement>(null);
  const stopEditing = () => {
    setEditing(false);
    // Back to where the person was, once the button is drawn again.
    requestAnimationFrame(() => editButton.current?.focus());
  };
  // "Copied" only once the clipboard has taken it; a refusal says so on the same button.
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = () => {
    const done = (state: "yes" | "no") => {
      setCopied(state);
      setTimeout(() => setCopied(null), state === "yes" ? 1200 : 2500);
    };
    copyText(message.content).then((ok) => done(ok ? "yes" : "no"));
  };
  // One object for the reply's widgets while it streams: a new one each render would make React
  // search the whole reply for context readers on every streamed frame.
  const host = useMemo(
    () => ({ messageId: message.id, state: message.widgetState, streaming }),
    [message.id, message.widgetState, streaming],
  );
  const copyLabel = copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : "Copy";
  const copyIcon =
    copied === "yes" ? <Check className="size-4" /> : copied === "no" ? <X className="size-4" /> : <Copy className="size-4" />;

  if (message.role === "user") {
    return (
      <div data-message={message.id} data-role="user" className="group flex flex-col items-end gap-1">
        {message.attachments?.length ? (
          <SentAttachments items={message.attachments} />
        ) : null}
        {editing && actions ? (
          <Editor
            text={message.content}
            canBeEmpty={Boolean(message.attachments?.length)}
            note={
              lastSent
                ? "Saving replaces this message and gets a new reply."
                : actions.incognito
                  ? "Saving starts a new incognito chat from here. This one is forgotten."
                  : "Saving starts a new chat from here. This one stays as it is."
            }
            onSave={(text) => {
              if (text === message.content) {
                stopEditing();
                return null;
              }
              const why = actions.edit(message.id, text);
              if (!why) setEditing(false);
              return why;
            }}
            onCancel={stopEditing}
          />
        ) : (
          <>
            {message.content && (
              <div data-bubble className="max-w-[78%] whitespace-pre-wrap break-words rounded-[20px] bg-muted px-4 py-2.5 text-base leading-normal">
                {message.content}
              </div>
            )}
            <div data-footer className="-mr-1 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
              <IconAction label={copyLabel} onClick={copy}>
                {copyIcon}
              </IconAction>
              {actions && (
                <IconAction ref={editButton} label="Edit" onClick={() => setEditing(true)} className={notWhileReplying}>
                  <Pencil className="size-4" />
                </IconAction>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  const idle = !message.run?.tools && Math.round((message.run?.ms ?? 0) / 1000) === 0;
  const waiting = streaming && !message.content && !message.reasoning && !message.steps;
  // A plain reply that ended with nothing to read: stopped before the first word, or the model
  // sent nothing. (A failed one has its error box; an agent's run says its own.)
  const unfinished = streaming || working;
  const empty =
    !unfinished && !message.content.trim() && !message.error && !message.steps && !message.parts?.some(isToolPart);
  return (
    <div data-message={message.id} data-role="assistant" className="group flex flex-col gap-1" aria-busy={unfinished || undefined}>
      {message.reasoning && (
        <Reasoning
          text={message.reasoning}
          thinking={streaming && message.reasoningMs === undefined}
          ms={message.reasoningMs}
        />
      )}
      {waiting && (
        <p role="status" className="text-sm text-faint">
          Waiting for {message.model || "the loaded model"}…
        </p>
      )}
      {message.steps ? (
        // An agent's run: its steps and tool cards in order.
        <WidgetHostContext value={host}>
          <AgentSteps
            message={message}
            streaming={streaming}
            renderText={(text, last, key) => (
              <Suspense key={key} fallback={<div className="prose-chat whitespace-pre-wrap">{text}</div>}>
                <Markdown text={text} streaming={last} />
              </Suspense>
            )}
          />
        </WidgetHostContext>
      ) : message.parts ? (
        // A reply that showed widgets: its text and widgets in the order they came.
        <WidgetHostContext
          value={host}
        >
          {message.parts.map((part, i) =>
            part.type === "text" ? (
              part.text && (
                <Suspense
                  key={i}
                  fallback={<div className="prose-chat whitespace-pre-wrap">{part.text}</div>}
                >
                  <Markdown text={part.text} streaming={streaming && i === message.parts!.length - 1} />
                </Suspense>
              )
            ) : isToolPart(part) ? (
              <ToolPartView key={part.toolCallId} part={part} />
            ) : null,
          )}
        </WidgetHostContext>
      ) : (
        message.content && (
          <WidgetHostContext
            value={host}
          >
            <Suspense
              fallback={
                <div className="prose-chat whitespace-pre-wrap">
                  {message.content}
                </div>
              }
            >
              <Markdown text={message.content} streaming={streaming} />
            </Suspense>
          </WidgetHostContext>
        )
      )}
      {empty && <p className="text-sm text-faint">No reply: it was stopped, or the model sent nothing back.</p>}
      {message.error && (
        <ReplyError error={message.error} onRetry={onRetry} onSettings={onSettings} />
      )}
      {!unfinished && (
        <div data-footer className="mt-1 -ml-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 group-last:opacity-100">
          {actions && versionCount(message) > 1 && (
            <div className={cn("flex items-center", notWhileReplying)} role="group" aria-label="Versions of this reply">
              <IconAction
                label="Previous version"
                disabled={versionIndex(message) === 0}
                onClick={() => actions.showVersion(message.id, versionIndex(message) - 1)}
              >
                <ChevronLeft className="size-4" />
              </IconAction>
              <span className="text-xs text-faint tabular-nums" aria-live="polite">
                {versionIndex(message) + 1}/{versionCount(message)}
              </span>
              <IconAction
                label="Next version"
                disabled={versionIndex(message) === versionCount(message) - 1}
                onClick={() => actions.showVersion(message.id, versionIndex(message) + 1)}
              >
                <ChevronRight className="size-4" />
              </IconAction>
            </div>
          )}
          {message.content && (
            <IconAction label={copyLabel} onClick={copy}>
              {copyIcon}
            </IconAction>
          )}
          {onRetry && (
            <IconAction label="Retry" onClick={onRetry}>
              <RotateCcw className="size-4" />
            </IconAction>
          )}
          {actions && (
            <IconAction label="Continue in a new chat" onClick={() => actions.branch(message.id)} className={notWhileReplying}>
              <Split className="size-4" />
            </IconAction>
          )}
          {message.model && (
            <span className="ml-2 text-xs text-faint">
              {message.run
                ? [
                    "pi",
                    message.model,
                    // The reply to a message sent mid-run can have neither: "0 tool calls · 0s" says nothing.
                    !idle && message.run.tools !== undefined && `${message.run.tools} tool ${message.run.tools === 1 ? "call" : "calls"}`,
                    !idle && message.run.ms !== undefined && duration(message.run.ms),
                    message.run.aborted && "stopped",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : message.model}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
