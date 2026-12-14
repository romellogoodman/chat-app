import { proxyEnabled } from "@/lib/proxy";
import { unavailable, whisper } from "../transcriber";

/** Loads the transcriber while the user starts talking; answers at once without waiting. */
export async function POST() {
  if (!proxyEnabled() || unavailable()) return Response.json({ ok: false });
  void whisper().warm().catch(() => {});
  return Response.json({ ok: true });
}
