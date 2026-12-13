import { authHeaders, errorText, joinUrl, parseModels } from "@/lib/openai";
import { badBaseUrl, proxyEnabled } from "@/lib/proxy";

export async function POST(req: Request) {
  if (!proxyEnabled()) return Response.json({ error: "Proxy is off on this server" }, { status: 403 });
  const { baseUrl, apiKey = "" } = await req.json();
  const bad = badBaseUrl(baseUrl);
  if (bad) return Response.json({ error: bad }, { status: 400 });
  try {
    const res = await fetch(joinUrl(baseUrl, "/models"), {
      headers: authHeaders(apiKey),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return Response.json({ error: await errorText(res) }, { status: 502 });
    return Response.json({ models: parseModels(await res.json()) });
  } catch (e) {
    return Response.json({ error: `Couldn't reach ${baseUrl}: ${(e as Error).message}` }, { status: 502 });
  }
}
