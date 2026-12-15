// Tool parts of a saved reply: no React here, so the store, the model call and the history share it.
import type { Message, MessagePart } from "../types";
import type { StepsInput, VariantsInput } from "./schemas";

export type ToolPart = Extract<MessagePart, { toolCallId: string }>;

export function isToolPart(p: MessagePart): p is ToolPart {
  return p.type.startsWith("tool-") || p.type === "dynamic-tool";
}

/** "tool-show_chart" → "show_chart". */
export function toolName(p: ToolPart) {
  return p.type === "dynamic-tool" ? (p as { toolName: string }).toolName : p.type.slice(5);
}

/** A short stable key for a ```ui fence's saved state, from the fence's text. */
export function fenceKey(text: string) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return `ui:${(h >>> 0).toString(36)}`;
}

/** What the person did in a widget, in words: the tab on screen, what they picked or checked.
 *  Undefined when there's nothing to say. Saved state can come from a file, so check its shape. */
export function stateText(type: string, input: unknown, state: unknown): string | undefined {
  if (state === undefined || state === null) return undefined;
  if (type === "variants") {
    const v = (input as VariantsInput).variants?.[Number(state)];
    return v && `The person has "${v.name}" open.`;
  }
  if (type === "choices" && Array.isArray(state) && state.length) {
    return `The person picked: ${state.map((l) => `"${l}"`).join(", ")}.`;
  }
  if (type === "steps" && Array.isArray(state)) {
    const steps = (input as StepsInput).steps ?? [];
    const done = state.flatMap((i) => (steps[i] ? [`"${steps[i].text}"`] : []));
    return `The person checked ${done.length} of ${steps.length}${done.length ? `: ${done.join(", ")}` : ""}.`;
  }
  if (type === "choices" || type === "steps") return undefined;
  return `Its state: ${JSON.stringify(state)}.`;
}

/** What the model is told a widget did once it's on screen, with what the reader did in it. */
export function shownText(m: Message, p: ToolPart) {
  const said = stateText(toolName(p).replace(/^show_/, ""), p.input, m.widgetState?.[p.toolCallId]);
  return `Shown to the person.${said ? ` ${said}` : ""}`;
}

/** What the model is told a page tool (widgets_act) did: its output without what only the page
 *  needs, how to undo it. */
export function pageToolText(output: unknown) {
  if (!output || typeof output !== "object") return JSON.stringify(output ?? null);
  const rest: Record<string, unknown> = { ...output };
  delete rest.undo;
  return JSON.stringify(rest);
}

/** The ```ui fences of a reply's text with what the person did in each written after it. */
function fencesWithState(m: Message, text: string) {
  if (!m.widgetState) return text;
  return text.replace(/```(?:ui|json)\n([\s\S]*?)```/g, (fence, body: string) => {
    let input: { type?: string };
    try {
      input = JSON.parse(body);
    } catch {
      return fence;
    }
    const said = stateText(input.type ?? "", input, m.widgetState![fenceKey(body)]);
    return said ? `${fence}\n(${said})` : fence;
  });
}

/** What the model did to widgets with the page tools, as one line for plain-text history. */
function actText(p: ToolPart) {
  const out = p.output as { said?: string } | undefined;
  return out?.said ? `(${out.said})` : "";
}

/** A reply as plain text for the next turn: each widget it showed written as the ```ui fence the
 *  Inline JSON mode uses, so the model reads it in the form it would write, followed by what the
 *  person did in it. (Tools mode sends real tool calls instead; see modelMessages.) */
export function historyText(m: Message, text: string) {
  if (!m.parts) return fencesWithState(m, text);
  return m.parts
    .map((p) => {
      if (p.type === "text") return p.text;
      if (!isToolPart(p) || p.input === undefined) return "";
      const name = toolName(p);
      if (!name.startsWith("show_")) return actText(p);
      const type = name.slice(5);
      const fence = "```ui\n" + JSON.stringify({ type, ...(p.input as object) }) + "\n```";
      const said = stateText(type, p.input, m.widgetState?.[p.toolCallId]);
      return said ? `${fence}\n(${said})` : fence;
    })
    .filter((t) => t.trim())
    .join("\n\n");
}
