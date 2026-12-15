// Claude through the official Anthropic SDK, from the browser or through this app's /api/anthropic
// routes. Both ends share the request shape and the stream reader, so the chat UI sees the same
// onDelta(text, kind) calls it gets from OpenAI-compatible servers.
import Anthropic from "@anthropic-ai/sdk";
import { BetaMessageStream } from "@anthropic-ai/sdk/lib/BetaMessageStream";
import { splitDataUrl, type ChatMessage } from "./attachments";
import { APP_SERVER_DOWN, NO_ANTHROPIC_KEY, serverError, withSaid } from "./messages";
import type { ModelInfo } from "./openai";

type StreamParams = Anthropic.Beta.Messages.MessageCreateParamsStreaming;

/** Models that take server-side refusal fallbacks: on a policy decline the API re-runs the turn on
 *  a fallback model inside the same stream. */
const FALLBACK_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Adaptive thinking runs on Claude 4.6 and later (Haiku from 5); older models reject it. */
function adaptiveThinking(model: string) {
  const m = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(model);
  if (!m) return false;
  const version = Number(m[2]) + Number(m[3] ?? 0) / 10;
  if (m[1] === "fable" || m[1] === "mythos") return true;
  return m[1] === "haiku" ? version >= 5 : version >= 4.6;
}

/** The Messages request for a chat: system messages go in `system`, the rest alternate. */
export function chatParams(model: string, messages: ChatMessage[]): StreamParams {
  const system = messages
    .filter((m) => m.role === "system" && m.content.trim())
    .map((m) => m.content)
    .join("\n\n");
  const params: StreamParams = {
    model,
    max_tokens: 64000,
    stream: true,
    messages: messages
      .filter((m) => (m.role === "user" || m.role === "assistant") && (m.content.trim() || m.images?.length))
      .map((m) => ({ role: m.role as "user" | "assistant", content: anthropicContent(m) })),
  };
  if (system) params.system = system;
  if (adaptiveThinking(model)) params.thinking = { type: "adaptive", display: "summarized" };
  if (FALLBACK_MODELS.has(model)) {
    params.betas = [FALLBACK_BETA];
    params.fallbacks = "default";
  }
  return params;
}

type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** Text alone, or image blocks (base64, from the attachments' data URLs) and then the text. */
function anthropicContent(m: ChatMessage): string | Anthropic.Beta.BetaContentBlockParam[] {
  const images = (m.images ?? []).map(splitDataUrl).filter((d) => d && IMAGE_TYPES.includes(d.mime));
  if (!images.length) return m.content;
  return [
    ...images.map((d) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: d!.mime as ImageType, data: d!.data },
    })),
    ...(m.content.trim() ? [{ type: "text" as const, text: m.content }] : []),
  ];
}

export function anthropicClient(apiKey: string | undefined, browser: boolean) {
  return new Anthropic({
    // No key on the server: the SDK falls back to ANTHROPIC_API_KEY or an `ant auth login` profile.
    ...(apiKey && { apiKey }),
    // The key is the user's own and stays in their localStorage; nothing else is exposed.
    ...(browser && { dangerouslyAllowBrowser: true }),
  });
}

export async function fetchModels(client: Anthropic): Promise<ModelInfo[]> {
  const models: ModelInfo[] = [];
  for await (const m of client.models.list()) {
    if (m.lifecycle !== "retired") models.push({ id: m.id, name: m.display_name });
  }
  return models;
}

/** A readable message from an SDK error. `noKey`: the request had no key of its own. */
export function errorMessage(e: unknown, noKey = false): string {
  if (noKey && !(e instanceof Anthropic.APIError)) return NO_ANTHROPIC_KEY;
  if (e instanceof Anthropic.APIConnectionTimeoutError)
    return "Chat couldn't reach Anthropic: it took too long to answer. Try again in a moment.";
  if (e instanceof Anthropic.APIConnectionError)
    return "Chat couldn't reach Anthropic. Check your internet connection, then try again.";
  if (e instanceof Anthropic.APIError) {
    // The same sentences as any other server (src/lib/messages.ts), with Anthropic named.
    if (typeof e.status === "number") return serverError(e.status, apiMessage(e), "Anthropic");
    return withSaid("Anthropic's reply stopped with an error. Try again.", apiMessage(e));
  }
  return (e as Error)?.message || String(e);
}

function apiMessage(e: InstanceType<typeof Anthropic.APIError>) {
  const body = e.error as { error?: { message?: string } } | undefined;
  return body?.error?.message ?? e.message;
}

/** Feeds a stream's text and summarized thinking to onDelta; throws on a refusal. */
export async function readMessageStream(
  stream: BetaMessageStream,
  onDelta: (text: string, kind: "content" | "reasoning") => void,
) {
  let wrote = false;
  for await (const event of stream) {
    if (event.type === "content_block_start" && event.content_block.type === "fallback" && wrote) {
      // A model declined mid-reply and another continues it: keep the parts apart.
      onDelta("\n\n", "content");
    }
    if (event.type !== "content_block_delta") continue;
    if (event.delta.type === "text_delta") {
      wrote = true;
      onDelta(event.delta.text, "content");
    } else if (event.delta.type === "thinking_delta") {
      onDelta(event.delta.thinking, "reasoning");
    }
  }
  const message = await stream.finalMessage();
  if (message.stop_reason === "refusal") {
    const details = message.stop_details;
    const why = details?.explanation || (details?.category ? `category: ${details.category}` : "");
    throw new Error(`Claude declined to answer this${why ? ` (${why})` : ""}. Try rephrasing, or another model.`);
  }
}

// --- Browser side: pick the route and call it. ---

export async function anthropicModels(apiKey: string, server: boolean): Promise<ModelInfo[]> {
  if (server) {
    const res = await fetch("/api/anthropic/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey }),
    }).catch(() => {
      throw new Error(APP_SERVER_DOWN);
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || serverError(res.status, "", "Chat's own server"));
    return json.models;
  }
  if (!apiKey) throw new Error(NO_ANTHROPIC_KEY);
  try {
    return await fetchModels(anthropicClient(apiKey, true));
  } catch (e) {
    throw new Error(errorMessage(e));
  }
}

export async function anthropicChat(
  apiKey: string,
  model: string,
  messages: ChatMessage[],
  onDelta: (text: string, kind: "content" | "reasoning") => void,
  signal: AbortSignal,
  server: boolean,
) {
  try {
    if (server) {
      const res = await fetch("/api/anthropic/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey, model, messages }),
        signal,
      }).catch((e) => {
        if (signal.aborted) throw e;
        throw new Error(APP_SERVER_DOWN);
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || serverError(res.status, "", "Chat's own server"));
      }
      if (!res.body) throw new Error("Anthropic sent nothing back. Try again.");
      await readMessageStream(BetaMessageStream.fromReadableStream(res.body), onDelta);
    } else {
      if (!apiKey) throw new Error(NO_ANTHROPIC_KEY);
      const stream = anthropicClient(apiKey, true).beta.messages.stream(chatParams(model, messages), { signal });
      await readMessageStream(stream, onDelta);
    }
  } catch (e) {
    // The chat screen treats an AbortError as Stop, not as a failure.
    if (signal.aborted) throw Object.assign(new Error("Stopped"), { name: "AbortError" });
    throw new Error(errorMessage(e));
  }
}
