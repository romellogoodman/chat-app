"use client";
// Your own messages in a long chat, listed to jump to one. A quiet button in the thread's right
// margin; where there's no margin (a narrow window, a panel open beside the thread) it shows only
// when the keyboard reaches it, so it never sits on the words.
import { memo, useState } from "react";
import { List } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Message } from "@/lib/types";

type Sent = { id: string; text: string };
function sentBy(messages: Message[]): Sent[] {
  return messages
    .filter((m) => m.role === "user")
    // Newest first: what's wanted is more often near the end.
    .reverse()
    .map((m) => ({ id: m.id, text: m.content.trim().slice(0, 140) || m.attachments?.map((a) => a.name).join(", ") || "Empty message" }));
}

export const MessageList = memo(function MessageList({
  messages,
  onPick,
}: {
  /** Read when the list opens, so a streaming reply doesn't redraw this. */
  messages: React.RefObject<Message[]>;
  onPick: (messageId: string) => void;
}) {
  const [items, setItems] = useState<Sent[]>([]);
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) setItems(sentBy(messages.current));
        setOpen(next);
      }}
    >
      <DropdownMenuTrigger
        aria-label="Your messages"
        title="Your messages"
        className="sr-only z-10 rounded-lg bg-background text-faint outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:not-sr-only focus-visible:absolute focus-visible:top-2 focus-visible:right-4 focus-visible:flex focus-visible:size-[30px] focus-visible:items-center focus-visible:justify-center aria-expanded:not-sr-only aria-expanded:absolute aria-expanded:top-2 aria-expanded:right-4 aria-expanded:flex aria-expanded:size-[30px] aria-expanded:items-center aria-expanded:justify-center @min-[848px]:not-sr-only @min-[848px]:absolute @min-[848px]:top-2 @min-[848px]:right-4 @min-[848px]:flex @min-[848px]:size-[30px] @min-[848px]:items-center @min-[848px]:justify-center"
      >
        <List className="size-[17px]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[min(420px,var(--available-height))] w-72">
        {items.map((item) => (
          <DropdownMenuItem key={item.id} onClick={() => onPick(item.id)}>
            <span className="truncate">{item.text}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
