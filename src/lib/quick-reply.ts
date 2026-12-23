// Words sent from the desktop's quick entry box to a chat that already exists: what the window
// that receives them does with them.
import type { Chat } from "./types";

/** "gone": the chat was deleted (or isn't one to send to) since the box listed it, so the words go
 *  to a new chat's draft. "no-model": they wait in the chat's draft. "queue": behind a reply or
 *  earlier waiting messages. "send": now. */
export function quickReplyRoute(chat: Chat | undefined, page: { hasModel: boolean; mustWait: boolean }) {
  if (!chat || chat.agent || chat.private) return "gone";
  if (!page.hasModel) return "no-model";
  return page.mustWait ? "queue" : "send";
}

export const QUICK_CHAT_GONE = "That chat was deleted, so your words are in this new chat. Press Return to send them.";
