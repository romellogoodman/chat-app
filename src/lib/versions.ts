// Every version of a reply is kept when it's retried. The message itself always reads as the one
// showing (so sending, search, copy, export and storage need nothing new); `versions` holds the
// others in the order they were made, and `version` is where the showing one sits among them.
import { isToolPart } from "./gen-ui/parts";
import type { Chat, Message, MessageVersion } from "./types";

/** Whether a reply has anything worth keeping: words or a widget (an error alone isn't). */
export function hasReply(m: Pick<Message, "content" | "parts">) {
  return Boolean(m.content.trim() || m.parts?.some(isToolPart));
}

export function versionCount(m: Message) {
  return (m.versions?.length ?? 0) + 1;
}

/** 0-based; a file that says something impossible reads as the nearest real one. */
export function versionIndex(m: Message) {
  return Math.min(Math.max(0, m.version ?? m.versions?.length ?? 0), m.versions?.length ?? 0);
}

function contentOf(m: Message): MessageVersion {
  const rest: Partial<Message> = { ...m };
  delete rest.id;
  delete rest.role;
  delete rest.versions;
  delete rest.version;
  return rest as MessageVersion;
}

/** Every version, oldest first, the showing one in its place. */
function all(m: Message) {
  const others = m.versions ?? [];
  const at = versionIndex(m);
  return [...others.slice(0, at), contentOf(m), ...others.slice(at)];
}

function show(m: Message, list: MessageVersion[], index: number): Message {
  const others = list.filter((_, i) => i !== index);
  return { id: m.id, role: m.role, ...list[index], ...(others.length && { versions: others, version: index }) };
}

export function selectVersion(m: Message, index: number): Message {
  const list = all(m);
  if (index < 0 || index >= list.length || index === versionIndex(m)) return m;
  return show(m, list, index);
}

/** The message with `next` as a new, showing version. One with nothing written isn't kept. */
export function addVersion(m: Message, next: MessageVersion): Message {
  const list = hasReply(m) ? all(m) : (m.versions ?? []);
  return show(m, [...list, next], list.length);
}

/** Shows another version of a reply in a chat. A summary that covered the reply was written from
 *  the version that was showing, so it goes (the next long send writes it again). */
export function selectChatVersion(chat: Chat, messageId: string, index: number): Chat {
  const at = chat.messages.findIndex((m) => m.id === messageId);
  if (at < 0) return chat;
  const next = selectVersion(chat.messages[at], index);
  if (next === chat.messages[at]) return chat;
  const covered = chat.summary && at <= chat.messages.findIndex((m) => m.id === chat.summary!.upTo);
  const out: Chat = { ...chat, messages: chat.messages.map((m, i) => (i === at ? next : m)) };
  if (covered) delete out.summary;
  return out;
}
