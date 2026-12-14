"use client";
// Inline JSON mode: a ```ui fence in a reply's text, read against the same schemas as the tools. It
// shows a skeleton while the fence is open, and stays an ordinary code block if it doesn't fit.
import { useEffect, useState, type ReactNode } from "react";
import { parsePartialJson } from "ai";
import { WIDGET_SCHEMAS, type WidgetType } from "@/lib/gen-ui/schemas";
import { WIDGETS } from "./registry";
import { WidgetSkeleton } from "./widget-frame";

/** A short stable key for a fence's saved state. */
function hash(text: string) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return `ui:${(h >>> 0).toString(36)}`;
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function UiFence({ source, incomplete, fallback }: { source: string; incomplete: boolean; fallback: ReactNode }) {
  // Most fences parse as they are; parsePartialJson repairs the rest (a missing brace, a trailing comma).
  const direct = incomplete ? undefined : tryParse(source);
  const [repaired, setRepaired] = useState<{ source: string; value: unknown }>();
  useEffect(() => {
    if (incomplete || direct !== undefined) return;
    let live = true;
    parsePartialJson(source).then(({ value, state }) => {
      if (live) setRepaired({ source, value: state === "failed-parse" ? null : value });
    });
    return () => {
      live = false;
    };
  }, [source, incomplete, direct]);

  if (incomplete) return <WidgetSkeleton label="Building a widget…" />;
  const value = direct ?? (repaired?.source === source ? repaired.value : undefined);
  if (value === undefined) return <WidgetSkeleton label="Building a widget…" />;
  const { type, ...input } = (value ?? {}) as { type?: string };
  const schema = WIDGET_SCHEMAS[type as WidgetType];
  const parsed = schema?.safeParse(input);
  if (!parsed?.success) return fallback;
  const { Component } = WIDGETS[`show_${type}`];
  return <Component input={parsed.data as never} widgetKey={hash(source)} />;
}
