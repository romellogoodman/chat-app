// Agent runs on the page (src/lib/agent.ts) against a stand-in desktop bridge: what lands on which
// reply when a working agent is steered or stopped. Events are fed in as pi would send them.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Changes, ChatStorage } from "@/lib/storage";
import type { Chat, Message } from "@/lib/types";
import type { AgentEvent } from "../../desktop/bridge";
import { chat } from "../helpers";

const memory: ChatStorage = {
  kind: "indexeddb",
  load: async () => ({ chats: [], projects: [] }),
  save: async (c: Changes) => void c,
};
vi.mock("@/lib/storage", () => ({ openStorage: async () => memory }));

let checkpoints = 0;
const bridge = {
  startAgent: vi.fn(async () => ({ pid: 1 })),
  agentRunning: vi.fn(async () => true),
  agentState: vi.fn(async () => ({ alive: true, busy: false })),
  agentCheckpoint: vi.fn(async () => ({ sha: `sha${++checkpoints}`, at: checkpoints })),
  agentChanges: vi.fn<(project: string, sha: string, end?: string) => Promise<unknown>>(async () => ({ files: [], patch: "", truncated: false })),
  sendToAgent: vi.fn<(chat: string, text: string) => Promise<{ disposition: string }>>(async () => ({ disposition: "queued" })),
  abortAgent: vi.fn<(chat: string) => Promise<string[]>>(async () => []),
};

let store: typeof import("@/lib/store");
let agent: typeof import("@/lib/agent");
beforeAll(async () => {
  const local = new Map<string, string>();
  vi.stubGlobal("window", { chatAppDesktop: bridge });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  store = await import("@/lib/store");
  agent = await import("@/lib/agent");
  store.getState();
  await vi.waitFor(() => expect(store.getState().ready).toBe(true));
  store.actions.setSettings({ model: "test-model" });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => vi.clearAllMocks());

let n = 0;
function agentChat() {
  const c: Chat = chat({ id: `agent${++n}`, projectId: "p1", agent: { mode: "all" } });
  store.actions.upsertChat(c);
  return c.id;
}
const messages = (id: string) => store.getState().chats.find((c) => c.id === id)!.messages;
const replies = (id: string) => messages(id).filter((m) => m.role === "assistant");
const users = (id: string) => messages(id).filter((m) => m.role === "user").map((m) => m.content);
const tool = (m: Message, id: string) => m.steps?.find((s) => s.type === "tool" && s.id === id);
const send = (id: string, ...events: AgentEvent[]) => events.forEach((e) => agent.handleAgentEvent(id, e));
const call = (id: string, tool: string): AgentEvent[] => [
  { type: "message-start" },
  { type: "tool-call", id: tool, name: "bash" },
  { type: "tool-start", id: tool, name: "bash", args: { command: "sleep 1" } },
];
const done = (tool: string): AgentEvent => ({
  type: "tool-end",
  id: tool,
  name: "bash",
  result: { text: "ok" },
  isError: false,
  allowed: "auto",
});
const say = (text: string): AgentEvent[] => [{ type: "message-start" }, { type: "text", index: 0, delta: text }];
const settled = (tools = 0, aborted = false): AgentEvent => ({ type: "settled", aborted, ms: 1000, tools });

describe("steering a working agent", () => {
  it("keeps the running reply's events on it until pi reads the steer", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "first");
    send(id, { type: "start", at: Date.now() }, ...call(id, "t1"));
    await agent.sendToAgent(id, "also this");
    send(id, done("t1"));

    const [one, two] = replies(id);
    expect(tool(one, "t1")).toMatchObject({ status: "done", output: "ok" });
    expect(two.steps).toEqual([]);
    // No checkpoint in the middle of a run.
    expect(bridge.agentCheckpoint).toHaveBeenCalledTimes(1);
    expect(bridge.sendToAgent).toHaveBeenLastCalledWith(id, "also this");
  });

  it("closes the earlier reply cleanly when the steer is read, and moves on to the new one", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "first");
    send(id, { type: "start", at: Date.now() }, ...call(id, "t1"));
    await agent.sendToAgent(id, "also this");
    expect(agent.unreadSteers(id).map((s) => s.text)).toEqual(["also this"]);
    send(id, done("t1"), { type: "steer-read", text: "also this" });
    expect(agent.unreadSteers(id)).toEqual([]);
    send(id, ...say("Done both."), settled(1));

    const [one, two] = replies(id);
    expect(one.run?.ms).toBeDefined();
    expect(one.run?.aborted).toBeFalsy();
    expect(one.run?.interrupted).toBeFalsy();
    expect(one.run?.tools).toBe(1);
    expect(two.content).toBe("Done both.");
    expect(two.run?.tools).toBe(0);
    // The new reply reuses the run's checkpoint.
    expect(two.run?.checkpoint).toEqual(one.run?.checkpoint);
    expect(store.getState().agentStatus[id]).toBeUndefined();
  });

  it("puts a tool that finishes late on the reply that started it", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "first");
    send(id, { type: "start", at: Date.now() }, ...call(id, "slow"));
    await agent.sendToAgent(id, "next");
    send(id, { type: "steer-read", text: "next" }, ...say("On it."), done("slow"), settled(1));

    const [one, two] = replies(id);
    expect(tool(one, "slow")).toMatchObject({ status: "done" });
    expect(tool(two, "slow")).toBeUndefined();
  });

  it("waits for the first message to reach pi before sending a second", async () => {
    const id = agentChat();
    const sent: string[] = [];
    bridge.sendToAgent.mockImplementation(async (_c, text) => (sent.push(text), { disposition: "queued" }));
    await Promise.all([agent.sendToAgent(id, "first"), agent.sendToAgent(id, "second")]);
    expect(sent).toEqual(["first", "second"]);
    expect(bridge.agentCheckpoint).toHaveBeenCalledTimes(1);
    send(id, { type: "steer-read", text: "second" }, settled());
  });

  it("leaves the run going when a steer can't be sent", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "first");
    bridge.sendToAgent.mockRejectedValueOnce(new Error("nope"));
    await agent.sendToAgent(id, "second");
    expect(replies(id)[1].error).toContain("nope");
    expect(store.getState().agentStatus[id]).toBe("running");
    send(id, ...say("Still here."), settled());
    expect(replies(id)[0].content).toBe("Still here.");
  });
});

describe("stopping with a steer waiting", () => {
  it("returns the unread texts and takes their message and empty reply out of the chat", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "first");
    send(id, { type: "start", at: Date.now() }, ...call(id, "t1"));
    await agent.sendToAgent(id, "read me");
    await agent.sendToAgent(id, "never read");
    send(id, done("t1"), { type: "steer-read", text: "read me" });
    bridge.abortAgent.mockImplementationOnce(async () => {
      // pi settles before the answer gets back to the page.
      send(id, settled(1, true));
      return ["never read"];
    });
    await expect(agent.stopAgentRun(id)).resolves.toEqual(["never read"]);
    expect(users(id)).toEqual(["first", "read me"]);
    expect(replies(id)).toHaveLength(2);
    expect(replies(id)[1].run?.aborted).toBe(true);
    expect(agent.unreadSteers(id)).toEqual([]);
  });

  it("keeps a steer pi had already read", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "first");
    await agent.sendToAgent(id, "too late");
    bridge.abortAgent.mockImplementationOnce(async () => {
      send(id, { type: "steer-read", text: "too late" }, settled(0, true));
      return [];
    });
    await expect(agent.stopAgentRun(id)).resolves.toEqual([]);
    expect(users(id)).toEqual(["first", "too late"]);
  });

  it("works with an older app, whose abort answers true", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "first");
    bridge.abortAgent.mockResolvedValueOnce(true as unknown as string[]);
    await expect(agent.stopAgentRun(id)).resolves.toEqual([]);
    send(id, settled(0, true));
  });
});

describe("a run's two checkpoints", () => {
  it("takes one when the run ends and reviews only what's between them", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "first");
    send(id, ...say("Done."), settled());
    await vi.waitFor(() => expect(bridge.agentChanges).toHaveBeenCalled());
    const { checkpoint, end } = replies(id)[0].run!;
    expect(end?.sha).toBeDefined();
    expect(end?.sha).not.toBe(checkpoint?.sha);
    expect(bridge.agentChanges).toHaveBeenCalledWith("p1", checkpoint!.sha, end!.sha);
  });

  it("finishes the last run's end checkpoint before the next run can touch the folder", async () => {
    const id = agentChat();
    const order: string[] = [];
    let finishEnd = () => {};
    await agent.sendToAgent(id, "first");
    bridge.agentCheckpoint.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (finishEnd = r));
      order.push("end");
      return { sha: "end", at: 1 };
    });
    bridge.sendToAgent.mockImplementationOnce(async () => (order.push("sent"), { disposition: "started" }));
    send(id, settled());
    const next = agent.sendToAgent(id, "second");
    await new Promise((r) => setTimeout(r, 20));
    finishEnd();
    await next;
    expect(order).toEqual(["end", "sent"]);
    send(id, settled());
  });
});

describe("the agent's questions", () => {
  const asked: AgentEvent = { type: "question", requestId: "q1", toolCallId: "t1", question: "Which?", options: ["a", "b"] };
  const answerQuestion = vi.fn(async () => true);
  const open = (id: string) => (tool(replies(id)[0], "t1") as { question?: { requestId?: string } }).question?.requestId;

  async function asking() {
    Object.assign(bridge, { answerQuestion });
    const id = agentChat();
    await agent.sendToAgent(id, "go");
    send(id, { type: "start", at: Date.now() }, { type: "message-start" }, { type: "tool-start", id: "t1", name: "ask_user", args: {} }, asked);
    return id;
  }

  it("waits on the step, then keeps the question with its answer", async () => {
    const id = await asking();
    expect(store.getState().agentStatus[id]).toBe("waiting");
    expect(open(id)).toBe("q1");
    await agent.answerQuestion(id, replies(id)[0].id, "t1", "q1", "b");
    expect(answerQuestion).toHaveBeenCalledWith(id, "q1", "b");
    expect(open(id)).toBeUndefined();
    send(id, { type: "tool-end", id: "t1", name: "ask_user", result: { text: "The person answered: b" }, isError: false, allowed: "not-gated" }, settled(1));
    expect(tool(replies(id)[0], "t1")).toMatchObject({ status: "done", output: "The person answered: b", question: { question: "Which?" } });
  });

  it("gives way to a message, and the run goes on", async () => {
    const id = await asking();
    const messages = () => store.getState().chats.find((c) => c.id === id)!.messages;
    expect(agent.openCard(messages())).toEqual({ kind: "question", messageId: replies(id)[0].id });
    await agent.sendToAgent(id, "never mind, do this");
    // Still found with the message waiting below it.
    expect(agent.openCard(messages())?.kind).toBe("question");
    send(id, { type: "tool-end", id: "t1", name: "ask_user", result: { text: "They sent you a message instead" }, isError: false, allowed: "not-gated" });
    expect(agent.openCard(messages())).toBeUndefined();
    expect(store.getState().agentStatus[id]).toBe("running");
  });

  it("an approval is told apart: a message doesn't get past it", async () => {
    const id = agentChat();
    await agent.sendToAgent(id, "go");
    send(id, { type: "start", at: Date.now() }, { type: "tool-start", id: "t2", name: "bash", args: {} }, { type: "approval", requestId: "a1", toolCallId: "t2", tool: "bash", options: [] } as unknown as AgentEvent);
    expect(agent.openCard(store.getState().chats.find((c) => c.id === id)!.messages)?.kind).toBe("approval");
  });

  it("closes an open question when pi ends", async () => {
    const id = await asking();
    send(id, { type: "exit", code: 1, signal: null });
    expect(tool(replies(id)[0], "t1")).toMatchObject({ status: "interrupted" });
    expect(store.getState().agentStatus[id]).toBeUndefined();
  });

  it("closes it when the run is stopped", async () => {
    const id = await asking();
    send(id, settled(0, true));
    expect(tool(replies(id)[0], "t1")).toMatchObject({ status: "error", output: "Stopped." });
  });
});

describe("changing the approval mode during a run", () => {
  it("leaves the run and its open card alone, and restarts the agent for the next message", async () => {
    const stopAgent = vi.fn(async () => {});
    Object.assign(bridge, { stopAgent });
    const id = agentChat();
    await agent.sendToAgent(id, "go");
    // (The stand-in was "running" before this page started it, so it was restarted once.)
    stopAgent.mockClear();
    send(id, { type: "start", at: Date.now() }, ...call(id, "t1"), { type: "approval", requestId: "a1", toolCallId: "t1", tool: "bash", options: [] });
    agent.setApprovalMode(id, "ask");
    expect(stopAgent).not.toHaveBeenCalled();
    send(id, done("t1"), settled(1));
    await agent.sendToAgent(id, "next");
    expect(stopAgent).toHaveBeenCalledWith(id);
  });
});

describe("changing what the agent is told", () => {
  it("restarts an agent that was started with other instructions, and only then", async () => {
    let up = false;
    const stopAgent = vi.fn(async () => void (up = false));
    Object.assign(bridge, { stopAgent });
    bridge.agentRunning.mockImplementation(async () => up);
    bridge.startAgent.mockImplementation(async () => ((up = true), { pid: 1 }));
    store.actions.setSettings({ memory: "I live in Lisbon." });
    const id = agentChat();
    const turn = async (text: string) => {
      await agent.sendToAgent(id, text);
      send(id, { type: "start", at: Date.now() }, settled(0));
    };
    await turn("one");
    await turn("two");
    expect(bridge.startAgent).toHaveBeenCalledTimes(1);
    expect(stopAgent).not.toHaveBeenCalled();
    store.actions.setSettings({ memory: "" });
    await turn("three");
    expect(stopAgent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(bridge.startAgent.mock.calls.at(-1))).not.toContain("Lisbon");
  });
});
