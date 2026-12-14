"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type {} from "../../../desktop/bridge";
import { ChevronDown, ChevronUp, X } from "lucide-react";

/**
 * Desktop only: Edit › Find… (⌘F) searches the page with the app's find-in-page. Enter goes to the
 * next match, ⇧Enter the previous, Escape closes. `focusKey` changes when ⌘F is pressed again, to
 * bring the focus back here.
 */
export function FindBar({ focusKey, onClose }: { focusKey: number; onClose: () => void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ matches: number; active: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // The field mustn't find itself, so it's inert while a search runs (find-in-page skips inert
  // content). That, and the search itself, take the focus: it comes back with the result, caret
  // where it was.
  const release = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Typing searches once it pauses, so fewer keystrokes land while the field is inert.
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const settle = useCallback(() => {
    clearTimeout(release.current);
    const el = input.current;
    if (!el?.inert) return;
    const { selectionStart, selectionEnd } = el;
    el.inert = false;
    el.focus();
    el.setSelectionRange(selectionStart, selectionEnd);
  }, []);
  useEffect(
    () =>
      window.chatAppDesktop?.onFindResult?.((r) => {
        setResult(r);
        settle();
      }),
    [settle],
  );
  useEffect(
    () => () => {
      clearTimeout(release.current);
      clearTimeout(typing.current);
      window.chatAppDesktop?.stopFind?.();
    },
    [],
  );
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusKey]);

  const search = (query: string, opts?: { forward?: boolean; findNext?: boolean }) => {
    const desktop = window.chatAppDesktop;
    clearTimeout(typing.current);
    if (!query) {
      desktop?.stopFind?.();
      setResult(null);
      return;
    }
    const el = input.current;
    if (el) {
      el.inert = true;
      // No result comes for a search the app ignored; don't leave the field dead.
      release.current = setTimeout(settle, 1000);
    }
    desktop?.find?.(query, opts);
  };
  const type = (query: string) => {
    setText(query);
    clearTimeout(typing.current);
    if (!query) search("");
    else typing.current = setTimeout(() => search(query), 150);
  };
  const step = (forward: boolean) => search(text, { forward, findNext: true });

  return (
    <div
      role="search"
      className="absolute top-[60px] right-4 z-30 flex items-center gap-0.5 rounded-xl border bg-popover p-1 pl-2.5 text-sm shadow-sm"
    >
      <span className="flex h-7 w-44 items-center">
        <input
          ref={input}
          aria-label="Find in chat"
          value={text}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (text) step(!e.shiftKey);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="Find"
          spellCheck={false}
          className="h-full w-full bg-transparent outline-none placeholder:text-muted-foreground"
        />
      </span>
      <span className="min-w-12 px-1 text-right text-xs text-muted-foreground tabular-nums" aria-live="polite">
        {text && result ? (result.matches ? `${result.active} of ${result.matches}` : "None") : ""}
      </span>
      <button
        type="button"
        aria-label="Previous match"
        disabled={!result?.matches}
        onClick={() => step(false)}
        className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 [&_svg]:size-4"
      >
        <ChevronUp />
      </button>
      <button
        type="button"
        aria-label="Next match"
        disabled={!result?.matches}
        onClick={() => step(true)}
        className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 [&_svg]:size-4"
      >
        <ChevronDown />
      </button>
      <button
        type="button"
        aria-label="Close find"
        onClick={onClose}
        className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-4"
      >
        <X />
      </button>
    </div>
  );
}
