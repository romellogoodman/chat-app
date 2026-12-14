"use client";
// What the model changed in a widget on screen (widgets_act), as one quiet line under its reply,
// with Undo: the widgets' saved state goes back to what it was before the call. (UI SDK's
// createHistory + undoSource("agent") works in beta.25 too, but it lives in memory and undoes every
// agent change at once; this undoes one call, and still works after a reload.)
import { Undo2 } from "lucide-react";
import { use } from "react";
import type { ActOutput } from "@/lib/gen-ui/bridge";
import type { ToolPart } from "@/lib/gen-ui/parts";
import { GenUIContext, useWidget } from "./context";

export function ActLine({ part }: { part: ToolPart }) {
  const actions = use(GenUIContext);
  // Whether the person undid it, saved on the reply like a widget's state.
  const { state: undone, setState: setUndone } = useWidget<boolean>(`undo:${part.toolCallId}`);
  if (part.state !== "output-available") return null;
  const out = part.output as ActOutput;
  if (!out.said) {
    return out.error ? <p className="my-1 text-[13px] text-faint">Couldn&apos;t change the widget: {out.error}</p> : null;
  }
  const undo = () => {
    for (const u of out.undo ?? []) actions?.setWidgetState(u.messageId, u.key, u.before);
    setUndone(true);
  };
  return (
    <p className="my-1 flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground" role="status">
      <span className={undone ? "line-through" : undefined}>{out.said}.</span>
      {undone ? (
        <span className="text-faint">Undone</span>
      ) : out.undo?.length ? (
        <button
          type="button"
          onClick={undo}
          className="flex items-center gap-1 rounded-md text-faint outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Undo2 className="size-3.5" aria-hidden /> Undo
        </button>
      ) : null}
    </p>
  );
}
