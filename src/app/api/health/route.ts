import { connection } from "next/server";
import { proxyEnabled } from "@/lib/proxy";

export async function GET() {
  await connection(); // answer per request, not from a build-time snapshot
  return Response.json({ chatApp: true, proxy: proxyEnabled() });
}
