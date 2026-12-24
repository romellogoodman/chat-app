import { NextResponse, type NextRequest } from "next/server";
import { refused } from "@/lib/request-guard";

/** Runs before every /api route, so a new one is covered without doing anything. */
export function proxy(req: NextRequest) {
  if (refused(req.headers, !!process.env.VERCEL)) {
    return Response.json({ error: "Chat only answers its own pages." }, { status: 403 });
  }
  return NextResponse.next();
}

export const config = { matcher: "/api/:path*" };
