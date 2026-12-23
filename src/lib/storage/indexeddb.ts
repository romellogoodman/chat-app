// The website: chats in this browser's IndexedDB. Each chat and project is one record (the whole
// object under `data`); a delete leaves a tombstone, as the desktop's SQLite does, so a sync can
// carry it. Pictures are kept once each, by hash, as Blobs (./pictures.ts). Other tabs hear of
// each save over a BroadcastChannel.
import type { Chat, Project } from "../types";
import { joinPictures, pictureHashes, splitPictures, type Picture } from "./pictures";
import type { ChatStorage, Changes } from "./types";

// Not project-files.ts's "chat-app": a database's version is its own, and two modules upgrading one
// database would trip over each other.
const DB = "chat-app-chats";
const CHATS = "chats";
const PROJECTS = "projects";
const PICTURES = "pictures";
const CHANNEL = "chat-app-chats";

type Row<T> = { id: string; updatedAt: number; changedAt: number; deletedAt?: number; data?: T };
type PictureRow = { hash: string; mime: string; blob: Blob; changedAt: number };

function done<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Resolves when the transaction commits; rejects when it aborts (a full disk: QuotaExceededError). */
function committed(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("Couldn't save the chats in this browser."));
  });
}

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore(CHATS, { keyPath: "id" });
      db.createObjectStore(PROJECTS, { keyPath: "id" });
      db.createObjectStore(PICTURES, { keyPath: "hash" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Couldn't open this browser's chat storage."));
    req.onblocked = () => reject(new Error("Another tab holds an older copy of the chat storage open."));
  });
}

/** Asks the browser not to clear these chats when it runs short of room. Asked once; a "no" is fine. */
let askedToPersist = false;
function askToPersist() {
  if (askedToPersist) return;
  askedToPersist = true;
  navigator.storage?.persist?.().catch(() => {});
}

/** How much this site keeps in the browser, and how much it may: null where the browser won't say. */
export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e && typeof e.usage === "number" ? { usage: e.usage, quota: e.quota ?? 0 } : null;
  } catch {
    return null;
  }
}

/** Null where IndexedDB can't be opened. */
export async function openIndexedDbStorage(): Promise<ChatStorage | null> {
  if (typeof indexedDB === "undefined") return null;
  let db: IDBDatabase;
  try {
    db = await open();
  } catch (e) {
    console.warn("Couldn't open IndexedDB for chats", e);
    return null;
  }
  // A newer version of the page opening the database: let it, and save nothing more from here.
  db.onversionchange = () => db.close();
  askToPersist();

  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);

  return {
    kind: "indexeddb",

    async load() {
      // One readwrite transaction reads everything and drops pictures no chat refers to any more,
      // so a picture another tab saves meanwhile can't be dropped by mistake.
      const tx = db.transaction([CHATS, PROJECTS, PICTURES], "readwrite");
      const ok = committed(tx);
      ok.catch(() => {}); // awaited below; a failed read throws first
      const [chatRows, projectRows, pictureRows] = await Promise.all([
        done(tx.objectStore(CHATS).getAll() as IDBRequest<Row<Chat>[]>),
        done(tx.objectStore(PROJECTS).getAll() as IDBRequest<Row<Project>[]>),
        done(tx.objectStore(PICTURES).getAll() as IDBRequest<PictureRow[]>),
      ]);
      const chats = chatRows.filter((r) => !r.deletedAt && r.data).map((r) => r.data!);
      const projects = projectRows.filter((r) => !r.deletedAt && r.data).map((r) => r.data!);
      const used = new Set(pictureHashes(chats));
      const pictures = tx.objectStore(PICTURES);
      for (const p of pictureRows) if (!used.has(p.hash)) pictures.delete(p.hash);
      await ok;

      const byHash = new Map<string, Picture>();
      await Promise.all(
        pictureRows
          .filter((p) => used.has(p.hash))
          .map(async (p) => byHash.set(p.hash, { hash: p.hash, mime: p.mime, bytes: new Uint8Array(await p.blob.arrayBuffer()) })),
      );
      return { chats: joinPictures(chats, (hash) => byHash.get(hash)), projects };
    },

    async save(c: Changes) {
      // Hashing is async, and a transaction closes at the first await: split before it opens.
      const split = await splitPictures(c.chats);
      const now = Date.now();
      const tx = db.transaction([CHATS, PROJECTS, PICTURES], "readwrite");
      const ok = committed(tx);
      const chats = tx.objectStore(CHATS);
      const projects = tx.objectStore(PROJECTS);
      const pictures = tx.objectStore(PICTURES);
      for (const chat of split.chats) chats.put({ id: chat.id, updatedAt: chat.updatedAt, changedAt: now, data: chat } satisfies Row<Chat>);
      for (const p of c.projects) projects.put({ id: p.id, updatedAt: p.updatedAt, changedAt: now, data: p } satisfies Row<Project>);
      for (const id of c.deletedChats) chats.put({ id, updatedAt: now, changedAt: now, deletedAt: now } satisfies Row<Chat>);
      for (const id of c.deletedProjects) projects.put({ id, updatedAt: now, changedAt: now, deletedAt: now } satisfies Row<Project>);
      // A picture already kept isn't written again (a reply streaming into a chat with a picture
      // saves every 300ms).
      for (const p of split.pictures) {
        const have = pictures.getKey(p.hash);
        have.onsuccess = () => {
          if (have.result !== undefined) return;
          const blob = new Blob([p.bytes as Uint8Array<ArrayBuffer>], { type: p.mime });
          pictures.put({ hash: p.hash, mime: p.mime, blob, changedAt: now } satisfies PictureRow);
        };
      }
      // Ask for the commit now rather than when the requests report back: a page that's closing
      // or reloading isn't there to hear them. (Pictures are still looked up, so not with those.)
      if (!split.pictures.length) tx.commit?.();
      await ok;
      // The chats as this page holds them (data URLs), so the other tab needn't read them back.
      try {
        channel?.postMessage(c);
      } catch (e) {
        console.warn("Couldn't tell other tabs about saved chats", e);
      }
    },

    subscribe(fn) {
      if (!channel) return () => {};
      const onMessage = (e: MessageEvent<Changes>) => fn(e.data);
      channel.addEventListener("message", onMessage);
      return () => channel.removeEventListener("message", onMessage);
    },
  };
}
