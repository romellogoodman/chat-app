"use client";
// Side chat: questions about the open chat that don't go into it. The model gets the chat as it
// stands, then the side questions and answers; nothing here goes into the chat or its requests. Kept
// in this window's memory only (never storage, Search or exports), so a reload forgets it.
import { useSyncExternalStore } from "react";
import { toChatMessage, type ChatMessage } from "./attachments";
import { streamChat, type ReplySoFar } from "./client";
import { messageTokens } from "./compact";
import { contextLength } from "./context";
import { settingsForChat } from "./memory";
import { NO_MODEL } from "./messages";
import { isLocalAddress } from "./notices";
import { chatHistory, fitRequest } from "./request";
import { getState, uid } from "./store";
import { needsModel, type Chat, type ChatSummary, type Message, type Project, type Settings } from "./types";

export type Side = {
  /** Question, answer, question, answer. */
  messages: Message[];
  /** What's typed in the side box. Not the chat's draft. */
  draft: string;
  /** waiting: asked, for its turn at the model. */
  status: "idle" | "waiting" | "replying";
  /** The oldest messages of the chat, summarized for this side chat alone when they didn't fit. */
  summary?: ChatSummary;
  /** Why the draft couldn't be asked. */
  problem?: string;
};

/** Said once, before the first side question the model reads. */
export const SIDE_NOTE =
  "(A side question about our conversation above. It won't be added to it. Answer in plain text, without widgets, ui blocks or tools.)";

const NAMED_TOOLS = 12;

/** "(Tools it ran: read a.ts, bash npm test)", or "" when it ran none. */
function toolNote(m: Message) {
  const ran = (m.steps ?? []).flatMap((s) => {
    if (s.type !== "tool") return [];
    const on = s.args?.path ?? s.args?.command;
    return [typeof on === "string" ? `${s.name} ${on.split("\n")[0].slice(0, 60)}` : s.name];
  });
  if (!ran.length) return "";
  const more = ran.length - NAMED_TOOLS;
  return `(Tools it ran: ${ran.slice(0, NAMED_TOOLS).join(", ")}${more > 0 ? `, and ${more} more` : ""})`;
}

/** An agent chat as plain messages: what was said, with a short mention of the tools. */
export function agentMessages(messages: Message[]): Message[] {
  return messages.flatMap((m) => {
    const content = [m.content, m.role === "assistant" ? toolNote(m) : ""].filter((t) => t.trim()).join("\n\n");
    if (!content && !m.attachments?.length) return [];
    const { id, role, createdAt, attachments, model } = m;
    return [{ id, role, content, createdAt, ...(attachments && { attachments }), ...(model && { model }) }];
  });
}

/** The side questions that got an answer, each followed by it. */
export function answered(messages: Message[]) {
  const out: Message[] = [];
  for (let i = 0; i + 1 < messages.length; i += 2) if (messages[i + 1].content) out.push(messages[i], messages[i + 1]);
  return out;
}

/** What "Continue in a new chat" takes along: the answered questions, with no widget to appear in
 *  an answer that showed none here. */
export function sideToKeep(messages: Message[]) {
  return answered(messages).map((m) => (m.role === "assistant" ? { ...m, content: plainFences(m.content) } : m));
}

/** The side chat as the model reads it, ending with the question being asked: the earlier answered
 *  ones, oldest dropped first past `room` tokens. */
export function sideTurns(before: Message[], question: Message, room: number): ChatMessage[] {
  const turns = [...answered(before), question].map((m) => {
    const { role, content } = toChatMessage(m);
    return { role, content };
  });
  let tokens = turns.reduce((n, t) => n + messageTokens(t), 0);
  while (turns.length > 1 && tokens > room) tokens -= turns.splice(0, 2).reduce((n, t) => n + messageTokens(t), 0);
  turns[0] = { ...turns[0], content: `${SIDE_NOTE}\n\n${turns[0].content}` };
  return turns;
}

/** `a` then `b`, with neighbours from the same side made one: some chat templates refuse two
 *  questions in a row. */
export function joinTurns(a: ChatMessage[], b: ChatMessage[]) {
  const out = [...a];
  for (const next of b) {
    const last = out.at(-1);
    if (last?.role !== next.role || next.role === "system") {
      out.push(next);
      continue;
    }
    const images = [...(last.images ?? []), ...(next.images ?? [])];
    out[out.length - 1] = {
      role: last.role,
      content: [last.content, next.content].filter(Boolean).join("\n\n"),
      ...(images.length && { images }),
    };
  }
  return out;
}

/** Side replies draw no widgets: a fence that would become one stays a code block. */
export function plainFences(text: string) {
  return text
    .replace(/^([ \t]*(?:`{3,}|~{3,}))[ \t]*ui\b.*$/gm, "$1text")
    .replace(/^([ \t]*(?:`{3,}|~{3,}))[ \t]*(?:json)?[ \t]*(?=\n\s*\{\s*"type"\s*:\s*"(?:variants|choices|chart|steps)")/gm, "$1text");
}

/** The whole request for a side question. `summary`: the side chat's own, if it has had to make
 *  one; a new one is handed to `onSummary` and never saved on the chat. */
export async function sideRequest({
  chat,
  project,
  settings,
  before,
  question,
  summary,
  signal,
  onSummary,
}: {
  chat: Chat;
  project: Project | undefined;
  settings: Settings;
  /** The side chat so far, without `question`. */
  before: Message[];
  question: Message;
  summary?: ChatSummary;
  signal: AbortSignal;
  onSummary?: (made: ChatSummary) => void;
}) {
  const messages = chat.agent ? agentMessages(chat.messages) : chat.messages;
  // Whichever summary reaches further into the chat.
  const covers = (s?: ChatSummary) => (s ? messages.findIndex((m) => m.id === s.upTo) : -1);
  const conversation = chatHistory(messages, covers(summary) > covers(chat.summary) ? summary : chat.summary, true);
  const turns = sideTurns(before, question, Math.floor(contextLength(settings) / 4));
  const main = await fitRequest({
    ...conversation,
    settings,
    project,
    extraTokens: turns.reduce((n, t) => n + messageTokens(t), 0),
    signal,
    onSummary,
  });
  // A reply still coming with nothing in it yet isn't sent, so it mustn't part two questions.
  const said = main.filter((m) => m.role !== "assistant" || m.content || m.reply);
  // Only a plain chat's own messages stay exactly as its requests have them.
  return chat.agent ? joinTurns([], [...said, ...turns]) : joinTurns(said, turns);
}

// --- The side chats of this window, and their replies. ---

const EMPTY: Side = { messages: [], draft: "", status: "idle" };
const sides = new Map<string, Side>();
const controllers = new Map<string, AbortController>();
/** Incognito chats that are gone: nothing more is ever kept for them. */
const forgotten = new Set<string>();
const listeners = new Set<() => void>();
let mainBusy: () => boolean = () => false;

export const getSide = (chatId: string) => sides.get(chatId) ?? EMPTY;

function put(chatId: string, change: Partial<Side>) {
  if (forgotten.has(chatId)) return;
  sides.set(chatId, { ...getSide(chatId), ...change });
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export function useSide(chatId: string) {
  return useSyncExternalStore(subscribe, () => getSide(chatId), () => EMPTY);
}

/** The page's answer to "is a chat replying?". */
export function setMainBusy(busy: () => boolean) {
  mainBusy = busy;
}

export const setSideDraft = (chatId: string, draft: string) => put(chatId, { draft, problem: undefined });

export function askSide(chatId: string) {
  const { draft, status, messages } = getSide(chatId);
  const content = draft.trim();
  if (!content || status !== "idle") return;
  const { settings } = getState();
  if (needsModel(settings) && !settings.model) return put(chatId, { problem: NO_MODEL });
  const question: Message = { id: uid(), role: "user", content, createdAt: Date.now() };
  put(chatId, { messages: [...messages, question], draft: "", status: "waiting", problem: undefined });
  runWaiting();
}

/** Asks the last question again, after its reply failed or was stopped. */
export function retrySide(chatId: string) {
  const { messages, status } = getSide(chatId);
  if (status !== "idle" || messages.at(-1)?.role !== "assistant") return;
  put(chatId, { messages: messages.slice(0, -1), status: "waiting" });
  runWaiting();
}

export function stopSide(chatId: string) {
  const { status, messages, draft } = getSide(chatId);
  if (status === "replying") return controllers.get(chatId)?.abort();
  if (status !== "waiting") return;
  // Not asked yet: the words go back in the side box.
  const question = messages.at(-1)!.content;
  put(chatId, { messages: messages.slice(0, -1), status: "idle", draft: draft.trim() ? `${question}\n\n${draft}` : question });
}

/** An incognito chat is gone: so is its side chat, and any reply on its way to it. */
export function forgetSide(chatId: string) {
  forgotten.add(chatId);
  controllers.get(chatId)?.abort();
  if (sides.delete(chatId)) listeners.forEach((l) => l());
}

/** Sends the questions that can go now. A local server usually takes one request at a time, so there
 *  a side reply waits for the chat's, and for other side replies. */
export function runWaiting() {
  const waiting = [...sides]
    .filter(([, s]) => s.status === "waiting")
    .sort(([, a], [, b]) => a.messages.at(-1)!.createdAt - b.messages.at(-1)!.createdAt);
  for (const [chatId] of waiting) {
    if (isLocalAddress(getState().settings.baseUrl) && (mainBusy() || controllers.size)) return;
    if (getState().chats.some((c) => c.id === chatId)) void run(chatId);
  }
}

async function run(chatId: string) {
  const state = getState();
  const { chats, projects } = state;
  const chat = chats.find((c) => c.id === chatId)!;
  // An agent's own requests are pi's: there's no start to share with them, so no widget prompt.
  // An incognito chat's side chat carries no memory either.
  const own = settingsForChat(state.settings, chat.private);
  const settings: Settings = chat.agent ? { ...own, interactive: "off" } : own;
  const { messages, summary } = getSide(chatId);
  const before = messages.slice(0, -1);
  const question = messages.at(-1)!;
  const reply: Message = { id: uid(), role: "assistant", content: "", createdAt: Date.now(), model: settings.model };
  const controller = new AbortController();
  controllers.set(chatId, controller);
  put(chatId, { messages: [...messages, reply], status: "replying" });
  const edit = (change: Partial<Message>) =>
    put(chatId, { messages: getSide(chatId).messages.map((m) => (m.id === reply.id ? { ...m, ...change } : m)) });

  // As in `respond`: apply the newest text once per frame.
  let pending: ReplySoFar | null = null;
  let frame: number | null = null;
  const flush = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (!pending) return;
    const { content, reasoning } = pending;
    pending = null;
    edit({ content, ...(reasoning && { reasoning }) });
  };
  try {
    const request = await sideRequest({
      chat,
      project: projects.find((p) => p.id === chat.projectId),
      settings,
      before,
      question,
      summary,
      signal: controller.signal,
      onSummary: (made) => put(chatId, { summary: made }),
    });
    await streamChat(
      settings,
      request,
      (next) => {
        pending = next;
        if (typeof requestAnimationFrame === "undefined") flush();
        else frame ??= requestAnimationFrame(flush);
      },
      controller.signal,
      { answerOnly: true },
    );
    flush();
  } catch (e) {
    flush();
    if ((e as Error).name !== "AbortError" && !controller.signal.aborted) edit({ error: (e as Error).message });
  } finally {
    controllers.delete(chatId);
    put(chatId, { status: "idle" });
    runWaiting();
  }
}
