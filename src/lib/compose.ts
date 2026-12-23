// The chats and messages the page makes: a message the person sent, and a new chat to put it in.
import { actions, getState, uid } from "./store";
import type { Attachment, Chat, Message } from "./types";

export function titleFrom(text: string) {
  const line = text.trim().split("\n")[0];
  return line.length > 48 ? line.slice(0, 45).trimEnd() + "…" : line || "New chat";
}

export function userMessage(content: string, attachments: Attachment[] = []): Message {
  return { id: uid(), role: "user", content, ...(attachments.length && { attachments }), createdAt: Date.now() };
}

/** Makes a chat and puts it in the list. */
export function startChat(fields: Pick<Chat, "title"> & Partial<Chat>): Chat {
  const now = Date.now();
  const chat: Chat = { id: uid(), messages: [], createdAt: now, updatedAt: now, ...fields };
  actions.upsertChat(chat);
  return chat;
}

/** Adds a message to the end of a chat. The chat is read from the store: a rendered copy can be a
 *  frame behind a reply that just ended. */
export function addMessage(chatId: string, message: Message) {
  const chat = getState().chats.find((c) => c.id === chatId);
  if (chat) actions.upsertChat({ ...chat, messages: [...chat.messages, message], updatedAt: message.createdAt });
}
