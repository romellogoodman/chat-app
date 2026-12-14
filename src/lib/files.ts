// Saving and opening files from the page: macOS's own dialogs in the desktop app, a download and a
// file input on the web.
import { chatToMarkdown, parseChatsFile, toChatsFile } from "./portable";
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

/** Asks for a chats file and merges it in; a sentence saying what happened, or null if cancelled.
 *  Throws with a readable message when the file isn't one. */
export async function importChatsFile(): Promise<string | null> {
  const file = await openJsonFile();
  if (!file) return null;
  const { chats, damaged } = parseChatsFile(file.text);
  if (!chats.length && !damaged.length) return `${file.name} has no chats in it.`;
  const r = actions.importChats(chats);
  const n = (count: number) => `${count} ${count === 1 ? "chat" : "chats"}`;
  const parts = [
    r.added && `${n(r.added)} added`,
    r.updated && `${r.updated} updated`,
    r.skipped && `${r.skipped} already here`,
    damaged.length && `${damaged.length} damaged and left out (${damaged[0].title}: ${damaged[0].reason})`,
  ].filter(Boolean);
  return `${parts.join(", ")}.`.replace(/^./, (c) => c.toUpperCase());
}
