// Types for the desktop's plain-JS modules as the tests use them (desktop/ is outside the
// TypeScript project, so its inferred types are too loose to check against), and the loader that
// skips them where node:sqlite is missing (Node before 22.13).
import { createRequire } from "node:module";

/** A chat or project as a row's JSON holds it; tests read a few fields. */
export type Doc = { id: string; title?: string; name?: string; updatedAt?: number; [key: string]: unknown };
export type Picture = { hash: string; mime: string; bytes: Uint8Array };
export type SyncRow = { id: string; updatedAt: number; changedAt: number; deletedAt: number | null; data: string | null };
export type Changes = { chats?: Doc[]; projects?: Doc[]; deletedChats?: string[]; deletedProjects?: string[] };
export type Table = "chats" | "projects";

export type SyncSide = {
  changedSince(table: string, since: number): SyncRow[];
  newer(table: Table, rows: SyncRow[]): SyncRow[];
  apply(table: Table, rows: SyncRow[], pictures?: Picture[]): SyncRow[];
  missingPictures(hashes: string[]): string[];
  picture(hash: string): Picture | null;
  getMeta(key: string): string | null;
  setMeta(key: string, value: unknown): void;
  dropMeta(key: string): void;
};

export type ChatsDb = {
  file: string;
  load(): { chats: Doc[]; projects: Doc[]; pictures: Picture[] };
  pictures(hashes: string[]): Picture[];
  recentPlainChats(limit: number): { id: string; title: string }[];
  isPlainChat(id: string): boolean;
  save(changes: Changes, pictures?: Picture[]): void;
  sync: SyncSide;
  close(): void;
};

export type DbModule = {
  openChatsDb(file: string): ChatsDb;
  sha256(bytes: Uint8Array): string;
  pictureRefs(data: unknown): string[];
};

export type PulledChanges = { chats: Doc[]; projects: Doc[]; deletedChats: string[]; deletedProjects: string[] };
export type SyncModule = {
  checkUrl(url: unknown): URL | null;
  describe(error: unknown, url?: string): string;
  scrub(text: string, url?: string): string;
  push(sql: unknown, local: SyncSide, seen?: Map<string, number>): Promise<number>;
  pull(sql: unknown, local: SyncSide, seen?: Map<string, number>): Promise<PulledChanges>;
  syncOnce(sql: unknown, local: SyncSide, seen?: Map<string, number>): Promise<{ pushed: number; changes: PulledChanges }>;
  resetCursors(local: SyncSide): void;
};

export const hasSqlite = (() => {
  try {
    createRequire(import.meta.url)("node:sqlite");
    return true;
  } catch {
    return false;
  }
})();

/** desktop/lib/db.mjs, or null where node:sqlite is missing. */
export async function loadDb(): Promise<DbModule | null> {
  return hasSqlite ? ((await import("../../desktop/lib/db.mjs")) as unknown as DbModule) : null;
}
