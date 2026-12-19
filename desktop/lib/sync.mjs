// Sync between chats.db (lib/db.mjs) and a Postgres database the person owns, so several Macs share
// one library. chats.db stays what the app reads; Postgres is the shared copy. No Electron here, so a
// Node script (ELECTRON_RUN_AS_NODE=1) can test it; lib/sync-main.mjs runs it in the app.
//
// - Every row in Postgres carries `rev`, a fresh value from one sequence at each insert and update.
//   A pull asks for rows with rev past the last one it saw (cursor per table in chats.db's meta).
//   Pushes hold an advisory lock for their transaction, so revs become visible in order and a pull
//   never steps past a row still being written.
// - A push sends rows whose changed_at is past the last push (cursor in meta). The upsert only wins
//   when the incoming changed_at is newer, so sending a row twice changes nothing.
// - A pulled row is written to chats.db with its own changed_at, and only when newer than the copy
//   there. Deletes are tombstones and travel like any row. Pictures go by hash: a push sends the ones
//   the server lacks before the chats that use them; a pull fetches the ones chats.db lacks.
import { createHash } from "node:crypto";
import postgres from "postgres";
import { pictureRefs } from "./db.mjs";

const REMOTE = { chats: "chat_app_chats", projects: "chat_app_projects" };
const LOCK = 7_302_118; // pg_advisory_xact_lock key for pushes
const BATCH_ROWS = 100;
const BATCH_BYTES = 4_000_000;
const PULL_ROWS = 100;
const PICTURES_AT_ONCE = 20;

const PUSHED = "sync.pushed";
const pulledKey = (table) => `sync.pulled.${table}`;

/** A postgres:// or postgresql:// address with a host, else null. */
export function checkUrl(url) {
  if (typeof url !== "string" || url.length > 4096) return null;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") return null;
    if (!u.hostname) return null;
    return u;
  } catch {
    return null;
  }
}

/** A pool on the address: small, quick to give up, statements cut off after a minute. */
export function connect(url) {
  return postgres(url.trim(), {
    max: 2,
    connect_timeout: 10,
    idle_timeout: 60,
    max_lifetime: 30 * 60,
    prepare: false, // poolers in transaction mode (PgBouncer, Supabase :6543) can't hold them
    onnotice: () => {},
    connection: { application_name: "chat-app", statement_timeout: 60_000 },
  });
}

/** Can this address be used: it answers, and the tables are there or can be made. */
export async function check(sql) {
  const [row] = await sql`
    select to_regclass('chat_app_chats') is not null as made,
           has_schema_privilege(current_schema(), 'CREATE') as can_make`;
  if (!row.made && !row.can_make) {
    const error = new Error("no create");
    error.code = "NO_CREATE";
    throw error;
  }
}

/** The tables, the sequence and the indexes, if they aren't there yet. */
export async function prepare(sql) {
  const statements = [
    "create sequence if not exists chat_app_rev",
    ...Object.values(REMOTE).flatMap((t) => [
      `create table if not exists ${t} (
         id text primary key, updated_at bigint, changed_at bigint not null, deleted_at bigint,
         rev bigint not null default nextval('chat_app_rev'), data jsonb)`,
      `create index if not exists ${t}_rev on ${t} (rev)`,
    ]),
    `create table if not exists chat_app_pictures (
       hash text primary key, mime text, bytes bytea, rev bigint not null default nextval('chat_app_rev'))`,
  ];
  for (const text of statements) {
    try {
      await sql.unsafe(text);
    } catch (error) {
      // Another Mac making the same table at the same moment.
      if (error?.code !== "23505" && error?.code !== "42P07") throw error;
    }
  }
}

// jsonb has no room for the NUL character; it becomes U+FFFD on the way out.
const noNul = (json) => json.replace(/(?<!\\)((?:\\\\)*)\\u0000/g, "$1\\ufffd");

function batches(rows) {
  const out = [];
  let current = [];
  let bytes = 0;
  for (const r of rows) {
    const size = r.data?.length ?? 0;
    if (current.length && (current.length >= BATCH_ROWS || bytes + size > BATCH_BYTES)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(r);
    bytes += size;
  }
  if (current.length) out.push(current);
  return out;
}

/**
 * Sends what changed here since the last push. `seen`: rows this run already knows the server has
 * (just pulled), by "table:id" → changedAt, so they aren't sent back. Returns how many rows went.
 */
export async function push(sql, local, seen = new Map()) {
  const since = Number(local.getMeta(PUSHED) ?? 0);
  let top = since;
  const outgoing = {};
  for (const table of ["projects", "chats"]) {
    const rows = local.changedSince(table, since);
    for (const r of rows) top = Math.max(top, r.changedAt);
    outgoing[table] = rows.filter((r) => seen.get(`${table}:${r.id}`) !== r.changedAt);
  }

  // Pictures the server lacks go first, so no chat there points at a picture it doesn't have.
  const hashes = [...new Set(outgoing.chats.filter((r) => r.deletedAt == null).flatMap((r) => pictureRefs(r.data)))];
  if (hashes.length) {
    const have = new Set(
      (await sql`select hash from chat_app_pictures where hash = any(${hashes}::text[])`).map((r) => r.hash),
    );
    for (const hash of hashes) {
      if (have.has(hash)) continue;
      const p = local.picture(hash);
      if (!p) continue; // a chat referring to a picture this Mac never had; nothing to send
      await sql`insert into chat_app_pictures (hash, mime, bytes) values (${p.hash}, ${p.mime}, ${Buffer.from(p.bytes)})
                on conflict (hash) do nothing`;
    }
  }

  let sent = 0;
  for (const table of ["projects", "chats"]) {
    const t = REMOTE[table];
    for (const batch of batches(outgoing[table])) {
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(${LOCK})`;
        await tx.unsafe(
          `insert into ${t} (id, updated_at, changed_at, deleted_at, data)
           select id, u::bigint, c::bigint, d::bigint, x::jsonb
           from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) as r(id, u, c, d, x)
           on conflict (id) do update set updated_at = excluded.updated_at, changed_at = excluded.changed_at,
             deleted_at = excluded.deleted_at, data = excluded.data, rev = excluded.rev
           where excluded.changed_at > ${t}.changed_at`,
          [
            batch.map((r) => r.id),
            batch.map((r) => String(r.updatedAt)),
            batch.map((r) => String(r.changedAt)),
            batch.map((r) => (r.deletedAt == null ? null : String(r.deletedAt))),
            batch.map((r) => (r.deletedAt == null && r.data != null ? noNul(r.data) : null)),
          ],
        );
      });
      sent += batch.length;
    }
  }
  if (top > since) local.setMeta(PUSHED, top);
  return sent;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fetchPictures(sql, hashes) {
  const out = [];
  for (let i = 0; i < hashes.length; i += PICTURES_AT_ONCE) {
    const some = hashes.slice(i, i + PICTURES_AT_ONCE);
    const rows = await sql`select hash, mime, bytes from chat_app_pictures where hash = any(${some}::text[])`;
    for (const r of rows) {
      const bytes = new Uint8Array(r.bytes);
      if (sha256(bytes) === r.hash) out.push({ hash: r.hash, mime: r.mime, bytes });
    }
  }
  return out;
}

/**
 * Writes rows the server has that are newer than this Mac's, with the pictures they need. Returns
 * them in the shape the page takes (db-change): whole objects, and the ids now deleted.
 */
export async function pull(sql, local, seen = new Map()) {
  const changes = { chats: [], projects: [], deletedChats: [], deletedProjects: [] };
  for (const table of ["projects", "chats"]) {
    const t = REMOTE[table];
    let rev = local.getMeta(pulledKey(table)) ?? "0";
    for (;;) {
      const rows = await sql.unsafe(
        `select id, updated_at, changed_at, deleted_at, data::text as data, rev::text as rev
         from ${t} where rev > $1::bigint order by rev limit ${PULL_ROWS}`,
        [rev],
      );
      if (!rows.length) break;
      const incoming = local.newer(
        table,
        rows.map((r) => ({
          id: r.id,
          updatedAt: Number(r.updated_at) || 0,
          changedAt: Number(r.changed_at),
          deletedAt: r.deleted_at == null ? null : Number(r.deleted_at),
          data: r.data,
        })),
      );
      // Pictures before the chats that use them, in the same write, so a pull cut short never
      // leaves a chat whose pictures nobody will fetch.
      const pictures =
        table === "chats"
          ? await fetchPictures(
              sql,
              local.missingPictures(incoming.filter((r) => r.deletedAt == null).flatMap((r) => pictureRefs(r.data))),
            )
          : [];
      const applied = local.apply(table, incoming, pictures);
      rev = rows.at(-1).rev;
      local.setMeta(pulledKey(table), rev);
      for (const r of applied) {
        seen.set(`${table}:${r.id}`, r.changedAt);
        if (r.deletedAt != null) changes[table === "chats" ? "deletedChats" : "deletedProjects"].push(r.id);
        else {
          try {
            changes[table].push(JSON.parse(r.data));
          } catch {} // a broken row stays in the file but isn't shown, as load() does
        }
      }
      if (rows.length < PULL_ROWS) break;
    }
  }
  return changes;
}

/** Forget where the last sync with a database got to: the next one sends and reads everything. */
export function resetCursors(local) {
  local.dropMeta(PUSHED);
  for (const table of Object.keys(REMOTE)) local.dropMeta(pulledKey(table));
}

/** Push, then pull. */
export async function syncOnce(sql, local, seen = new Map()) {
  const pushed = await push(sql, local, seen);
  const changes = await pull(sql, local, seen);
  return { pushed, changes };
}

/** A failure in plain words, never with the address in it (it may hold the password). */
export function describe(error, url = "") {
  const code = error?.code ?? "";
  const message = String(error?.message ?? error ?? "");
  if (code === "NO_CREATE")
    return "This database user can't make tables. Give it permission to create tables, or make the tables with a user who can.";
  if (code === "ECONNREFUSED") return "Chat couldn't reach the database: nothing answered at that address. Check the address and that the server is running.";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return "Chat couldn't find that database server. Check the host name in the address, and that this Mac is online.";
  if (code === "CONNECT_TIMEOUT" || code === "ETIMEDOUT" || /timeout/i.test(message))
    return "The database took too long to answer. Check that this Mac is online, then try again.";
  if (code === "28P01" || code === "28000") return "The database didn't accept the user name or password in the address.";
  if (code === "3D000") return "That database doesn't exist on the server. Check its name in the address.";
  if (code === "42501") return "This database user isn't allowed to read or change Chat's tables.";
  if (code === "53300") return "The database has too many connections open. Try again in a minute.";
  if (/ssl|tls|certificate/i.test(message))
    return "The database's secure connection didn't work. Try adding ?sslmode=require to the address, or check the server's settings.";
  return `Sync stopped: ${scrub(message, url) || "something went wrong talking to the database."}`;
}

/** Takes the address and its password out of a message. */
export function scrub(text, url = "") {
  let out = String(text);
  const u = checkUrl(url);
  if (url) out = out.split(url.trim()).join("[address]");
  if (u?.password) {
    out = out.split(u.password).join("[password]");
    try {
      out = out.split(decodeURIComponent(u.password)).join("[password]");
    } catch {}
  }
  return out.replace(/postgres(ql)?:\/\/\S+/gi, "[address]").replace(/\s+/g, " ").trim().slice(0, 300);
}
