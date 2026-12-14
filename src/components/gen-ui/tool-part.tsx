"use client";
// One tool part of a reply: a skeleton while its input streams, the widget once it's there, a quiet
// line if it can't be shown, and collapsed JSON for a tool this app doesn't know.
import { toolName, type ToolPart } from "@/lib/gen-ui/parts";
import { RawWidget, WidgetError, WidgetSkeleton } from "./widget-frame";
import { WIDGETS } from "./registry";
import { WidgetRoot } from "./context";

export function ToolPartView({ part }: { part: ToolPart }) {
  const name = toolName(part);
  const widget = WIDGETS[name];
  if (!widget) return <RawWidget name={name} value={part.input} />;
  if (part.state === "input-streaming") return <WidgetSkeleton label={`Building ${widget.label}…`} />;
  const parsed = widget.schema.safeParse(part.input);
  if (!parsed.success) return <WidgetError text={`Couldn't show this ${widget.label}.`} />;
  return (
    <WidgetRoot type={name.replace(/^show_/, "")} widgetKey={part.toolCallId}>
      <widget.Component input={parsed.data as never} widgetKey={part.toolCallId} />
    </WidgetRoot>
  );
}
