// New chats made from part of another ("Continue in a new chat", or editing an earlier message),
// and editing the last message where it is. Pure: the caller saves and asks for the reply.
import type { Chat, Message } from "./types";

type Made = { now: number; uid: () => string; titles?: string[] };

/** "Title (branch)", then "(branch 2)" and on, so copies can be told apart. */
export function branchTitle(title: string, taken: string[] = []) {
  const base = title.replace(/ \(branch(?: \d+)?\)$/, "");
  let name = `${base} (branch)`;
  for (let n = 2; taken.includes(name); n++) name = `${base} (branch ${n})`;
  return name;
}

/** A new chat holding `messages` (fresh ids) in the same project, incognito if this one is. The
 *  summary comes along only when the last message it covers is among them. */
function fork(chat: Chat, messages: Message[], { now, uid, titles }: Made): Chat {
  const copies = messages.map((m) => ({ ...m, id: uid() }));
  const covered = chat.summary ? messages.findIndex((m) => m.id === chat.summary!.upTo) : -1;
  return {
    id: uid(),
    title: branchTitle(chat.title, titles),
    messages: copies,
    createdAt: now,
    updatedAt: now,
    ...(chat.projectId && { projectId: chat.projectId }),
    ...(chat.private && { private: true }),
    ...(covered >= 0 && { summary: { ...chat.summary!, upTo: copies[covered].id } }),
  };
}

/** The chat up to and including `messageId`, as a new chat; null for an agent chat or an
 *  unknown message. */
export function branchChat(chat: Chat, messageId: string, made: Made): Chat | null {
  const at = chat.messages.findIndex((m) => m.id === messageId);
  if (chat.agent || at < 0) return null;
  return fork(chat, chat.messages.slice(0, at + 1), made);
}

/** "Continue in a new chat" from the side chat: the chat (`main`, its messages as plain ones for an
 *  agent chat) with the side questions and answers after it. */
export function continueSide(chat: Chat, main: Message[], side: Message[], made: Made): Chat {
  return fork(chat, [...main, ...side], made);
}

const rewritten = (m: Message, content: string, now: number): Message => ({ ...m, content, createdAt: now });

/** Whether editing this message changes the chat (the last one sent) or starts a new one. */
export function lastSentId(messages: Message[]) {
  return messages.findLast((m) => m.role === "user")?.id;
}

/** The result of saving an edit: the same chat with the last sent message rewritten and its reply
 *  gone, or a new chat for an earlier one, so nothing is lost. The new reply is the caller's to
 *  ask for. Null for an agent chat or a message that isn't the person's. */
export function editMessage(chat: Chat, messageId: string, content: string, made: Made): { chat: Chat; branched: boolean } | null {
  const at = chat.messages.findIndex((m) => m.id === messageId);
  if (chat.agent || at < 0 || chat.messages[at].role !== "user") return null;
  const before = chat.messages.slice(0, at);
  const edited = rewritten(chat.messages[at], content, made.now);
  if (messageId !== lastSentId(chat.messages)) {
    // The edited message is a new one as far as the summary goes: it can't have covered it.
    const next = fork(chat, [...before, { ...edited, id: "" }], made);
    return { chat: next, branched: true };
  }
  const out: Chat = { ...chat, messages: [...before, edited], updatedAt: made.now };
  if (out.summary && !before.some((m) => m.id === out.summary!.upTo)) delete out.summary;
  return { chat: out, branched: false };
}
