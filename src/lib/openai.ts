// The OpenAI-compatible wire format, shared by the browser and the /api proxy routes.
import { serverError } from "./messages";

export function joinUrl(baseUrl: string, path: string) {
  return baseUrl.replace(/\/+$/, "") + path;
}

export function authHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/** `name` is a display name, when the server gives one (Anthropic does). `loaded`: in the server's
 *  memory now, where the server can say (LM Studio, Ollama). `context`: the model's context
 *  length in tokens, where the server reports one. */
export type ModelInfo = { id: string; name?: string; loaded?: boolean; context?: number };

/** A token count a server reported, or undefined if it isn't one. */
function tokens(n: unknown): number | undefined {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

/** Where a local server says which models are in memory, or null if this kind doesn't. These are
 *  the servers' own APIs, beside the OpenAI one: LM Studio's /api/v0/models, Ollama's /api/ps. */
export function loadedUrl(provider: string, baseUrl: string): string | null {
  const path = provider === "lmstudio" ? "/api/v0/models" : provider === "ollama" ? "/api/ps" : null;
  if (!path) return null;
  try {
    return new URL(baseUrl).origin + path;
  } catch {
    return null;
  }
}

/** The models in memory, from either server's answer, each with the context length it was loaded
 *  with (LM Studio's `loaded_context_length`, Ollama's `context_length`) when the server says. */
export function parseLoaded(json: unknown): { id: string; context?: number }[] {
  const j = json as {
    data?: { id?: string; state?: string; loaded_context_length?: unknown }[];
    models?: { name?: string; model?: string; context_length?: unknown }[];
  };
  if (Array.isArray(j?.data))
    return j.data
      .filter((m) => m.state === "loaded" && m.id)
      .map((m) => ({ id: m.id!, context: tokens(m.loaded_context_length) }));
  if (Array.isArray(j?.models))
    return j.models
      .map((m) => ({ id: m.model ?? m.name ?? "", context: tokens(m.context_length) }))
      .filter((m) => m.id);
  return [];
}

/** Marks the loaded ones, with the context length each was loaded with. Best effort: a server that doesn't answer leaves the list as it was. */
export async function withLoaded(models: ModelInfo[], provider: string, baseUrl: string): Promise<ModelInfo[]> {
  const url = loadedUrl(provider, baseUrl);
  if (!url) return models;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return models;
    const loaded = new Map(parseLoaded(await res.json()).map((m) => [m.id, m.context]));
    return models.map((m) => {
      if (!loaded.has(m.id)) return m;
      const context = loaded.get(m.id) ?? m.context;
      return { ...m, loaded: true, ...(context && { context }) };
    });
  } catch {
    return models;
  }
}

/** The models a chat can use: embedding models ("…embed…") only turn text into numbers. */
export function chatModels(models: ModelInfo[]) {
  return models.filter((m) => !/embed/i.test(m.id));
}

export function parseModels(json: unknown): ModelInfo[] {
  const data = (json as { data?: unknown; models?: unknown })?.data ?? (json as { models?: unknown })?.models;
  if (!Array.isArray(data)) return [];
  return data
    .map((m): ModelInfo => {
      // The limit, under the names servers use: OpenRouter `context_length`, oMLX and vLLM
      // `max_model_len`, Groq `context_window`.
      const o = m as { id?: string; name?: string; context_length?: unknown; max_model_len?: unknown; context_window?: unknown };
      const context = tokens(o.context_length) ?? tokens(o.max_model_len) ?? tokens(o.context_window);
      return { id: String(o.id ?? o.name ?? ""), ...(context && { context }) };
    })
    .filter((m) => m.id)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** A failed response in plain words, with the server's own message after (src/lib/messages.ts). */
export async function errorText(res: Response) {
  const text = await res.text().catch(() => "");
  let said = "";
  try {
    const json = JSON.parse(text);
    const msg = json?.error?.message ?? json?.error ?? json?.message;
    if (msg) said = typeof msg === "string" ? msg : JSON.stringify(msg);
  } catch {
    // Not JSON: an HTML error page says nothing a person can use.
    if (!/^\s*</.test(text)) said = text;
  }
  return serverError(res.status, said);
}
