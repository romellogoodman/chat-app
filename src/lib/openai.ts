// The OpenAI-compatible wire format, shared by the browser and the /api proxy routes.

export function joinUrl(baseUrl: string, path: string) {
  return baseUrl.replace(/\/+$/, "") + path;
}

export function authHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/** `name` is a display name, when the server gives one (Anthropic does). */
export type ModelInfo = { id: string; name?: string };

export function parseModels(json: unknown): ModelInfo[] {
  const data = (json as { data?: unknown; models?: unknown })?.data ?? (json as { models?: unknown })?.models;
  if (!Array.isArray(data)) return [];
  return data
    .map((m) => ({ id: String((m as { id?: string; name?: string }).id ?? (m as { name?: string }).name ?? "") }))
    .filter((m) => m.id)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Reads a chat-completions SSE stream, calling onDelta with each piece of text.
 * Handles `data: [DONE]`, partial lines across chunks, and reasoning fields some servers send.
 */
export async function readChatStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (text: string, kind: "content" | "reasoning") => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let json: {
        choices?: { delta?: { content?: string; reasoning_content?: string; reasoning?: string } }[];
        error?: { message?: string } | string;
      };
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      if (json.error) throw new Error(typeof json.error === "string" ? json.error : json.error.message || "Model error");
      const delta = json.choices?.[0]?.delta;
      if (!delta) continue;
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (reasoning) onDelta(reasoning, "reasoning");
      if (delta.content) onDelta(delta.content, "content");
    }
  }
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
