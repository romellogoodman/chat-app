"use client";
import { useEffect, useRef } from "react";
import { ArrowUp, Square } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * ready: nothing running. submitted: sent, no token yet. streaming: tokens arriving.
 * error: the last reply failed (or the message couldn't be sent).
 */
export type ComposerStatus = "ready" | "submitted" | "streaming" | "error";

// Chromium (so the desktop app too) and Safari 26 size the field from its content in CSS.
const cssAutosize =
  typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  status,
  disabled,
  placeholder,
  footer,
}: {
  value: string;
  onChange: (v: string) => void;
  /** Sends the draft. Return false if it couldn't be sent; the draft stays either way until the
   *  caller clears it. */
  onSend: () => boolean | void;
  onStop: () => void;
  status: ComposerStatus;
  disabled?: boolean;
  placeholder: string;
  footer?: React.ReactNode;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // IME: Enter picks a candidate while composing. Safari fires compositionend before the keydown
  // of that same Enter (with isComposing already false), so also check the 229 keyCode it uses.
  const composing = useRef(false);

  // Grow with the text, up to about ten lines, then scroll (fallback for browsers without
  // field-sizing).
  useEffect(() => {
    const el = ref.current;
    if (!el || cssAutosize) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 240) + "px";
  }, [value]);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const running = status === "submitted" || status === "streaming";
  const canSend = value.trim().length > 0 && !disabled;
  return (
    <form
      data-status={status}
      onSubmit={(e) => {
        e.preventDefault();
        if (running) onStop();
        else if (canSend) onSend();
      }}
      className="rounded-3xl border bg-background p-2 shadow-sm transition-shadow focus-within:shadow-md dark:bg-muted/30"
    >
      <textarea
        ref={ref}
        rows={1}
        name="message"
        aria-label="Message"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey) return;
          if (
            composing.current ||
            e.nativeEvent.isComposing ||
            e.keyCode === 229
          )
            return;
          e.preventDefault();
          // Enter sends but never stops; one path through the form's submit for both.
          if (!running && canSend) e.currentTarget.form?.requestSubmit();
        }}
        className="block max-h-60 min-h-10 w-full resize-none bg-transparent px-3 py-2 text-base leading-6 outline-none [field-sizing:content] placeholder:text-muted-foreground"
      />
      <div className="flex items-center justify-between gap-2 pl-1">
        <div className="min-w-0 flex-1">{footer}</div>
        <button
          type="submit"
          aria-label={running ? "Stop" : "Send"}
          disabled={!running && !canSend}
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity",
            !running && !canSend && "opacity-30",
          )}
        >
          {running ? (
            <Square className="size-3.5 fill-current" />
          ) : (
            <ArrowUp className="size-5" />
          )}
        </button>
      </div>
    </form>
  );
}
