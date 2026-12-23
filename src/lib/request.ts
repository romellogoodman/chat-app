// What a plain chat's request holds: the history the model reads, and the system text and summary in
// front of it, fitted to its context. Shared by the chat's own reply (`respond` in chat-app.tsx) and
// the side chat (./side-chat.ts), so both requests start the same and a local server can reuse its
// work on the first for the second.
import { toChatMessage, type ChatMessage } from "./attachments";
import { cutIndex, messageTokens, promptTokens, sendable, summarize, summaryRoom, summaryText } from "./compact";
import { contextLength, replyRoom } from "./context";
import { withWidgetChanges } from "./gen-ui/bridge";
import { historyText } from "./gen-ui/parts";
import { projectContext } from "./projects";
import type { ChatSummary, Message, Project, Settings } from "./types";

/** A plain chat's messages as the model reads them, and where its summary leaves off: `history`
 *  from `from` on goes in full. `peek`: leave the person's widget changes for the chat's own next
 *  turn to report. */
export function chatHistory(before: Message[], saved: ChatSummary | undefined, peek = false) {
  const visible = sendable(before);
  let history: ChatMessage[] = visible.map((m) => {
    const message = toChatMessage(m);
    if (m.role !== "assistant") return message;
    return { ...message, content: historyText(m, message.content), ...(m.parts && { reply: m }) };
  });
  // What the person changed in this chat's widgets since the last turn, in a few words.
  history = withWidgetChanges(history, before, peek);
  let summary = saved;
  const from = summary ? visible.findIndex((m) => m.id === summary!.upTo) + 1 : 0;
  if (!from) summary = undefined;
  return { visible, history, summary, from };
}

/** The messages to send: the system prompt, the project, the summary, then the recent messages.
 *  When they would not fit, the oldest are summarized first (src/lib/compact.ts). */
export async function fitRequest({
  settings,
  project,
  visible,
  history,
  summary,
  from,
  extraTokens = 0,
  signal,
  onSummarizing,
  onSummary,
}: ReturnType<typeof chatHistory> & {
  settings: Settings;
  project: Project | undefined;
  /** Tokens the caller adds after the history. */
  extraTokens?: number;
  signal: AbortSignal;
  onSummarizing?: (on: boolean) => void;
  onSummary?: (made: ChatSummary) => void;
}): Promise<ChatMessage[]> {
  const context = contextLength(settings);
  const summaryMessage = () => ({ role: "system", content: summaryText(summary!.text) });
  // The conversation as the project's budget counts it (src/lib/projects.ts).
  const counted = () => [...(summary ? [summaryMessage()] : []), ...history.slice(from)];
  // The project's instructions, and its files as far as the context allows (src/lib/context.ts).
  const plan = () => (project ? projectContext(project, settings, counted()).catch(() => null) : null);
  let planned = await plan();
  // The project's share is what it would send with the whole context to itself, so a long
  // chat gets summarized before it pushes pinned files out.
  const squeezed = planned?.items.some((i) => i.pinned && i.status !== "sent");
  const projectTokens =
    (squeezed && project ? await projectContext(project, settings, []).catch(() => null) : planned)?.tokens ?? 0;
  // Room for the conversation: what the prompts, the project and the reply leave, and never
  // less than a quarter of the context.
  const room =
    Math.max(Math.floor(context / 4), context - promptTokens(settings) - projectTokens - replyRoom(context)) -
    extraTokens;
  const tokens = history.map(messageTokens);
  const used = tokens.slice(from).reduce((n, t) => n + t, summary ? messageTokens(summaryMessage()) : 0);
  const cut = used > room ? cutIndex(history, tokens, from, room) : from;
  if (cut > from) {
    // Near full: the same model summarizes the oldest messages. If that fails the message
    // goes as it would have, whole conversation and all.
    onSummarizing?.(true);
    try {
      const text = await summarize({
        settings,
        previous: summary?.text,
        old: history.slice(from, cut),
        maxTokens: summaryRoom(room),
        context,
        signal,
      });
      summary = { text, upTo: visible[cut - 1].id, at: Date.now() };
      from = cut;
      onSummary?.(summary);
      planned = await plan();
    } catch (e) {
      if ((e as Error).name === "AbortError" || signal.aborted) throw e;
    } finally {
      onSummarizing?.(false);
    }
  }
  return [
    ...(settings.systemPrompt.trim() ? [{ role: "system", content: settings.systemPrompt.trim() }] : []),
    ...(planned?.text ? [{ role: "system", content: planned.text }] : []),
    ...(summary ? [summaryMessage()] : []),
    ...history.slice(from),
  ];
}
