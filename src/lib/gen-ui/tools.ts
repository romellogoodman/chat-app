// The kit as AI SDK tools, and what the model is told about it in each mode.
import { tool } from "ai";
import { chartSchema, choicesSchema, stepsSchema, variantsSchema, type WidgetType } from "./schemas";
import type { Settings } from "../types";

const DESCRIPTIONS: Record<WidgetType, string> = {
  variants:
    "Show two to eight named directions side by side as tabs, each with a one-line caption and a preview. Use when the person asks for options, ideas, directions or alternatives to compare.",
  choices: "Ask the person to decide between a few answers, as buttons. Use only when you can't go on without their pick.",
  chart: "Draw a small chart from rows of numbers. Use when the answer is numbers worth comparing.",
  steps: "Show a checklist the person works through. Use for a procedure they'll carry out.",
};

// Each tool only displays; its result tells the model the widget is on screen, so it can finish
// with a short note.
const shown = async () => "Shown to the person.";
export const genUITools = {
  show_variants: tool({ description: DESCRIPTIONS.variants, inputSchema: variantsSchema, execute: shown }),
  show_choices: tool({ description: DESCRIPTIONS.choices, inputSchema: choicesSchema, execute: shown }),
  show_chart: tool({ description: DESCRIPTIONS.chart, inputSchema: chartSchema, execute: shown }),
  show_steps: tool({ description: DESCRIPTIONS.steps, inputSchema: stepsSchema, execute: shown }),
};

export const TOOLS_PROMPT = `You can show small interactive widgets inside your reply with the show_variants, show_choices, show_chart and show_steps tools. Text is the default: call a tool only when the widget says it better than prose (options to compare, a decision, numbers, a checklist), and at most once per reply. Write one sentence before calling it. After it, add at most a short recommendation; never repeat the widget's contents in text. When the person writes "more like <name>", show a new set of variants built around that one.`;

export const JSON_PROMPT = `You can show small interactive widgets inside your reply by writing a fenced code block with the language "ui" holding one JSON object. Text is the default: use a widget only when it says it better than prose, and at most one per reply. Write one sentence before it; after it, add at most a short recommendation, never a repeat of its contents. The object's "type" picks the widget:
- {"type":"variants","title":"…","variants":[{"name":"One to three words","caption":"One sentence","preview":"the variant itself, markdown","swatches":["#hex"]}]} for 2–8 options, ideas or directions to compare (preview and swatches are optional)
- {"type":"choices","question":"…","options":[{"label":"…","detail":"…"}],"multi":false} when you need the person to decide
- {"type":"chart","kind":"bar|line|dot","title":"…","unit":"…","rows":[{"label":"…","value":12,"group":"…"}]} for numbers (group is optional)
- {"type":"steps","title":"…","steps":[{"text":"…","detail":"…"}]} for a checklist
When the person writes "more like <name>", show new variants built around that one.`;

/** Every widget's outer element. */
export const WIDGET_ROOT = "[data-gen-ui]";

/** Whether any widget is on screen for the model to change. */
export function hasWidgets() {
  return typeof document !== "undefined" && document.querySelector(WIDGET_ROOT) !== null;
}

/** The prompt for changing widgets. It goes at the front of the request, so it never changes; what
 *  is on screen goes at the end (withWidgetsOnScreen). */
const ACT_PROMPT = `Widgets you showed earlier are still on screen, and you can change them in place with widgets_act. When the person asks to see or change something in one ("show me Pie" when Pie is one of the tabs, "pick Wednesday", "tick the first step"), call widgets_act instead of answering in words or showing a new widget, then say in one short sentence what you changed. The app lists the controls on screen after the person's newest message.`;

/** Whether widgets go through tool calls. Anthropic has no tools here, so it gets widgets the
 *  Inline JSON way. */
export function usesTools(settings: Pick<Settings, "interactive" | "provider">) {
  return settings.interactive === "tools" && settings.provider !== "anthropic";
}

/** The widget prompt a send carries, which counting its tokens reads too (compact.ts). */
export function widgetPrompt(settings: Pick<Settings, "interactive" | "provider">) {
  if (settings.interactive === "off") return "";
  if (!usesTools(settings)) return JSON_PROMPT;
  return hasWidgets() ? `${TOOLS_PROMPT}\n\n${ACT_PROMPT}` : TOOLS_PROMPT;
}
