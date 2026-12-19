// The bridge's side of sync (lib/sync.mjs): the connection string in secrets (only main reads it),
// when to sync, and the status every window shows in Settings › Chats. Pulled changes go to every
// window as "db-change", the same message a save in another window sends, since none of them made
// the change. A failure only sets the status; saving to chats.db never waits on the database.
import { app } from "electron";
import { chatsDb, onSaved } from "./db-main.mjs";
import { getSecret, setSecret } from "./secrets.mjs";
import { check, checkUrl, connect as open, describe, prepare, resetCursors, syncOnce } from "./sync.mjs";

/** The secret's name. secrets.mjs keeps it; main.mjs won't hand "app." secrets to a page. */
export const SYNC_SECRET = "app.sync-url";
const LAST = "sync.last";
const EVERY = 60_000;
const AFTER_SAVE = 2_000;
const FOCUS_GAP = 10_000;

const NOT_AN_ADDRESS =
  "That isn't a Postgres connection string. It starts with postgres:// or postgresql://, then the user, password, host and database.";

let url = null;
let sql = null;
let prepared = false; // the tables are known to be there
let status = { state: "off", lastSyncedAt: null, error: null, host: null };
let running = null;
let again = false;
let timer = null;
let saveTimer = null;
let lastStart = 0;
const seen = new Map(); // rows the server is known to have: "table:id" → changedAt

let tell = () => {};
let windowsRef = new Map();
let sendRef = () => {};

function setStatus(patch) {
  status = { ...status, ...patch };
  tell(status);
}

const lastSynced = () => Number(chatsDb().sync.getMeta(LAST)) || null;

/** Checks an address and opens a pool on it, or throws a plain sentence. */
async function reach(address) {
  if (!checkUrl(address)) throw new Error(NOT_AN_ADDRESS);
  const pool = open(address);
  try {
    await check(pool);
    return pool;
  } catch (error) {
    await pool.end({ timeout: 1 }).catch(() => {});
    throw new Error(describe(error, address));
  }
}

/** One sync; asked for while one runs, another follows it. Never throws. */
function syncNow() {
  if (!sql) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      lastStart = Date.now();
      setStatus({ state: "syncing" });
      try {
        const local = chatsDb().sync;
        if (!prepared) await prepare(sql);
        prepared = true;
        const { changes } = await syncOnce(sql, local, seen);
        const count = changes.chats.length + changes.projects.length + changes.deletedChats.length + changes.deletedProjects.length;
        if (count) for (const win of windowsRef.keys()) sendRef(win, "db-change", changes);
        const at = Date.now();
        local.setMeta(LAST, at);
        setStatus({ state: "ok", lastSyncedAt: at, error: null });
      } catch (error) {
        if (!sql) break; // disconnected meanwhile
        setStatus({ state: "error", error: describe(error, url ?? "") });
      }
    } while (again && sql);
  })().finally(() => {
    running = null;
  });
  return running;
}

function start(address, pool, ready = false) {
  url = address;
  sql = pool;
  prepared = ready;
  seen.clear();
  setStatus({ host: checkUrl(address)?.hostname ?? null, lastSyncedAt: lastSynced(), error: null });
  clearInterval(timer);
  timer = setInterval(syncNow, EVERY);
  return syncNow();
}

async function stop() {
  clearInterval(timer);
  clearTimeout(saveTimer);
  timer = saveTimer = null;
  const pool = sql;
  sql = url = null;
  await running?.catch(() => {});
  await pool?.end({ timeout: 2 }).catch(() => {});
}

/** `windows`: the app's windows (Map keyed by BrowserWindow), each told of status and pulls. */
export function registerSync({ handle, send, windows }) {
  windowsRef = windows;
  sendRef = send;
  tell = (s) => {
    for (const win of windows.keys()) send(win, "sync-status", s);
  };

  handle("sync-status", () => ({ ...status, lastSyncedAt: status.lastSyncedAt ?? (status.state === "off" ? null : lastSynced()) }));

  handle("sync-test", async (_win, address) => {
    const pool = await reach(address);
    await pool.end({ timeout: 1 }).catch(() => {});
  });

  // Tests, keeps the address, starts again from nothing (this may be a different database) and runs
  // a first two-way sync.
  handle("sync-connect", async (_win, address) => {
    const pool = await reach(address);
    try {
      await prepare(pool);
    } catch (error) {
      await pool.end({ timeout: 1 }).catch(() => {});
      throw new Error(describe(error, address));
    }
    await stop();
    await setSecret(SYNC_SECRET, address.trim());
    const local = chatsDb().sync;
    resetCursors(local);
    local.dropMeta(LAST);
    await start(address.trim(), pool, true);
    return status;
  });

  // Forgets the address; this Mac's chats stay as they are.
  handle("sync-disconnect", async () => {
    await stop();
    await setSecret(SYNC_SECRET, null);
    const local = chatsDb().sync;
    resetCursors(local);
    local.dropMeta(LAST);
    setStatus({ state: "off", lastSyncedAt: null, error: null, host: null });
  });

  handle("sync-now", async () => {
    await syncNow();
    return status;
  });

  onSaved(() => {
    if (!sql) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(syncNow, AFTER_SAVE);
  });

  app.on("browser-window-focus", () => {
    if (sql && Date.now() - lastStart > FOCUS_GAP) void syncNow();
  });

  app.whenReady().then(async () => {
    const address = await getSecret(SYNC_SECRET).catch(() => null);
    if (!address || sql) return;
    if (!checkUrl(address)) return;
    void start(address, open(address));
  });
}

/** On quit: stop the timers and close the pool. */
export function closeSync() {
  void stop();
}
