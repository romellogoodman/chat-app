"use client";
// A checklist the reader works through; what's checked is saved on the message.
import { CheckIcon } from "lucide-react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import type { StepsInput } from "@/lib/gen-ui/schemas";
import { cn } from "@/lib/utils";
import { useWidget } from "./context";

export function Steps({ input, widgetKey }: { input: StepsInput; widgetKey: string }) {
  const { state, setState } = useWidget<number[]>(widgetKey);
  // Saved state can come from an imported file: read it only if it's the right shape.
  const checked = new Set(Array.isArray(state) ? state : []);
  const toggle = (i: number, on: boolean) => {
    const next = new Set(checked);
    if (on) next.add(i);
    else next.delete(i);
    setState([...next].sort((a, b) => a - b));
  };
  return (
    <div className="not-prose my-4">
      <div className="mb-2 flex items-baseline justify-between gap-4 border-b pb-2">
        <p className="text-[15px] font-medium">{input.title ?? "Steps"}</p>
        <p className="shrink-0 text-[13px] text-muted-foreground tabular-nums" aria-live="polite">
          {checked.size} of {input.steps.length} done
        </p>
      </div>
      <ul className="grid gap-1">
        {input.steps.map((s, i) => (
          <li key={i}>
            <label className="flex cursor-pointer items-start gap-3 rounded-md py-1.5">
              <Checkbox
                checked={checked.has(i)}
                aria-label={s.text}
                onCheckedChange={(on) => toggle(i, on === true)}
                className="mt-[3px] flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input outline-none focus-visible:ring-2 focus-visible:ring-ring/50 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground"
              >
                <CheckboxIndicator>
                  <CheckIcon className="size-3" aria-hidden />
                </CheckboxIndicator>
              </Checkbox>
              <span className="grid gap-0.5">
                <span className={cn("text-[15px] leading-snug", checked.has(i) && "text-muted-foreground line-through")}>
                  {s.text}
                </span>
                {s.detail && <span className="text-[13px] text-muted-foreground">{s.detail}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
