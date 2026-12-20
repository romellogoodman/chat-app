// files.ts: names for saved files, and the sentence Import says. The merge itself is the store's
// (test/lib/store.test.ts); here the store and the project-file database are stand-ins.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedImport, PortableProject } from "@/lib/portable";
import type { Chat, Project } from "@/lib/types";

const state = { projects: [] as Project[] };
const importChats = vi.fn(async (chats: Chat[]) => ({ added: chats.length, updated: 0, skipped: 0 }));
const importProjects = vi.fn((projects: Project[]) => ({ added: projects.length, updated: 0, skipped: 0 }));
vi.mock("@/lib/store", () => ({
  getState: () => state,
  savedChats: () => [],
  actions: { importChats: (c: Chat[]) => importChats(c), importProjects: (p: Project[]) => importProjects(p) },
}));
const stored = new Map<string, string>();
const putProjectFileTexts = vi.fn(async (_project: string, files: { id: string; text: string }[]) => {
  for (const f of files) stored.set(f.id, f.text);
});
vi.mock("@/lib/project-files", () => ({
  putProjectFileTexts: (p: string, f: { id: string; text: string }[]) => putProjectFileTexts(p, f),
  readProjectFiles: async (ids: string[]) => new Map(ids.filter((id) => stored.has(id)).map((id) => [id, stored.get(id)!])),
}));

const { dateStamp, fileSlug, importParsed } = await import("@/lib/files");
const { chat, project } = await import("../helpers");

beforeEach(() => {
  state.projects = [];
  stored.clear();
  importChats.mockClear();
  importProjects.mockClear();
});

const parsed = (p: Partial<ParsedImport>): ParsedImport => ({
  chats: [],
  projects: [],
  damaged: [],
  source: "Chat",
  messages: 0,
  empty: 0,
  skippedParts: 0,
  ...p,
});

describe("file names", () => {
  it.each([
    ["My trip: Lisbon?", "my-trip-lisbon"],
    ["  ---  ", "chat"],
    ["Café crème", "cafe-creme"],
    ["日本語のチャット", "日本語のチャット"],
    ["a".repeat(59) + " b c", "a".repeat(59)],
  ])("fileSlug(%j) is %j", (title, slug) => expect(fileSlug(title)).toBe(slug));

  it("dateStamp is the local date", () => {
    expect(dateStamp(new Date(2026, 11, 4, 23, 59))).toBe("2026-12-04");
    expect(dateStamp(new Date(2026, 0, 1, 0, 0))).toBe("2026-01-01");
  });
});

describe("importParsed says what happened", () => {
  it("for this app's own file", async () => {
    importChats.mockResolvedValueOnce({ added: 2, updated: 1, skipped: 1 });
    const out = await importParsed("chats.json", parsed({ chats: [chat(), chat(), chat(), chat()] }));
    expect(out).toBe("2 chats added, 1 updated, 1 already here.");
  });

  it("for one chat", async () => {
    expect(await importParsed("a.json", parsed({ chats: [chat()] }))).toBe("1 chat added.");
  });

  it("names the first damaged chat", async () => {
    const out = await importParsed("a.json", parsed({ chats: [chat()], damaged: [{ title: "Broken", reason: "message 1 has no date" }] }));
    expect(out).toBe("1 chat added, 1 damaged and left out (Broken: message 1 has no date).");
  });

  it("for a ChatGPT export, with what was left out", async () => {
    const out = await importParsed(
      "conversations.json",
      parsed({ source: "ChatGPT", chats: [chat(), chat()], messages: 9, empty: 1, skippedParts: 3 }),
    );
    expect(out).toBe("From ChatGPT: 2 chats added (9 messages). Left out: 1 empty conversation and 3 pictures, files or tool steps.");
  });

  it("throws when the file had nothing in it", async () => {
    await expect(importParsed("empty.json", parsed({}))).rejects.toThrow("empty.json has no chats in it, so nothing was imported.");
  });

  it("merges projects first, newest copy in the file, older than here skipped, and keeps file text", async () => {
    state.projects = [project({ id: "here", updatedAt: 500 })];
    stored.set("known", "already in this browser");
    const files: PortableProject["files"] = [
      { id: "f1", name: "a.md", size: 1, pinned: true, addedAt: 1, text: "A" },
      { id: "known", name: "b.md", size: 1, pinned: false, addedAt: 1 },
      { id: "lost", name: "c.md", size: 1, pinned: false, addedAt: 1 },
    ];
    const incoming: PortableProject[] = [
      { ...project({ id: "new", name: "Old copy", updatedAt: 1 }), files: [] },
      { ...project({ id: "new", name: "New copy", updatedAt: 2 }), files },
      { ...project({ id: "here", updatedAt: 400 }), files: [] },
    ];
    const out = await importParsed("all.zip", parsed({ chats: [chat()], projects: incoming }));

    const taken = importProjects.mock.calls[0][0];
    expect(taken).toHaveLength(1);
    expect(taken[0].name).toBe("New copy");
    // The file's text is stored apart; the record keeps only name, size, pin and date.
    expect(taken[0].files).toEqual([
      { id: "f1", name: "a.md", size: 1, pinned: true, addedAt: 1 },
      { id: "known", name: "b.md", size: 1, pinned: false, addedAt: 1 },
    ]);
    expect(stored.get("f1")).toBe("A");
    expect(out).toBe(
      "1 chat added, 1 project added, 1 project already here, 1 project file left out (the export had no room for their text).",
    );
  });
});
