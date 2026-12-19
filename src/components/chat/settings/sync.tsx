"use client";
// Settings › Chats › Sync (the Mac app only): the person's own Postgres, which several Macs share.
// The connection string goes straight to the app (desktop/lib/sync-main.mjs) and never comes back
// to the page; the page only sees the status.
import { useEffect, useState } from "react";
import { bridgeText } from "@/lib/messages";
import { cn } from "@/lib/utils";
import type { SyncStatus } from "../../../../desktop/bridge";
import { button, field, type RowSpec } from "./ui";

type Busy = "test" | "connect" | "now" | "disconnect" | null;
type Note = { text: string; error?: boolean } | null;

const HINT =
  "Paste a Postgres connection string to keep chats, projects and pictures in step across your Macs. " +
  "The database holds a full copy; a database or user just for Chat is best.";

/** "just now", "5 minutes ago", "3 hours ago", else the date. */
function ago(at: number, now: number) {
  const s = Math.max(0, now - at) / 1000;
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} ${m === 1 ? "minute" : "minutes"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  return `on ${new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

export function useSyncRows(): RowSpec[] {
  const [sync] = useState(() => (typeof window === "undefined" ? undefined : window.chatAppDesktop?.sync));
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [note, setNote] = useState<Note>(null);
  // The clock, read after load and every half minute, for "Synced 2 minutes ago".
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (!sync?.status) return;
    let live = true;
    const show = (s: SyncStatus) => {
      if (!live) return;
      setStatus(s);
      setNow(Date.now());
    };
    void sync.status().then(show, () => {});
    const off = sync.onStatus?.(show);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      live = false;
      off?.();
      clearInterval(tick);
    };
  }, [sync]);

  if (!sync?.status || !sync.connect || !status) return [];

  const run = async (kind: Exclude<Busy, null>, task: () => Promise<unknown>, done?: string) => {
    setBusy(kind);
    setNote(null);
    try {
      await task();
      if (done) setNote({ text: done });
    } catch (e) {
      setNote({ text: bridgeText(e), error: true });
    } finally {
      setBusy(null);
    }
  };

  if (status.state === "off") {
    const ok = /^postgres(ql)?:\/\/\S+$/i.test(url.trim());
    return [
      {
        id: "sync",
        sub: "Sync",
        label: "Sync with your own database",
        hint: HINT,
        keywords: "sync postgres postgresql database connection string backup macs share cloud",
        note: note?.text,
        noteTone: note?.error ? "error" : "ok",
        below: (
          <form
            className="flex flex-wrap items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (ok && !busy) void run("connect", async () => {
                await sync.connect(url.trim());
                setUrl("");
              });
            }}
          >
            <input
              type="password"
              aria-label="Postgres connection string"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="postgresql://user:password@host:5432/database"
              autoComplete="off"
              spellCheck={false}
              className={cn(field, "min-w-0 flex-1 basis-64 font-mono text-[13px]")}
            />
            <button
              type="button"
              disabled={!ok || busy !== null}
              onClick={() => run("test", () => sync.test(url.trim()), "The database answered. Connect to start syncing.")}
              className={button}
            >
              {busy === "test" ? "Testing…" : "Test"}
            </button>
            <button type="submit" disabled={!ok || busy !== null} className={button}>
              {busy === "connect" ? "Connecting…" : "Connect"}
            </button>
          </form>
        ),
      },
    ];
  }

  const when =
    status.state === "syncing"
      ? "Syncing…"
      : status.lastSyncedAt && now
        ? `Synced ${ago(status.lastSyncedAt, now)}`
        : status.state === "ok"
          ? "Synced"
          : "Not synced yet";
  const error = status.state === "error" ? status.error : null;
  return [
    {
      id: "sync",
      sub: "Sync",
      label: status.host ? `Syncing with ${status.host}` : "Syncing with your database",
      hint: `${when}. Chats, projects and pictures are kept in step with your other Macs; this Mac keeps its own copy.`,
      keywords: "sync postgres postgresql database connection backup macs share cloud disconnect",
      note: note?.text ?? error ?? undefined,
      noteTone: note ? (note.error ? "error" : "ok") : "error",
      control: (
        <>
          <button
            type="button"
            disabled={busy !== null || status.state === "syncing"}
            onClick={() => run("now", () => sync.now())}
            className={button}
          >
            Sync now
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => run("disconnect", () => sync.disconnect())}
            className={button}
          >
            {busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
          </button>
        </>
      ),
    },
  ];
}
