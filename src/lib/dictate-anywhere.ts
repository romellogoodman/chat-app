"use client";
// "Ask Chat" in Dictate anywhere (desktop: hold Right ⌥ ⇧ in any app): the spoken words are an
// instruction, the front app's selected text (when it says) is what they're about, and the person's
// own model writes the text that is then typed at the cursor. The pill (dictate-hud.tsx) calls this.
import type { ChatMessage } from "./attachments";
import { streamChat } from "./client";
import type { Settings } from "./types";

/** The system prompt: plain text to type, nothing around it. */
export function writePrompt(app: string | null, hasSelection: boolean) {
  const where = app ? `in ${app}` : "in the app the person is using";
  return [
    `You write text that will be typed at the person's cursor ${where}.`,
    "They spoke an instruction" + (hasSelection ? " about the selected text that follows it." : "."),
    hasSelection ? "If the selection is in a text field, what you write replaces it." : "",
    "Reply with only the text to type: no preamble, no explanation, no quotation marks around it,",
    "and no Markdown unless the text itself calls for it. Match the language and tone the place calls for.",
  ]
    .filter(Boolean)
    .join(" ");
}

export function writeMessages(instruction: string, selection: string | null, app: string | null): ChatMessage[] {
  const content = selection ? `${instruction}\n\nSelected text:\n"""\n${selection}\n"""` : instruction;
  return [
    { role: "system", content: writePrompt(app, Boolean(selection)) },
    { role: "user", content },
  ];
}

/** What the model wrote, ready to type: thinking and a fence around the whole of it removed. */
export function cleanWritten(text: string) {
  let out = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenced = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(out);
  if (fenced) out = fenced[1].trim();
  return out;
}

/** Writes with the person's model and settings, the way the page streams a reply (no widgets). */
export async function writeForApp(
  settings: Settings,
  instruction: string,
  selection: string | null,
  app: string | null,
  signal: AbortSignal,
) {
  let text = "";
  await streamChat({ ...settings, interactive: "off" }, writeMessages(instruction, selection, app), (r) => (text = r.content), signal);
  return cleanWritten(text);
}
