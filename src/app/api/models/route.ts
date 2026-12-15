import { authHeaders, errorText, joinUrl, parseModels, withLoaded } from "@/lib/openai";
import { cantReach, fetchFailure, NO_PROXY } from "@/lib/messages";
import { badBaseUrl, proxyEnabled } from "@/lib/proxy";

export async function POST(req: Request) {
  if (!proxyEnabled()) return Response.json({ error: NO_PROXY }, { status: 403 });
  const { baseUrl, apiKey = "", provider = "" } = await req.json();
  const bad = badBaseUrl(baseUrl);
  if (bad) return Response.json({ error: bad }, { status: 400 });
  try {
    const res = await fetch(joinUrl(baseUrl, "/models"), {
      headers: authHeaders(apiKey),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return Response.json({ error: await errorText(res) }, { status: 502 });
    return Response.json({ models: await withLoaded(parseModels(await res.json()), String(provider), baseUrl) });
  } catch (e) {
    return Response.json({ error: cantReach(baseUrl, fetchFailure(e)) }, { status: 502 });
  }
}
