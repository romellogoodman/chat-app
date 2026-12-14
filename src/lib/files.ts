// Saving and opening files from the page: macOS's own dialogs in the desktop app, a download and a
// file input on the web.
import { readZipText, isZip } from "./importers/zip";
import { chatToMarkdown, parseImport, toChatsFile } from "./portable";
import { actions, getState } from "./store";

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

/** Asks for a file to import and reads it; null if cancelled. On the web, call it from a click.
 *  A .zip (a ChatGPT or Claude data export as downloaded) gives its conversations.json. */
export async function openImportFile(): Promise<{ name: string; text: string } | null> {
  const desktop = window.chatAppDesktop?.openChatsFile;
  if (desktop) return desktop();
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

/** A picked or dropped file's text, unzipping conversations.json from a data export's .zip. */
export async function readImportFile(file: File): Promise<{ name: string; text: string }> {
  if (!(await isZip(file))) return { name: file.name, text: await file.text() };
  const found = await readZipText(file, "conversations.json");
  if (!found) throw new Error(`${file.name} has no conversations.json in it: is it a ChatGPT or Claude data export?`);
  return { name: file.name, text: found.text };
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

/** Every chat in one file. Resolves false if cancelled. */
export function exportAllChats() {
  return saveFile(`chats-${dateStamp()}.json`, toChatsFile(getState().chats));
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

/** Asks for a chats file (or a ChatGPT or Claude export) and merges it in; a sentence saying what
 *  happened, or null if cancelled. Throws with a readable message when the file isn't one. */
export async function importChatsFile(): Promise<string | null> {
  const file = await openImportFile();
  return file && importText(file.name, file.text);
}

/** Merges a file's chats in by id (newer copy wins), and says what happened. */
export function importText(name: string, text: string): string {
  const parsed = parseImport(text);
  const { chats, damaged } = parsed;
  if (!chats.length && !damaged.length && !parsed.empty) return `${name} has no chats in it.`;
  const r = actions.importChats(chats);
  const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const parts = [
    r.added && `${plural(r.added, "chat")} added`,
    r.updated && `${r.updated} updated`,
    r.skipped && `${r.skipped} already here`,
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
  return summary.trim() || `${name} has no chats in it.`;
}
