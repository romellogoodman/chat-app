"use client";
// The side chat's panel, on the right where a long block or a run's changes go: a small thread about
// the open chat and its own box. The talking is in src/lib/side-chat.ts.
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Check, Copy, Split, Square, X } from "lucide-react";
import { askSide, plainFences, retrySide, setSideDraft, stopSide, useSide } from "@/lib/side-chat";
import type { Message } from "@/lib/types";
import { copyText } from "@/lib/utils";
import { MessageView } from "./message";
import { Reasoning } from "./reasoning";

// The same lazy chunk the replies use (message.tsx).
const Markdown = lazy(() => import("./markdown").then((m) => ({ default: m.Markdown })));

const iconButton =
  "no-drag flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40 disabled:hover:bg-transparent";

/** A question or an answer. MessageView draws the questions and a reply with nothing to read yet
 *  (waiting, thinking, failed); written text is drawn here, where a long code block stays in place
 *  and no widget is drawn. */
const SideMessage = memo(function SideMessage({
  message,
  streaming,
  onRetry,
  onSettings,
}: {
  message: Message;
  streaming: boolean;
  onRetry?: () => void;
  onSettings: () => void;
}) {
  const [copied, setCopied] = useState(false);
  if (message.role === "user" || !message.content)
    return <MessageView message={message} streaming={streaming} onRetry={message.error ? onRetry : undefined} onSettings={onSettings} />;
  const text = plainFences(message.content);
  return (
    <div className="flex flex-col gap-1" aria-busy={streaming || undefined}>
      {message.reasoning && <Reasoning text={message.reasoning} thinking={false} />}
      <Suspense fallback={<div className="prose-chat whitespace-pre-wrap">{text}</div>}>
        <Markdown text={text} streaming={streaming} />
      </Suspense>
      {message.error ? (
        <MessageView message={{ ...message, content: "", reasoning: undefined }} streaming={false} onRetry={onRetry} onSettings={onSettings} />
      ) : (
        !streaming && (
          <button
            type="button"
            aria-label={copied ? "Copied" : "Copy"}
            title="Copy"
            onClick={() =>
              void copyText(message.content).then((ok) => {
                setCopied(ok);
                setTimeout(() => setCopied(false), 1200);
              })
            }
            className={`${iconButton} -ml-1.5`}
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          </button>
        )
      )}
    </div>
  );
});

export const SideChat = memo(function SideChat({
  chatId,
  chatBusy,
  onClose,
  onContinue,
  onSettings,
}: {
  chatId: string;
  /** The chat itself is replying (or its agent is working): it can't be copied yet. */
  chatBusy: boolean;
  onClose: () => void;
  /** Makes a new chat of the chat and this side chat. */
  onContinue: () => void;
  onSettings: () => void;
}) {
  const { messages, draft, status, problem } = useSide(chatId);
  const box = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Follows the newest text, until the person scrolls up.
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, status]);
  // Markdown loads and lays out after the text arrives.
  useEffect(() => {
    const el = scroller.current;
    if (!el?.firstElementChild) return;
    const watch = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    watch.observe(el.firstElementChild);
    return () => watch.disconnect();
  }, []);
  useEffect(() => box.current?.focus(), []);

  const ask = () => {
    stick.current = true;
    askSide(chatId);
  };
  const busy = status !== "idle";
  const canContinue = !chatBusy && !busy && messages.some((m) => m.role === "assistant" && m.content);
  return (
    <aside
      aria-label="Side chat"
      data-agent-hidden
      // On a phone it takes the screen.
      className="flex h-full w-[min(540px,48%)] shrink-0 flex-col bg-sidebar max-md:fixed max-md:inset-0 max-md:z-30 max-md:w-full"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) onClose();
      }}
    >
      <div className="flex h-[52px] shrink-0 items-center gap-1 pr-2.5 pl-4">
        <span className="text-sm font-medium">Side chat</span>
        <span className="flex-1" />
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onContinue}
            disabled={!canContinue}
            title={chatBusy || busy ? "Wait for the reply to finish" : "A new chat with this chat and the side chat in it"}
            className="flex h-[30px] items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <Split className="size-4" /> Continue in a new chat
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Close side chat" className={iconButton}>
          <X className="size-4" />
        </button>
      </div>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
          {!messages.length && (
            <p className="text-sm text-muted-foreground">Ask about this chat. Nothing here is added to it.</p>
          )}
          {messages.map((m, i) => (
            <SideMessage
              key={m.id}
              message={m}
              streaming={status === "replying" && i === messages.length - 1}
              onRetry={i === messages.length - 1 && !busy ? () => retrySide(chatId) : undefined}
              onSettings={onSettings}
            />
          ))}
          {status === "waiting" && (
            <p role="status" className="text-sm text-faint">
              Waiting for the reply that’s running to finish…
            </p>
          )}
        </div>
      </div>
      <form
        className="px-4 pb-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) stopSide(chatId);
          else ask();
        }}
      >
        {problem && (
          <p role="alert" className="mb-2 px-1 text-sm text-destructive">
            {problem}
          </p>
        )}
        <div className="flex items-end gap-2 rounded-[20px] bg-card py-2 pr-2 pl-4 shadow-[0_0_0_1px_var(--raise-line),0_2px_10px_var(--lift)]">
          <textarea
            ref={box}
            rows={1}
            name="side-question"
            aria-label="Side question"
            placeholder="Ask on the side"
            value={draft}
            onChange={(e) => setSideDraft(chatId, e.target.value)}
            onKeyDown={(e) => {
              // 229: an input method is still choosing the characters.
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              // Enter asks but never stops.
              if (!busy && !e.repeat) ask();
            }}
            className="max-h-40 min-h-8 flex-1 resize-none self-center bg-transparent py-1 text-base leading-6 outline-none [field-sizing:content] placeholder:text-faint"
          />
          <button
            type="submit"
            aria-label={busy ? "Stop side chat" : "Ask"}
            disabled={!busy && !draft.trim()}
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:opacity-25"
          >
            {busy ? <Square className="size-3 fill-current" /> : <ArrowUp className="size-4" />}
          </button>
        </div>
        <p className="mt-2 text-center text-xs text-faint">Not saved. It’s gone if you reload the page.</p>
      </form>
    </aside>
  );
});
