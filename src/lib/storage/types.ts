// Where chats and projects are kept: SQLite in the desktop app, IndexedDB in a browser, and
// localStorage only where neither opens. store.ts keeps them in memory and hands each backend what
// changed; a backend never decides what the page shows.
import type { Chat, Project } from "../types";

export type Snapshot = { chats: Chat[]; projects: Project[] };

/** What changed since the last save. Deleted ids are kept as tombstones where the backend can, so
 *  a sync can carry the delete to another copy. */
export type Changes = {
  chats: Chat[];
  projects: Project[];
  deletedChats: string[];
  deletedProjects: string[];
};

export interface ChatStorage {
  readonly kind: "sqlite" | "indexeddb" | "localStorage";
  /** Every chat and project that isn't deleted, pictures included. */
  load(): Promise<Snapshot>;
  /** Writes the changes; rejects (having written nothing, if it can) when they can't be kept. */
  save(changes: Changes): Promise<void>;
  /** Changes made somewhere else: another window or tab, or a sync pull. */
  subscribe?(fn: (changes: Changes) => void): () => void;
}

export const noChanges = (): Changes => ({ chats: [], projects: [], deletedChats: [], deletedProjects: [] });

export const isEmpty = (c: Changes) =>
  !c.chats.length && !c.projects.length && !c.deletedChats.length && !c.deletedProjects.length;
