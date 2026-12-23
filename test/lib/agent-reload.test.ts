// A page that loads with a run cut off (a reload, a crash, a quit): the chats arrive from the
// database a moment after the page does, and what was open in them must still be closed.
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ChatStorage } from "@/lib/storage";
import type { Chat } from "@/lib/types";
import { chat } from "../helpers";

const open = { type: "tool" as const, id: "t1", name: "ask_user", status: "running" as const, question: { requestId: "q1", question: "?", options: [] } };
const saved: Chat = chat({
  id: "cut",
  projectId: "p1",
  agent: { mode: "ask" },
  messages: [{ id: "m1", role: "assistant", content: "", createdAt: 1, run: { startedAt: 1 }, steps: [open] }],
});
const slow: ChatStorage = {
  kind: "indexeddb",
  load: () => new Promise((resolve) => setTimeout(resolve, 30, { chats: [saved], projects: [] })),
  save: async () => {},
};
vi.mock("@/lib/storage", () => ({ openStorage: async () => slow }));
afterAll(() => vi.unstubAllGlobals());

describe("listenForAgents on load", () => {
  it("interrupts a run that was waiting on a question", async () => {
    vi.stubGlobal("window", { chatAppDesktop: { agentState: async () => ({ alive: true, busy: false }), onAgentEvent: () => () => {} } });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const store = await import("@/lib/store");
    const agent = await import("@/lib/agent");
    agent.listenForAgents(); // as the page does on mount, before the chats are read
    await vi.waitFor(() => expect(store.getState().chats[0]?.messages[0].run?.interrupted).toBe(true));
    expect(store.getState().chats[0].messages[0].steps?.[0]).toMatchObject({ status: "interrupted" });
  });
});
