// Chats and projects in SQLite (userData/chats.db), through Node's built-in node:sqlite: no native
// module to rebuild for Electron. Only main opens it; pages reach it through the bridge
// (chatAppDesktop.db, src/lib/storage/sqlite.ts). Doesn't need Electron when given a path, so a
// Node script (ELECTRON_RUN_AS_NODE=1) can test it.
//
// Each chat and project is one row of JSON. `changed_at` is the clock at the row's last local
// write (a sync sends rows changed since it last ran; a chat's own updatedAt doesn't move on pin).
// It only goes up: a write takes the clock, or one more than the newest `changed_at` already here
// (a row pulled from another Mac whose clock runs ahead), so a later write always counts as newer.
// A delete leaves a tombstone (data cleared, deleted_at set) so a sync can carry it elsewhere.
// Pictures are kept once each, by SHA-256, as bytes; a chat's JSON says `picture:<hash>`.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 1;
const PICTURE_REF = /picture:([0-9a-f]{64})/g;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT NOT NULL PRIMARY KEY, updated_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, deleted_at INTEGER, data TEXT
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT NOT NULL PRIMARY KEY, updated_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, deleted_at INTEGER, data TEXT
);
CREATE TABLE IF NOT EXISTS pictures (
  hash TEXT NOT NULL PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL, changed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chats_changed ON chats (changed_at);
CREATE INDEX IF NOT EXISTS projects_changed ON projects (changed_at);
`;

function defaultFile() {
  const { app } = createRequire(import.meta.url)("electron");
  return path.join(app.getPath("userData"), "chats.db");
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Opens (and if needed makes) the database. Pictures no live chat refers to are dropped here,
 *  once per open, before any page can be holding on to them. */
export function openChatsDb(file = defaultFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  if (!version) db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
  else if (Number(version.value) > SCHEMA_VERSION) {
    db.close();
    throw new Error(`chats.db was made by a newer version of Chat (schema ${version.value}).`);
  }
  try {
    fs.chmodSync(file, 0o600);
  } catch {}

  // Chats a message can be added to from outside the page: saved, not deleted, not agent runs, and
  // never an incognito one (which shouldn't be here at all).
  const PLAIN = `deleted_at IS NULL AND CASE WHEN json_valid(data)
    THEN json_extract(data, '$.agent') IS NULL AND json_extract(data, '$.private') IS NOT 1 ELSE 0 END`;
  const q = {
    recentPlain: db.prepare(
      `SELECT id, CASE WHEN json_valid(data) THEN json_extract(data, '$.title') END AS title
       FROM chats WHERE ${PLAIN} ORDER BY updated_at DESC LIMIT ?`,
    ),
    isPlain: db.prepare(`SELECT 1 FROM chats WHERE id = ? AND ${PLAIN}`),
    liveChats: db.prepare("SELECT data FROM chats WHERE deleted_at IS NULL"),
    liveProjects: db.prepare("SELECT data FROM projects WHERE deleted_at IS NULL"),
    allHashes: db.prepare("SELECT hash FROM pictures"),
    picture: db.prepare("SELECT hash, mime, bytes FROM pictures WHERE hash = ?"),
    dropPicture: db.prepare("DELETE FROM pictures WHERE hash = ?"),
    putPicture: db.prepare(
      "INSERT INTO pictures (hash, mime, bytes, changed_at) VALUES (?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING",
    ),
  };
  const upsert = (table) =>
    db.prepare(
      `INSERT INTO ${table} (id, updated_at, changed_at, deleted_at, data) VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at, changed_at = excluded.changed_at,
       deleted_at = NULL, data = excluded.data`,
    );
  const tombstone = (table) =>
    db.prepare(
      `INSERT INTO ${table} (id, updated_at, changed_at, deleted_at, data) VALUES (?, 0, ?, ?, NULL)
       ON CONFLICT (id) DO UPDATE SET changed_at = excluded.changed_at, deleted_at = excluded.deleted_at, data = NULL`,
    );
  const put = { chats: upsert("chats"), projects: upsert("projects") };
  const drop = { chats: tombstone("chats"), projects: tombstone("projects") };

  // The newest changed_at in the file: a local write is always later than it.
  let newest = Math.max(
    ...["chats", "projects"].map((t) => Number(db.prepare(`SELECT MAX(changed_at) AS m FROM ${t}`).get().m) || 0),
  );
  const tick = () => (newest = Math.max(Date.now(), newest + 1));

  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function referenced(rows) {
    const found = new Set();
    for (const { data } of rows) for (const m of data.matchAll(PICTURE_REF)) found.add(m[1]);
    return found;
  }

  const parse = (rows) => {
    const out = [];
    for (const { data } of rows) {
      try {
        out.push(JSON.parse(data));
      } catch {} // a broken row is skipped, not the whole database
    }
    return out;
  };

  function pictures(hashes) {
    const out = [];
    for (const hash of hashes) {
      const row = q.picture.get(hash);
      if (row) out.push({ hash: row.hash, mime: row.mime, bytes: new Uint8Array(row.bytes) });
    }
    return out;
  }

  // Unreferenced pictures go, once, at open.
  {
    const used = referenced(q.liveChats.all());
    const unused = q.allHashes.all().filter((r) => !used.has(r.hash));
    if (unused.length) transaction(() => unused.forEach((r) => q.dropPicture.run(r.hash)));
  }

  return {
    file,

    /** Live chats and projects, and the pictures the chats refer to. */
    load() {
      const chatRows = q.liveChats.all();
      return {
        chats: parse(chatRows),
        projects: parse(q.liveProjects.all()),
        pictures: pictures(referenced(chatRows)),
      };
    },

    /** Pictures by hash (those the database has). */
    pictures,

    /** The newest plain chats as `{ id, title }`, without reading their messages into the page. */
    recentPlainChats(limit) {
      return q.recentPlain.all(limit).map((r) => ({ id: r.id, title: String(r.title ?? "").slice(0, 80) || "New chat" }));
    },

    isPlainChat: (id) => q.isPlain.get(id) !== undefined,

    /** One save, all or nothing: chats and projects (whole objects, pictures already as
     *  `picture:<hash>`), deleted ids, and pictures not yet stored. */
    save({ chats = [], projects = [], deletedChats = [], deletedProjects = [] }, newPictures = []) {
      const now = tick();
      transaction(() => {
        for (const p of newPictures) q.putPicture.run(p.hash, p.mime, p.bytes, now);
        for (const c of chats) put.chats.run(c.id, Math.trunc(c.updatedAt) || 0, now, JSON.stringify(c));
        for (const p of projects) put.projects.run(p.id, Math.trunc(p.updatedAt) || 0, now, JSON.stringify(p));
        for (const id of deletedChats) drop.chats.run(id, now, now);
        for (const id of deletedProjects) drop.projects.run(id, now, now);
      });
    },

    sync: syncSide(db, transaction, (at) => (newest = Math.max(newest, at))),

    close() {
      if (db.isOpen) db.close();
    },
  };
}

const TABLES = ["chats", "projects"];
const isTable = (t) => TABLES.includes(t);

/** What lib/sync.mjs needs from the file: rows changed since a point, rows from elsewhere written
 *  with their own changed_at (so they don't count as local changes), pictures, and its cursors. */
function syncSide(db, transaction, saw) {
  const changed = Object.fromEntries(
    TABLES.map((t) => [
      t,
      db.prepare(`SELECT id, updated_at, changed_at, deleted_at, data FROM ${t} WHERE changed_at > ? ORDER BY changed_at`),
    ]),
  );
  const stamp = Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT changed_at FROM ${t} WHERE id = ?`)]));
  const write = Object.fromEntries(
    TABLES.map((t) => [
      t,
      db.prepare(
        `INSERT INTO ${t} (id, updated_at, changed_at, deleted_at, data) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at, changed_at = excluded.changed_at,
         deleted_at = excluded.deleted_at, data = excluded.data`,
      ),
    ]),
  );
  const hasPicture = db.prepare("SELECT 1 FROM pictures WHERE hash = ?");
  const picture = db.prepare("SELECT hash, mime, bytes FROM pictures WHERE hash = ?");
  const putPicture = db.prepare(
    "INSERT INTO pictures (hash, mime, bytes, changed_at) VALUES (?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING",
  );
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  );
  const dropMeta = db.prepare("DELETE FROM meta WHERE key = ?");

  return {
    /** Rows of `table` written since `since` (a changed_at), oldest first. */
    changedSince(table, since) {
      if (!isTable(table)) throw new Error(`No table ${table}`);
      return changed[table].all(since).map((r) => ({
        id: r.id,
        updatedAt: Number(r.updated_at),
        changedAt: Number(r.changed_at),
        deletedAt: r.deleted_at == null ? null : Number(r.deleted_at),
        data: r.data,
      }));
    },

    /** Of these rows, the ones newer (by changedAt) than this file's copy. */
    newer(table, rows) {
      if (!isTable(table)) throw new Error(`No table ${table}`);
      return rows.filter((r) => {
        const here = stamp[table].get(r.id);
        return !here || r.changedAt > Number(here.changed_at);
      });
    },

    /** Writes rows from elsewhere and the pictures they need, in one transaction, each only if
     *  still newer than this file's copy. Returns the rows it wrote. */
    apply(table, rows, pictures = []) {
      if (!isTable(table)) throw new Error(`No table ${table}`);
      const now = Date.now();
      return transaction(() => {
        for (const p of pictures) putPicture.run(p.hash, p.mime, p.bytes, now);
        const done = [];
        for (const r of rows) {
          const here = stamp[table].get(r.id);
          if (here && r.changedAt <= Number(here.changed_at)) continue;
          write[table].run(r.id, r.updatedAt, r.changedAt, r.deletedAt, r.deletedAt == null ? r.data : null);
          saw(r.changedAt);
          done.push(r);
        }
        return done;
      });
    },

    /** Of these hashes, the ones not stored here. */
    missingPictures(hashes) {
      return [...new Set(hashes)].filter((h) => !hasPicture.get(h));
    },

    picture(hash) {
      const row = picture.get(hash);
      return row ? { hash: row.hash, mime: row.mime, bytes: new Uint8Array(row.bytes) } : null;
    },

    getMeta: (key) => getMeta.get(key)?.value ?? null,
    setMeta: (key, value) => void setMeta.run(key, String(value)),
    dropMeta: (key) => void dropMeta.run(key),
  };
}

/** The picture hashes a row's JSON refers to. */
export function pictureRefs(data) {
  const out = [];
  if (typeof data === "string") for (const m of data.matchAll(PICTURE_REF)) out.push(m[1]);
  return out;
}
