"use client";
import { lazy, Suspense, useState } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight } from "lucide-react";

// The same lazy chunk the replies use (message.tsx).
const Markdown = lazy(() => import("./markdown").then((m) => ({ default: m.Markdown })));

function duration(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/**
 * The model's thinking text, drawn as markdown like the reply. Folded unless the reader opens it:
 * the label says "Thinking…" while it thinks, then how long the thinking took.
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
  const [open, setOpen] = useState(false);

  const label = thinking
    ? "Thinking…"
    : ms !== undefined
      ? `Thought for ${duration(ms)}`
      : "Reasoning";

  return (
    <Collapsible.Root
      className="mb-3"
      open={open}
      onOpenChange={setOpen}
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
