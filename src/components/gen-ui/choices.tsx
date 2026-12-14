"use client";
// A decision the model can't make alone: buttons that send the pick as the reader's next message.
import { useState } from "react";
import { Toggle } from "@ui-sdk/react/toggle";
import type { ChoicesInput } from "@/lib/gen-ui/schemas";
import { cn } from "@/lib/utils";
import { useWidget } from "./context";

const option =
  "flex flex-col items-start rounded-xl border px-3.5 py-2 text-left text-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none";

export function Choices({ input, widgetKey }: { input: ChoicesInput; widgetKey: string }) {
  // What was sent, saved so the card shows it after a reload.
  const { state, setState, send, canSend } = useWidget<string[]>(widgetKey);
  // Saved state can come from an imported file: read it only if it's the right shape.
  const sent = Array.isArray(state) ? state : undefined;
  const [picked, setPicked] = useState<string[]>([]);
  const done = Boolean(sent?.length);
  const submit = (labels: string[]) => {
    setState(labels);
    send(labels.join(", "));
  };
  const detail = (d?: string) => d && <span className="text-xs text-faint">{d}</span>;
  return (
    <div className="not-prose my-4" role="group" aria-label={input.question}>
      <p className="mb-2 text-[15px] font-medium">{input.question}</p>
      <div className="flex flex-wrap gap-1.5">
        {input.options.map((o, i) =>
          input.multi ? (
            <Toggle
              key={i}
              pressed={done ? sent!.includes(o.label) : picked.includes(o.label)}
              onPressedChange={(on) =>
                setPicked((p) => (on ? [...p, o.label] : p.filter((l) => l !== o.label)))
              }
              disabled={done || !canSend}
              className={cn(option, "aria-pressed:border-foreground/25 aria-pressed:bg-foreground/6", done && "opacity-60")}
            >
              {o.label}
              {detail(o.detail)}
            </Toggle>
          ) : (
            <button
              key={i}
              type="button"
              disabled={done || !canSend}
              onClick={() => submit([o.label])}
              className={cn(option, sent?.includes(o.label) && "border-foreground/25 bg-foreground/6", done && !sent?.includes(o.label) && "opacity-50")}
            >
              {o.label}
              {detail(o.detail)}
            </button>
          ),
        )}
      </div>
      {input.multi && !done && (
        <button
          type="button"
          disabled={!picked.length || !canSend}
          onClick={() => submit(picked)}
          className="mt-2 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:underline disabled:opacity-50"
        >
          {picked.length ? `Send ${picked.length} picked` : "Pick one or more"}
        </button>
      )}
    </div>
  );
}
