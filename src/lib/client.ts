"use client";
// Talks to the model, either through this app's /api routes or straight from the browser.
import { anthropicChat, anthropicModels } from "./anthropic";
import { authHeaders, errorText, joinUrl, parseModels, readChatStream, type ModelInfo } from "./openai";
import { openaiMessages, type ChatMessage } from "./attachments";
import { fillPrompt } from "./prompts";
import type { Settings } from "./types";

let proxyAvailable: Promise<boolean> | undefined;

/** Whether this server will forward requests (true on desktop and local runs, false on the hosted site). */
export function hasProxy() {
  proxyAvailable ??= fetch("/api/health")
    .then((r) => r.json())
    .then((j) => Boolean(j.proxy))
    .catch(() => false);
  return proxyAvailable;
}

export async function viaServer(settings: Settings) {
  if (settings.connection === "server") return true;
  if (settings.connection === "browser") return false;
  return hasProxy();
}

export async function listModels(settings: Settings): Promise<ModelInfo[]> {
  if (settings.provider === "anthropic") return anthropicModels(settings.apiKey, await viaServer(settings));
  if (await viaServer(settings)) {
    const res = await fetch("/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: settings.baseUrl, apiKey: settings.apiKey }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || res.statusText);
    return json.models;
  }
  const res = await fetch(joinUrl(settings.baseUrl, "/models"), { headers: authHeaders(settings.apiKey) });
  if (!res.ok) throw new Error(await errorText(res));
  return parseModels(await res.json());
}

export async function streamChat(
  settings: Settings,
  messages: ChatMessage[],
  onDelta: (text: string, kind: "content" | "reasoning") => void,
  signal: AbortSignal,
) {
  // Fill {{date}} and {{model}} in the system prompt at send time.
  messages = messages.map((m) => (m.role === "system" ? { ...m, content: fillPrompt(m.content, settings.model) } : m));
  if (settings.provider === "anthropic") {
    return anthropicChat(settings.apiKey, settings.model, messages, onDelta, signal, await viaServer(settings));
  }
  // No model: LM Studio and llama.cpp answer with the model they have loaded.
  const body = { ...(settings.model && { model: settings.model }), messages: openaiMessages(messages), stream: true };
  let res: Response;
  if (await viaServer(settings)) {
    res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: settings.baseUrl, apiKey: settings.apiKey, body }),
      signal,
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || res.statusText);
    }
  } else {
    try {
      res = await fetch(joinUrl(settings.baseUrl, "/chat/completions"), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(settings.apiKey) },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new Error(
        `Couldn't reach ${settings.baseUrl} from the browser. If it's a local server, allow this site's origin (Ollama: OLLAMA_ORIGINS; LM Studio: enable CORS).`,
      );
    }
    if (!res.ok) throw new Error(await errorText(res));
  }
  if (!res.body) throw new Error("Empty response");
  await readChatStream(res.body, onDelta);
}
