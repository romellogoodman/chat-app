// Saving and opening files from the page: macOS's own dialogs in the desktop app, a download and a
// file input on the web.
import { chatsZip, isChatsZip, readChatsZip } from "./chats-zip";
import { readZipText, isZip } from "./importers/zip";
import { chatToMarkdown, parseImport, parseImportData, toChatsFile, type ParsedImport, type PortableProject } from "./portable";
import { putProjectFileTexts, readProjectFiles } from "./project-files";
import { actions, getState, savedChats, whenReady } from "./store";
import type { Project } from "./types";
import { copyText } from "./utils";

/** Saves `content` as `name` (.json or .md text, or a .zip Blob). Resolves false if the person
 *  cancelled the dialog. */
export async function saveFile(name: string, content: string | Blob): Promise<boolean> {
  const desktop = window.chatAppDesktop;
  if (typeof content === "string" && desktop?.saveFile) return (await desktop.saveFile(name, content)) !== null;
  if (typeof content !== "string" && desktop?.saveBytes)
    return (await desktop.saveBytes(name, new Uint8Array(await content.arrayBuffer()))) !== null;
  const type = name.endsWith(".md") ? "text/markdown" : name.endsWith(".zip") ? "application/zip" : "application/json";
  const url = URL.createObjectURL(typeof content === "string" ? new Blob([content], { type }) : content);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** A file to import: text (a chats file, or a data export's conversations.json), or one of this
 *  app's own .zip exports, read whole for its pictures. */
export type ImportFile = { name: string; text: string } | { name: string; zip: Blob };

/** Asks for a file to import and reads it; null if cancelled. On the web, call it from a click.
 *  A .zip is this app's export, or a ChatGPT or Claude data export as downloaded (its
 *  conversations.json). */
export async function openImportFile(): Promise<ImportFile | null> {
  const desktop = window.chatAppDesktop;
  if (desktop?.openImportFile) {
    const picked = await desktop.openImportFile();
    if (!picked) return null;
    return "bytes" in picked ? { name: picked.name, zip: new Blob([picked.bytes as Uint8Array<ArrayBuffer>]) } : picked;
  }
  if (desktop?.openChatsFile) return desktop.openChatsFile();
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.zip,application/json,application/zip";
    input.addEventListener("cancel", () => resolve(null));
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
    input.click();
  });
  return file && readImportFile(file);
}

/** A picked or dropped file: text, this app's .zip as it is, or conversations.json unzipped from a
 *  data export's .zip. */
export async function readImportFile(file: File): Promise<ImportFile> {
  if (!(await isZip(file))) return { name: file.name, text: await file.text() };
  if (await isChatsZip(file)) return { name: file.name, zip: file };
  const found = await readZipText(file, "conversations.json");
  // The same sentence the desktop app gives (desktop/main.mjs).
  if (!found) throw new Error("This .zip file has no conversations.json in it. Import the .zip that ChatGPT or Claude sent you, as it came.");
  return { name: file.name, text: found.text };
}

/** "My trip: Lisbon?" → "my-trip-lisbon". */
export function fileSlug(title: string) {
  return (
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}/gu, "") // accents NFKD split off: "é" → "e", not "e-"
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

/** Every chat in one .zip, with the projects and, unless `pictures` is false, each picture once.
 *  Resolves false if cancelled. */
export async function exportAllChats({ pictures = true }: { pictures?: boolean } = {}) {
  // Asked for as the page opens, it waits for the chats: an empty export would look like a good one.
  getState();
  await whenReady;
  const { projects } = getState();
  const now = new Date();
  const zip = await chatsZip(savedChats(), await portableProjects(projects), { pictures }, now);
  return saveFile(`chats-${dateStamp(now)}.zip`, zip);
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
/** False when the browser refused the clipboard. */
export function copyMarkdown(id: string) {
  const chat = getState().chats.find((c) => c.id === id);
  return chat ? copyText(chatToMarkdown(chat)) : Promise.resolve(false);
}

/** Asks for a chats file (or a ChatGPT or Claude export) and merges it in; a sentence saying what
 *  happened, or null if cancelled. Throws with a readable message when the file isn't one. */
export async function importChatsFile(): Promise<string | null> {
  const file = await openImportFile();
  return file && importFile(file);
}

/** Reads an import file and merges it in (importParsed). */
export async function importFile(file: ImportFile): Promise<string> {
  const parsed = "zip" in file ? parseImportData(await readChatsZip(file.zip)) : parseImport(file.text);
  return importParsed(file.name, parsed);
}

/** Merges a file's projects and chats in by id (newer copy wins), and says what happened. Throws
 *  when the file had nothing to import: that is a failure, not a result. */
export async function importParsed(name: string, parsed: ParsedImport): Promise<string> {
  const { chats, projects, damaged } = parsed;
  const nothing = new Error(`${name} has no chats in it, so nothing was imported.`);
  if (!chats.length && !projects.length && !damaged.length && !parsed.empty) throw nothing;
  // Projects first, so the chats land in them.
  const p = projects.length ? await importProjects(projects) : null;
  const r = await actions.importChats(chats);
  const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const n = (count: number) => plural(count, "chat");
  const np = (count: number) => plural(count, "project");
  const parts = [
    r.added && `${plural(r.added, "chat")} added`,
    r.updated && `${r.updated} updated`,
    r.skipped && `${p ? n(r.skipped) : r.skipped} already here`,
    p?.added && `${np(p.added)} added`,
    p?.updated && `${np(p.updated)} updated`,
    p?.skipped && `${np(p.skipped)} already here`,
    p?.missing && `${p.missing} project ${p.missing === 1 ? "file" : "files"} left out (the export had no room for their text)`,
    damaged.length && `${damaged.length} damaged and left out (${damaged[0].title}: ${damaged[0].reason})`,
  ].filter(Boolean);
  let summary = parts.length ? `${parts.join(", ")}.`.replace(/^./, (c) => c.toUpperCase()) : "";
  if (parsed.source !== "Chat") {
    summary = `From ${parsed.source}: ${summary.replace(/^./, (c) => c.toLowerCase()).replace(/\.$/, "")}`;
    summary += ` (${plural(parsed.messages, "message")}).`;
    const left = [
      parsed.empty && plural(parsed.empty, "empty conversation"),
      parsed.skippedParts && `${parsed.skippedParts} ${parsed.skippedParts === 1 ? "picture, file or tool step" : "pictures, files or tool steps"}`,
    ].filter(Boolean);
    if (left.length) summary += ` Left out: ${left.join(" and ")}.`;
  }
  if (!summary.trim()) throw nothing;
  return summary.trim();
}
