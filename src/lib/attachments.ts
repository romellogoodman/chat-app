// What a message can carry besides its words, and how it goes to the model. Pictures go as
// pictures (OpenAI `image_url` parts with data URLs, Anthropic base64 image blocks); text files and
// folders go in as fenced context after the words. Everything is kept with the chat (pictures once
// each, as bytes: src/lib/storage/pictures.ts) and goes into every export and every send, so sizes
// are capped: pictures are shrunk, text is cut off.
import type { Attachment, Message } from "./types";

/** Most attachments on one message. */
export const MAX_ATTACHMENTS = 10;
/** A picture's longest side after shrinking (what Claude and GPT look at anyway). */
export const IMAGE_EDGE = 1568;
/** Pictures at or under this (and IMAGE_EDGE) keep their own bytes; bigger ones are re-encoded as
 *  JPEG (not WebP: llama.cpp-based servers read pictures with stb_image, which has no WebP). */
const IMAGE_KEEP_BYTES = 300_000;
/** See-through pictures stay PNG up to this, rather than going onto white as a JPEG. */
const IMAGE_KEEP_ALPHA_BYTES = 1_000_000;
/** The biggest picture file the page will open. */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** A text file's most characters; the rest is cut and the model is told so. */
export const TEXT_MAX_CHARS = 100_000;
/** The biggest file the page reads as text. */
const TEXT_MAX_BYTES = 2 * 1024 * 1024;
/** Most names listed for an attached folder. */
export const FOLDER_MAX_ENTRIES = 200;

export const LIMITS_NOTE = `Up to ${MAX_ATTACHMENTS} files. Pictures are shrunk to ${IMAGE_EDGE}px; text files are cut at ${TEXT_MAX_CHARS / 1000}k characters.`;

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const TEXT_EXT =
  /\.(txt|md|markdown|mdx|json|jsonl|csv|tsv|ya?ml|toml|ini|cfg|conf|env|xml|html?|css|scss|less|svg|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|sql|graphql|lua|r|m|pl|ex|exs|erl|hs|clj|scala|dart|vue|svelte|astro|tex|log|diff|patch|gitignore|dockerfile|makefile)$/i;

/** The file picker's `accept`: pictures and anything that reads as text. */
export const ACCEPT = "image/png,image/jpeg,image/gif,image/webp,text/*,.md,.json,.csv,.yaml,.yml,.toml,.xml,.js,.mjs,.ts,.tsx,.jsx,.py,.rb,.go,.rs,.java,.swift,.c,.h,.cpp,.sh,.sql,.log";

const id = () => crypto.randomUUID();

function readAs(file: Blob, how: "dataUrl" | "text"): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error("Couldn't read the file"));
    if (how === "dataUrl") r.readAsDataURL(file);
    else r.readAsText(file);
  });
}

/** A picture as a data URL, shrunk to IMAGE_EDGE and re-encoded as JPEG when it's big. A
 *  see-through one stays PNG while it's under IMAGE_KEEP_ALPHA_BYTES. */
async function imageDataUrl(file: File): Promise<{ dataUrl: string; mime: string }> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("isn't a picture this browser can open");
  const { width, height } = bitmap;
  const scale = Math.min(1, IMAGE_EDGE / Math.max(width, height));
  const known = IMAGE_TYPES.includes(file.type);
  if (scale === 1 && file.size <= IMAGE_KEEP_BYTES && known) {
    bitmap.close();
    return { dataUrl: await readAs(file, "dataUrl"), mime: file.type };
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  if (file.type !== "image/jpeg" && seeThrough(ctx, canvas.width, canvas.height)) {
    if (scale === 1 && file.size <= IMAGE_KEEP_ALPHA_BYTES && known)
      return { dataUrl: await readAs(file, "dataUrl"), mime: file.type };
    const png = canvas.toDataURL("image/png");
    // Base64 is 4 characters for every 3 bytes.
    if (png.length * 0.75 <= IMAGE_KEEP_ALPHA_BYTES) return { dataUrl: png, mime: "image/png" };
  }
  // JPEG has no transparency: put see-through pictures on white.
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { dataUrl: canvas.toDataURL("image/jpeg", 0.85), mime: "image/jpeg" };
}

/** Whether any pixel is less than opaque. */
function seeThrough(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

function looksLikeText(file: File) {
  return file.type.startsWith("text/") || /json|xml|javascript|typescript|yaml|toml|x-sh/.test(file.type) || TEXT_EXT.test(file.name);
}

/** Reads one picked, pasted or dropped file into an attachment; throws a readable reason. */
export async function readFile(file: File): Promise<Attachment> {
  const base = { id: id(), name: file.name || "pasted", size: file.size };
  if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
    if (file.size > IMAGE_MAX_BYTES) throw new Error(`is over ${IMAGE_MAX_BYTES / 1024 / 1024} MB`);
    const { dataUrl, mime } = await imageDataUrl(file);
    return { ...base, kind: "image", mime, dataUrl };
  }
  if (file.size > TEXT_MAX_BYTES) throw new Error(`is over ${TEXT_MAX_BYTES / 1024 / 1024} MB`);
  let text = await readAs(file, "text");
  // Not a kind we know by name: take it only if it reads as text (no NUL bytes, few replacement chars).
  if (!looksLikeText(file)) {
    const head = text.slice(0, 8000);
    if (head.includes("\u0000") || (head.match(/�/g)?.length ?? 0) > 8)
      throw new Error("isn't a picture or a text file");
  }
  let truncated = false;
  if (text.length > TEXT_MAX_CHARS) {
    text = text.slice(0, TEXT_MAX_CHARS);
    truncated = true;
  }
  return { ...base, kind: "text", mime: file.type || "text/plain", text, ...(truncated && { truncated }) };
}

/** A folder: its path (the desktop app knows it) or name, and its top-level names. */
export function folderAttachment(name: string, entries: string[], path?: string, more = 0): Attachment {
  const shown = entries.slice(0, FOLDER_MAX_ENTRIES);
  const left = more + Math.max(0, entries.length - shown.length);
  return {
    id: id(),
    name,
    kind: "folder",
    mime: "inode/directory",
    size: 0,
    ...(path && { path }),
    text: shown.join("\n") + (left ? `\n… and ${left} more` : ""),
  };
}

/** Reads files, keeping what worked and naming what didn't. */
export async function readFiles(files: File[], room: number) {
  const added: Attachment[] = [];
  const failed: string[] = [];
  for (const f of files) {
    if (added.length >= room) {
      failed.push(`${f.name} is past the limit of ${MAX_ATTACHMENTS} files`);
      continue;
    }
    try {
      added.push(await readFile(f));
    } catch (e) {
      failed.push(`${f.name} ${(e as Error).message}`);
    }
  }
  return { added, failed, error: refusal(failed) };
}

/** What wasn't attached and why, the same way wherever the files came from: each is a file's
 *  name and what is wrong with it ("photo.png is over 20 MB"). Null when there's nothing to say. */
export function refusal(failed: string[]) {
  return failed.length ? `Not attached: ${failed.join("; ")}.` : null;
}

/** A dropped folder's top-level names, from the browser's file system entry. */
export async function listEntry(entry: FileSystemDirectoryEntry): Promise<string[]> {
  const reader = entry.createReader();
  const names: string[] = [];
  // readEntries answers in batches until an empty one.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length || names.length > FOLDER_MAX_ENTRIES * 2) break;
    names.push(...batch.map((e) => (e.isDirectory ? `${e.name}/` : e.name)));
  }
  return names.sort((a, b) => a.localeCompare(b));
}

function fence(text: string) {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  return "`".repeat(longest + 1);
}

/** The words of a message plus its text files and folders as fenced context. */
export function messageText(m: Pick<Message, "content" | "attachments">) {
  const parts = [m.content];
  for (const a of m.attachments ?? []) {
    if (a.kind === "text") {
      const f = fence(a.text ?? "");
      const lang = /\.([a-z0-9]+)$/i.exec(a.name)?.[1] ?? "";
      parts.push(`Attached file \`${a.name}\`${a.truncated ? ` (cut at ${TEXT_MAX_CHARS} characters)` : ""}:\n${f}${lang}\n${a.text}\n${f}`);
    } else if (a.kind === "folder") {
      const f = fence(a.text ?? "");
      parts.push(`Attached folder \`${a.path ?? a.name}\` (top-level names only, not their contents):\n${f}\n${a.text}\n${f}`);
    }
  }
  return parts.filter((p) => p.trim()).join("\n\n");
}

/** What goes to the model for one message: its text, and its pictures as data URLs. */
export type ChatMessage = {
  role: string;
  content: string;
  images?: string[];
  /** Replies that showed widgets, so Tools mode can send them back as tool calls. */
  reply?: Message;
};

export function toChatMessage(m: Message): ChatMessage {
  const images = (m.attachments ?? []).filter((a) => a.kind === "image" && a.dataUrl).map((a) => a.dataUrl!);
  return { role: m.role, content: messageText(m), ...(images.length && { images }) };
}

/** "data:image/png;base64,AAAA" → its type and data. */
export function splitDataUrl(url: string) {
  const m = /^data:([^;,]+);base64,([\s\S]*)$/.exec(url);
  return m ? { mime: m[1], data: m[2] } : null;
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
