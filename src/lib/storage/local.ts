// localStorage: where chats lived before the databases, and where they stay if neither SQLite nor
// IndexedDB opens. About 5 MB per site, written whole on every save.
import type { Chat, Project } from "../types";
import type { ChatStorage, Snapshot } from "./types";

export const CHATS_KEY = "chat-app:chats";
export const PROJECTS_KEY = "chat-app:projects";

function readList<T>(key: string): T[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** What localStorage holds: the chats to move into a database on its first open. */
export function readLocal(): Snapshot {
  return { chats: readList<Chat>(CHATS_KEY), projects: readList<Project>(PROJECTS_KEY) };
}

/** Once a database holds them, localStorage lets them go. */
export function clearLocal() {
  localStorage.removeItem(CHATS_KEY);
  localStorage.removeItem(PROJECTS_KEY);
}

export function localStorageStore(): ChatStorage {
  let chats = new Map<string, Chat>();
  let projects = new Map<string, Project>();
  return {
    kind: "localStorage",
    async load() {
      const snap = readLocal();
      chats = new Map(snap.chats.map((c) => [c.id, c]));
      projects = new Map(snap.projects.map((p) => [p.id, p]));
      return snap;
    },
    async save(c) {
      const nextChats = new Map(chats);
      const nextProjects = new Map(projects);
      for (const chat of c.chats) nextChats.set(chat.id, chat);
      for (const id of c.deletedChats) nextChats.delete(id);
      for (const p of c.projects) nextProjects.set(p.id, p);
      for (const id of c.deletedProjects) nextProjects.delete(id);
      // Projects first: they're small, and a full store shouldn't cost them too.
      localStorage.setItem(PROJECTS_KEY, JSON.stringify([...nextProjects.values()]));
      projects = nextProjects;
      const list = [...nextChats.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      localStorage.setItem(CHATS_KEY, JSON.stringify(list)); // throws when full
      chats = nextChats;
    },
  };
}
