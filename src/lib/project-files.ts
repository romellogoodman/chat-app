"use client";
// Project files' text, kept in IndexedDB: localStorage holds about 5 MB per site and the chats live
// there already. The project record (src/lib/types.ts, ProjectFile) keeps each file's name, size and
// pin; this keeps the text, by file id. Same on the website and in the desktop app (one origin).
import { readFile } from "./attachments";
import type { ProjectFile } from "./types";

const DB = "chat-app";
const STORE = "project-files";

type Row = { id: string; projectId: string; text: string };

let db: Promise<IDBDatabase> | undefined;
function open() {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore(STORE, { keyPath: "id" });
      store.createIndex("projectId", "projectId");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      db = undefined;
      reject(req.error ?? new Error("Couldn't open this browser's file storage."));
    };
  });
  return db;
}

function done<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode: IDBTransactionMode) {
  return (await open()).transaction(STORE, mode).objectStore(STORE);
}

/** Reads picked or dropped files as text and stores them; non-text files come back as refusals. */
export async function addProjectFiles(projectId: string, files: File[]) {
  const added: ProjectFile[] = [];
  const refused: string[] = [];
  for (const file of files) {
    try {
      const read = await readFile(file);
      if (read.kind !== "text" || read.text === undefined) throw new Error("isn't a text file");
      const record: ProjectFile = {
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        pinned: true,
        addedAt: Date.now(),
      };
      await done((await tx("readwrite")).put({ id: record.id, projectId, text: read.text } satisfies Row));
      added.push(record);
    } catch (e) {
      refused.push(`${file.name || "A file"} ${(e as Error).message}`);
    }
  }
  return { added, refused };
}

/** The stored text of these files, by id (missing ones are left out). */
export async function readProjectFiles(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const store = await tx("readonly");
  await Promise.all(
    ids.map(async (id) => {
      const row = (await done(store.get(id))) as Row | undefined;
      if (row) out.set(id, row.text);
    }),
  );
  return out;
}

export async function removeProjectFile(id: string) {
  await done((await tx("readwrite")).delete(id));
}

/** Every file of a project (when the project is deleted). */
export async function removeProjectFiles(projectId: string) {
  const keys = await done((await tx("readonly")).index("projectId").getAllKeys(projectId));
  if (!keys.length) return;
  const store = await tx("readwrite");
  await Promise.all(keys.map((k) => done(store.delete(k))));
}
