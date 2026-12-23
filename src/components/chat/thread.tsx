"use client";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { workingReplyId } from "@/lib/agent";
import { clearJump, useJump } from "@/lib/jump";
import { takeSentByItself } from "@/lib/queue-run";
import type { Chat, Message } from "@/lib/types";
import { MessageView, type MessageActions } from "./message";
import { lastSentId } from "@/lib/branch";
import { ReplyGuard } from "./reply-guard";
import { MessageList } from "./message-list";
import { QuoteButton } from "./quote-button";
import { useThreadScroll } from "./use-thread-scroll";
import "./thread.css";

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

/** A reply nothing has arrived for yet: it was asked for just now. */
const justAsked = (m?: Message) => m?.role === "assistant" && !m.content && !m.reasoning && !m.steps?.length;

/** The reply an agent is waiting on the person's answer in, if one is near the end. */
function askingIn(messages: Message[]) {
  return messages.slice(-4).find((m) => m.steps?.some((s) => s.type === "tool" && s.approval))?.id;
}

/**
 * The scrolling message list. Mount it with `key={chat.id}` so each chat opens at its newest
 * message. How it scrolls after that is use-thread-scroll.ts.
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
  const { scrollRef, contentRef, listRef, below, long, showSent, showNext, latest, land, reveal } = useThreadScroll();
  const messages = chat.messages;
  const last = messages.at(-1);
  const sentId = () => messages.findLast((m) => m.role === "user")?.id;

  // A chat made by this send (the first message, or an edit that branched) opens at that message.
  useLayoutEffect(() => {
    takeSentByItself(chat.id);
    const id = sentId();
    if (streaming && justAsked(last) && id) showSent(id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only how the chat opened
  }, []);

  // A send or a retry: the message goes near the top. (A retry keeps the reply's id; its time is
  // new.) One sent to a working agent waits under what's being written, so that keeps being shown.
  const lastId = last && `${last.id}:${last.createdAt}`;
  const followed = useRef(lastId);
  useLayoutEffect(() => {
    if (followed.current === lastId) return;
    followed.current = lastId;
    const byItself = takeSentByItself(chat.id);
    const id = sentId();
    if (!streaming || !id) return;
    const working = workingReplyId(chat.id);
    if (working && working !== last?.id) latest("instant");
    else if (byItself) showNext(id);
    else showSent(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest is read when the last message changes
  }, [lastId]);

  const asking = streaming ? askingIn(messages) : undefined;
  useEffect(() => {
    if (asking) reveal(asking);
  }, [asking, reveal]);

  // Search asked for one of these messages.
  const jump = useJump();
  useEffect(() => {
    if (!jump || jump.chatId !== chat.id) return;
    clearJump();
    const found = chat.messages.find((m) => m.id === jump.messageId);
    if (!found) return;
    land(found.id, jump.terms, found.content);
  }, [jump, chat, land]);

  // For the list of your messages, which reads them only when it opens.
  const latestMessages = useRef(messages);
  useEffect(() => {
    latestMessages.current = messages;
  });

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
    <div className="group/thread @container relative min-h-0 flex-1" data-replying={streaming || undefined}>
      <div
        ref={scrollRef}
        className="h-full overflow-y-auto [scrollbar-gutter:stable_both-edges]"
      >
        <div ref={contentRef} className="mx-auto w-full max-w-[768px] px-6 pt-4 pb-10">
          <div ref={listRef} className="flex flex-col gap-7">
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
      </div>
      {/* Four exchanges and two screens of them: less than that is quicker to scroll. */}
      {long && messages.length >= 8 && <MessageList messages={latestMessages} onPick={land} />}
      <QuoteButton scroller={scrollRef} />
      {below && (
        <button
          onClick={() => latest()}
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
