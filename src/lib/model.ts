"use client";
// OpenAI-compatible servers through the AI SDK, run in the page (and so in the desktop app's
// window). Requests go through this app's /api/chat when it forwards them, and straight to the
// model server otherwise, so the hosted site never needs a proxy.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { AssistantModelMessage, ModelMessage } from "ai";
import type { ChatMessage } from "./attachments";
import { isToolPart, pageToolText, shownText, toolName } from "./gen-ui/parts";
import { APP_SERVER_DOWN, cantReach, serverError } from "./messages";
import { errorText } from "./openai";
import type { Message, Settings } from "./types";

/** A fetch for the provider: drops an empty model id (LM Studio and llama.cpp then answer with the
 *  loaded model) and, through the app, wraps the request for /api/chat. */
function modelFetch(settings: Settings, server: boolean): typeof fetch {
  return async (input, init) => {
    let body: Record<string, unknown> | undefined;
    if (typeof init?.body === "string") {
      body = JSON.parse(init.body);
      if (body && !body.model) delete body.model;
    }
    if (server) {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: settings.baseUrl, apiKey: settings.apiKey, body }),
        signal: init?.signal,
      }).catch((e) => {
        if ((e as Error).name === "AbortError") throw e;
        throw new Error(APP_SERVER_DOWN);
      });
      if (res.ok) return res;
      // The proxy answers { error: "…" }, already in plain words; the provider reads errors as
      // { error: { message } }.
      const json = await res.json().catch(() => ({}));
      const message = json.error || serverError(res.status, "", "Chat's own server");
      return Response.json({ error: { message } }, { status: res.status });
    }
    let res: Response;
    try {
      res = await fetch(input, { ...init, body: body ? JSON.stringify(body) : init?.body });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new Error(cantReach(settings.baseUrl, "browser", settings.provider));
    }
    if (res.ok) return res;
    // The same plain words the proxy would give (src/lib/openai.ts).
    return Response.json({ error: { message: await errorText(res) } }, { status: res.status });
  };
}

export function chatModel(settings: Settings, server: boolean) {
  const provider = createOpenAICompatible({
    name: settings.provider,
    baseURL: settings.baseUrl.replace(/\/+$/, ""),
    ...(settings.apiKey && !server && { apiKey: settings.apiKey }),
    fetch: modelFetch(settings, server),
  });
  return provider.chatModel(settings.model);
}

/** A reply that showed widgets, as the model sent it: text, then each widget as a tool call
 *  answered by a tool result, then whatever text came after. */
function toolTurns(reply: Message): ModelMessage[] {
  const out: ModelMessage[] = [];
  let content: Exclude<AssistantModelMessage["content"], string> = [];
  for (const p of reply.parts ?? []) {
    if (p.type === "text" && p.text.trim()) content.push({ type: "text", text: p.text });
    if (!isToolPart(p) || p.input === undefined) continue;
    const call = { toolCallId: p.toolCallId, toolName: toolName(p) };
    out.push({ role: "assistant", content: [...content, { type: "tool-call", ...call, input: p.input }] });
    // A widget answers with what the person did in it; a page tool (widgets_act) with what it did.
    const output = call.toolName.startsWith("show_")
      ? { type: "text" as const, value: shownText(reply, p) }
      : { type: "text" as const, value: pageToolText(p.output) };
    out.push({ role: "tool", content: [{ type: "tool-result", ...call, output }] });
    content = [];
  }
  if (content.length) out.push({ role: "assistant", content });
  return out;
}

/** Our messages as the AI SDK's: system text goes to `instructions`, pictures become image parts.
 *  With `tools`, replies that showed widgets go back as the tool calls they were. */
export function modelMessages(
  messages: ChatMessage[],
  tools = false,
): { instructions?: string; messages: ModelMessage[] } {
  const system = messages
    .filter((m) => m.role === "system" && m.content.trim())
    .map((m) => m.content)
    .join("\n\n");
  const rest: ModelMessage[] = messages.flatMap((m): ModelMessage[] => {
    if (m.role === "assistant" && tools && m.reply) return toolTurns(m.reply);
    if (m.role === "assistant") return m.content ? [{ role: "assistant", content: m.content }] : [];
    if (m.role !== "user") return [];
    if (!m.images?.length) return [{ role: "user", content: m.content }];
    return [
      {
        role: "user",
        content: [
          ...(m.content ? [{ type: "text" as const, text: m.content }] : []),
          ...m.images.map((url) => ({ type: "image" as const, image: url })),
        ],
      },
    ];
  });
  return { ...(system && { instructions: system }), messages: rest };
}
