"use client";
import { useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { localTranscriber, pickDictation } from "@/lib/transcribe";
import { Composer } from "./composer";

/**
 * Quick entry (desktop): the composer alone, in the app's frameless floating window. Enter hands
 * the words to the main window, which starts a new chat and sends them; Esc hides the window.
 * The website has no use for it and goes to the app's home.
 */
export function QuickEntry() {
  const { settings } = useStore();
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [localVoice, setLocalVoice] = useState<Awaited<ReturnType<typeof localTranscriber>> | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const desktop = window.chatAppDesktop;
    if (!desktop?.quickSubmit) {
      window.location.replace("/");
      return;
    }
    localTranscriber().then(setLocalVoice);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) desktop.quickHide?.();
    };
    window.addEventListener("keydown", onKey);
    // Each time it's shown: the field is ready to type into, last words selected.
    const off = desktop.onQuickShown?.(() => {
      const field = box.current?.querySelector("textarea");
      field?.focus();
      field?.select();
    });
    // The window is as tall as the card (and its notice).
    const resize = new ResizeObserver(() => desktop.quickResize?.(box.current?.offsetHeight ?? 0));
    if (box.current) resize.observe(box.current);
    return () => {
      window.removeEventListener("keydown", onKey);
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
          if (!words) return false;
          window.chatAppDesktop?.quickSubmit?.(words);
          setText("");
          setNotice(null);
          return true;
        }}
        onStop={() => {}}
        status="ready"
        placeholder="Ask anything"
        dictation={pickDictation(settings, localVoice)}
        onNotice={setNotice}
        controls={<span className="pl-[9px] text-xs text-faint">Return starts a new chat · Esc closes</span>}
      />
      {notice && <p className="mt-2 px-[18px] text-xs text-destructive">{notice}</p>}
    </div>
  );
}
