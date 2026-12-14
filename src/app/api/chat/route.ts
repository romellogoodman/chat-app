import { authHeaders, errorText, joinUrl } from "@/lib/openai";
import { badBaseUrl, proxyEnabled } from "@/lib/proxy";

// Forwards one chat-completions request and pipes the answer straight back: an SSE stream when the
// caller asked for one, JSON when it didn't.
export async function POST(req: Request) {
  if (!proxyEnabled()) return Response.json({ error: "Proxy is off on this server" }, { status: 403 });
  const { baseUrl, apiKey = "", body } = await req.json();
  const bad = badBaseUrl(baseUrl);
  if (bad) return Response.json({ error: bad }, { status: 400 });
  let upstream: Response;
  try {
    upstream = await fetch(joinUrl(baseUrl, "/chat/completions"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(apiKey) },
      body: JSON.stringify(body),
      signal: req.signal,
    });
  } catch (e) {
    return Response.json({ error: `Couldn't reach ${baseUrl}: ${(e as Error).message}` }, { status: 502 });
  }
  if (!upstream.ok || !upstream.body) {
    return Response.json({ error: await errorText(upstream) }, { status: 502 });
  }
  if (!body?.stream) return new Response(upstream.body, { headers: { "Content-Type": "application/json" } });
  return new Response(upstream.body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" },
  });
}
