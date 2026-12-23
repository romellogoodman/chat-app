// When a waiting message goes (./queue.ts holds them). Plain chats share one reply at a time; each
// agent chat runs on its own. A queue goes on by itself after a reply or run that ended well, and
// pauses after Stop or a failure. The page supplies how to send.
import { enqueue, getQueue, hold, nextWaiting, release, take, toFront, type Waiting } from "./queue";
import type { Message } from "./types";

/** Chats whose newest message went by itself, until the thread has asked. */
const byItself = new Set<string>();
/** Whether the chat's newest message left the queue on its own, so the person may be reading
 *  something else. Asking clears it. */
export const takeSentByItself = (chatId: string) => byItself.delete(chatId);

export type QueueRunner = ReturnType<typeof queueRunner>;

export function queueRunner(page: {
  /** How this chat's messages can be sent now; null if they can't (gone, or no agent here). */
  kind(chatId: string): "plain" | "agent" | null;
  /** Whether the chat's agent is in a run. */
  working(chatId: string): boolean;
  /** Sends the message. A plain reply must call `replyStarted` before this returns. */
  deliver(chatId: string, item: Waiting): void;
}) {
  /** The chat whose plain reply is streaming. Set and cleared at once, never a render late. */
  let running: string | null = null;
  /** "Send now" while a reply streams: what goes once it has stopped. */
  let jump: { chatId: string; itemId: string } | null = null;

  const ready = (chatId: string) => {
    const q = getQueue(chatId);
    return !q.held && q.items.length > 0;
  };

  function goByItself(chatId: string, item: Waiting) {
    byItself.add(chatId);
    page.deliver(chatId, item);
  }

  function pump() {
    while (!running) {
      const chatId = nextWaiting((id) => page.kind(id) === "plain");
      if (!chatId) return;
      const item = take(chatId);
      if (item) goByItself(chatId, item);
    }
  }

  function pumpAgent(chatId: string) {
    if (page.kind(chatId) !== "agent") return hold(chatId);
    if (page.working(chatId) || !ready(chatId)) return;
    const item = take(chatId);
    if (item) goByItself(chatId, item);
  }

  return {
    get running() {
      return running;
    },

    /** Whether a message sent now has to wait behind a reply, or behind earlier ones. */
    mustWait(chatId: string) {
      if (page.kind(chatId) === "agent") return !page.working(chatId) && ready(chatId);
      return running !== null || ready(chatId);
    },

    /** Puts a message in line, and sends it at once if nothing is in the way. */
    add(chatId: string, message: Pick<Waiting, "text" | "attachments">) {
      enqueue(chatId, message);
      if (page.kind(chatId) === "agent") pumpAgent(chatId);
      else pump();
    },

    replyStarted(chatId: string) {
      running = chatId;
    },

    /** The plain reply is over. `ok`: it finished, rather than being stopped or failing. */
    replyEnded(chatId: string, ok: boolean) {
      running = null;
      if (!ok) hold(chatId);
      const next = jump;
      jump = null;
      const item = next && take(next.chatId, next.itemId);
      if (next && item) {
        release(next.chatId);
        page.deliver(next.chatId, item);
      } else pump();
    },

    /** An agent run is over. */
    runEnded(chatId: string, ok: boolean) {
      if (!ok) hold(chatId);
      else pumpAgent(chatId);
    },

    /** The person pressed Stop. */
    stopping(chatId: string) {
      jump = null;
      hold(chatId);
    },

    /** "Send now". "abort": the caller stops the reply that's streaming, and the message follows.
     *  "next": another chat's reply is streaming, so it goes first once that's done. */
    sendNow(chatId: string, itemId: string): "sent" | "abort" | "next" | "gone" {
      if (page.kind(chatId) === "plain" && running) {
        if (running === chatId) {
          jump = { chatId, itemId };
          return "abort";
        }
        toFront(chatId, itemId);
        release(chatId);
        return "next";
      }
      // Nowhere to send it from here: it stays in the list.
      const item = page.kind(chatId) && take(chatId, itemId);
      if (!item) return "gone";
      release(chatId);
      page.deliver(chatId, item);
      return "sent";
    },
  };
}

/** Whether an agent run ended badly: stopped, failed, or cut off. */
export function runFailed(messages: Message[]) {
  const last = messages.findLast((m) => m.role === "assistant");
  return Boolean(last && (last.error || last.run?.aborted || last.run?.interrupted));
}
