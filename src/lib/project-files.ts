"use client";
// Project files' text, kept in IndexedDB (the "chat-app" database; chats are in their own,
// src/lib/storage/indexeddb.ts). The project record (src/lib/types.ts, ProjectFile) keeps each file's name, size and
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

/** A file a project couldn't take, and why, in a few words ("over 2 MB", "not a text file"). */
export type RefusedFile = { name: string; reason: string };

/** A picked or dropped file's text, or why it can't be a project file. */
async function readText(file: File): Promise<{ text: string } | { reason: string }> {
  try {
    const read = await readFile(file);
    if (read.kind !== "text" || read.text === undefined)
      return { reason: read.kind === "image" ? "a picture, not a text file" : "not a text file" };
    return { text: read.text };
  } catch (e) {
    const why = (e as Error).message;
    // readFile's sentences start after the name: "is over 2 MB", "isn't a picture or a text file".
    return { reason: why.startsWith("is over") ? why.slice(3) : why.startsWith("isn't") ? "not a text file" : why };
  }
}

/** Splits files into the ones a project can take and the ones it can't, without storing any. */
export async function checkProjectFiles(files: File[]) {
  const ok: File[] = [];
  const refused: RefusedFile[] = [];
  for (const file of files) {
    const read = await readText(file);
    if ("text" in read) ok.push(file);
    else refused.push({ name: file.name || "A file", reason: read.reason });
  }
  return { ok, refused };
}

/** Reads picked or dropped files as text and stores them; the rest come back as refusals. */
export async function addProjectFiles(projectId: string, files: File[]) {
  const added: ProjectFile[] = [];
  const refused: RefusedFile[] = [];
  for (const file of files) {
    const name = file.name || "A file";
    const read = await readText(file);
    if (!("text" in read)) {
      refused.push({ name, reason: read.reason });
      continue;
    }
    const record: ProjectFile = { id: crypto.randomUUID(), name: file.name, size: file.size, pinned: true, addedAt: Date.now() };
    try {
      await done((await tx("readwrite")).put({ id: record.id, projectId, text: read.text } satisfies Row));
      added.push(record);
    } catch (e) {
      refused.push({ name, reason: `couldn't be stored (${(e as Error)?.message || "storage error"})` });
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

/** Stores files' text as given (an import), replacing any with the same id. */
export async function putProjectFileTexts(projectId: string, files: { id: string; text: string }[]) {
  if (!files.length) return;
  const store = await tx("readwrite");
  await Promise.all(files.map((f) => done(store.put({ id: f.id, projectId, text: f.text } satisfies Row))));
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
