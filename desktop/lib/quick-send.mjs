// What the quick entry box may send, checked in main before any of it goes to a page. Only the box
// reaches this; a chat:// link has its own path and can't name a chat.
import { CHAT_ID } from "./requests.mjs";

export const PROMPT_MAX = 100_000;
/** How many recent chats the box offers. */
export const RECENT_CHATS = 5;

export const isPromptText = (text) => typeof text === "string" && text.trim() !== "" && text.length <= PROMPT_MAX;

/** "reply" when the chat is one the box may send to, "gone" when it isn't (deleted since the box
 *  listed it), null for a request the app won't take. `db`: the open chats.db. */
export function checkQuickReply(db, chatId, text) {
  if (typeof chatId !== "string" || !CHAT_ID.test(chatId) || !isPromptText(text)) return null;
  return db.isPlainChat(chatId) ? "reply" : "gone";
}
