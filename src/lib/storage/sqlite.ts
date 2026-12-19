// The desktop app: chats in SQLite (userData/chats.db), through window.chatAppDesktop.db. The app
// owns the file (desktop/lib/db.mjs); this side splits pictures out of the chats before a save and
// puts them back after a load.
import type { DbChanges } from "../../../desktop/bridge";
import type { Chat, Project } from "../types";
import { joinPictures, pictureHashes, splitPictures, type Picture } from "./pictures";
import type { ChatStorage, Changes } from "./types";

/** Null where there's no desktop database (the website, or an app build from before it). */
export async function openSqliteStorage(): Promise<ChatStorage | null> {
  const db = typeof window === "undefined" ? undefined : window.chatAppDesktop?.db;
  if (!db?.load || !db.save || !db.pictures || !db.onChange) return null;

  // Every picture the database is known to hold, by hash: what a save needn't send again, and
  // what another window's chats are joined with. The app drops unused pictures only when it opens
  // the database, before this page loads, so nothing here goes missing from under it.
  const pictures = new Map<string, Picture>();
  const get = (hash: string) => pictures.get(hash);

  // Listen before loading, so a save another window makes meanwhile isn't missed (applied twice
  // is harmless). Held until store.ts subscribes.
  let deliver: ((c: Changes) => void) | null = null;
  const held: Changes[] = [];
  let applying = Promise.resolve();
  db.onChange((raw) => {
    applying = applying.then(async () => {
      const chats = raw.chats as unknown as Chat[];
      const missing = pictureHashes(chats).filter((h) => !pictures.has(h));
      if (missing.length) {
        try {
          for (const p of await db.pictures(missing)) pictures.set(p.hash, p);
        } catch (e) {
          console.warn("Couldn't read pictures", e);
        }
      }
      const changes: Changes = { ...raw, chats: joinPictures(chats, get), projects: raw.projects as unknown as Project[] };
      if (deliver) deliver(changes);
      else held.push(changes);
    });
  });

  return {
    kind: "sqlite",
    async load() {
      const snap = await db.load();
      for (const p of snap.pictures) pictures.set(p.hash, p);
      return {
        chats: joinPictures(snap.chats as unknown as Chat[], get),
        projects: snap.projects as unknown as Project[],
      };
    },
    async save(c) {
      const split = await splitPictures(c.chats);
      const fresh = split.pictures.filter((p) => !pictures.has(p.hash));
      const changes: DbChanges = {
        chats: split.chats as unknown as DbChanges["chats"],
        projects: c.projects as unknown as DbChanges["projects"],
        deletedChats: c.deletedChats,
        deletedProjects: c.deletedProjects,
      };
      await db.save(changes, fresh);
      for (const p of fresh) pictures.set(p.hash, p);
    },
    subscribe(fn) {
      deliver = fn;
      for (const c of held.splice(0)) fn(c);
      return () => {
        if (deliver === fn) deliver = null;
      };
    },
  };
}
