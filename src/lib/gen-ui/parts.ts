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

/** What the model is told a widget did once it's on screen, with what the reader did in it. */
export function shownText(m: Message, p: ToolPart) {
  const state = m.widgetState?.[p.toolCallId];
  return `Shown to the person.${state === undefined ? "" : ` Their state in it: ${JSON.stringify(state)}`}`;
}

/** A reply as plain text for the next turn: each widget it showed written as the ```ui fence the
 *  Inline JSON mode uses, so the model reads it in the form it would write. (Tools mode sends real
 *  tool calls instead; see modelMessages.) */
export function historyText(m: Message, text: string) {
  if (!m.parts) return text;
  return m.parts
    .map((p) => {
      if (p.type === "text") return p.text;
      if (!isToolPart(p) || p.input === undefined) return "";
      const type = toolName(p).replace(/^show_/, "");
      return "```ui\n" + JSON.stringify({ type, ...(p.input as object) }) + "\n```";
    })
    .filter((t) => t.trim())
    .join("\n\n");
}
