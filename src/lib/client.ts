"use client";
// Talks to the model, either through this app's /api routes or straight from the browser.
import { anthropicChat, anthropicModels } from "./anthropic";
import { isStepCount, readUIMessageStream, streamText, toUIMessageStream, type UIMessage } from "ai";
import { genUITools, JSON_PROMPT, TOOLS_PROMPT } from "./gen-ui/tools";
import { authHeaders, errorText, joinUrl, parseModels, withLoaded, type ModelInfo } from "./openai";
import type { ChatMessage } from "./attachments";
import { APP_SERVER_DOWN, cantReach, serverError } from "./messages";
import { noteModelLimits } from "./context";
import { chatModel, modelMessages } from "./model";
import { isToolPart } from "./gen-ui/parts";
import { actPrompt, hasWidgets, widgetTools } from "./gen-ui/bridge";
import { fillPrompt } from "./prompts";
import type { MessagePart, Settings } from "./types";

let proxyAvailable: Promise<boolean> | undefined;

/** Whether this server will forward requests (true on desktop and local runs, false on the hosted site). */
export function hasProxy() {
  proxyAvailable ??= fetch("/api/health")
    .then((r) => r.json())
    .then((j) => Boolean(j.proxy))
    .catch(() => false);
  return proxyAvailable;
}

export async function viaServer(settings: Settings) {
  if (settings.connection === "server") return true;
  if (settings.connection === "browser") return false;
  return hasProxy();
}

/** The server's models. Each reading also records the context lengths the server reports
 *  (src/lib/context.ts), which stand in where the person has set none. */
export async function listModels(settings: Settings): Promise<ModelInfo[]> {
  const models = await readModels(settings);
  noteModelLimits(settings, models);
  return models;
}

async function readModels(settings: Settings): Promise<ModelInfo[]> {
  if (settings.provider === "anthropic") return anthropicModels(settings.apiKey, await viaServer(settings));
  if (await viaServer(settings)) {
    const res = await fetch("/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: settings.baseUrl, apiKey: settings.apiKey, provider: settings.provider }),
    }).catch(() => {
      throw new Error(APP_SERVER_DOWN);
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || serverError(res.status, "", "Chat's own server"));
    return json.models;
  }
  // From the browser a failed fetch says only "Failed to fetch": say what it means instead.
  const res = await fetch(joinUrl(settings.baseUrl, "/models"), { headers: authHeaders(settings.apiKey) }).catch(() => {
    throw new Error(cantReach(settings.baseUrl, "browser", settings.provider));
  });
  if (!res.ok) throw new Error(await errorText(res));
  return withLoaded(parseModels(await res.json()), settings.provider, settings.baseUrl);
}

/** What a reply holds so far: its whole text and thinking, not just the newest piece, and its parts
 *  in order when it called a tool. */
export type ReplySoFar = { content: string; reasoning: string; parts?: MessagePart[] };

/** The parts worth saving: text and tools. Reasoning is saved on its own; step markers aren't. */
function keptParts(parts: MessagePart[]) {
  if (!parts.some(isToolPart)) return undefined;
  return parts.filter((p) => p.type === "text" || isToolPart(p));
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
) {
  // Fill {{date}} and {{model}} in the system prompt at send time.
  messages = messages.map((m) => (m.role === "system" ? { ...m, content: fillPrompt(m.content, settings.model) } : m));
  const server = await viaServer(settings);
  // Anthropic has no tools here, so it gets widgets the Inline JSON way.
  const tools = settings.interactive === "tools" && settings.provider !== "anthropic";
  // With widgets on screen, Tools mode can also change them in place (src/lib/gen-ui/bridge.ts).
  const act = tools && hasWidgets();
  if (settings.interactive !== "off") {
    const prompt = tools ? (act ? `${TOOLS_PROMPT}\n\n${actPrompt()}` : TOOLS_PROMPT) : JSON_PROMPT;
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
