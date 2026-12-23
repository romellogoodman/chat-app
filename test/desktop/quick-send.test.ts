// What quick entry may list and send to: desktop/lib/db.mjs on a temp file, and the check main
// runs on each request (desktop/lib/quick-send.mjs).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasSqlite, loadDb, type ChatsDb, type DbModule } from "./modules";

const { openChatsDb } = ((await loadDb()) ?? {}) as DbModule;
const { checkQuickReply, isPromptText, PROMPT_MAX } = (await import("../../desktop/lib/quick-send.mjs")) as unknown as {
  checkQuickReply(db: ChatsDb, chatId: unknown, text: unknown): "reply" | "gone" | null;
  isPromptText(text: unknown): boolean;
  PROMPT_MAX: number;
};

const chat = (id: string, updatedAt: number, over: Record<string, unknown> = {}) => ({
  id,
  title: `Title ${id}`,
  messages: [],
  createdAt: 1,
  updatedAt,
  ...over,
});

describe.skipIf(!hasSqlite)("quick entry's chats", () => {
  let dir: string;
  let db: ChatsDb;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-app-quick-"));
    db = openChatsDb(path.join(dir, "chats.db"));
    db.save({
      chats: [
        chat("old", 1),
        chat("agent", 9, { agent: { mode: "ask" } }),
        chat("private", 8, { private: true }),
        chat("new", 5),
        chat("deleted", 7),
        chat("untitled", 3, { title: "" }),
      ],
    });
    db.save({ deletedChats: ["deleted"] });
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lists saved plain chats, newest first, by title alone", () => {
    expect(db.recentPlainChats(5)).toEqual([
      { id: "new", title: "Title new" },
      { id: "untitled", title: "New chat" },
      { id: "old", title: "Title old" },
    ]);
    expect(db.recentPlainChats(1)).toHaveLength(1);
  });

  it("takes a reply only for a chat it would list", () => {
    expect(checkQuickReply(db, "old", "hi")).toBe("reply");
    for (const id of ["deleted", "agent", "private", "nothing"]) expect(checkQuickReply(db, id, "hi")).toBe("gone");
  });

  it("refuses anything not in the form it expects", () => {
    for (const id of [undefined, 3, "", "a b", "x".repeat(129), "../x"]) expect(checkQuickReply(db, id, "hi")).toBeNull();
    for (const text of [undefined, 3, "  ", "x".repeat(PROMPT_MAX + 1)]) expect(checkQuickReply(db, "old", text)).toBeNull();
    expect(isPromptText("hi")).toBe(true);
  });
});
