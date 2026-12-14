// The OpenAI-compatible wire format, shared by the browser and the /api proxy routes.

export function joinUrl(baseUrl: string, path: string) {
  return baseUrl.replace(/\/+$/, "") + path;
}

export function authHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/** `name` is a display name, when the server gives one (Anthropic does). */
export type ModelInfo = { id: string; name?: string };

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
