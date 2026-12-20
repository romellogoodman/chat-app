// desktop/lib/sync.mjs between two chats.db files and a stand-in for the shared Postgres. The
// stand-in answers only the statements sync.mjs sends, with Postgres's rules for them (every
// insert or update takes a fresh rev; the row upsert only wins with a newer changed_at). What runs
// for real: push, pull, their cursors, newer-wins in chats.db, tombstones and pictures.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSqlite, loadDb, type ChatsDb, type DbModule, type SyncModule } from "./modules";

// sync.mjs imports the `postgres` client (desktop/node_modules); the tests never connect.
vi.mock("postgres", () => ({ default: () => ({}) }));

const sync = (await import("../../desktop/lib/sync.mjs")) as unknown as SyncModule;
const { checkUrl, describe: say, scrub, push, pull, syncOnce, resetCursors } = sync;
const { openChatsDb, sha256 } = ((await loadDb()) ?? {}) as DbModule;

type Row = { id: string; updated_at: string; changed_at: string; deleted_at: string | null; data: string | null; rev: number };

/** Just enough Postgres for sync.mjs. */
function fakePostgres() {
  let rev = 0;
  const tables: Record<string, Map<string, Row>> = { chat_app_chats: new Map(), chat_app_projects: new Map() };
  const pictures = new Map<string, { hash: string; mime: string; bytes: Buffer; rev: number }>();
  const statements: string[] = [];

  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("$").replace(/\s+/g, " ").trim();
    statements.push(text);
    if (text.startsWith("select pg_advisory_xact_lock")) return Promise.resolve([]);
    if (text.startsWith("select hash from chat_app_pictures"))
      return Promise.resolve((values[0] as string[]).filter((h) => pictures.has(h)).map((hash) => ({ hash })));
    if (text.startsWith("select hash, mime, bytes from chat_app_pictures"))
      return Promise.resolve((values[0] as string[]).flatMap((h) => (pictures.has(h) ? [pictures.get(h)!] : [])));
    if (text.startsWith("insert into chat_app_pictures")) {
      const [hash, mime, bytes] = values as [string, string, Buffer];
      if (!pictures.has(hash)) pictures.set(hash, { hash, mime, bytes, rev: ++rev });
      return Promise.resolve([]);
    }
    throw new Error(`fake postgres: no answer for ${text}`);
  };
  sql.begin = async (fn: (tx: typeof sql) => Promise<unknown>) => fn(sql);
  sql.unsafe = async (text: string, params: unknown[] = []) => {
    const t = text.replace(/\s+/g, " ").trim();
    statements.push(t);
    const insert = /^insert into (chat_app_\w+) /.exec(t);
    if (insert) {
      const table = tables[insert[1]];
      const [ids, us, cs, ds, xs] = params as (string | null)[][];
      ids.forEach((id, i) => {
        const here = table.get(id!);
        const next = { id: id!, updated_at: us[i]!, changed_at: cs[i]!, deleted_at: ds[i], data: xs[i], rev: ++rev };
        // jsonb: stored parsed, so what comes back is JSON text of the same value.
        if (next.data != null) next.data = JSON.stringify(JSON.parse(next.data));
        if (!here || Number(next.changed_at) > Number(here.changed_at)) table.set(id!, next);
      });
      return [];
    }
    const select = /^select .* from (chat_app_\w+) where rev > \$1::bigint order by rev limit (\d+)$/.exec(t);
    if (select) {
      const after = Number(params[0]);
      return [...tables[select[1]].values()]
        .filter((r) => r.rev > after)
        .sort((a, b) => a.rev - b.rev)
        .slice(0, Number(select[2]))
        .map((r) => ({ ...r, rev: String(r.rev) }));
    }
    throw new Error(`fake postgres: no answer for ${t}`);
  };
  return { sql, tables, pictures, statements };
}

describe("addresses and errors", () => {
  it("checkUrl takes postgres:// addresses with a host only", () => {
    expect(checkUrl("postgres://u:p@db.example.com:5432/chat")?.hostname).toBe("db.example.com");
    expect(checkUrl(" postgresql://localhost/chat ")?.protocol).toBe("postgresql:");
    for (const bad of ["http://db.example.com", "postgres://", "not a url", 42, "postgres://h/" + "x".repeat(5000)]) expect(checkUrl(bad)).toBeNull();
  });

  it("describe never repeats the address or its password", () => {
    const url = "postgres://me:s3cr%21t@db.example.com/chat";
    const out = say(new Error(`connect to ${url} failed: password s3cr!t rejected, also s3cr%21t`), url);
    expect(out).not.toContain("s3cr");
    expect(out).not.toContain("db.example.com");
    expect(out).toMatch(/^Sync stopped: connect to \[address\] failed: password \[password\] rejected/);
    expect(scrub("see postgresql://x:y@other/db for details")).toBe("see [address] for details");
  });

  it.each([
    [{ code: "NO_CREATE" }, /can't make tables/],
    [{ code: "ECONNREFUSED" }, /nothing answered/],
    [{ code: "ENOTFOUND" }, /couldn't find that database server/],
    [{ message: "write CONNECT_TIMEOUT db:5432" }, /took too long/],
    [{ code: "28P01" }, /user name or password/],
    [{ code: "3D000" }, /doesn't exist/],
    [{ code: "42501" }, /isn't allowed/],
    [{ code: "53300" }, /too many connections/],
    [{ message: "self-signed certificate in chain" }, /sslmode=require/],
    [new Error(""), /^Sync stopped: something went wrong/],
  ])("describe(%j)", (error, out) => expect(say(error)).toMatch(out));
});

describe.skipIf(!hasSqlite)("syncing two Macs through one database", () => {
  let dir: string;
  let macA: ChatsDb;
  let macB: ChatsDb;
  let pg: ReturnType<typeof fakePostgres>;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-app-sync-"));
    macA = openChatsDb(path.join(dir, "a.db"));
    macB = openChatsDb(path.join(dir, "b.db"));
    pg = fakePostgres();
  });
  afterEach(() => {
    macA.close();
    macB.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const chat = (id: string, title: string, hashes: string[] = []) => ({
    id,
    title,
    createdAt: 1,
    updatedAt: 1,
    messages: hashes.map((h, i) => ({ id: `${id}-${i}`, role: "user", content: "", createdAt: 1, attachments: [{ id: "a", name: "p.png", kind: "image", mime: "image/png", size: 3, dataUrl: `picture:${h}` }] })),
  });
  const titles = (db: ChatsDb) => db.load().chats.map((c) => c.title).sort();

  it("carries a chat, then its edit, then its delete, from one Mac to the other", async () => {
    macA.save({ chats: [chat("x", "first")], projects: [{ id: "p", name: "Proj", updatedAt: 1 }] });
    expect(await push(pg.sql, macA.sync)).toBe(2);
    const got = await pull(pg.sql, macB.sync);
    expect(got.chats.map((c) => c.title)).toEqual(["first"]);
    expect(got.projects.map((p) => p.name)).toEqual(["Proj"]);
    expect(titles(macB)).toEqual(["first"]);

    macB.save({ chats: [chat("x", "edited on B")] });
    await syncOnce(pg.sql, macB.sync);
    const back = await syncOnce(pg.sql, macA.sync);
    expect(back.changes.chats.map((c) => c.title)).toEqual(["edited on B"]);
    expect(titles(macA)).toEqual(["edited on B"]);

    macA.save({ deletedChats: ["x"] });
    await syncOnce(pg.sql, macA.sync);
    const gone = await syncOnce(pg.sql, macB.sync);
    expect(gone.changes.deletedChats).toEqual(["x"]);
    expect(macB.load().chats).toEqual([]);
  });

  it("only sends what changed since the last push, and reads only what's new", async () => {
    macA.save({ chats: [chat("x", "one")] });
    expect(await push(pg.sql, macA.sync)).toBe(1);
    expect(await push(pg.sql, macA.sync)).toBe(0);
    await pull(pg.sql, macB.sync);
    const again = await pull(pg.sql, macB.sync);
    expect(again).toEqual({ chats: [], projects: [], deletedChats: [], deletedProjects: [] });
  });

  it("doesn't send back what this run just pulled", async () => {
    macA.save({ chats: [chat("x", "from A")] });
    await push(pg.sql, macA.sync);
    const seen = new Map();
    await pull(pg.sql, macB.sync, seen);
    expect(seen.get("chats:x")).toBeTypeOf("number");
    expect(await push(pg.sql, macB.sync, seen)).toBe(0);
  });

  it("the newer changed_at wins, whichever Mac syncs first", async () => {
    macA.save({ chats: [chat("x", "A's version")] });
    await new Promise((r) => setTimeout(r, 5));
    macB.save({ chats: [chat("x", "B's later version")] });
    // B pushes first, then A pushes its older copy: the server keeps B's.
    await syncOnce(pg.sql, macB.sync);
    const a = await syncOnce(pg.sql, macA.sync);
    expect(JSON.parse(pg.tables.chat_app_chats.get("x")!.data!).title).toBe("B's later version");
    expect(a.changes.chats.map((c) => c.title)).toEqual(["B's later version"]);
    expect(titles(macA)).toEqual(["B's later version"]);
    // A pulling its own old copy back never overwrites a newer local one.
    await syncOnce(pg.sql, macB.sync);
    expect(titles(macB)).toEqual(["B's later version"]);
  });

  it("sends pictures before the chats that use them, once each, and fetches what's missing", async () => {
    const bytes = new Uint8Array([9, 8, 7]);
    const picture = { hash: sha256(bytes), mime: "image/png", bytes };
    macA.save({ chats: [chat("x", "pic", [picture.hash]), chat("y", "same pic", [picture.hash])] }, [picture]);
    await push(pg.sql, macA.sync);
    expect(pg.pictures.size).toBe(1);
    const picIndex = pg.statements.findIndex((s) => s.startsWith("insert into chat_app_pictures"));
    const chatIndex = pg.statements.findIndex((s) => s.startsWith("insert into chat_app_chats"));
    expect(picIndex).toBeGreaterThanOrEqual(0);
    expect(picIndex).toBeLessThan(chatIndex);

    await pull(pg.sql, macB.sync);
    expect(macB.load().pictures).toEqual([picture]);
  });

  it("refuses a pulled picture whose bytes don't match its hash", async () => {
    const bytes = new Uint8Array([1, 1, 1]);
    const picture = { hash: sha256(bytes), mime: "image/png", bytes };
    macA.save({ chats: [chat("x", "pic", [picture.hash])] }, [picture]);
    await push(pg.sql, macA.sync);
    pg.pictures.get(picture.hash)!.bytes = Buffer.from([6, 6, 6]);
    await pull(pg.sql, macB.sync);
    expect(macB.sync.missingPictures([picture.hash])).toEqual([picture.hash]);
    expect(titles(macB)).toEqual(["pic"]); // the chat comes, shown without the picture
  });

  it("sends NUL characters as U+FFFD (jsonb can't hold them)", async () => {
    macA.save({ chats: [chat("x", "a\u0000b")] });
    await push(pg.sql, macA.sync);
    await pull(pg.sql, macB.sync);
    expect(titles(macB)).toEqual(["a\ufffdb"]);
  });

  it("pulls in pages of 100 and sends in batches", async () => {
    macA.save({ chats: Array.from({ length: 250 }, (_, i) => chat(`c${i}`, `chat ${i}`)) });
    expect(await push(pg.sql, macA.sync)).toBe(250);
    expect(pg.statements.filter((s) => s.startsWith("insert into chat_app_chats"))).toHaveLength(3);
    const got = await pull(pg.sql, macB.sync);
    expect(got.chats).toHaveLength(250);
    expect(pg.statements.filter((s) => s.includes("from chat_app_chats where rev"))).toHaveLength(3);
  });

  it("resetCursors makes the next sync send and read everything", async () => {
    macA.save({ chats: [chat("x", "one")] });
    await syncOnce(pg.sql, macA.sync);
    resetCursors(macA.sync);
    expect(macA.sync.getMeta("sync.pushed")).toBeNull();
    expect(macA.sync.getMeta("sync.pulled.chats")).toBeNull();
    expect(await push(pg.sql, macA.sync)).toBe(1);
  });
});
