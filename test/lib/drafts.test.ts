// One draft per chat: saved after a pause, incognito ones never, gone ones don't pile up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as drafts from "@/lib/drafts";
import { picture, pngDataUrl } from "../helpers";

const disk = new Map<string, string>();
beforeAll(() => {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => void disk.set(k, v),
    removeItem: (k: string) => void disk.delete(k),
    key: (i: number) => [...disk.keys()][i] ?? null,
    get length() {
      return disk.size;
    },
  });
  drafts.setPrivateDraftCheck((id) => id === "secret");
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
beforeEach(() => vi.useFakeTimers());

const saved = (key: string) => disk.get(drafts.DRAFT_PREFIX + key);

describe("drafts", () => {
  it("picks the chat's draft, else the new chat's", () => {
    expect(drafts.draftKey({ chatId: "c", projectId: "p" })).toBe("c");
    expect(drafts.draftKey({ projectId: "p", incognito: true })).toBe("project:p");
    expect(drafts.draftKey({ incognito: true })).toBe("incognito");
    expect(drafts.draftKey({})).toBe("new");
  });

  it("saves each draft on its own, after a pause", () => {
    disk.set(drafts.DRAFT_PREFIX + "other-tab", "theirs");
    drafts.setDraft("a", "hel");
    drafts.setDraft("a", "hello");
    expect(saved("a")).toBeUndefined();
    vi.advanceTimersByTime(500);
    expect(saved("a")).toBe("hello");
    expect(saved("other-tab")).toBe("theirs");
  });

  it("flushes at once when asked", () => {
    drafts.setDraft("b", "now");
    drafts.flushDrafts();
    expect(saved("b")).toBe("now");
  });

  it("never writes an incognito draft", () => {
    drafts.setDraft("secret", "x");
    drafts.insertIntoDraft(drafts.INCOGNITO_DRAFT, "y");
    drafts.flushDrafts();
    expect(saved("secret")).toBeUndefined();
    expect(saved("incognito")).toBeUndefined();
    expect(drafts.getDraft("secret")).toBe("x");
  });

  it("saves nothing that turns up after an incognito chat is forgotten", () => {
    let open = true;
    drafts.setPrivateDraftCheck((id) => id === "secret" || (open && id === "gone"));
    drafts.setDraft("gone", "said aloud");
    drafts.forgetDraft("gone");
    open = false; // the store no longer knows the chat, so nothing says it was incognito
    drafts.insertIntoDraft("gone", "and the rest, transcribed late");
    vi.advanceTimersByTime(500);
    drafts.flushDrafts();
    expect(saved("gone")).toBeUndefined();
    expect(drafts.getDraft("gone")).toBe("");
  });

  it("moves what's typed between the new chat and the incognito one, off the disk", () => {
    drafts.setDraft("new", "plan");
    drafts.flushDrafts();
    drafts.moveDraft("new", "incognito");
    drafts.flushDrafts();
    expect(saved("new")).toBeUndefined();
    expect(drafts.getDraft("incognito")).toContain("plan");
    drafts.clearDraft("incognito");
  });

  it("adds outside text below what's typed", () => {
    drafts.insertIntoDraft("c", "> quoted");
    drafts.insertIntoDraft("c", "more");
    expect(drafts.getDraft("c")).toBe("> quoted\n\nmore");
  });

  it("drops a deleted chat's draft and brings it back on Undo", () => {
    const file = picture(pngDataUrl());
    drafts.setDraft("d", "keep me");
    drafts.flushDrafts();
    drafts.deleteDraft("d");
    expect(saved("d")).toBeUndefined();
    expect(drafts.getDraft("d")).toBe("");
    drafts.setDraftFiles("d", [file]); // the composer leaving the deleted chat
    expect(drafts.getDraftFiles("d")).toEqual([]);
    drafts.restoreDraft("d");
    drafts.flushDrafts();
    expect(saved("d")).toBe("keep me");
    expect(drafts.getDraftFiles("d")).toEqual([file]);
  });

  it("prunes drafts of chats that are gone", () => {
    disk.clear();
    for (const k of ["gone", "here", "new"]) disk.set(drafts.DRAFT_PREFIX + k, "t");
    disk.set("chat-app:settings", "{}");
    drafts.pruneDrafts((k) => k === "here");
    expect([...disk.keys()]).toEqual(["chat-app:draft:here", "chat-app:draft:new", "chat-app:settings"]);
  });
});
