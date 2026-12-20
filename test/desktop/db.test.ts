// desktop/lib/db.mjs on a temp file: it needs no Electron when given a path. node:sqlite is
// built into Node 22.13+ (and the Node Vitest runs on); without it these tests are skipped.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasSqlite, loadDb, type ChatsDb, type DbModule } from "./modules";

const { openChatsDb, pictureRefs, sha256 } = ((await loadDb()) ?? {}) as DbModule;

const pic = (seed: number) => {
  const bytes = new Uint8Array([seed, 1, 2, 3]);
  return { hash: sha256(bytes), mime: "image/png", bytes };
};
const chatWith = (id: string, updatedAt: number, hashes: string[] = []) => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt,
  messages: [
    {
      id: `${id}-m`,
      role: "user",
      content: "hi",
      createdAt: 1,
      attachments: hashes.map((h, i) => ({ id: `${id}-a${i}`, name: "p.png", kind: "image", mime: "image/png", size: 4, dataUrl: `picture:${h}` })),
    },
  ],
});

describe.skipIf(!hasSqlite)("chats.db", () => {
  let dir: string;
  let file: string;
  let db: ChatsDb;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-app-db-"));
    file = path.join(dir, "nested", "chats.db");
    db = openChatsDb(file);
  });
  afterEach(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const reopen = () => {
    db.close();
    db = openChatsDb(file);
  };

  it("makes the file (folder included), readable only by its owner", () => {
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(db.load()).toEqual({ chats: [], projects: [], pictures: [] });
  });

  it("saves and loads chats and projects, across a reopen", () => {
    const c = chatWith("a", 10);
    const p = { id: "p", name: "Project", instructions: "", files: [], createdAt: 1, updatedAt: 2 };
    db.save({ chats: [c], projects: [p] });
    reopen();
    expect(db.load()).toEqual({ chats: [c], projects: [p], pictures: [] });
    db.save({ chats: [{ ...c, title: "renamed" }] });
    expect(db.load().chats.map((x) => x.title)).toEqual(["renamed"]);
  });

  it("deletes as tombstones a sync can carry: no data, deleted_at set", () => {
    db.save({ chats: [chatWith("a", 1), chatWith("b", 1)], projects: [{ id: "p", updatedAt: 1 }] });
    db.save({ deletedChats: ["a", "never-existed"], deletedProjects: ["p"] });
    expect(db.load().chats.map((c) => c.id)).toEqual(["b"]);
    expect(db.load().projects).toEqual([]);
    const rows = db.sync.changedSince("chats", 0);
    const a = rows.find((r) => r.id === "a")!;
    expect(a.data).toBeNull();
    expect(a.deletedAt).toBe(a.changedAt);
    expect(rows.find((r) => r.id === "never-existed")?.deletedAt).toBeTypeOf("number");
    // Saving a deleted id again brings it back.
    db.save({ chats: [chatWith("a", 5)] });
    expect(db.load().chats.map((c) => c.id).sort()).toEqual(["a", "b"]);
  });

  it("keeps each picture once, by hash, and loads those its live chats use", () => {
    const one = pic(1);
    const two = pic(2);
    db.save({ chats: [chatWith("a", 1, [one.hash, two.hash])] }, [one, two]);
    db.save({ chats: [chatWith("b", 1, [one.hash])] }, [one]); // the same picture again
    const loaded = db.load();
    expect(loaded.pictures.map((p) => p.hash).sort()).toEqual([one.hash, two.hash].sort());
    const back = loaded.pictures.find((p) => p.hash === one.hash);
    expect(back!.bytes).toEqual(one.bytes);
    expect(db.pictures([one.hash, "f".repeat(64)])).toHaveLength(1);
  });

  it("drops pictures no live chat uses, at the next open", () => {
    const one = pic(1);
    const two = pic(2);
    db.save({ chats: [chatWith("a", 1, [one.hash]), chatWith("b", 1, [two.hash])] }, [one, two]);
    db.save({ deletedChats: ["b"] });
    expect(db.pictures([two.hash])).toHaveLength(1); // still there while open
    reopen();
    expect(db.pictures([one.hash, two.hash]).map((p) => p.hash)).toEqual([one.hash]);
  });

  it("skips a broken row instead of failing the whole load", () => {
    db.save({ chats: [chatWith("good", 1)] });
    db.sync.apply("chats", [{ id: "bad", updatedAt: 1, changedAt: Date.now() + 1000, deletedAt: null, data: "{not json" }]);
    expect(db.load().chats.map((c) => c.id)).toEqual(["good"]);
  });

  it("refuses a file made by a newer version", () => {
    db.sync.setMeta("schema_version", "99");
    db.close();
    expect(() => openChatsDb(file)).toThrow(/newer version of Chat \(schema 99\)/);
  });

  describe("sync side", () => {
    it("lists rows changed since a point, oldest first", () => {
      db.save({ chats: [chatWith("a", 1)] });
      const [first] = db.sync.changedSince("chats", 0);
      db.save({ chats: [chatWith("b", 1)] });
      const rows = db.sync.changedSince("chats", first.changedAt);
      expect(rows.map((r) => r.id)).toEqual(["b"]);
      expect(rows[0].changedAt).toBeGreaterThan(first.changedAt);
      expect(() => db.sync.changedSince("users", 0)).toThrow("No table users");
    });

    it("writes a row from elsewhere only when its changed_at is newer (newer wins)", () => {
      db.save({ chats: [chatWith("a", 1)] });
      const [mine] = db.sync.changedSince("chats", 0);
      const theirs = (changedAt: number, title: string) => ({
        id: "a",
        updatedAt: 2,
        changedAt,
        deletedAt: null,
        data: JSON.stringify({ ...chatWith("a", 2), title }),
      });
      expect(db.sync.newer("chats", [theirs(mine.changedAt - 1, "older"), theirs(mine.changedAt, "same")])).toEqual([]);
      expect(db.sync.apply("chats", [theirs(mine.changedAt - 1, "older")])).toEqual([]);
      expect(db.load().chats[0].title).toBe("a");

      const win = theirs(mine.changedAt + 5, "newer");
      expect(db.sync.newer("chats", [win, { ...win, id: "unseen" }])).toHaveLength(2);
      expect(db.sync.apply("chats", [win])).toEqual([win]);
      expect(db.load().chats[0].title).toBe("newer");
      // Written with its own changed_at, so it isn't a local change to push again.
      expect(db.sync.changedSince("chats", 0)[0].changedAt).toBe(mine.changedAt + 5);
    });

    it("applies a tombstone from elsewhere", () => {
      db.save({ chats: [chatWith("a", 1)] });
      const [mine] = db.sync.changedSince("chats", 0);
      db.sync.apply("chats", [{ id: "a", updatedAt: 0, changedAt: mine.changedAt + 1, deletedAt: mine.changedAt + 1, data: "ignored" }]);
      expect(db.load().chats).toEqual([]);
      expect(db.sync.changedSince("chats", 0)[0].data).toBeNull();
    });

    it("dates the next local write after a row from a Mac whose clock runs ahead", () => {
      const ahead = Date.now() + 60 * 60 * 1000;
      db.sync.apply("chats", [{ id: "x", updatedAt: 1, changedAt: ahead, deletedAt: null, data: JSON.stringify(chatWith("x", 1)) }]);
      db.save({ chats: [chatWith("x", 2)] });
      const [row] = db.sync.changedSince("chats", 0);
      expect(row.changedAt).toBeGreaterThan(ahead);
      // And across a reopen, from what's in the file.
      reopen();
      db.save({ chats: [chatWith("x", 3)] });
      expect(db.sync.changedSince("chats", 0)[0].changedAt).toBeGreaterThan(row.changedAt);
    });

    it("stores pulled pictures with their rows, and says which are missing", () => {
      const one = pic(1);
      const two = pic(2);
      expect(db.sync.missingPictures([one.hash, one.hash, two.hash])).toEqual([one.hash, two.hash]);
      db.sync.apply("chats", [{ id: "a", updatedAt: 1, changedAt: 5, deletedAt: null, data: JSON.stringify(chatWith("a", 1, [one.hash])) }], [one]);
      expect(db.sync.missingPictures([one.hash, two.hash])).toEqual([two.hash]);
      expect(db.sync.picture(one.hash)).toEqual(one);
      expect(db.sync.picture(two.hash)).toBeNull();
    });

    it("keeps its cursors in meta", () => {
      expect(db.sync.getMeta("sync.pushed")).toBeNull();
      db.sync.setMeta("sync.pushed", 42);
      expect(db.sync.getMeta("sync.pushed")).toBe("42");
      db.sync.dropMeta("sync.pushed");
      expect(db.sync.getMeta("sync.pushed")).toBeNull();
    });
  });

  it("pictureRefs finds every picture a row's JSON points at", () => {
    const h = "a".repeat(64);
    expect(pictureRefs(JSON.stringify(chatWith("a", 1, [h, h])))).toEqual([h, h]);
    expect(pictureRefs(null)).toEqual([]);
    expect(pictureRefs("picture:short")).toEqual([]);
  });
});
