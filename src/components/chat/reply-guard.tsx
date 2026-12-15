"use client";

import { catchError, type ErrorInfo } from "next/error";
import type { ReactNode } from "react";

/** What stands in for a message that threw while drawing, so the rest of the chat stays up. */
function Fallback(_props: { children: ReactNode }, { retry }: ErrorInfo) {
  return (
    <p role="alert" className="py-2 text-sm text-muted-foreground">
      Chat couldn’t draw this message.{" "}
      <button
        className="rounded font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={() => retry()}
      >
        Try again
      </button>
    </p>
  );
}

/** One message's safety net: a reply that can't be drawn becomes a line, not a blank window. */
export const ReplyGuard = catchError(Fallback);
