"use client";
// Agent chats on the page: starts the chat's pi process through the desktop bridge, sends
// messages, and turns its events (desktop/bridge.d.ts, AgentEvent) into the assistant message's
// steps. Each send gets its own assistant message; a git checkpoint is taken before it starts, so
// its changes can be reviewed and undone.
import type { AgentAnswer, AgentEvent } from "../../desktop/bridge";
import { fillPrompt } from "./prompts";
import { actions, getState, uid } from "./store";
import { contextLength } from "./context";
import { ANTHROPIC_DEFAULT_MODEL, type AgentStep, type ApprovalMode, type Chat, type Message, type Settings } from "./types";

const desktop = () => (typeof window === "undefined" ? undefined : window.chatAppDesktop);

export function agentsAvailable() {
  return Boolean(desktop()?.startAgent);
}

/** Per chat: the assistant message events go into, and where each content block landed. */
const live = new Map<string, { messageId: string; turn: number; blocks: Map<string, number> }>();

function readable(e: unknown) {
  return String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

function editMessage(chatId: string, messageId: string, fn: (m: Message) => Message) {
  actions.updateChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === messageId ? fn(m) : m)) }));
}

function textOf(steps: AgentStep[]) {
  return steps
    .flatMap((s) => (s.type === "text" ? [s.text] : []))
    .filter((t) => t.trim())
    .join("\n\n");
}

/** What the agent is told beyond pi's own prompt: Chat's system prompt, then the project's. */
function instructionsFor(chat: Chat) {
  const { settings, projects } = getState();
  const project = projects.find((p) => p.id === chat.projectId);
  return [fillPrompt(settings.systemPrompt.trim(), settings.model), project?.instructions.trim() ? `Project: ${project.name}\n\n${project.instructions.trim()}` : ""]
    .filter(Boolean)
    .join("\n\n");
}

// ── Events → steps ───────────────────────────────────────────────────────────────────────────

// Text deltas arrive many times a second: gather them and apply once per frame.
const queued: { chatId: string; event: AgentEvent }[] = [];
let frame: number | null = null;

function flush() {
  frame = null;
  const batch = queued.splice(0);
  const byChat = new Map<string, AgentEvent[]>();
  for (const { chatId, event } of batch) byChat.set(chatId, [...(byChat.get(chatId) ?? []), event]);
  for (const [chatId, events] of byChat) applyEvents(chatId, events);
}

export function handleAgentEvent(chatId: string, event: AgentEvent) {
  queued.push({ chatId, event });
  // Anything but a delta goes at once, so approvals and stops never wait for a frame.
  if (event.type !== "text" && event.type !== "thinking") {
    if (frame !== null) cancelAnimationFrame(frame);
    flush();
  } else {
    frame ??= requestAnimationFrame(flush);
  }
}

function applyEvents(chatId: string, events: AgentEvent[]) {
  const target = live.get(chatId);
  const after: (() => void)[] = [];
  actions.updateChat(chatId, (chat) => {
    let c = chat;
    for (const event of events) {
      if (event.type === "session") {
        c = { ...c, agent: { mode: c.agent?.mode ?? "ask", ...c.agent, sessionFile: event.sessionFile } };
        continue;
      }
      if (!target) continue;
      c = {
        ...c,
        messages: c.messages.map((m) => (m.id === target.messageId ? applyToMessage(m, event, target, chatId, after) : m)),
      };
    }
    return c;
  });
  for (const fn of after) fn();
}

function applyToMessage(
  m: Message,
  event: AgentEvent,
  target: { turn: number; blocks: Map<string, number> },
  chatId: string,
  after: (() => void)[],
): Message {
  const steps = [...(m.steps ?? [])];
  const block = (index: number) => target.blocks.get(`${target.turn}:${index}`);
  const toolAt = (id: string) => steps.findIndex((s) => s.type === "tool" && s.id === id);
  const setTool = (id: string, patch: Partial<Extract<AgentStep, { type: "tool" }>>, name = "tool") => {
    const i = toolAt(id);
    if (i === -1) steps.push({ type: "tool", id, name, status: "pending", ...patch });
    else steps[i] = { ...(steps[i] as Extract<AgentStep, { type: "tool" }>), ...patch };
  };

  switch (event.type) {
    case "start":
      after.push(() => actions.setAgentStatus(chatId, "running"));
      return { ...m, run: { ...m.run, startedAt: m.run?.startedAt ?? event.at } };
    case "message-start":
      target.turn++;
      return m;
    case "text":
    case "thinking": {
      const i = block(event.index);
      if (i === undefined) {
        target.blocks.set(`${target.turn}:${event.index}`, steps.length);
        steps.push({ type: event.type, text: event.delta });
      } else {
        const s = steps[i] as { type: "text" | "thinking"; text: string };
        steps[i] = { ...s, text: s.text + event.delta };
      }
      break;
    }
    case "tool-call":
      setTool(event.id, {}, event.name);
      break;
    case "message": {
      // The finished message is authoritative: replace what the deltas built.
      event.message.content.forEach((part, index) => {
        if (part.type === "toolCall") return setTool(part.id, { args: part.args }, part.name);
        const i = block(index);
        if (i === undefined) {
          if (!part.text.trim()) return;
          target.blocks.set(`${target.turn}:${index}`, steps.length);
          steps.push({ type: part.type, text: part.text });
        } else steps[i] = { type: part.type, text: part.text };
      });
      if (event.message.error && event.message.stopReason !== "aborted") return { ...m, steps, content: textOf(steps), error: event.message.error };
      break;
    }
    case "tool-start":
      setTool(event.id, { args: event.args, status: "running", startedAt: Date.now() }, event.name);
      break;
    case "tool-update":
      if (event.result) setTool(event.id, { output: event.result.text });
      break;
    case "tool-end": {
      const i = toolAt(event.id);
      const started = i === -1 ? undefined : (steps[i] as { startedAt?: number }).startedAt;
      setTool(
        event.id,
        {
          status: event.isError ? "error" : "done",
          output: event.result?.text,
          patch: event.result?.patch,
          exitCode: event.result?.exitCode,
          allowed: event.allowed,
          approval: undefined,
          ms: started ? Date.now() - started : undefined,
        },
        event.name,
      );
      break;
    }
    case "approval":
      if (event.toolCallId) setTool(event.toolCallId, { approval: { requestId: event.requestId } }, event.tool);
      after.push(() => actions.setAgentStatus(chatId, "waiting"));
      break;
    case "notice":
      steps.push({ type: "notice", text: event.text });
      break;
    case "error":
      return { ...m, error: m.error ? `${m.error}\n${event.text}` : event.text };
    case "settled": {
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        if (s.type === "tool" && (s.status === "pending" || s.status === "running" || s.approval))
          steps[i] = { ...s, status: "error", approval: undefined, output: s.output ?? "Stopped." };
      }
      after.push(() => {
        actions.setAgentStatus(chatId, null);
        live.delete(chatId);
        void loadChanges(chatId, m.id);
      });
      return {
        ...m,
        steps,
        content: textOf(steps),
        run: { ...m.run, startedAt: m.run?.startedAt ?? Date.now(), ms: event.ms, tools: event.tools, aborted: event.aborted },
      };
    }
    case "exit":
      after.push(() => {
        actions.setAgentStatus(chatId, null);
        live.delete(chatId);
      });
      // pi ended before the run settled: what was still going won't finish.
      if (event.code) {
        const ended = interruptRun(m);
        return { ...ended, error: `pi stopped (exit ${event.code}).${event.stderr ? `\n${event.stderr}` : ""}` };
      }
      return interruptRun(m);
  }
  return { ...m, steps, content: textOf(steps) };
}

/** After a run: what changed in the folder since its checkpoint, kept on the message. */
async function loadChanges(chatId: string, messageId: string) {
  const chat = getState().chats.find((c) => c.id === chatId);
  const message = chat?.messages.find((m) => m.id === messageId);
  const sha = message?.run?.checkpoint?.sha;
  if (!chat?.projectId || !sha || !desktop()?.agentChanges) return;
  try {
    const { files } = await desktop()!.agentChanges!(chat.projectId, sha);
    editMessage(chatId, messageId, (m) => ({ ...m, run: { ...m.run!, changes: files.map(({ path, added, removed, status }) => ({ path, added, removed, status })) } }));
  } catch {
    // the folder or checkpoint is gone; no card
  }
}

let subscribed = false;
/** Listens for agent events once per page, and settles runs left open by an earlier one. */
export function listenForAgents() {
  if (subscribed) return;
  subscribed = true;
  desktop()?.onAgentEvent?.(({ chatId, event }) => handleAgentEvent(chatId, event));
  void settleStaleRuns();
}

/** A message whose run never settled: steps still going or waiting, and no end recorded. */
function unsettled(m: Message) {
  return (
    m.role === "assistant" &&
    Boolean(m.run || m.steps) &&
    (m.run?.ms === undefined ||
      Boolean(m.steps?.some((s) => s.type === "tool" && (s.status === "pending" || s.status === "running" || s.approval))))
  );
}

/** Marks a run that was cut off (the app quit, the window closed or reloaded, pi died) as
 *  interrupted: its open tool steps and approval cards can't finish any more. */
export function interruptRun(m: Message): Message {
  if (!unsettled(m)) return m;
  const steps = m.steps?.map((s) =>
    s.type === "tool" && (s.status === "pending" || s.status === "running" || s.approval) ? { ...s, status: "interrupted" as const, approval: undefined } : s,
  );
  return { ...m, steps, content: steps ? textOf(steps) || m.content : m.content, run: { startedAt: m.createdAt, ...m.run, interrupted: true } };
}

/** On load: chats whose last run never settled and whose agent isn't working any more. */
async function settleStaleRuns() {
  const bridge = desktop();
  for (const chat of getState().chats) {
    if (!chat.agent || !chat.messages.some(unsettled)) continue;
    if (live.has(chat.id)) continue;
    // Another window (or this one, before a reload) may have it running: leave that run alone.
    const state = await bridge?.agentState?.(chat.id).catch(() => null);
    if (state?.busy) continue;
    actions.updateChat(chat.id, (c) => ({ ...c, messages: c.messages.map(interruptRun) }));
  }
}

// ── Actions ──────────────────────────────────────────────────────────────────────────────────

/** Sends a message in an agent chat: starts its pi if needed, takes a checkpoint, then prompts
 *  (or steers, while it's working). */
export async function sendToAgent(chatId: string, text: string) {
  const bridge = desktop();
  const state = getState();
  const chat = state.chats.find((c) => c.id === chatId);
  if (!chat?.agent || !chat.projectId || !bridge?.startAgent || !bridge.sendToAgent) return;
  const now = Date.now();
  const user: Message = { id: uid(), role: "user", content: text, createdAt: now };
  const reply: Message = { id: uid(), role: "assistant", content: "", steps: [], model: agentModel(state.settings).model, createdAt: now, run: { startedAt: now } };
  actions.updateChat(chatId, (c) => ({ ...c, messages: [...c.messages, user, reply], updatedAt: now }));
  live.set(chatId, { messageId: reply.id, turn: 0, blocks: new Map() });
  actions.setAgentStatus(chatId, "running");
  const fail = (e: unknown) => {
    editMessage(chatId, reply.id, (m) => ({ ...m, error: readable(e), run: { ...m.run!, ms: Date.now() - now } }));
    actions.setAgentStatus(chatId, null);
    live.delete(chatId);
  };
  try {
    const { settings } = state;
    const model = agentModel(settings);
    if (!model.model) throw new Error("Choose a model first: agent chats need one by name.");
    if (model.provider === "anthropic" && !model.apiKey) throw new Error("Add your Anthropic API key in Settings first.");
    if (!(await bridge.agentRunning?.(chatId))) {
      await bridge.startAgent(chatId, {
        projectId: chat.projectId,
        model,
        instructions: instructionsFor(chat),
        sessionFile: chat.agent.sessionFile,
        mode: chat.agent.mode,
        allowed: chat.agent.allowed,
        network: chat.agent.network === true,
      });
    }
    const checkpoint = await bridge.agentCheckpoint?.(chatId, chat.projectId).catch(() => null);
    editMessage(chatId, reply.id, (m) => ({ ...m, run: { ...m.run!, checkpoint: checkpoint ?? null } }));
    await bridge.sendToAgent(chatId, text);
  } catch (e) {
    fail(e);
  }
}

export async function answerApproval(chatId: string, messageId: string, toolCallId: string, requestId: string, value: AgentAnswer) {
  const chat = getState().chats.find((c) => c.id === chatId);
  const step = chat?.messages.find((m) => m.id === messageId)?.steps?.find((s) => s.type === "tool" && s.id === toolCallId);
  if (value === "Allow in this chat" && chat?.agent && step?.type === "tool") {
    const kind: "bash" | "edits" = step.name === "bash" ? "bash" : "edits";
    actions.updateChat(chatId, (c) => ({
      ...c,
      agent: { ...c.agent!, allowed: [...new Set([...(c.agent!.allowed ?? []), kind])] },
    }));
  }
  editMessage(chatId, messageId, (m) => ({
    ...m,
    steps: m.steps?.map((s) => (s.type === "tool" && s.id === toolCallId ? { ...s, approval: undefined } : s)),
  }));
  actions.setAgentStatus(chatId, "running");
  await desktop()?.answerApproval?.(chatId, requestId, value);
}

/** The model an agent chat runs on: the server in Settings, or Anthropic through pi's own provider. */
export function agentModel(settings: Settings) {
  if (settings.provider === "anthropic")
    return { provider: "anthropic" as const, baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model || ANTHROPIC_DEFAULT_MODEL };
  return { provider: "openai" as const, baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model, contextWindow: contextLength(settings) };
}

/** "Allow network" for a chat's shell commands: kept on the chat, and in effect from its agent's
 *  next command (no restart). */
export function setAgentNetwork(chatId: string, network: boolean) {
  actions.updateChat(chatId, (c) => ({ ...c, agent: { mode: "ask", ...c.agent, network } }));
  void desktop()?.setAgentNetwork?.(chatId, network);
}

export function stopAgentRun(chatId: string) {
  void desktop()?.abortAgent?.(chatId);
}

/** A new approval mode takes effect from the next message (the process restarts with it). */
export function setApprovalMode(chatId: string, mode: ApprovalMode) {
  actions.updateChat(chatId, (c) => ({ ...c, agent: { ...c.agent, mode } }));
  if (getState().agentStatus[chatId] !== "running") void desktop()?.stopAgent?.(chatId);
}

export const MODE_LABELS: Record<ApprovalMode, string> = {
  ask: "Ask first",
  edits: "Allow edits",
  all: "Allow all",
};

export const MODE_ABOUT: Record<ApprovalMode, string> = {
  ask: "Asks before every edit and shell command",
  edits: "Edits inside the folder go ahead; shell commands ask",
  all: "Nothing asks; writes outside the folder are still blocked",
};
