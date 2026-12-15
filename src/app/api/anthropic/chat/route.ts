import { anthropicClient, chatParams, errorMessage } from "@/lib/anthropic";
import { NO_ANTHROPIC_KEY, NO_MODEL, NO_PROXY } from "@/lib/messages";
import { proxyEnabled, serverCredentialsAllowed } from "@/lib/proxy";

// Streams one Claude reply. The body is the SDK's own event stream (toReadableStream), which the
// page reads back with BetaMessageStream.fromReadableStream.
export async function POST(req: Request) {
  if (!proxyEnabled()) return Response.json({ error: NO_PROXY }, { status: 403 });
  const { apiKey = "", model, messages } = await req.json();
  if (typeof model !== "string" || !model) return Response.json({ error: NO_MODEL }, { status: 400 });
  if (!Array.isArray(messages)) return Response.json({ error: "Chat sent a request with no messages in it. Try sending again." }, { status: 400 });
  if (!apiKey && !serverCredentialsAllowed()) return Response.json({ error: NO_ANTHROPIC_KEY }, { status: 400 });
  const stream = anthropicClient(apiKey, false).beta.messages.stream(chatParams(model, messages), {
    signal: req.signal,
  });
  try {
    // Wait for the response headers, so a bad key or model comes back as a readable error.
    await stream.withResponse();
  } catch (e) {
    return Response.json({ error: errorMessage(e, !apiKey) }, { status: 502 });
  }
  return new Response(stream.toReadableStream(), {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache, no-transform" },
  });
}
