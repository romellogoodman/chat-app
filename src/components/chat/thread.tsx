"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { useStickToBottom } from "use-stick-to-bottom";
import type { Chat } from "@/lib/types";
import { MessageView } from "./message";

/**
 * The scrolling message list. Mount it with `key={chat.id}` so each chat opens at its newest
 * message. use-stick-to-bottom follows the content's size (not the message list), so late height
 * changes like highlighting or a collapsing reasoning panel keep it pinned, and it lets go as soon
 * as the reader scrolls up, wheels up or selects text.
 */
export function Thread({
  chat,
  streaming,
  onRetry,
}: {
  chat: Chat;
  streaming: boolean;
  onRetry: () => void;
}) {
  const { scrollRef, contentRef, isAtBottom, scrollToBottom } =
    useStickToBottom({ initial: "instant" });
  const messages = chat.messages;
  const last = messages.at(-1);

  // A new reply (send or retry) brings the reader back down, even if they had scrolled up.
  const lastId = last?.id;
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

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        className="h-full overflow-y-auto [scrollbar-gutter:stable_both-edges]"
      >
        <div
          ref={contentRef}
          className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 pt-4 pb-10"
        >
          {messages.map((m, i) => (
            <MessageView
              key={m.id}
              message={m}
              streaming={streaming && i === messages.length - 1}
              onRetry={
                i === messages.length - 1 && m.role === "assistant"
                  ? onRetry
                  : undefined
              }
            />
          ))}
        </div>
      </div>
      {!isAtBottom && (
        <button
          onClick={() => scrollToBottom()}
          className="absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-lg border bg-background px-2.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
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
