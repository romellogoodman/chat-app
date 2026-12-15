// The OpenAI-compatible wire format, shared by the browser and the /api proxy routes.

export function joinUrl(baseUrl: string, path: string) {
  return baseUrl.replace(/\/+$/, "") + path;
}

export function authHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/** `name` is a display name, when the server gives one (Anthropic does). `loaded`: in the server's
 *  memory now, where the server can say (LM Studio, Ollama). */
export type ModelInfo = { id: string; name?: string; loaded?: boolean };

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

/** The ids in memory, from either server's answer. */
export function parseLoaded(json: unknown): string[] {
  const j = json as { data?: { id?: string; state?: string }[]; models?: { name?: string; model?: string }[] };
  if (Array.isArray(j?.data)) return j.data.filter((m) => m.state === "loaded" && m.id).map((m) => m.id!);
  if (Array.isArray(j?.models)) return j.models.map((m) => m.model ?? m.name ?? "").filter(Boolean);
  return [];
}

/** Marks the loaded ones. Best effort: a server that doesn't answer leaves the list as it was. */
export async function withLoaded(models: ModelInfo[], provider: string, baseUrl: string): Promise<ModelInfo[]> {
  const url = loadedUrl(provider, baseUrl);
  if (!url) return models;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return models;
    const loaded = new Set(parseLoaded(await res.json()));
    return models.map((m) => (loaded.has(m.id) ? { ...m, loaded: true } : m));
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
    .map((m) => ({ id: String((m as { id?: string; name?: string }).id ?? (m as { name?: string }).name ?? "") }))
    .filter((m) => m.id)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** A readable message from a failed response. */
export async function errorText(res: Response) {
  const text = await res.text().catch(() => "");
  try {
    const json = JSON.parse(text);
    const msg = json?.error?.message ?? json?.error ?? json?.message;
    if (msg) return `${res.status}: ${typeof msg === "string" ? msg : JSON.stringify(msg)}`;
  } catch {}
  return `${res.status} ${res.statusText}${text ? `: ${text.slice(0, 300)}` : ""}`;
}
