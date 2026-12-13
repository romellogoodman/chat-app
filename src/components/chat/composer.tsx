"use client";
import { useEffect, useRef } from "react";
import { ArrowUp, Square } from "lucide-react";
import { cn } from "@/lib/utils";

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  running,
  disabled,
  placeholder,
  footer,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  running: boolean;
  disabled?: boolean;
  placeholder: string;
  footer?: React.ReactNode;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  // Grow with the text, up to about ten lines, then scroll.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 240) + "px";
  }, [value]);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const canSend = value.trim().length > 0 && !disabled;
  return (
    <form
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
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!running && canSend) onSend();
          }
        }}
        className="block max-h-60 w-full resize-none bg-transparent px-3 py-2 text-base leading-6 outline-none placeholder:text-muted-foreground"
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
