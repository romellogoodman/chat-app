"use client"; // Error boundaries must be Client Components.

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { exportAllChats } from "@/lib/files";

/** The whole screen failed to draw. The chats are in this browser's storage, not in the page, so
 *  they are still there: say so, and leave a way to get them out. */
export default function ScreenError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div role="alert" className="flex h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-center text-foreground">
      <div className="max-w-sm space-y-1.5">
        <h1 className="text-lg font-medium">Chat hit a problem</h1>
        <p className="text-sm text-muted-foreground">
          This screen couldn’t be drawn. Your saved chats haven’t been touched. If it keeps happening, export them
          and reload.
        </p>
      </div>
      <div className="flex gap-2">
        <Button onClick={() => retry()}>Try again</Button>
        <Button variant="outline" onClick={() => location.reload()}>
          Reload
        </Button>
        <Button variant="ghost" onClick={() => void exportAllChats()}>
          Export chats
        </Button>
      </div>
    </div>
  );
}
