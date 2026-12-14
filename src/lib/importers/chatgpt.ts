// ChatGPT's data export (Settings › Data controls › Export): conversations.json is an array of
// conversations, each a tree of `mapping` nodes. Editing a message or regenerating a reply starts a
// branch; `current_node` is the leaf that was on screen, so walking its parents back to the root
// gives the thread as it was last seen. Only text the person and ChatGPT wrote is kept: system
// prompts, hidden context, tool calls and their output are left out.
import type { Chat, Message } from "../types";
import type { Imported } from "./shared";
import { chatTitle, emptyImport, toMs } from "./shared";

type Node = {
  id?: string;
  parent?: string | null;
  message?: {
    id?: string;
    author?: { role?: string };
    create_time?: number | null;
    content?: { content_type?: string; parts?: unknown[]; thoughts?: { summary?: string; content?: string }[] };
    metadata?: { model_slug?: string; is_visually_hidden_from_conversation?: boolean };
    recipient?: string;
  } | null;
};

type Conversation = {
  id?: string;
  conversation_id?: string;
  title?: string;
  create_time?: number;
  update_time?: number;
  current_node?: string;
  default_model_slug?: string;
  mapping?: Record<string, Node>;
};

export function isChatGPTExport(data: unknown): data is Conversation[] {
  const first = Array.isArray(data) ? data[0] : undefined;
  return !!first && typeof first === "object" && "mapping" in first && "current_node" in first;
}

/** The shown branch, root first. Guards against cycles and missing parents. */
function shownBranch(c: Conversation): Node[] {
  const mapping = c.mapping ?? {};
  const out: Node[] = [];
  const seen = new Set<string>();
  let id = c.current_node;
  while (id && mapping[id] && !seen.has(id)) {
    seen.add(id);
    out.push(mapping[id]);
    id = mapping[id].parent ?? undefined;
  }
  return out.reverse();
}

export function importChatGPT(data: Conversation[]): Imported {
  const result = emptyImport("ChatGPT");
  data.forEach((c, i) => {
    const sourceId = c.conversation_id ?? c.id;
    if (!sourceId || !c.mapping) {
      result.damaged.push({ title: chatTitle(c.title, i), reason: "no id or messages" });
      return;
    }
    const chatId = `chatgpt-${sourceId}`.slice(0, 200);
    const created = toMs(c.create_time) ?? 0;
    const messages: Message[] = [];
    // Thinking (o-series "thoughts") goes with the reply that follows it.
    let thinking: string[] = [];
    for (const node of shownBranch(c)) {
      const m = node.message;
      if (!m) continue;
      const role = m.author?.role;
      const type = m.content?.content_type;
      if (m.metadata?.is_visually_hidden_from_conversation) continue;
      if (role === "assistant" && type === "thoughts") {
        for (const t of m.content?.thoughts ?? []) {
          const text = [t.summary, t.content].filter(Boolean).join("\n\n").trim();
          if (text) thinking.push(text);
        }
        continue;
      }
      // Tool calls are assistant messages addressed to a tool; their output comes back as "tool".
      if (role === "tool" || (role === "assistant" && m.recipient && m.recipient !== "all")) {
        result.skippedParts++;
        continue;
      }
      if (role !== "user" && role !== "assistant") continue;
      if (type !== "text" && type !== "multimodal_text") {
        result.skippedParts++;
        continue;
      }
      const texts: string[] = [];
      for (const part of m.content?.parts ?? []) {
        if (typeof part === "string") {
          if (part.trim()) texts.push(part);
        } else result.skippedParts++; // pictures, files, audio
      }
      const content = texts.join("\n\n");
      if (!content.trim()) continue;
      const at = toMs(m.create_time) ?? created;
      const model = role === "assistant" ? (m.metadata?.model_slug ?? c.default_model_slug) : undefined;
      const last = messages[messages.length - 1];
      // A reply split around tool use reads as one reply.
      if (role === "assistant" && last?.role === "assistant") {
        last.content += `\n\n${content}`;
        if (thinking.length) last.reasoning = [last.reasoning, ...thinking].filter(Boolean).join("\n\n");
        thinking = [];
        continue;
      }
      const message: Message = { id: m.id ?? node.id ?? `${messages.length}`, role, content, createdAt: at };
      if (model) message.model = model;
      if (role === "assistant" && thinking.length) message.reasoning = thinking.join("\n\n");
      if (role === "assistant") thinking = [];
      messages.push(message);
    }
    if (!messages.length) {
      result.empty++;
      return;
    }
    const chat: Chat = {
      id: chatId,
      title: chatTitle(c.title, i),
      messages,
      createdAt: created || messages[0].createdAt,
      updatedAt: toMs(c.update_time) ?? messages[messages.length - 1].createdAt,
      source: "chatgpt",
    };
    result.chats.push(chat);
    result.messages += messages.length;
  });
  return result;
}
