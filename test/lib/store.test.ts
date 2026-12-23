// The store's merges (Import: newer copy wins) and what it hands the database, against an
// in-memory database. The store needs `window` and localStorage to start; both are stand-ins here.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Changes, ChatStorage, Snapshot } from "@/lib/storage";
import { chat, project } from "../helpers";

const db = {
  snapshot: { chats: [], projects: [] } as Snapshot,
  saves: [] as Changes[],
  fail: false,
};
const memory: ChatStorage = {
  kind: "indexeddb",
  load: async () => db.snapshot,
  save: async (c) => {
    if (db.fail) throw new Error("QuotaExceededError");
    db.saves.push(structuredClone(c));
  },
};
vi.mock("@/lib/storage", () => ({ openStorage: async () => memory }));

const here = chat({ id: "here", title: "Here", updatedAt: 100 });
const kept = chat({ id: "kept", title: "Kept", updatedAt: 500 });

let store: typeof import("@/lib/store");
const events: Record<string, () => void> = {};
beforeAll(async () => {
  const local = new Map<string, string>();
  vi.stubGlobal("window", { addEventListener: (type: string, fn: () => void) => void (events[type] = fn) });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db.snapshot = { chats: [here, kept], projects: [project({ id: "p1", name: "Old", updatedAt: 100 })] };
  store = await import("@/lib/store");
  store.getState(); // starts loading
  await vi.waitFor(() => expect(store.getState().ready).toBe(true));
});
afterAll(() => {
  vi.unstubAllGlobals();
});
beforeEach(() => {
  db.saves = [];
  db.fail = false;
});

describe("importChats: merge by id, newer wins", () => {
  it("adds new chats, replaces older copies, skips the rest, and saves only what changed", async () => {
    const newer = { ...here, title: "Here (edited elsewhere)", updatedAt: 200 };
    const older = { ...kept, title: "Kept (stale)", updatedAt: 400 };
    const fresh = chat({ id: "fresh", title: "Fresh", updatedAt: 300 });
    const result = await store.actions.importChats([newer, older, fresh]);
    expect(result).toEqual({ added: 1, updated: 1, skipped: 1 });

    const { chats } = store.getState();
    expect(chats.map((c) => c.title)).toEqual(["Kept", "Fresh", "Here (edited elsewhere)"]); // newest first
    expect(db.saves).toHaveLength(1);
    expect(db.saves[0].chats.map((c) => c.id).sort()).toEqual(["fresh", "here"]);
    expect(db.saves[0].deletedChats).toEqual([]);
  });

  it("counts the newest copy when a file holds the same chat twice", async () => {
    const a = chat({ id: "twice", title: "First copy", updatedAt: 10 });
    const b = { ...a, title: "Second copy", updatedAt: 20 };
    expect(await store.actions.importChats([b, a])).toEqual({ added: 1, updated: 0, skipped: 0 });
    expect(store.getState().chats.find((c) => c.id === "twice")!.title).toBe("Second copy");
  });

  it("an equal updatedAt keeps the copy already here", async () => {
    const same = { ...kept, title: "Same time, other words" };
    expect(await store.actions.importChats([same])).toEqual({ added: 0, updated: 0, skipped: 1 });
    expect(store.getState().chats.find((c) => c.id === "kept")!.title).toBe("Kept");
    expect(db.saves).toEqual([]);
  });

  it("changes nothing when the database is full, and says so", async () => {
    db.fail = true;
    const before = store.getState().chats;
    await expect(store.actions.importChats([chat({ id: "big", updatedAt: 1 })])).rejects.toThrow(/isn't room in this browser's storage/);
    expect(store.getState().chats).toBe(before);
  });
});

describe("importProjects", () => {
  it("adds new projects and replaces older copies only", () => {
    const r = store.actions.importProjects([
      project({ id: "p1", name: "Newer", updatedAt: 200 }),
      project({ id: "p2", name: "Brand new", updatedAt: 1 }),
    ]);
    expect(r).toEqual({ added: 1, updated: 1, skipped: 0 });
    expect(store.actions.importProjects([project({ id: "p1", name: "Stale", updatedAt: 150 })])).toEqual({ added: 0, updated: 0, skipped: 1 });
    expect(store.getState().projects.find((p) => p.id === "p1")!.name).toBe("Newer");
  });
});

describe("what gets saved", () => {
  it("sends a deleted chat as a deleted id, and never an incognito chat", async () => {
    vi.useFakeTimers();
    try {
      store.actions.upsertChat(chat({ id: "secret", private: true, updatedAt: 1 }));
      store.actions.deleteChat("fresh");
      await vi.advanceTimersByTimeAsync(400);
    } finally {
      vi.useRealTimers();
    }
    const all = db.saves.flatMap((s) => s.chats.map((c) => c.id));
    expect(all).not.toContain("secret");
    expect(db.saves.flatMap((s) => s.deletedChats)).toEqual(["fresh"]);
    expect(store.savedChats().map((c) => c.id)).not.toContain("secret");
  });
});

describe("when the page goes away", () => {
  it("saves what was still waiting out its pause, without the incognito chat", async () => {
    store.actions.upsertChat(chat({ id: "leaving", updatedAt: 2 }));
    store.actions.upsertChat(chat({ id: "hidden", private: true, updatedAt: 3 }));
    events.pagehide();
    await vi.waitFor(() => expect(db.saves).toHaveLength(1), { timeout: 200 }); // under the 300ms pause
    expect(db.saves[0].chats.map((c) => c.id)).toEqual(["leaving"]);
  });
});

describe("a chat's waiting messages", () => {
  it("go with it: dropped on delete, back on Undo, and gone with an incognito chat", async () => {
    const queue = await import("@/lib/queue");
    const c = chat({ id: "q", updatedAt: 1 });
    store.actions.upsertChat(c);
    queue.enqueue("q", { text: "waiting" });
    store.actions.deleteChat("q");
    expect(queue.getQueue("q").items).toEqual([]);
    store.actions.restoreChat(c, 0);
    expect(queue.getQueue("q")).toMatchObject({ held: true, items: [{ text: "waiting" }] });

    store.actions.upsertChat(chat({ id: "quiet", private: true, updatedAt: 1 }));
    queue.enqueue("quiet", { text: "secret words" });
    expect(localStorage.getItem(queue.QUEUE_PREFIX + "quiet")).toBeNull();
    store.actions.dropPrivateChats(null);
    expect(queue.getQueue("quiet").items).toEqual([]);
  });
});
