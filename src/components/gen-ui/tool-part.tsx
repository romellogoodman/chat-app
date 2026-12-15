"use client";
// One tool part of a reply: a skeleton while its input streams, the widget once it's there, a quiet
// line if it can't be shown or was never finished, and collapsed JSON for a tool this app doesn't know.
import { use } from "react";
import { toolName, type ToolPart } from "@/lib/gen-ui/parts";
import { RawWidget, WidgetError, WidgetSkeleton } from "./widget-frame";
import { WIDGETS } from "./registry";
import { WidgetHostContext, WidgetRoot } from "./context";
import { ActLine } from "./act-line";

export function ToolPartView({ part }: { part: ToolPart }) {
  const host = use(WidgetHostContext);
  const name = toolName(part);
  // The model's look at the widgets says nothing; its changes get a line with Undo.
  if (name === "widgets_snapshot") return null;
  if (name === "widgets_act") return <ActLine part={part} />;
  const widget = WIDGETS[name];
  if (!widget) return <RawWidget name={name} value={part.input} />;
  if (part.state === "input-streaming") {
    // The reply ended (stopped, or failed) while the model was still writing this one.
    if (host && !host.streaming) return <WidgetError text="This widget wasn't finished." />;
    return <WidgetSkeleton label={`Building ${widget.label}…`} />;
  }
  const parsed = widget.schema.safeParse(part.input);
  if (!parsed.success) return <WidgetError text={`Couldn't show this ${widget.label}.`} />;
  return (
    <WidgetRoot type={name.replace(/^show_/, "")} widgetKey={part.toolCallId}>
      <widget.Component input={parsed.data as never} widgetKey={part.toolCallId} />
    </WidgetRoot>
  );
}
