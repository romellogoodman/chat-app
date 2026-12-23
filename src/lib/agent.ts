"use client";
// Agent chats on the page: starts the chat's pi process through the desktop bridge, sends
// messages, and turns its events (desktop/bridge.d.ts, AgentEvent) into the assistant message's
// steps. Each send gets its own assistant message; a git checkpoint is taken before a run starts and
// another when it ends, so its changes can be reviewed on their own, and undone. A message sent while the agent works (a steer) waits, with
// an empty reply of its own, until pi reads it; until then events stay on the reply that's running.
import type { AgentAnswer, AgentEvent } from "../../desktop/bridge";
import { memoryBlock, settingsForChat } from "./memory";
import { fillPrompt } from "./prompts";
import { actions, getState, uid } from "./store";
import { contextLength } from "./context";
import { interruptRun, unsettled } from "./agent-runs";
import { bridgeText, NO_ANTHROPIC_KEY, NO_MODEL, withDetails } from "./messages";
import { ANTHROPIC_DEFAULT_MODEL, type AgentStep, type ApprovalMode, type Chat, type Message, type Settings } from "./types";

const desktop = () => (typeof window === "undefined" ? undefined : window.chatAppDesktop);

export function agentsAvailable() {
  return Boolean(desktop()?.startAgent);
}

/** One reply of a run: the message its events go into, and where each content block landed. */
type Reply = { messageId: string; turn: number; blocks: Map<string, number> };

/** A message sent to a working agent that pi hasn't read yet. */
export type Steer = { userId: string; replyId: string; text: string };

/** A run as this page follows it: one reply, plus one for each steer pi has read. */
type Run = {
  current: Reply;
  replies: Reply[];
  /** Which reply each tool call started on: its later events go there. */
  tools: Map<string, Reply>;
  /** Replaced, never changed in place, so React can watch it. */
  steers: readonly Steer[];
  /** Resolves once the run's first message is in pi's hands, or can't be. */
  ready: Promise<void>;
  sent: boolean;
  stopped?: boolean;
  failed?: string;
};

/** Per chat: the run that's going. */
const live = new Map<string, Run>();
/** Per chat: the last run's end checkpoint being taken. The next run waits for it. */
const ending = new Map<string, Promise<void>>();
/** Chats whose approval mode changed during a run: their pi restarts before the next one. */
const outdated = new Set<string>();
/** The instructions each chat's pi was started with; it keeps them for as long as it runs. */
const startedWith = new Map<string, string>();

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** For useSyncExternalStore: tells when a run starts, ends, or a steer is sent or read. */
export function subscribeRuns(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const NO_STEERS: readonly Steer[] = [];

/** The messages sent to the chat's working agent that it hasn't read yet, oldest first. */
export function unreadSteers(chatId: string): readonly Steer[] {
  return live.get(chatId)?.steers ?? NO_STEERS;
}

/** The reply the chat's agent is writing now, which needn't be the last message. */
export function workingReplyId(chatId: string): string | undefined {
  return live.get(chatId)?.current.messageId;
}

const replyTo = (messageId: string): Reply => ({ messageId, turn: 0, blocks: new Map() });

function endRun(chatId: string, run: Run) {
  if (live.get(chatId) !== run) return;
  live.delete(chatId);
  actions.setAgentStatus(chatId, null);
  changed();
}

const toolCount = (m: Message) => m.steps?.filter((s) => s.type === "tool").length ?? 0;

function editMessage(chatId: string, messageId: string, fn: (m: Message) => Message) {
  actions.updateChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === messageId ? fn(m) : m)) }));
}

function textOf(steps: AgentStep[]) {
  return steps
    .flatMap((s) => (s.type === "text" ? [s.text] : []))
    .filter((t) => t.trim())
    .join("\n\n");
}

/** What the agent is told beyond pi's own prompt: Chat's system prompt, the person's memory, then
 *  the project's. */
export function instructionsFor(chat: Chat) {
  const { settings, projects } = getState();
  const project = projects.find((p) => p.id === chat.projectId);
  return [
    fillPrompt(settings.systemPrompt.trim(), settings.model),
    memoryBlock(settingsForChat(settings, chat.private)),
    project?.instructions.trim() ? `Project: ${project.name}\n\n${project.instructions.trim()}` : "",
  ]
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

/** A notification was clicked: shows the chat, the way Back and Forward do (chat-app.tsx reads
 *  the address on popstate). Incognito chats have no address. */
function openChatPage(chatId: string) {
  const chat = getState().chats.find((c) => c.id === chatId);
  if (!chat || chat.private || new URLSearchParams(window.location.search).get("chat") === chatId) return;
  window.history.pushState(null, "", `?chat=${encodeURIComponent(chatId)}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function handleAgentEvent(chatId: string, event: AgentEvent) {
  if (event.type === "open") return openChatPage(chatId);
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
  const after: (() => void)[] = [];
  actions.updateChat(chatId, (chat) => {
    let c = chat;
    for (const event of events) {
      if (event.type === "session") {
        c = { ...c, agent: { mode: c.agent?.mode ?? "ask", ...c.agent, sessionFile: event.sessionFile } };
        continue;
      }
      const run = live.get(chatId);
      if (!run) continue;
      if (event.type === "steer-read") c = readSteer(c, run, event.text);
      else if (event.type === "settled") c = settleRun(c, run, event, chatId, after);
      else if (event.type === "exit") c = exitRun(c, run, event, chatId, after);
      else {
        const reply = replyFor(run, event);
        c = editIn(c, reply.messageId, (m) => applyToMessage(m, event, reply, chatId, after));
      }
    }
    return c;
  });
  for (const fn of after) fn();
}

const editIn = (chat: Chat, messageId: string, fn: (m: Message) => Message): Chat => ({
  ...chat,
  messages: chat.messages.map((m) => (m.id === messageId ? fn(m) : m)),
});

/** A tool's events go to the reply it started on, however late; everything else to the current one. */
function replyFor(run: Run, event: AgentEvent): Reply {
  if (event.type === "message")
    for (const part of event.message.content) if (part.type === "toolCall" && !run.tools.has(part.id)) run.tools.set(part.id, run.current);
  const id =
    event.type === "tool-call" || event.type === "tool-start" || event.type === "tool-update" || event.type === "tool-end"
      ? event.id
      : event.type === "approval" || event.type === "question"
        ? event.toolCallId
        : undefined;
  if (!id) return run.current;
  const reply = run.tools.get(id) ?? run.current;
  run.tools.set(id, reply);
  return reply;
}

/** pi read a steer: the reply so far is finished, and what comes next answers the steer. */
function readSteer(chat: Chat, run: Run, text: string): Chat {
  const steer = run.steers.find((s) => s.text === text);
  if (!steer) return chat;
  const now = Date.now();
  const before = chat.messages.find((m) => m.id === run.current.messageId)?.run;
  let c = editIn(chat, run.current.messageId, (m) => ({
    ...m,
    run: { ...m.run!, ms: now - (m.run?.startedAt ?? now), tools: toolCount(m) },
  }));
  // The same run, so the same checkpoint: none is taken while the agent is working.
  c = editIn(c, steer.replyId, (m) => ({
    ...m,
    run: {
      startedAt: now,
      ...(before?.checkpoint !== undefined && { checkpoint: before.checkpoint }),
      ...(before?.checkpointFailed && { checkpointFailed: true }),
    },
  }));
  run.current = replyTo(steer.replyId);
  run.replies.push(run.current);
  run.steers = run.steers.filter((s) => s !== steer);
  changed();
  return c;
}

/** No tool of a finished run is still going. */
function closeTools(m: Message): Message {
  if (!m.steps) return m;
  return {
    ...m,
    steps: m.steps.map((s) =>
      s.type === "tool" && (s.status === "pending" || s.status === "running" || s.approval)
        ? { ...s, status: "error" as const, approval: undefined, output: s.output ?? "Stopped." }
        : s,
    ),
  };
}

function settleRun(chat: Chat, run: Run, event: Extract<AgentEvent, { type: "settled" }>, chatId: string, after: (() => void)[]): Chat {
  // pi finished just before the steer reached it: it goes in as a new message, so keep following.
  if (!event.aborted && run.steers.length) return readSteer(chat, run, run.steers[0].text);
  let c = chat;
  let earlierTools = 0;
  for (const reply of run.replies) {
    if (reply === run.current) continue;
    c = editIn(c, reply.messageId, (m) => {
      earlierTools += toolCount(m);
      return closeTools(m);
    });
  }
  const split = run.replies.length > 1;
  const now = Date.now();
  c = editIn(c, run.current.messageId, (m) => {
    const done = closeTools(m);
    const startedAt = m.run?.startedAt ?? now;
    return {
      ...done,
      content: textOf(done.steps ?? []),
      run: {
        ...m.run,
        startedAt,
        ms: split ? now - startedAt : event.ms,
        tools: Math.max(0, event.tools - earlierTools),
        aborted: event.aborted,
      },
    };
  });
  // Stopped before pi read these: stopAgentRun takes them out again.
  for (const steer of run.steers) c = editIn(c, steer.replyId, (m) => ({ ...m, run: { ...m.run!, ms: 0, aborted: true } }));
  const messageId = run.current.messageId;
  after.push(() => {
    endRun(chatId, run);
    if (!event.aborted) actions.noteReply(chatId);
    ending.set(chatId, finishRun(chatId, messageId));
  });
  return c;
}

/** pi ended before the run settled: what was still going won't finish. */
function exitRun(chat: Chat, run: Run, event: Extract<AgentEvent, { type: "exit" }>, chatId: string, after: (() => void)[]): Chat {
  let c = chat;
  for (const id of [...run.replies.map((r) => r.messageId), ...run.steers.map((s) => s.replyId)]) c = editIn(c, id, interruptRun);
  if (event.code)
    c = editIn(c, run.current.messageId, (m) => ({
      ...m,
      error: withDetails("The agent stopped unexpectedly. Send your message again to restart it.", event.stderr),
    }));
  const messageId = run.current.messageId;
  after.push(() => {
    endRun(chatId, run);
    ending.set(chatId, finishRun(chatId, messageId));
  });
  return c;
}

function applyToMessage(
  m: Message,
  event: AgentEvent,
  target: Reply,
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
      const before = i === -1 ? undefined : (steps[i] as Extract<AgentStep, { type: "tool" }>);
      const started = before?.startedAt;
      // A question can close without an answer here (a message was sent instead): work goes on.
      if (before?.question?.requestId) after.push(() => actions.setAgentStatus(chatId, "running"));
      setTool(
        event.id,
        {
          status: event.isError ? "error" : "done",
          output: event.result?.text,
          patch: event.result?.patch,
          exitCode: event.result?.exitCode,
          allowed: event.allowed,
          approval: undefined,
          // Closed: what was asked stays, and can't be answered any more.
          ...(before?.question && { question: { question: before.question.question, options: before.question.options } }),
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
    case "question":
      setTool(
        event.toolCallId,
        { status: "running", question: { requestId: event.requestId, question: event.question, options: event.options } },
        "ask_user",
      );
      after.push(() => actions.setAgentStatus(chatId, "waiting"));
      break;
    case "notice":
      steps.push({ type: "notice", text: event.text });
      break;
    case "error":
      return { ...m, error: m.error ? `${m.error}\n${event.text}` : event.text };
  }
  return { ...m, steps, content: textOf(steps) };
}

/** After a run: a second checkpoint, and what changed in the folder between the two, both kept on
 *  the message. Without the second (it failed), the changes are those since the first. */
async function finishRun(chatId: string, messageId: string) {
  const chat = getState().chats.find((c) => c.id === chatId);
  const message = chat?.messages.find((m) => m.id === messageId);
  const sha = message?.run?.checkpoint?.sha;
  if (!chat?.projectId || !sha || !desktop()?.agentChanges) return;
  try {
    const end = await desktop()!.agentCheckpoint?.(chatId, chat.projectId).catch(() => null);
    if (end) editMessage(chatId, messageId, (m) => ({ ...m, run: { ...m.run!, end } }));
    const { files } = await desktop()!.agentChanges!(chat.projectId, sha, end?.sha);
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

/** On load: chats whose last run never settled and whose agent isn't working any more. */
async function settleStaleRuns() {
  const bridge = desktop();
  // The chats come from the database a moment after the page does.
  while (!getState().ready) await new Promise((r) => setTimeout(r, 50));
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

/** A message and the empty reply that will answer it, added to the chat. */
function addTurn(chatId: string, text: string) {
  const now = Date.now();
  const user: Message = { id: uid(), role: "user", content: text, createdAt: now };
  const model = agentModel(getState().settings).model;
  const reply: Message = { id: uid(), role: "assistant", content: "", steps: [], model, createdAt: now, run: { startedAt: now } };
  actions.updateChat(chatId, (c) => ({ ...c, messages: [...c.messages, user, reply], updatedAt: now }));
  return { user, reply };
}

function removeMessages(chatId: string, ids: Set<string>) {
  actions.updateChat(chatId, (c) => ({ ...c, messages: c.messages.filter((m) => !ids.has(m.id)) }));
}

/** Sends a message in an agent chat: starts its pi if needed, takes a checkpoint, then prompts.
 *  While it's working, the message steers the run instead (unreadSteers says until when). */
export async function sendToAgent(chatId: string, text: string) {
  const bridge = desktop();
  const chat = getState().chats.find((c) => c.id === chatId);
  if (!chat?.agent || !chat.projectId || !bridge?.startAgent || !bridge.sendToAgent) return;
  const run = live.get(chatId);
  if (run) await steerRun(chatId, run, text);
  else await startRun(chatId, text);
}

async function steerRun(chatId: string, run: Run, text: string) {
  const { user, reply } = addTurn(chatId, text);
  const steer: Steer = { userId: user.id, replyId: reply.id, text };
  run.steers = [...run.steers, steer];
  changed();
  const fail = (error: string) => {
    editMessage(chatId, reply.id, (m) => ({ ...m, error, run: { ...m.run!, ms: 0 } }));
    run.steers = run.steers.filter((s) => s !== steer);
    // The run had already moved on to this reply: nothing more is coming.
    if (run.current.messageId === reply.id) endRun(chatId, run);
    changed();
  };
  // pi can only be steered once it has the run's first message.
  await run.ready;
  if (run.stopped) return;
  if (run.failed) return fail(run.failed);
  if (live.get(chatId) !== run && run.steers.includes(steer)) {
    // The run was over before this could go: it starts a run of its own.
    removeMessages(chatId, new Set([user.id, reply.id]));
    return startRun(chatId, text);
  }
  try {
    await desktop()!.sendToAgent!(chatId, text);
  } catch (e) {
    fail(bridgeText(e));
  }
}

async function startRun(chatId: string, text: string) {
  const bridge = desktop()!;
  const state = getState();
  const chat = state.chats.find((c) => c.id === chatId)!;
  const projectId = chat.projectId!;
  const now = Date.now();
  const { reply } = addTurn(chatId, text);
  let settle = () => {};
  const first = replyTo(reply.id);
  const run: Run = { current: first, replies: [first], tools: new Map(), steers: NO_STEERS, sent: false, ready: new Promise((r) => (settle = r)) };
  live.set(chatId, run);
  changed();
  actions.setAgentStatus(chatId, "running");
  try {
    await ending.get(chatId);
    const { settings } = state;
    const model = agentModel(settings);
    if (!model.model) throw new Error(NO_MODEL);
    if (model.provider === "anthropic" && !model.apiKey) throw new Error(NO_ANTHROPIC_KEY);
    const instructions = instructionsFor(chat);
    let running = await bridge.agentRunning?.(chatId);
    // A new approval mode, or instructions edited since (a cleared "About you" must really be gone).
    if (outdated.delete(chatId) || (running && startedWith.get(chatId) !== instructions)) {
      await bridge.stopAgent?.(chatId);
      running = await bridge.agentRunning?.(chatId);
    }
    if (!running) {
      startedWith.set(chatId, instructions);
      await bridge.startAgent!(chatId, {
        projectId,
        model,
        instructions,
        sessionFile: chat.agent!.sessionFile,
        mode: chat.agent!.mode,
        allowed: chat.agent!.allowed,
        network: chat.agent!.network === true,
        ...(chat.private && { private: true }),
      });
    }
    // null: the folder isn't a git repository. A throw is any other failure (git missing, a locked
    // index, a full disk): say that, not "isn't a git repository".
    let checkpointFailed = false;
    const checkpoint = await bridge.agentCheckpoint?.(chatId, projectId).catch(() => {
      checkpointFailed = true;
      return null;
    });
    editMessage(chatId, reply.id, (m) => ({
      ...m,
      run: { ...m.run!, checkpoint: checkpoint ?? null, ...(checkpointFailed && { checkpointFailed }) },
    }));
    // Stopped while this was getting ready: the message never goes.
    if (run.stopped) return;
    await bridge.sendToAgent!(chatId, text);
    run.sent = true;
  } catch (e) {
    run.failed = bridgeText(e);
    editMessage(chatId, reply.id, (m) => ({ ...m, error: run.failed, run: { ...m.run!, ms: Date.now() - now } }));
    endRun(chatId, run);
  } finally {
    settle();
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

/** What the agent has open for the person, if anything: an approval has to be answered (or the run
 *  stopped); a message sent instead closes a question. */
export function openCard(messages: Message[]): { kind: "approval" | "question"; messageId: string } | undefined {
  let question: string | undefined;
  // Near the end: messages sent meanwhile wait below the reply that's asking.
  for (const m of messages.slice(-8)) {
    for (const s of m.steps ?? []) {
      if (s.type !== "tool") continue;
      if (s.approval) return { kind: "approval", messageId: m.id };
      if (s.question?.requestId && s.status === "running") question = m.id;
    }
  }
  return question ? { kind: "question", messageId: question } : undefined;
}

/** The person's answer to the agent's question. It goes back as the tool's result, nothing else. */
export async function answerQuestion(chatId: string, messageId: string, toolCallId: string, requestId: string, text: string) {
  editMessage(chatId, messageId, (m) => ({
    ...m,
    steps: m.steps?.map((s) =>
      s.type === "tool" && s.id === toolCallId && s.question
        ? { ...s, question: { question: s.question.question, options: s.question.options } }
        : s,
    ),
  }));
  actions.setAgentStatus(chatId, "running");
  await desktop()?.answerQuestion?.(chatId, requestId, text);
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

/** Stops the chat's run. Resolves to the steers pi never read, oldest first, after taking their
 *  messages and empty replies out of the chat, so the caller can put the text back in the box. */
export async function stopAgentRun(chatId: string): Promise<string[]> {
  const bridge = desktop();
  const run = live.get(chatId);
  const drop = (steers: readonly Steer[]) => {
    if (!run || !steers.length) return;
    removeMessages(chatId, new Set(steers.flatMap((s) => [s.userId, s.replyId])));
    run.steers = run.steers.filter((s) => !steers.includes(s));
    if (steers.some((s) => s.replyId === run.current.messageId)) endRun(chatId, run);
    changed();
  };
  if (run && !run.sent) {
    // pi doesn't have the first message yet, and now it won't get it.
    run.stopped = true;
    const waiting = run.steers;
    editMessage(chatId, run.current.messageId, (m) => ({
      ...m,
      run: { ...m.run!, ms: Date.now() - (m.run?.startedAt ?? Date.now()), aborted: true },
    }));
    drop(waiting);
    endRun(chatId, run);
    void bridge?.abortAgent?.(chatId);
    return waiting.map((s) => s.text);
  }
  const waiting = run?.steers ?? NO_STEERS;
  // An older app answers true or false.
  const answer: unknown = await bridge?.abortAgent?.(chatId)?.catch(() => []);
  const cleared = Array.isArray(answer) ? (answer as string[]) : [];
  if (!run) return cleared;
  // pi returns the queue's texts; anything it no longer had was read, and stays.
  const left = [...cleared];
  const unread = [...waiting].reverse().filter((s) => {
    const i = left.lastIndexOf(s.text);
    if (i !== -1) left.splice(i, 1);
    return i !== -1;
  }).reverse();
  drop(unread);
  return unread.map((s) => s.text);
}

/** A new approval mode takes effect from the next message (the process restarts with it). */
export function setApprovalMode(chatId: string, mode: ApprovalMode) {
  actions.updateChat(chatId, (c) => ({ ...c, agent: { ...c.agent, mode } }));
  // Never under a run, working or waiting on a card: that would end it without a word.
  if (live.has(chatId)) outdated.add(chatId);
  else void desktop()?.stopAgent?.(chatId);
}

export const MODE_LABELS: Record<ApprovalMode, string> = {
  ask: "Ask first",
  edits: "Allow edits",
  all: "Allow all",
};

export const MODE_ABOUT: Record<ApprovalMode, string> = {
  ask: "Asks before every edit and shell command",
  edits: "Edits inside the folder go ahead; shell commands ask",
  all: "Nothing asks; shell commands stay sandboxed to the folder",
};
