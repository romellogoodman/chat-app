"use client";
// A decision the model can't make alone: buttons that send the pick as the reader's next message.
// Every control is a UI SDK one, so the agent bridge sees it; the model's own pick (source
// "agent", mid-reply) only marks the card, it doesn't send anything.
import { useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Toggle } from "@ui-sdk/react/toggle";
import type { ChoicesInput } from "@/lib/gen-ui/schemas";
import { cn } from "@/lib/utils";
import { useWidget } from "./context";

const option =
  "flex flex-col items-start rounded-xl border px-3.5 py-2 text-left text-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none";

export function Choices({ input, widgetKey }: { input: ChoicesInput; widgetKey: string }) {
  // What was sent, saved so the card shows it after a reload.
  const { state, setState, send, canSend, streaming } = useWidget<string[]>(widgetKey);
  // Saved state can come from an imported file: read it only if it's the right shape.
  const sent = Array.isArray(state) ? state : undefined;
  const [picked, setPicked] = useState<string[]>([]);
  const done = Boolean(sent?.length);
  // Send first: sending saves the chat as this render saw it, which would drop a state saved just before.
  const submit = (labels: string[]) => {
    send(labels.join(", "));
    setState(labels);
  };
  const detail = (d?: string) => d && <span className="text-xs text-faint">{d}</span>;
  // While a reply runs the person can't send, but the model may still pick: the buttons only look
  // and act disabled to the person.
  const idle = !canSend && "pointer-events-none opacity-50";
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
              disabled={done || streaming}
              className={cn(option, "aria-pressed:border-foreground/25 aria-pressed:bg-foreground/6", done ? "opacity-60" : idle)}
            >
              {o.label}
              {detail(o.detail)}
            </Toggle>
          ) : (
            <Button
              key={i}
              disabled={done || streaming}
              onClick={(_, { source }) => {
                if (source === "agent") setState([o.label]);
                else if (canSend) submit([o.label]);
              }}
              className={cn(
                option,
                sent?.includes(o.label) && "border-foreground/25 bg-foreground/6",
                done ? !sent?.includes(o.label) && "opacity-50" : idle,
              )}
            >
              {o.label}
              {detail(o.detail)}
            </Button>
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
