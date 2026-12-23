"use client";
// Streams a reply from the model: the AI SDK for OpenAI-compatible servers, Anthropic's SDK for
// Claude. Loaded on the first send (client.ts imports it on demand), so these libraries stay out of
// the page's first download.
import { anthropicChat } from "./anthropic";
import { isStepCount, readUIMessageStream, streamText, toUIMessageStream, type ToolSet, type UIMessage } from "ai";
import { genUITools, JSON_PROMPT, TOOLS_PROMPT } from "./gen-ui/tools";
import type { ChatMessage } from "./attachments";
import { viaServer, type ReplySoFar, type StreamOptions } from "./client";
import { chatModel, modelMessages } from "./model";
import { isToolPart } from "./gen-ui/parts";
import { ACT_PROMPT, hasWidgets, widgetTools, withWidgetsOnScreen } from "./gen-ui/bridge";
import { fillPrompt } from "./prompts";
import type { MessagePart, Settings } from "./types";

/** The parts worth saving: text and tools. Reasoning is saved on its own; step markers aren't. */
function keptParts(parts: MessagePart[]) {
  if (!parts.some(isToolPart)) return undefined;
  return parts.filter((p) => p.type === "text" || isToolPart(p));
}


function withoutExecute(tools: ToolSet): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, t]) => [name, { ...t, execute: undefined }]));
}

/** Every reasoning or text part of a UIMessage, joined. */
function partsText(parts: UIMessage["parts"], type: "text" | "reasoning") {
  return parts
    .flatMap((p) => (p.type === type ? [p.text] : []))
    .filter(Boolean)
    .join("\n\n");
}

export async function streamChat(
  settings: Settings,
  messages: ChatMessage[],
  onUpdate: (reply: ReplySoFar) => void,
  signal: AbortSignal,
  { answerOnly = false }: StreamOptions = {},
) {
  // Fill {{date}} and {{model}} in the system prompt at send time.
  messages = messages.map((m) => (m.role === "system" ? { ...m, content: fillPrompt(m.content, settings.model) } : m));
  const server = await viaServer(settings);
  // Anthropic has no tools here, so it gets widgets the Inline JSON way.
  const tools = settings.interactive === "tools" && settings.provider !== "anthropic";
  // With widgets on screen, Tools mode can also change them in place (src/lib/gen-ui/bridge.ts).
  const act = tools && hasWidgets();
  if (act && !answerOnly) messages = withWidgetsOnScreen(messages);
  if (settings.interactive !== "off") {
    const prompt = tools ? (act ? `${TOOLS_PROMPT}\n\n${ACT_PROMPT}` : TOOLS_PROMPT) : JSON_PROMPT;
    messages = [{ role: "system", content: prompt }, ...messages];
  }
  // No temperature for Claude: the API version this SDK speaks (2026-10-21) refuses one on every model.
  if (settings.provider === "anthropic") {
    const reply: ReplySoFar = { content: "", reasoning: "" };
    return anthropicChat(
      settings.apiKey,
      settings.model,
      messages,
      (text, kind) => {
        reply[kind] += text;
        onUpdate({ ...reply });
      },
      signal,
      server,
    );
  }
  const result = streamText({
    model: chatModel(settings, server),
    ...modelMessages(messages, tools),
    // "Default" sends none, so the server's own default holds.
    ...(settings.temperature !== undefined && { temperature: settings.temperature }),
    ...(tools && {
      tools: act ? { ...genUITools, ...widgetTools } : genUITools,
      // One step may show a widget; a second lets the model add its note after it, without tools.
      // Changing widgets on screen may take a look first and a retry: up to four steps, the last
      // one text.
      stopWhen: isStepCount(act ? 4 : 2),
      prepareStep: ({ stepNumber, steps }) => {
        const shown = steps.some((s) => s.toolCalls.some((c) => c.toolName.startsWith("show_")));
        return stepNumber > 0 && (!act || shown || stepNumber >= 3) ? { activeTools: [] } : {};
      },
    }),
    // The side chat: the same definitions (the request starts the same), nothing run.
    ...(tools &&
      answerOnly && {
        tools: withoutExecute(act ? { ...genUITools, ...widgetTools } : genUITools),
        toolChoice: "none" as const,
        stopWhen: isStepCount(1),
        prepareStep: undefined,
      }),
    abortSignal: signal,
    // A failed request shows its error at once, as it did before the AI SDK.
    maxRetries: 0,
  });
  const stream = toUIMessageStream({
    stream: result.stream,
    onError: (e) => (e instanceof Error ? e.message : String(e)),
  });
  for await (const message of readUIMessageStream({ stream, terminateOnError: true })) {
    onUpdate({
      content: partsText(message.parts, "text"),
      reasoning: partsText(message.parts, "reasoning"),
      parts: keptParts(message.parts),
    });
  }
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
}
