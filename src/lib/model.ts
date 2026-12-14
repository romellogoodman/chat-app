"use client";
// OpenAI-compatible servers through the AI SDK, run in the page (and so in the desktop app's
// window). Requests go through this app's /api/chat when it forwards them, and straight to the
// model server otherwise, so the hosted site never needs a proxy.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ModelMessage } from "ai";
import type { ChatMessage } from "./attachments";
import type { Settings } from "./types";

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
      });
      if (res.ok) return res;
      // The proxy answers { error: "…" }; the provider reads errors as { error: { message } }.
      const json = await res.json().catch(() => ({}));
      return Response.json({ error: { message: json.error || res.statusText } }, { status: res.status });
    }
    try {
      return await fetch(input, { ...init, body: body ? JSON.stringify(body) : init?.body });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new Error(
        `Couldn't reach ${settings.baseUrl} from the browser. If it's a local server, allow this site's origin (Ollama: OLLAMA_ORIGINS; LM Studio: enable CORS).`,
      );
    }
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

/** Our messages as the AI SDK's: system text goes to `instructions`, pictures become image parts. */
export function modelMessages(messages: ChatMessage[]): { instructions?: string; messages: ModelMessage[] } {
  const system = messages
    .filter((m) => m.role === "system" && m.content.trim())
    .map((m) => m.content)
    .join("\n\n");
  const rest: ModelMessage[] = messages.flatMap((m): ModelMessage[] => {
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
