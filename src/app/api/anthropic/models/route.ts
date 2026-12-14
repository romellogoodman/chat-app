import { anthropicClient, errorMessage, fetchModels } from "@/lib/anthropic";
import { proxyEnabled, serverCredentialsAllowed } from "@/lib/proxy";

export async function POST(req: Request) {
  if (!proxyEnabled()) return Response.json({ error: "Proxy is off on this server" }, { status: 403 });
  const { apiKey = "" } = await req.json();
  if (!apiKey && !serverCredentialsAllowed()) return Response.json({ error: "Add your Anthropic API key." }, { status: 400 });
  try {
    return Response.json({ models: await fetchModels(anthropicClient(apiKey, false)) });
  } catch (e) {
    return Response.json({ error: errorMessage(e, !apiKey) }, { status: 502 });
  }
}
