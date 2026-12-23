"use client";

import { Save, WifiOff, X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { exportAllChats } from "@/lib/files";
import { CANT_SAVE_FILE } from "@/lib/messages";
import { closeNote, holdNote, note, useNotices, useOnline } from "@/lib/notices";

function Bar({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div role="alert" className="flex shrink-0 items-center gap-2.5 bg-amber-500/12 px-5 py-2 text-sm">
      <span className="shrink-0 text-amber-700 dark:text-amber-400">{icon}</span>
      <p className="min-w-0 flex-1">{children}</p>
      {action}
    </div>
  );
}

/**
 * Standing problems, as bars across the top of the chat: they stay until the problem is gone.
 * `remote` is the provider's name when its server is out on the internet, else null.
 */
export function NoticeBars({ remote }: { remote: string | null }) {
  const { standing } = useNotices();
  const online = useOnline();
  return (
    <>
      {standing.includes("storage") && (
        <Bar
          icon={<Save className="size-4" />}
          action={
            <Button variant="outline" size="sm" className="shrink-0" onClick={() => exportAllChats().catch(() => note(CANT_SAVE_FILE))}>
              Export chats
            </Button>
          }
        >
          Chat has run out of room to save, so new messages won’t be kept when you close it. Export your chats, then
          delete some to make room.
        </Bar>
      )}
      {!online && remote && (
        <Bar icon={<WifiOff className="size-4" />}>
          You’re offline. {remote} can’t be reached until you’re back.
        </Bar>
      )}
    </>
  );
}

/** Notes about something that just happened, in the chat's top corner; each leaves by itself. */
export function Notes() {
  const { notes } = useNotices();
  if (!notes.length) return null;
  return (
    <div className="pointer-events-none absolute top-[60px] right-4 z-30 flex flex-col items-end gap-2">
      {notes.map((n) => (
        <div
          key={n.id}
          role="status"
          onPointerEnter={() => holdNote(n.id, true)}
          onPointerLeave={() => holdNote(n.id, false)}
          onFocus={() => holdNote(n.id, true)}
          onBlur={() => holdNote(n.id, false)}
          className="pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-xl bg-popover py-2 pr-2 pl-3.5 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10"
        >
          <span className="line-clamp-4 min-w-0 text-pretty wrap-anywhere">{n.text}</span>
          {n.action && (
            <button
              className="shrink-0 rounded font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              onClick={() => {
                n.action?.run();
                closeNote(n.id);
              }}
            >
              {n.action.label}
            </button>
          )}
          <button
            aria-label="Dismiss"
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-faint outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={() => closeNote(n.id)}
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
