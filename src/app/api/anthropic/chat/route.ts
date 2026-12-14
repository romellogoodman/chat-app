import { anthropicClient, chatParams, errorMessage } from "@/lib/anthropic";
import { proxyEnabled, serverCredentialsAllowed } from "@/lib/proxy";

// Streams one Claude reply. The body is the SDK's own event stream (toReadableStream), which the
// page reads back with BetaMessageStream.fromReadableStream.
export async function POST(req: Request) {
  if (!proxyEnabled()) return Response.json({ error: "Proxy is off on this server" }, { status: 403 });
  const { apiKey = "", model, messages } = await req.json();
  if (typeof model !== "string" || !model) return Response.json({ error: "Choose a Claude model." }, { status: 400 });
  if (!Array.isArray(messages)) return Response.json({ error: "Missing messages" }, { status: 400 });
  if (!apiKey && !serverCredentialsAllowed()) return Response.json({ error: "Add your Anthropic API key." }, { status: 400 });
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
