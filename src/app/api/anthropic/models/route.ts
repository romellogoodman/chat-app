import { anthropicClient, errorMessage, fetchModels } from "@/lib/anthropic";
import { NO_ANTHROPIC_KEY, NO_PROXY } from "@/lib/messages";
import { proxyEnabled, serverCredentialsAllowed } from "@/lib/proxy";

export async function POST(req: Request) {
  if (!proxyEnabled()) return Response.json({ error: NO_PROXY }, { status: 403 });
  const { apiKey = "" } = await req.json();
  if (!apiKey && !serverCredentialsAllowed()) return Response.json({ error: NO_ANTHROPIC_KEY }, { status: 400 });
  try {
    return Response.json({ models: await fetchModels(anthropicClient(apiKey, false)) });
  } catch (e) {
    return Response.json({ error: errorMessage(e, !apiKey) }, { status: 502 });
  }
}
