"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useStore } from "@/lib/store";
import { localTranscriber, pickDictation } from "@/lib/transcribe";
import { Composer } from "./composer";

/**
 * Quick entry (desktop): the composer alone, in the app's frameless floating window. Enter hands
 * the words to the main window, which starts a new chat and sends them, or sends them to a recent
 * chat picked in the box; Esc hides the window. Every time the box opens it is back on New chat.
 * The website has no use for it and goes to the app's home.
 */
export function QuickEntry() {
  const { settings } = useStore();
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [localVoice, setLocalVoice] = useState<Awaited<ReturnType<typeof localTranscriber>> | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // The newest plain chats, asked of the app each time the box is shown, and the one picked
  // ("": a new chat).
  const [recent, setRecent] = useState<{ id: string; title: string }[]>([]);
  const [to, setTo] = useState("");
  const sending = useRef(false);
  const chat = recent.find((c) => c.id === to);

  const list = () =>
    window.chatAppDesktop?.quickRecentChats?.().then(
      (chats) => {
        setRecent(chats);
        // A picked chat that has left the list isn't shown any more, so don't send to it.
        setTo((id) => (chats.some((c) => c.id === id) ? id : ""));
      },
      () => setRecent([]),
    );

  useEffect(() => {
    const desktop = window.chatAppDesktop;
    if (!desktop?.quickSubmit) {
      window.location.replace("/");
      return;
    }
    localTranscriber().then(setLocalVoice);
    const reset = () => {
      setTo("");
      void list();
    };
    reset();
    // Back to New chat as it hides too, so the last pick never shows for a moment on the way back.
    const onHide = () => {
      if (document.visibilityState === "hidden") setTo("");
    };
    document.addEventListener("visibilitychange", onHide);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) desktop.quickHide?.();
    };
    window.addEventListener("keydown", onKey);
    // Each time it's shown: the field is ready to type into, last words selected.
    const off = desktop.onQuickShown?.(() => {
      reset();
      const field = box.current?.querySelector("textarea");
      field?.focus();
      field?.select();
    });
    // The window is as tall as the card (and its notice).
    const resize = new ResizeObserver(() => desktop.quickResize?.(box.current?.offsetHeight ?? 0));
    if (box.current) resize.observe(box.current);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onHide);
      off?.();
      resize.disconnect();
    };
  }, []);

  return (
    <div ref={box} className="quick-entry p-5">
      <Composer
        value={text}
        onChange={setText}
        onSend={() => {
          const words = text.trim();
          if (!words || sending.current) return false;
          setNotice(null);
          if (!chat) {
            window.chatAppDesktop?.quickSubmit?.(words);
            setText("");
            return true;
          }
          // The words stay in the box until the app says the chat took them.
          sending.current = true;
          window.chatAppDesktop
            ?.quickReply?.(chat.id, words)
            .then(
              (sent) => {
                if (sent) return setText("");
                setTo("");
                setNotice("That chat was deleted. Press Return to start a new chat with your words.");
                void list();
              },
              () => setNotice("Chat couldn't send that. Press Return to try again."),
            )
            .finally(() => (sending.current = false));
          return false;
        }}
        onStop={() => {}}
        status="ready"
        placeholder={chat ? `Reply in “${chat.title}”` : "Ask anything"}
        dictation={pickDictation(settings, localVoice)}
        onNotice={setNotice}
        controls={
          <>
            {recent.length > 0 && (
              <label className="flex min-w-0 items-center pl-[9px]">
                <span className="text-faint">To</span>
                <span className="relative flex min-w-0 items-center">
                  <select
                    value={chat?.id ?? ""}
                    onChange={(e) => {
                      setTo(e.target.value);
                      setNotice(null);
                      box.current?.querySelector("textarea")?.focus();
                    }}
                    className="h-8 max-w-[260px] min-w-0 cursor-default appearance-none truncate rounded-lg bg-transparent pr-6 pl-1.5 text-foreground outline-none [field-sizing:content] hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <option value="">New chat</option>
                    {recent.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                  <ChevronDown aria-hidden className="pointer-events-none absolute right-1.5 size-3.5" />
                </span>
              </label>
            )}
            <span className="truncate pl-[9px] text-xs text-faint">
              {chat ? "Return replies there" : "Return starts a new chat"} · Esc closes
            </span>
          </>
        }
      />
      {notice && <p className="mt-2 px-[18px] text-xs text-destructive">{notice}</p>}
    </div>
  );
}
