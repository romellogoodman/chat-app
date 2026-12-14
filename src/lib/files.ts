// Saving and opening files from the page: macOS's own dialogs in the desktop app, a download and a
// file input on the web.
import { chatToMarkdown, parseChatsFile, toChatsFile, type PortableProject } from "./portable";
import { putProjectFileTexts, readProjectFiles } from "./project-files";
import { actions, getState } from "./store";
import type { Project } from "./types";

/** Saves `text` as `name` (.json or .md). Resolves false if the person cancelled the dialog. */
export async function saveFile(name: string, text: string): Promise<boolean> {
  const desktop = window.chatAppDesktop?.saveFile;
  if (desktop) return (await desktop(name, text)) !== null;
  const type = name.endsWith(".md") ? "text/markdown" : "application/json";
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** Asks for a .json file and reads it; null if cancelled. On the web, call it from a click. */
export async function openJsonFile(): Promise<{ name: string; text: string } | null> {
  const desktop = window.chatAppDesktop?.openChatsFile;
  if (desktop) return desktop();
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("cancel", () => resolve(null));
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      file.text().then((text) => resolve({ name: file.name, text }), reject);
    });
    input.click();
  });
}

/** "My trip: Lisbon?" → "my-trip-lisbon". */
export function fileSlug(title: string) {
  return (
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "chat"
  );
}

/** "2026-12-14", in local time. */
export function dateStamp(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Uploaded files' text carried in a full export, all projects together. Each file is at most
 *  100k characters already (src/lib/attachments.ts); past this, files go by name only. */
export const EXPORT_FILE_TEXT_CAP = 20_000_000;

/** The projects as they travel: records plus their uploaded files' text, while it fits. */
async function portableProjects(projects: Project[]): Promise<PortableProject[]> {
  const texts = await readProjectFiles(projects.flatMap((p) => p.files.map((f) => f.id))).catch(
    () => new Map<string, string>(),
  );
  let room = EXPORT_FILE_TEXT_CAP;
  return projects.map((p) => ({
    ...p,
    files: p.files.map((f) => {
      const text = texts.get(f.id);
      if (text === undefined || text.length > room) return f;
      room -= text.length;
      return { ...f, text };
    }),
  }));
}

/** Every chat in one file, with the projects. Resolves false if cancelled. */
export async function exportAllChats() {
  const { chats, projects } = getState();
  return saveFile(`chats-${dateStamp()}.json`, toChatsFile(chats, new Date(), await portableProjects(projects)));
}

/** Merges a file's projects by id (newer wins) and stores their files' text. A file that came
 *  without its text is kept only if this browser already has it. */
async function importProjects(incoming: PortableProject[]) {
  const here = new Map(getState().projects.map((p) => [p.id, p]));
  // The same project twice in a file: its newest copy counts.
  const newest = new Map<string, PortableProject>();
  for (const p of incoming) {
    const seen = newest.get(p.id);
    if (!seen || p.updatedAt > seen.updatedAt) newest.set(p.id, p);
  }
  const taken: Project[] = [];
  let skipped = 0;
  let missing = 0;
  for (const p of newest.values()) {
    const local = here.get(p.id);
    if (local && p.updatedAt <= local.updatedAt) {
      skipped++;
      continue;
    }
    const withText = p.files.filter((f) => f.text !== undefined);
    await putProjectFileTexts(p.id, withText.map((f) => ({ id: f.id, text: f.text! })));
    const without = p.files.filter((f) => f.text === undefined).map((f) => f.id);
    const stored = await readProjectFiles(without);
    const files = p.files
      .filter((f) => f.text !== undefined || stored.has(f.id))
      .map(({ id, name, size, pinned, addedAt }) => ({ id, name, size, pinned, addedAt }));
    missing += p.files.length - files.length;
    taken.push({ ...p, files });
  }
  const r = actions.importProjects(taken);
  return { ...r, skipped: r.skipped + skipped, missing };
}


/** One chat as a chats file (the same format, holding one). */
export function exportChat(id: string) {
  const chat = getState().chats.find((c) => c.id === id);
  if (!chat) return Promise.resolve(false);
  return saveFile(`${fileSlug(chat.title)}.json`, toChatsFile([chat]));
}

/** One chat as a .md file, or onto the clipboard. */
export function downloadMarkdown(id: string) {
  const chat = getState().chats.find((c) => c.id === id);
  if (!chat) return Promise.resolve(false);
  return saveFile(`${fileSlug(chat.title)}.md`, chatToMarkdown(chat));
}
export async function copyMarkdown(id: string) {
  const chat = getState().chats.find((c) => c.id === id);
  if (chat) await navigator.clipboard.writeText(chatToMarkdown(chat));
}

/** Asks for a chats file and merges it in; a sentence saying what happened, or null if cancelled.
 *  Throws with a readable message when the file isn't one. */
export async function importChatsFile(): Promise<string | null> {
  const file = await openJsonFile();
  if (!file) return null;
  const { chats, projects, damaged } = parseChatsFile(file.text);
  if (!chats.length && !projects.length && !damaged.length) return `${file.name} has no chats in it.`;
  // Projects first, so the chats land in them.
  const p = projects.length ? await importProjects(projects) : null;
  const r = actions.importChats(chats);
  const n = (count: number) => `${count} ${count === 1 ? "chat" : "chats"}`;
  const np = (count: number) => `${count} ${count === 1 ? "project" : "projects"}`;
  const parts = [
    r.added && `${n(r.added)} added`,
    r.updated && `${r.updated} updated`,
    r.skipped && `${p ? n(r.skipped) : r.skipped} already here`,
    p?.added && `${np(p.added)} added`,
    p?.updated && `${np(p.updated)} updated`,
    p?.skipped && `${np(p.skipped)} already here`,
    p?.missing && `${p.missing} project ${p.missing === 1 ? "file" : "files"} left out (the export had no room for their text)`,
    damaged.length && `${damaged.length} damaged and left out (${damaged[0].title}: ${damaged[0].reason})`,
  ].filter(Boolean);
  return `${parts.join(", ")}.`.replace(/^./, (c) => c.toUpperCase());
}
