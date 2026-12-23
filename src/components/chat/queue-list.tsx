"use client";
import { memo } from "react";
import { Paperclip, X } from "lucide-react";
import { removeWaiting, useQueue, type Waiting } from "@/lib/queue";
import { cn } from "@/lib/utils";
import { controlButton } from "./control";

const small = cn(controlButton, "h-7 px-2 text-xs");

/** What to say above the list: when these will go. */
function heading(held: boolean, busy: "here" | "elsewhere" | null, agent: boolean) {
  if (held) return "Paused. Press Send now, or send a message, to go on.";
  if (busy === "elsewhere") return "Waiting for the reply in another chat.";
  return agent ? "Sends when the agent finishes." : "Sends after this reply.";
}

const names = (item: Waiting) => item.attachments?.map((a) => a.name) ?? item.lost ?? [];

/** The chat's waiting messages, just above the message box. Memoized and reading its own queue,
 *  so a streamed token or a keystroke leaves it alone. */
export const QueueList = memo(function QueueList({
  chatId,
  agent,
  busy,
  onEdit,
  onSendNow,
}: {
  chatId: string;
  agent: boolean;
  /** Where a reply or run is going that these are waiting on. */
  busy: "here" | "elsewhere" | null;
  onEdit: (id: string) => void;
  onSendNow: (id: string) => void;
}) {
  const { items, held, unsaved } = useQueue(chatId);
  if (!items.length) return null;
  return (
    <section aria-label="Waiting messages" className="mb-2 px-1">
      <p className="pb-0.5 text-xs text-muted-foreground" role="status">
        {heading(held, busy, agent)}
        {unsaved && " Not saved: they'll be lost if you close Chat."}
      </p>
      <ol className="max-h-40 overflow-y-auto">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-1 border-t border-foreground/8 py-0.5 first:border-t-0">
            <p className="min-w-0 flex-1 truncate text-sm" title={item.text || undefined}>
              {item.text || names(item).join(", ")}
            </p>
            {names(item).length > 0 && (
              <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={names(item).join(", ")}>
                <Paperclip className="size-3" />
                {item.lost ? "Not kept: attach again" : names(item).length}
              </span>
            )}
            <button type="button" className={small} onClick={() => onEdit(item.id)}>
              Edit
            </button>
            <button type="button" className={small} aria-label="Cancel" title="Cancel" onClick={() => removeWaiting(chatId, item.id)}>
              <X />
            </button>
            {/* With nothing left to say (its files weren't kept), only Edit and Cancel help. */}
            <button type="button" className={small} disabled={!item.text && !item.attachments} onClick={() => onSendNow(item.id)}>
              {busy === "elsewhere" ? "Send next" : "Send now"}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
});
