// The desktop app: chats in SQLite (userData/chats.db), through window.chatAppDesktop.
import type { ChatStorage } from "./types";

/** Null where there's no desktop database (the website). */
export async function openSqliteStorage(): Promise<ChatStorage | null> {
  return null;
}
