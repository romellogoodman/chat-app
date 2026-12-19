// The website: chats in this browser's IndexedDB.
import type { ChatStorage } from "./types";

/** Null where IndexedDB can't be opened. */
export async function openIndexedDbStorage(): Promise<ChatStorage | null> {
  return null;
}
