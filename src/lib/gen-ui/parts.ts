// Tool parts of a saved reply: no React here, so the store, the model call and the history share it.
import type { Message, MessagePart } from "../types";

export type ToolPart = Extract<MessagePart, { toolCallId: string }>;

export function isToolPart(p: MessagePart): p is ToolPart {
  return p.type.startsWith("tool-") || p.type === "dynamic-tool";
}

/** "tool-show_chart" → "show_chart". */
export function toolName(p: ToolPart) {
  return p.type === "dynamic-tool" ? (p as { toolName: string }).toolName : p.type.slice(5);
}

/** A reply as the model sees it on the next turn: its text, with each widget it showed written as
 *  one line of JSON (and what the reader did in it), so "more like Server" has something to point at. */
export function historyText(m: Message, text: string) {
  if (!m.parts) return text;
  return m.parts
    .map((p) => {
      if (p.type === "text") return p.text;
      if (!isToolPart(p) || p.input === undefined) return "";
      const state = m.widgetState?.[p.toolCallId];
      return `[Showed a ${toolName(p)} widget: ${JSON.stringify(p.input)}${state === undefined ? "" : `; the reader's state: ${JSON.stringify(state)}`}]`;
    })
    .filter((t) => t.trim())
    .join("\n\n");
}
