"use client";
// Talks to the model, either through this app's /api routes or straight from the browser.
import { authHeaders, errorText, joinUrl, parseModels, withLoaded, type ModelInfo } from "./openai";
import type { ChatMessage } from "./attachments";
import { APP_SERVER_DOWN, cantReach, serverError } from "./messages";
import { noteModelLimits } from "./context";
import type { MessagePart, Settings } from "./types";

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

/** The server's models. Each reading also records the context lengths the server reports
 *  (src/lib/context.ts), which stand in where the person has set none. */
export async function listModels(settings: Settings): Promise<ModelInfo[]> {
  const models = await readModels(settings);
  noteModelLimits(settings, models);
  return models;
}

async function readModels(settings: Settings): Promise<ModelInfo[]> {
  if (settings.provider === "anthropic") {
    const { anthropicModels } = await import("./anthropic");
    return anthropicModels(settings.apiKey, await viaServer(settings));
  }
  if (await viaServer(settings)) {
    const res = await fetch("/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: settings.baseUrl, apiKey: settings.apiKey, provider: settings.provider }),
    }).catch(() => {
      throw new Error(APP_SERVER_DOWN);
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || serverError(res.status, "", "Chat's own server"));
    return json.models;
  }
  // From the browser a failed fetch says only "Failed to fetch": say what it means instead.
  const res = await fetch(joinUrl(settings.baseUrl, "/models"), { headers: authHeaders(settings.apiKey) }).catch(() => {
    throw new Error(cantReach(settings.baseUrl, "browser", settings.provider));
  });
  if (!res.ok) throw new Error(await errorText(res));
  return withLoaded(parseModels(await res.json()), settings.provider, settings.baseUrl);
}

/** What a reply holds so far: its whole text and thinking, not just the newest piece, and its parts
 *  in order when it called a tool. */
export type ReplySoFar = { content: string; reasoning: string; parts?: MessagePart[] };

/** `answerOnly` (the side chat): words and nothing else. In Tools mode the request starts as a
 *  chat's does, with its prompt and tool definitions, but no tool may be called or run. */
export type StreamOptions = { answerOnly?: boolean };

/** Streams a reply, calling `onUpdate` with all of it so far. The model libraries (the AI SDK,
 *  Anthropic's SDK) load on the first call: they're a third of the page's JavaScript otherwise. */
export async function streamChat(
  settings: Settings,
  messages: ChatMessage[],
  onUpdate: (reply: ReplySoFar) => void,
  signal: AbortSignal,
  options?: StreamOptions,
) {
  const { streamChat } = await import("./stream");
  return streamChat(settings, messages, onUpdate, signal, options);
}

/** Starts loading the model libraries before they're needed (once the page is idle). */
export function preloadStream() {
  void import("./stream");
}
