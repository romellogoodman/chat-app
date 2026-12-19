// The bridge's side of chats.db (lib/db.mjs): load, save and pictures for the page, each checked
// here, and each save passed on to the app's other windows so they show it too. Only main touches
// the database; it opens at the first request (the first page), so pictures dropped then aren't
// held by any page.
import { openChatsDb, sha256 } from "./db.mjs";

const HASH = /^[0-9a-f]{64}$/;
const MIME = /^[\w.+-]+\/[\w.+-]+$/;
const MAX_ITEMS = 100_000;

let db = null;
/** The one open chats.db (lib/sync.mjs reads and writes it too). */
export const chatsDb = () => (db ??= openChatsDb());

let afterSave = () => {};
/** Called after each save from a page (lib/sync-main.mjs pushes soon after). */
export function onSaved(fn) {
  afterSave = fn;
}

const isId = (v) => typeof v === "string" && v.length > 0 && v.length <= 512;
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const list = (v) => (v === undefined ? [] : Array.isArray(v) && v.length <= MAX_ITEMS ? v : null);

function bad() {
  throw new Error("Chat couldn't save that: it wasn't in a form the app accepts. Reload the window and try again.");
}

/** A `Changes` from the page, or a throw. */
function checkChanges(changes) {
  if (!isRecord(changes)) bad();
  const out = {};
  for (const key of ["chats", "projects"]) {
    const items = list(changes[key]);
    if (!items) bad();
    for (const item of items) {
      if (!isRecord(item) || !isId(item.id)) bad();
      if (typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt)) bad();
    }
    out[key] = items;
  }
  for (const key of ["deletedChats", "deletedProjects"]) {
    const ids = list(changes[key]);
    if (!ids || !ids.every(isId)) bad();
    out[key] = ids;
  }
  return out;
}

function checkPictures(pictures) {
  const items = list(pictures);
  if (!items) bad();
  for (const p of items) {
    if (!isRecord(p) || typeof p.hash !== "string" || !HASH.test(p.hash)) bad();
    if (typeof p.mime !== "string" || p.mime.length > 128 || !MIME.test(p.mime)) bad();
    if (!(p.bytes instanceof Uint8Array) || sha256(p.bytes) !== p.hash) bad();
  }
  return items;
}

/** `windows`: the app's windows (Map keyed by BrowserWindow); a save is sent to each but the
 *  sender. The quick entry box isn't one of them: it reads the chats when it loads and never changes
 *  them. */
export function registerChatsDb({ handle, send, windows }) {
  handle("db-load", () => chatsDb().load());
  handle("db-pictures", (_win, hashes) => {
    const items = list(hashes);
    if (!items || items.some((h) => typeof h !== "string" || !HASH.test(h))) bad();
    return chatsDb().pictures(items);
  });
  handle("db-save", (win, changes, pictures) => {
    const checked = checkChanges(changes);
    chatsDb().save(checked, checkPictures(pictures));
    for (const other of windows.keys()) if (other !== win) send(other, "db-change", checked);
    afterSave();
  });
}

export function closeChatsDb() {
  db?.close();
  db = null;
}
