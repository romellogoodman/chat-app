import { openIndexedDbStorage } from "./indexeddb";
import { localStorageStore } from "./local";
import { openSqliteStorage } from "./sqlite";
import type { ChatStorage } from "./types";

/** The best place this page can keep chats: SQLite on desktop, else IndexedDB, else localStorage. */
export async function openStorage(): Promise<ChatStorage> {
  for (const open of [openSqliteStorage, openIndexedDbStorage]) {
    try {
      const storage = await open();
      if (storage) return storage;
    } catch (e) {
      console.warn("Couldn't open chat storage; trying the next kind", e);
    }
  }
  return localStorageStore();
}

export type { ChatStorage, Changes, Snapshot } from "./types";
