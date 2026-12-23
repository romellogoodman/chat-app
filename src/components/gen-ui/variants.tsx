"use client";
// The post's widget: named directions as tabs, each with a preview and a one-line caption, and
// "More like this" to ask for a narrower set around the one on screen.
import { Check, Expand } from "lucide-react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type { VariantsInput } from "@/lib/gen-ui/schemas";
import { useWidget } from "./context";
import { LazyMarkdown } from "./lazy-markdown";

const action =
  "flex items-center gap-1.5 rounded-md py-0.5 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50";

export function Variants({ input, widgetKey }: { input: VariantsInput; widgetKey: string }) {
  const { state, setState, send, canSend } = useWidget<string>(widgetKey);
  // Two variants may share a name; tabs need distinct values.
  const values = input.variants.map((_, i) => `${i}`);
  const selected = state && values.includes(state) ? state : values[0];
  const current = input.variants[Number(selected)];
  return (
    <div className="not-prose my-4">
      {input.title && <p className="mb-1 text-sm font-medium">{input.title}</p>}
      <Tabs value={selected} onValueChange={(v) => v !== null && setState(v)}>
        <TabsList
          aria-label={input.title ?? "Variants"}
          className="flex gap-[18px] overflow-x-auto border-b [scrollbar-width:none]"
        >
          {input.variants.map((v, i) => (
            <TabsTab
              key={i}
              value={`${i}`}
              className="-mb-px shrink-0 border-b-2 border-transparent pt-1.5 pb-2 text-sm whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 aria-selected:border-foreground aria-selected:text-foreground"
            >
              {v.name}
            </TabsTab>
          ))}
        </TabsList>
        {input.variants.map((v, i) => (
          <TabsPanel key={i} value={`${i}`} className="pt-3 outline-none">
            {(v.preview || v.swatches?.length) && (
              <div className="flex min-h-36 flex-col items-center justify-center gap-3 overflow-hidden rounded-xl bg-well px-6 py-5 text-center shadow-[inset_0_0_0_1px_var(--well-line)]">
                {v.preview && (
                  <div className="prose-chat max-w-full text-[15px] [&_h1]:text-lg [&_h2]:text-base [&_h3]:text-base [&_h1,&_h2,&_h3]:my-0">
                    <LazyMarkdown text={v.preview} />
                  </div>
                )}
                {v.swatches?.length ? (
                  <div className="flex flex-wrap justify-center gap-2">
                    {v.swatches.map((c, j) => (
                      <span
                        key={j}
                        title={c}
                        className="size-9 rounded-md border border-foreground/10"
                        style={{ background: c }}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            )}
            <p className="mt-2.5 mb-1.5 text-[13px] leading-normal text-muted-foreground">{v.caption}</p>
          </TabsPanel>
        ))}
      </Tabs>
      {current && (
        <div className="flex gap-3.5">
          <button type="button" className={action} disabled={!canSend} onClick={() => send(`more like ${current.name}`)}>
            <Expand className="size-3.5" aria-hidden /> More like this
          </button>
          <button type="button" className={action} disabled={!canSend} onClick={() => send(`Use ${current.name}.`)}>
            <Check className="size-3.5" aria-hidden /> Use this
          </button>
        </div>
      )}
    </div>
  );
}
