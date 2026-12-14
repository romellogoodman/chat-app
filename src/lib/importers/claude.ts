// Claude's data export (Settings › Privacy › Export data): conversations.json is an array of
// conversations with their `chat_messages` in order, `sender` "human" or "assistant". Newer exports
// put the words in `content[]` blocks (text, thinking, tool use) and keep `text` as a flat copy;
// older ones have only `text`. Files whose text Claude extracted come along as text attachments.
import type { Attachment, Chat, Message } from "../types";
import type { Imported } from "./shared";
import { chatTitle, emptyImport, toMs } from "./shared";

type Block = { type?: string; text?: string; thinking?: string };
type ClaudeMessage = {
  uuid?: string;
  parent_message_uuid?: string;
  sender?: string;
  text?: string;
  content?: Block[];
  created_at?: string;
  attachments?: { file_name?: string; file_size?: number; file_type?: string; extracted_content?: string }[];
  files?: unknown[];
};
type Conversation = {
  uuid?: string;
  name?: string;
  created_at?: string;
  updated_at?: string;
  chat_messages?: ClaudeMessage[];
};

export function isClaudeExport(data: unknown): data is Conversation[] {
  const first = Array.isArray(data) ? data[0] : undefined;
  return !!first && typeof first === "object" && "chat_messages" in first && "uuid" in first;
}

/** Exports with `parent_message_uuid` can hold edited-away branches; keep the one ending in the
 *  last message. Older exports are already one line. */
function shownBranch(list: ClaudeMessage[]): ClaudeMessage[] {
  if (!list.length || !list.every((m) => m.uuid && m.parent_message_uuid)) return list;
  const byId = new Map(list.map((m) => [m.uuid!, m]));
  const out: ClaudeMessage[] = [];
  const seen = new Set<string>();
  let m: ClaudeMessage | undefined = list[list.length - 1];
  while (m && !seen.has(m.uuid!)) {
    seen.add(m.uuid!);
    out.push(m);
    m = byId.get(m.parent_message_uuid!);
  }
  return out.reverse();
}

const ATTACHMENT_MAX_CHARS = 200_000;

export function importClaude(data: Conversation[]): Imported {
  const result = emptyImport("Claude");
  data.forEach((c, i) => {
    if (!c.uuid || !Array.isArray(c.chat_messages)) {
      result.damaged.push({ title: chatTitle(c.name, i), reason: "no id or messages" });
      return;
    }
    const created = toMs(c.created_at) ?? 0;
    const messages: Message[] = [];
    for (const m of shownBranch(c.chat_messages)) {
      const role = m.sender === "human" ? "user" : m.sender === "assistant" ? "assistant" : null;
      if (!role) continue;
      const blocks = Array.isArray(m.content) ? m.content : [];
      const texts = blocks.filter((b) => b.type === "text" && b.text?.trim()).map((b) => b.text!);
      const content = (texts.length ? texts.join("\n\n") : (m.text ?? "")).trim();
      const reasoning = blocks
        .filter((b) => b.type === "thinking" && b.thinking?.trim())
        .map((b) => b.thinking!)
        .join("\n\n");
      result.skippedParts += blocks.filter((b) => b.type !== "text" && b.type !== "thinking").length;
      result.skippedParts += Array.isArray(m.files) ? m.files.length : 0;

      const attachments: Attachment[] = [];
      for (const [k, a] of (m.attachments ?? []).entries()) {
        if (typeof a.extracted_content !== "string" || !a.extracted_content) {
          result.skippedParts++;
          continue;
        }
        const truncated = a.extracted_content.length > ATTACHMENT_MAX_CHARS;
        attachments.push({
          id: `${m.uuid ?? messages.length}-a${k}`,
          name: a.file_name || `attachment-${k + 1}.txt`,
          kind: "text",
          mime: a.file_type || "text/plain",
          size: a.file_size ?? a.extracted_content.length,
          text: truncated ? a.extracted_content.slice(0, ATTACHMENT_MAX_CHARS) : a.extracted_content,
          ...(truncated ? { truncated } : {}),
        });
      }
      if (!content && !attachments.length) continue;
      const message: Message = {
        id: m.uuid ?? `${messages.length}`,
        role,
        content,
        createdAt: toMs(m.created_at) ?? created,
      };
      if (reasoning) message.reasoning = reasoning;
      if (attachments.length) message.attachments = attachments;
      messages.push(message);
    }
    if (!messages.length) {
      result.empty++;
      return;
    }
    const chat: Chat = {
      id: `claude-${c.uuid}`.slice(0, 200),
      title: chatTitle(c.name, i),
      messages,
      createdAt: created || messages[0].createdAt,
      updatedAt: toMs(c.updated_at) ?? messages[messages.length - 1].createdAt,
      source: "claude",
    };
    result.chats.push(chat);
    result.messages += messages.length;
  });
  return result;
}
