"use client";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight } from "lucide-react";

// The same lazy chunk the replies use (message.tsx).
const Markdown = lazy(() => import("./markdown").then((m) => ({ default: m.Markdown })));

function duration(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/**
 * The model's thinking text, drawn as markdown like the reply. Opens while the model thinks, closes once about a second after the
 * answer starts (unless the reader has toggled it), then says how long the thinking took.
 */
export function Reasoning({
  text,
  thinking,
  ms,
}: {
  text: string;
  /** Reasoning tokens are still arriving and the answer hasn't started. */
  thinking: boolean;
  /** How long it thought, saved on the message; missing on older messages. */
  ms?: number;
}) {
  const [open, setOpen] = useState(thinking);
  // Once the reader opens or closes it, it stays the way they left it.
  const [touched, setTouched] = useState(false);

  // Thinking started (or restarted on retry): show it.
  const [wasThinking, setWasThinking] = useState(thinking);
  if (wasThinking !== thinking) {
    setWasThinking(thinking);
    if (thinking && !touched) setOpen(true);
  }

  // Thinking ended: fold it away once, a moment after the answer begins.
  const thought = useRef(false);
  useEffect(() => {
    if (thinking) {
      thought.current = true;
      return;
    }
    if (!thought.current || touched) return;
    const t = setTimeout(() => setOpen(false), 1000);
    return () => clearTimeout(t);
  }, [thinking, touched]);

  const label = thinking
    ? "Thinking…"
    : ms !== undefined
      ? `Thought for ${duration(ms)}`
      : "Reasoning";

  return (
    <Collapsible.Root
      className="mb-3"
      open={open}
      onOpenChange={(next) => {
        setTouched(true);
        setOpen(next);
      }}
    >
      <Collapsible.Trigger className="flex w-fit items-center gap-1 rounded-md text-sm text-faint outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[panel-open]:[&>svg]:rotate-90">
        <ChevronRight className="size-4 transition-transform" />
        {label}
      </Collapsible.Trigger>
      <Collapsible.Panel className="h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none">
        <div className="prose-reasoning mt-2 border-l-2 border-foreground/10 pl-3.5 text-muted-foreground">
          <Suspense fallback={<div className="prose-chat whitespace-pre-wrap">{text}</div>}>
            <Markdown text={text.trim()} streaming={thinking} />
          </Suspense>
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
