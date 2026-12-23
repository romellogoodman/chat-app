"use client";
// A plain chat that no longer fits the model's context. Before a send that would not fit (system
// prompt + project + conversation + room for the reply), the same model summarizes the oldest
// messages; the summary is kept on the chat (Chat.summary) and from then on a send carries the
// system prompt, the summary, and the messages after it in full. The chat keeps every message as
// written: only what goes to the model changes. Agent chats are not touched (pi compacts its own).
import type { ChatMessage } from "./attachments";
import { streamChat } from "./client";
import { estimateTokens } from "./context";
import { hasWidgets, usesTools, widgetPrompt } from "./gen-ui/tools";
import { memoryBlock } from "./memory";
import type { Chat, ChatSummary, Message, Settings } from "./types";

/** A rough cost for one picture; servers count them differently and none says before a send. */
const IMAGE_TOKENS = 768;
/** The same for the controls of widgets on screen. */
const WIDGET_LIST_TOKENS = 150;

/** Messages that go to the model: a reply that failed with nothing written is left out. */
export function sendable(messages: Message[]) {
  return messages.filter((m) => !m.error || m.content);
}

/** The chat's summary and the messages after it; with no summary (or one whose last message is
 *  gone), every message. */
export function afterSummary(chat: Pick<Chat, "messages" | "summary">): { summary?: ChatSummary; messages: Message[] } {
  const messages = sendable(chat.messages);
  const at = chat.summary ? messages.findIndex((m) => m.id === chat.summary!.upTo) : -1;
  return at < 0 ? { messages } : { summary: chat.summary, messages: messages.slice(at + 1) };
}

/** The summary as the model reads it, in a system message after the system prompt. */
export function summaryText(summary: string) {
  return `Summary of the earlier part of this conversation (those messages are no longer included):\n\n${summary}`;
}

export function messageTokens(m: Pick<ChatMessage, "content" | "images">) {
  return estimateTokens(m.content) + 4 + (m.images?.length ?? 0) * IMAGE_TOKENS;
}

/** Tokens every send carries before the conversation: the system prompt, the person's memory and
 *  the widget prompt. */
export function promptTokens(settings: Pick<Settings, "systemPrompt" | "memory" | "interactive" | "provider">) {
  // The list of controls that goes with widgets on screen (bridge.ts) is a few short lines.
  const list = usesTools(settings) && hasWidgets() ? WIDGET_LIST_TOKENS : 0;
  return estimateTokens(settings.systemPrompt.trim()) + estimateTokens(memoryBlock(settings)) + estimateTokens(widgetPrompt(settings)) + list;
}

/** Where to cut `tokens` (one count per message, oldest first) so the messages from the returned
 *  index on take about half of `room`: half, so the next few turns fit without summarizing again.
 *  The newest message always stays, and the kept part starts at one of the person's messages.
 *  Returns `from` when there is nothing older to summarize. */
export function cutIndex(messages: Pick<ChatMessage, "role">[], tokens: number[], from: number, room: number) {
  const last = messages.length - 1;
  if (last <= from) return from;
  let cut = last;
  let kept = tokens[last];
  for (let i = last - 1; i >= from; i--) {
    if (kept + tokens[i] > room / 2) break;
    kept += tokens[i];
    cut = i;
  }
  while (cut < last && messages[cut].role !== "user") cut++;
  return cut;
}

/** The longest summary to ask for, in tokens. */
export function summaryRoom(room: number) {
  return Math.max(120, Math.min(1200, Math.floor(room / 4)));
}

/** Shortens the longest pieces (keeping each one's start and end) until all fit in `max` characters. */
function clip(pieces: string[], max: number) {
  const total = (cap: number) => pieces.reduce((n, p) => n + Math.min(p.length, cap), 0);
  if (total(Infinity) <= max) return pieces;
  // The longest a piece may stay so the whole fits, found by halving.
  let low = 0;
  let high = Math.max(...pieces.map((p) => p.length));
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (total(mid) <= max) low = mid;
    else high = mid;
  }
  const half = Math.floor(low / 2);
  return pieces.map((p) => (p.length <= low ? p : `${p.slice(0, half)}\n[…]\n${p.slice(p.length - half)}`));
}

/**
 * Asks the chat's model for a summary of `old` (and of `previous`, the summary those messages
 * followed). Throws if the request fails or comes back empty; the caller then sends as before.
 */
export async function summarize({
  settings,
  previous,
  old,
  maxTokens,
  context,
  signal,
}: {
  settings: Settings;
  previous?: string;
  old: ChatMessage[];
  /** The longest summary wanted. */
  maxTokens: number;
  /** The model's context length: the request itself has to fit. */
  context: number;
  signal: AbortSignal;
}) {
  const words = Math.round((maxTokens * 0.7) / 10) * 10;
  const ask =
    `Summarize the conversation below so it can go on without its full text. Keep what a reply later ` +
    `might need: facts, names, numbers, decisions, what the person asked for and prefers, any text or ` +
    `code still being worked on, and what is unfinished. Write plain notes, at most ${words} words. ` +
    `Only summarize: do not answer the conversation, and add nothing that was not said.`;
  const fixed = ask.length + (previous?.length ?? 0) + 200;
  const turns = clip(
    old.map((m) => {
      const pictures = m.images?.length ? `\n[${m.images.length === 1 ? "a picture" : `${m.images.length} pictures`}]` : "";
      return `${m.role === "user" ? "Person" : "Assistant"}: ${m.content}${pictures}`;
    }),
    Math.max(2000, (context - maxTokens - 256) * 4 - fixed),
  );
  const body = [
    ask,
    previous && `<earlier-summary>\n${previous}\n</earlier-summary>`,
    `<conversation>\n${turns.join("\n\n")}\n</conversation>`,
  ]
    .filter(Boolean)
    .join("\n\n");
  let text = "";
  await streamChat(
    // Plain text: no widgets, and nothing of the person's system prompt.
    { ...settings, interactive: "off" },
    [
      { role: "system", content: "You write short, faithful summaries of conversations." },
      { role: "user", content: body },
    ],
    (reply) => {
      text = reply.content;
    },
    signal,
  );
  text = text.trim();
  if (!text) throw new Error("The summary came back empty.");
  // A model that ran long: keep the start, which a summary front-loads.
  const most = maxTokens * 4 * 2;
  return text.length > most ? `${text.slice(0, most)}\n[…]` : text;
}

/** Tokens the conversation takes in the next send: the summary, if there is one, and the messages
 *  after it. Counted from lengths alone, so it is cheap enough to redo as a reply streams. */
export function conversationTokens(chat: Pick<Chat, "messages" | "summary">) {
  const { summary, messages } = afterSummary(chat);
  let n = summary ? estimateTokens(summaryText(summary.text)) + 4 : 0;
  for (const m of messages) {
    let chars = m.content.length;
    let images = 0;
    for (const a of m.attachments ?? []) {
      if (a.kind === "image") images++;
      else chars += (a.text?.length ?? 0) + a.name.length + 40;
    }
    n += Math.ceil(chars / 4) + 4 + images * IMAGE_TOKENS;
  }
  return n;
}
