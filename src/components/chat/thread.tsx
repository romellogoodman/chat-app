"use client";
import { Fragment, useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { useStickToBottom } from "use-stick-to-bottom";
import type { Chat } from "@/lib/types";
import { MessageView, type MessageActions } from "./message";
import { lastSentId } from "@/lib/branch";
import { ReplyGuard } from "./reply-guard";

const note = "text-center text-xs text-faint";

/** Where a long chat was summarized: the messages above stay on screen as written, but the model
 *  now gets the summary in their place (src/lib/compact.ts). */
function SummaryLine({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <span className="h-px flex-1 bg-foreground/8" />
        <p className={note}>
          This chat got long, so the model now reads a summary of the messages above.{" "}
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="rounded-sm underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {open ? "Hide summary" : "Show summary"}
          </button>
        </p>
        <span className="h-px flex-1 bg-foreground/8" />
      </div>
      {open && (
        <p className="rounded-lg bg-foreground/4 px-3 py-2 text-xs whitespace-pre-wrap text-muted-foreground">{text}</p>
      )}
    </div>
  );
}

/**
 * The scrolling message list. Mount it with `key={chat.id}` so each chat opens at its newest
 * message. use-stick-to-bottom follows the content's size (not the message list), so late height
 * changes like highlighting or a collapsing reasoning panel keep it pinned, and it lets go as soon
 * as the reader scrolls up, wheels up or selects text.
 */
export function Thread({
  chat,
  streaming,
  summarizing = false,
  onRetry,
  onSettings,
  actions,
}: {
  chat: Chat;
  streaming: boolean;
  /** The oldest messages are being summarized to make room, before the reply starts. */
  summarizing?: boolean;
  /** Missing for agent chats (a run can't be retried in place). */
  onRetry?: () => void;
  /** Opens Settings, from a failed reply whose fix is there. */
  onSettings?: () => void;
  /** Edit, branch and versions (plain chats only). Stays the same object while a reply streams. */
  actions?: MessageActions;
}) {
  const { scrollRef, contentRef, isAtBottom, scrollToBottom } =
    useStickToBottom({ initial: "instant" });
  const messages = chat.messages;
  const last = messages.at(-1);

  // A new reply (send or retry) brings the reader back down, even if they had scrolled up.
  // (A retry keeps the message's id; its time is new.)
  const lastId = last && `${last.id}:${last.createdAt}`;
  const followed = useRef(lastId);
  useEffect(() => {
    if (followed.current === lastId) return;
    followed.current = lastId;
    if (streaming) scrollToBottom();
  }, [lastId, streaming, scrollToBottom]);

  // Announce the end of a reply once, rather than every streamed token.
  const [announce, setAnnounce] = useState("");
  const [wasStreaming, setWasStreaming] = useState(streaming);
  if (wasStreaming !== streaming) {
    setWasStreaming(streaming);
    setAnnounce(streaming ? "" : "Reply finished");
  }

  const lastSent = actions && lastSentId(messages);

  return (
    // While it replies, edit, branch and the version arrows hide (by CSS, so no message redraws).
    <div className="group/thread relative min-h-0 flex-1" data-replying={streaming || undefined}>
      <div
        ref={scrollRef}
        className="h-full overflow-y-auto [scrollbar-gutter:stable_both-edges]"
      >
        <div
          ref={contentRef}
          className="mx-auto flex w-full max-w-[768px] flex-col gap-7 px-6 pt-4 pb-10"
        >
          {messages.map((m, i) => (
            <Fragment key={m.id}>
              {summarizing && i === messages.length - 1 && i > 0 && (
                <p className={note} role="status">
                  Making room: summarizing earlier messages…
                </p>
              )}
              {/* Another version starts fresh: its widgets keep none of the last one's state. */}
              <ReplyGuard key={m.createdAt}>
                <MessageView
                  message={m}
                  streaming={streaming && i === messages.length - 1}
                  onRetry={
                    i === messages.length - 1 && m.role === "assistant"
                      ? onRetry
                      : undefined
                  }
                  onSettings={onSettings}
                  actions={actions}
                  lastSent={m.id === lastSent}
                />
              </ReplyGuard>
              {chat.summary?.upTo === m.id && <SummaryLine text={chat.summary.text} />}
            </Fragment>
          ))}
        </div>
      </div>
      {!isAtBottom && (
        <button
          onClick={() => scrollToBottom()}
          className="absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full bg-card px-3 text-sm text-muted-foreground shadow-[0_0_0_1px_var(--raise-line),0_4px_14px_var(--lift)] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <ArrowDown className="size-3.5" />
          Latest
        </button>
      )}
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
    </div>
  );
}
