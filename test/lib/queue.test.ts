// Waiting messages: in order, paused after Stop or an error and after a reload, each sent once,
// and nothing on disk for an incognito chat.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Waiting } from "@/lib/queue";
import { msg, picture, pngDataUrl } from "../helpers";

const disk = new Map<string, string>();
let room = Infinity;
beforeAll(() => {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > room) throw new Error("QuotaExceededError");
      disk.set(k, v);
    },
    removeItem: (k: string) => void disk.delete(k),
    key: (i: number) => [...disk.keys()][i] ?? null,
    get length() {
      return disk.size;
    },
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterAll(() => {
  vi.unstubAllGlobals();
});

let q: typeof import("@/lib/queue");
let r: typeof import("@/lib/queue-run");
/** A fresh module is a reloaded page: memory gone, localStorage kept. */
async function reload() {
  vi.resetModules();
  q = await import("@/lib/queue");
  r = await import("@/lib/queue-run");
  q.setPrivateQueueCheck((id) => id === "secret");
}
beforeEach(async () => {
  disk.clear();
  room = Infinity;
  await reload();
});

const stored = (id: string) => disk.get(q.QUEUE_PREFIX + id);
const texts = (id: string) => q.getQueue(id).items.map((i) => i.text);

/** A page with plain chats a and b and an agent chat g, noting what was sent. */
function page() {
  const sent: string[] = [];
  const working = new Set<string>();
  const run: ReturnType<typeof r.queueRunner> = r.queueRunner({
    kind: (id) => (id === "g" ? "agent" : id === "gone" ? null : "plain"),
    working: (id) => working.has(id),
    deliver: (id: string, item: Waiting) => {
      sent.push(`${id}:${item.text}`);
      if (id === "g") working.add(id);
      else run.replyStarted(id);
    },
  });
  const add = (id: string, ...words: string[]) => words.forEach((text) => run.add(id, { text }));
  return { run, sent, working, add };
}

describe("a plain chat's queue", () => {
  it("tells the thread, once, when a message went by itself", () => {
    const { run, add } = page();
    run.replyStarted("a");
    add("a", "one", "two");
    run.replyEnded("a", true);
    expect(r.takeSentByItself("a")).toBe(true);
    expect(r.takeSentByItself("a")).toBe(false);
    // Send now is the person's doing.
    expect(run.sendNow("a", q.getQueue("a").items[0].id)).toBe("abort");
    run.replyEnded("a", false);
    expect(r.takeSentByItself("a")).toBe(false);
  });

  it("sends in order, one reply at a time", () => {
    const { run, sent, add } = page();
    run.replyStarted("a");
    add("a", "one", "two");
    expect(sent).toEqual([]);
    run.replyEnded("a", true);
    expect(sent).toEqual(["a:one"]);
    run.replyEnded("a", true);
    run.replyEnded("a", true);
    expect(sent).toEqual(["a:one", "a:two"]);
    expect(stored("a")).toBeUndefined();
  });

  it("holds after Stop, and after an error, until the person sends", () => {
    for (const how of ["stop", "error"]) {
      const { run, sent, add } = page();
      run.replyStarted("a");
      add("a", how);
      if (how === "stop") run.stopping("a");
      run.replyEnded("a", false);
      expect(sent).toEqual([]);
      expect(q.getQueue("a").held).toBe(true);
      // A good reply that wasn't the person sending (a retry) doesn't un-pause it.
      run.replyStarted("a");
      run.replyEnded("a", true);
      expect(sent).toEqual([]);
      q.release("a"); // the person sends something
      run.replyStarted("a");
      run.replyEnded("a", true);
      expect(sent).toEqual([`a:${how}`]);
      run.replyEnded("a", true);
    }
  });

  it("waits behind earlier messages when sent just as a reply ends", () => {
    const { run, sent, add } = page();
    run.replyStarted("a");
    add("a", "first");
    run.replyEnded("a", true);
    // The page still looks busy or not: either way the runner says wait, and only one is out.
    expect(run.mustWait("a")).toBe(true);
    add("a", "typed");
    expect(sent).toEqual(["a:first"]);
    run.replyEnded("a", true);
    expect(sent).toEqual(["a:first", "a:typed"]);
  });

  it("Send now stops the reply, then sends that one, and the rest follow", () => {
    const { run, sent, add } = page();
    run.replyStarted("a");
    add("a", "one", "two");
    const two = q.getQueue("a").items[1].id;
    expect(run.sendNow("a", two)).toBe("abort");
    expect(run.sendNow("a", two)).toBe("abort"); // pressed twice
    expect(sent).toEqual([]);
    run.replyEnded("a", false);
    expect(sent).toEqual(["a:two"]);
    run.replyEnded("a", true);
    expect(sent).toEqual(["a:two", "a:one"]);
  });

  it("Stop after Send now cancels it", () => {
    const { run, sent, add } = page();
    run.replyStarted("a");
    add("a", "one");
    run.sendNow("a", q.getQueue("a").items[0].id);
    run.stopping("a");
    run.replyEnded("a", false);
    expect(sent).toEqual([]);
    expect(texts("a")).toEqual(["one"]);
  });

  it("goes by itself for a chat that isn't the one replying, and Send next moves it up", () => {
    const { run, sent, add } = page();
    run.replyStarted("a");
    add("b", "one", "two");
    expect(run.sendNow("b", q.getQueue("b").items[1].id)).toBe("next");
    run.replyEnded("a", false);
    expect(sent).toEqual(["b:two"]);
  });

  it("doesn't send what another tab already took", () => {
    const { run, sent, add } = page();
    run.replyStarted("a");
    add("a", "one");
    disk.delete(q.QUEUE_PREFIX + "a");
    run.replyEnded("a", true);
    expect(sent).toEqual([]);
    expect(texts("a")).toEqual([]);
  });

  it("follows another tab's changes", () => {
    q.enqueue("a", { text: "one" });
    disk.delete(q.QUEUE_PREFIX + "a");
    q.queueChanged(q.QUEUE_PREFIX + "a");
    expect(texts("a")).toEqual([]);
  });
});

describe("an agent chat's queue", () => {
  it("sends one per run, and holds after a stopped or failed one", () => {
    const { run, sent, working, add } = page();
    working.add("g");
    add("g", "one", "two", "three");
    expect(sent).toEqual([]);
    working.delete("g");
    run.runEnded("g", true);
    expect(sent).toEqual(["g:one"]);
    working.delete("g");
    run.runEnded("g", false);
    expect(sent).toEqual(["g:one"]);
    expect(q.getQueue("g").held).toBe(true);
    expect(run.sendNow("g", q.getQueue("g").items[0].id)).toBe("sent");
    working.delete("g");
    run.runEnded("g", true);
    expect(sent).toEqual(["g:one", "g:two", "g:three"]);
  });

  it("reads a run's end from its last reply", () => {
    const run = { startedAt: 1 };
    expect(r.runFailed([msg({ role: "assistant", run })])).toBe(false);
    expect(r.runFailed([msg({ role: "assistant", run: { ...run, aborted: true } })])).toBe(true);
    expect(r.runFailed([msg({ role: "assistant", run: { ...run, interrupted: true } })])).toBe(true);
    expect(r.runFailed([msg({ role: "assistant", run, error: "no" })])).toBe(true);
  });
});

describe("keeping the queue", () => {
  it("comes back paused after a reload, attachments and all", async () => {
    q.enqueue("a", { text: "later", attachments: [picture(pngDataUrl())] });
    await reload();
    const queue = q.getQueue("a");
    expect(queue.held).toBe(true);
    expect(queue.items[0].attachments?.[0].dataUrl).toBe(pngDataUrl());
    const { run, sent } = page();
    run.replyStarted("b");
    run.replyEnded("b", true);
    expect(sent).toEqual([]);
  });

  it("keeps the words, and names what it couldn't, when storage is short", async () => {
    room = 200;
    q.enqueue("a", { text: "later", attachments: [picture(pngDataUrl(), "cat.png")] });
    expect(q.getQueue("a").items[0].attachments).toHaveLength(1); // still whole in this window
    await reload();
    expect(q.getQueue("a").items[0]).toMatchObject({ text: "later", lost: ["cat.png"] });
  });

  it("says so when not even the words fit", () => {
    room = 0;
    q.enqueue("a", { text: "later" });
    expect(q.getQueue("a").unsaved).toBe(true);
    expect(q.take("a")?.text).toBe("later");
  });

  it("never writes an incognito chat's queue, even once it's forgotten", () => {
    q.enqueue("secret", { text: "quiet" });
    expect(texts("secret")).toEqual(["quiet"]);
    q.forgetQueue("secret");
    q.setPrivateQueueCheck(() => false); // the store no longer knows the chat
    q.enqueue("secret", { text: "late" });
    expect(texts("secret")).toEqual([]);
    expect([...disk.values()].join()).toBe("");
  });

  it("drops a deleted chat's queue and brings it back on Undo, paused", () => {
    q.enqueue("a", { text: "one" });
    q.deleteQueue("a");
    expect(stored("a")).toBeUndefined();
    q.restoreQueue("a");
    expect(q.getQueue("a").held).toBe(true);
    expect(stored("a")).toContain("one");
  });

  it("prunes queues whose chat is gone", () => {
    q.enqueue("a", { text: "one" });
    q.enqueue("old", { text: "two" });
    q.pruneQueues((id) => id === "a");
    expect(stored("old")).toBeUndefined();
    expect(stored("a")).toBeDefined();
  });
});
