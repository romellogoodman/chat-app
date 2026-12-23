// The side chat: what a side question sends, that it leaves the chat alone, and how it waits.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { continueSide } from "@/lib/branch";
import { chatHistory, fitRequest } from "@/lib/request";
import {
  agentMessages,
  askSide,
  forgetSide,
  getSide,
  plainFences,
  retrySide,
  runWaiting,
  setMainBusy,
  setSideDraft,
  SIDE_NOTE,
  sideRequest,
  sideToKeep,
  stopSide,
} from "@/lib/side-chat";
import { actions, getState } from "@/lib/store";
import type { Chat, Message, Settings } from "@/lib/types";

type Body = { messages: { role: string; content?: unknown }[]; tools?: unknown[]; tool_choice?: unknown };
vi.setConfig({ testTimeout: 15_000 });

let bodies: Body[] = [];
/** Ends the replies being streamed. */
let open: (() => void)[] = [];

beforeEach(() => {
  bodies = [];
  open = [];
  setMainBusy(() => false);
  actions.setSettings({ provider: "lmstudio", baseUrl: "http://localhost:1234/v1", model: "m", connection: "browser", interactive: "off", systemPrompt: "Be plain." });
  vi.stubGlobal("fetch", async (_: unknown, init: { body: string; signal: AbortSignal }) => {
    bodies.push(JSON.parse(init.body));
    const data = (x: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(x)}\n\n`);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(data({ choices: [{ index: 0, delta: { content: "Yes." } }] }));
        init.signal.addEventListener("abort", () => c.error(new DOMException("Aborted", "AbortError")));
        open.push(() => {
          c.enqueue(data({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
          c.close();
        });
      },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  });
});
afterEach(async () => {
  for (const end of open.splice(0)) {
    try {
      end();
    } catch {}
  }
  await new Promise((r) => setTimeout(r, 20));
  vi.unstubAllGlobals();
});

const msg = (id: string, role: Message["role"], content: string, more: Partial<Message> = {}): Message => ({ id, role, content, createdAt: 1, ...more });
const chat = (id: string, messages: Message[], more: Partial<Chat> = {}): Chat => ({ id, title: "Trip", messages, createdAt: 1, updatedAt: 1, ...more });
const two = () => [msg("u1", "user", "Plan a trip"), msg("a1", "assistant", "Go to Lisbon.")];
const request = (c: Chat, settings: Settings, question: string, before: Message[] = []) =>
  sideRequest({ chat: c, project: undefined, settings, before, question: msg("q", "user", question), signal: new AbortController().signal });
// The first reply loads the AI SDK, which takes a busy computer more than waitFor's one second.
const until = (ok: () => boolean) => vi.waitFor(() => expect(ok()).toBe(true), { timeout: 4500 });

describe("what a side question sends", () => {
  it("starts as the chat's next request would, then the question, noted once", async () => {
    const c = chat("c", two());
    const settings = getState().settings;
    const main = await fitRequest({ ...chatHistory(c.messages, c.summary), settings, project: undefined, signal: new AbortController().signal });
    const side = await request(c, settings, "Why?", [msg("q1", "user", "When?"), msg("r1", "assistant", "In May.")]);
    expect(side.slice(0, main.length)).toEqual(main);
    expect(side.slice(main.length)).toEqual([
      { role: "user", content: `${SIDE_NOTE}\n\nWhen?` },
      { role: "assistant", content: "In May." },
      { role: "user", content: "Why?" },
    ]);
  });

  it("joins the question to a last message that got no reply, past an empty one still coming", async () => {
    const c = chat("c", [...two(), msg("u2", "user", "And in June?"), msg("a2", "assistant", "")]);
    const side = await request(c, getState().settings, "Why?");
    expect(side.at(-1)).toEqual({ role: "user", content: `And in June?\n\n${SIDE_NOTE}\n\nWhy?` });
  });

  it("summarizes a chat that no longer fits without touching the chat", async () => {
    const long = Array.from({ length: 8 }, (_, i) => msg(`m${i}`, i % 2 ? "assistant" : "user", "word ".repeat(600)));
    const c = chat("c", long);
    let made;
    const settings = { ...getState().settings, contextLengths: { m: 4096 } };
    const done = sideRequest({ chat: c, project: undefined, settings, before: [], question: msg("q", "user", "Why?"), signal: new AbortController().signal, onSummary: (s) => (made = s) });
    await until(() => open.length === 1);
    open.splice(0)[0]();
    const side = await done;
    expect(made).toMatchObject({ text: "Yes." });
    expect(c.summary).toBeUndefined();
    expect(side.map((m) => m.content).join()).toContain("Summary of the earlier part");
  });

  it("reads an agent chat as text, naming the tools it ran", () => {
    const steps: Message["steps"] = [
      { type: "tool", id: "t1", name: "read", args: { path: "a.ts" }, status: "done" },
      { type: "tool", id: "t2", name: "bash", args: { command: "npm test\nls" }, status: "done" },
    ];
    const made = agentMessages([msg("u", "user", "Fix it"), msg("a", "assistant", "Fixed.", { steps, run: { startedAt: 1 } }), msg("e", "assistant", "")]);
    expect(made.map((m) => m.content)).toEqual(["Fix it", "Fixed.\n\n(Tools it ran: read a.ts, bash npm test)"]);
    expect(made[1].steps).toBeUndefined();
  });

  it("keeps the tool prompt and definitions in Tools mode, with none to be called", async () => {
    actions.setSettings({ interactive: "tools" });
    actions.upsertChat(chat("tools", two()));
    setSideDraft("tools", "Why?");
    askSide("tools");
    await until(() => open.length === 1);
    expect(bodies[0].tools).toHaveLength(4);
    expect(bodies[0].tool_choice).toBe("none");
  });
});

describe("asking", () => {
  it("leaves the chat as it was and answers on the side", async () => {
    const c = chat("plain", two());
    actions.upsertChat(c);
    setSideDraft("plain", "Why?");
    askSide("plain");
    await until(() => open.length === 1);
    open.splice(0)[0]();
    await until(() => getSide("plain").status === "idle");
    expect(getSide("plain").messages.map((m) => m.content)).toEqual(["Why?", "Yes."]);
    expect(getState().chats.find((x) => x.id === "plain")!.messages).toEqual(c.messages);
  });

  it("carries what the person wrote about themselves, but never from an incognito chat", async () => {
    actions.setSettings({ memory: "I live in Lisbon." });
    try {
      actions.upsertChat(chat("known", two()));
      actions.upsertChat(chat("incognito", two(), { private: true }));
      for (const id of ["known", "incognito"]) {
        setSideDraft(id, "Why?");
        askSide(id);
        await until(() => open.length === 1);
        open.shift()!();
        await until(() => getSide(id).status === "idle");
      }
      expect(bodies).toHaveLength(2);
      expect(JSON.stringify(bodies[0])).toContain("I live in Lisbon.");
      expect(JSON.stringify(bodies[1])).not.toContain("I live in Lisbon.");
      expect(bodies[1].messages.filter((m) => m.role === "system")).toHaveLength(1);
    } finally {
      actions.setSettings({ memory: undefined });
    }
  });

  it("tells an agent chat's side question nothing about widgets", async () => {
    actions.setSettings({ interactive: "json" });
    actions.upsertChat(chat("agent", two(), { agent: { mode: "ask" } }));
    setSideDraft("agent", "Why?");
    askSide("agent");
    await until(() => open.length === 1);
    expect(bodies[0].messages[0]).toEqual({ role: "system", content: "Be plain." });
    open.splice(0)[0]();
    await until(() => getSide("agent").status === "idle");
  });

  it("waits for the chat's reply on a local server, and Stop hands the words back", async () => {
    actions.upsertChat(chat("wait", two()));
    let busy = true;
    setMainBusy(() => busy);
    setSideDraft("wait", "Why?");
    askSide("wait");
    expect(getSide("wait").status).toBe("waiting");
    stopSide("wait");
    expect(getSide("wait")).toMatchObject({ status: "idle", draft: "Why?", messages: [] });
    askSide("wait");
    busy = false;
    runWaiting();
    await until(() => bodies.length === 1);
    expect(getSide("wait").status).toBe("replying");
  });

  it("takes one side reply at a time on a local server; Stop keeps what came, and can ask again", async () => {
    actions.upsertChat(chat("one", two()));
    actions.upsertChat(chat("two", two()));
    for (const id of ["one", "two"]) {
      setSideDraft(id, "Why?");
      askSide(id);
    }
    await until(() => getSide("one").messages.at(-1)?.content === "Yes.");
    expect(getSide("two").status).toBe("waiting");
    stopSide("one");
    await until(() => getSide("two").status === "replying");
    expect(getSide("one").messages.at(-1)).toMatchObject({ content: "Yes." });
    expect(getSide("one").messages.at(-1)!.error).toBeUndefined();
    stopSide("two");
    await until(() => getSide("two").status === "idle");
    retrySide("two");
    expect(getSide("two").messages).toHaveLength(2);
    await until(() => bodies.length === 3);
    stopSide("two");
    await until(() => getSide("two").status === "idle");
  });

  it("is forgotten with an incognito chat, its reply stopped", async () => {
    actions.upsertChat(chat("secret", two(), { private: true }));
    setSideDraft("secret", "Why?");
    askSide("secret");
    await until(() => bodies.length === 1);
    forgetSide("secret");
    await new Promise((r) => setTimeout(r, 20));
    setSideDraft("secret", "late");
    expect(getSide("secret")).toMatchObject({ messages: [], draft: "" });
  });
});

it("draws no widgets from a side reply", () => {
  expect(plainFences('```ui\n{"type":"chart"}\n```')).toBe('```text\n{"type":"chart"}\n```');
  expect(plainFences('```json\n{ "type": "steps" }\n```')).toBe('```text\n{ "type": "steps" }\n```');
  expect(sideToKeep([msg("q", "user", "?"), msg("r", "assistant", "```ui\n{}\n```")])[1].content).toBe("```text\n{}\n```");
  expect(plainFences('```json\n{"a":1}\n```\n```\nplain\n```')).toBe('```json\n{"a":1}\n```\n```\nplain\n```');
});

describe("Continue in a new chat", () => {
  it("makes an ordinary chat of both, incognito and summarized as the first was", () => {
    let n = 0;
    const c = chat("c", two(), { private: true, projectId: "p", summary: { text: "s", upTo: "u1", at: 1 } });
    const side = sideToKeep([msg("q1", "user", "Why?"), msg("r1", "assistant", "Sun."), msg("q2", "user", "?"), msg("r2", "assistant", "", { error: "x" })]);
    const made = continueSide(c, c.messages, side, { now: 2, uid: () => `n${n++}`, titles: [c.title] });
    expect(made).toMatchObject({ title: "Trip (branch)", private: true, projectId: "p", summary: { upTo: made.messages[0].id } });
    expect(made.messages.map((m) => m.content)).toEqual(["Plan a trip", "Go to Lisbon.", "Why?", "Sun."]);
    expect(new Set(made.messages.map((m) => m.id)).size).toBe(4);
  });
});
