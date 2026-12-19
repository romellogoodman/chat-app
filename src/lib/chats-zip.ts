// A full export as a .zip: chats.json (the chats file, src/lib/portable.ts) and a pictures/ folder
// with each picture once, as a real file named by its SHA-256. An attachment in chats.json points
// at its picture with `picture: "pictures/<hash>.<ext>"` and carries no `dataUrl`; apps from
// before the .zip drop the unknown field, so an unzipped chats.json still imports there, pictures
// shown by name. chats.json is written chat by chat into a Blob, never one big string.
import { FORMAT, VERSION, type PortableProject } from "./portable";
import { pictureToDataUrl, splitPictures } from "./storage/pictures";
import type { Attachment, Chat } from "./types";
import { zipEntries, zipEntryStream, type ZipEntry } from "./importers/zip";
import { zipBlob, type ZipInput } from "./zip-writer";

export const CHATS_ENTRY = "chats.json";
const PICTURES = "pictures/";

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/avif": "avif",
  "image/bmp": "bmp",
};
const MIME = Object.fromEntries(Object.entries(EXT).map(([mime, ext]) => [ext, mime]));

/** An attachment as it sits in chats.json inside the .zip. */
type ZipAttachment = Omit<Attachment, "dataUrl"> & { dataUrl?: string; picture?: string };

/** Every chat (and the projects) as a .zip. Without pictures, attachments keep their name and size
 *  only. */
export async function chatsZip(
  chats: Chat[],
  projects: PortableProject[],
  { pictures = true }: { pictures?: boolean } = {},
  now = new Date(),
): Promise<Blob> {
  const files: ZipInput[] = [];
  const seen = new Set<string>();
  const json: BlobPart[] = [
    `{"format":${JSON.stringify(FORMAT)},"version":${VERSION},"exportedAt":${JSON.stringify(now.toISOString())},"chats":[\n`,
  ];
  for (const [i, chat] of chats.entries()) {
    let out: Chat = chat;
    if (!pictures)
      out = mapAttachments(chat, (a) => {
        const rest = { ...a };
        delete rest.dataUrl;
        return rest;
      });
    else {
      const split = await splitPictures([chat]);
      for (const p of split.pictures) {
        if (seen.has(p.hash)) continue;
        seen.add(p.hash);
        files.push({ name: pictureName(p.hash, p.mime), data: new Blob([p.bytes as Uint8Array<ArrayBuffer>], { type: p.mime }) });
      }
      out = mapAttachments(split.chats[0], (a) => {
        if (!a.dataUrl?.startsWith("picture:")) return a;
        const { dataUrl, ...rest } = a;
        return { ...rest, picture: pictureName(dataUrl.slice("picture:".length), a.mime) };
      });
    }
    json.push(i ? ",\n" : "", JSON.stringify(out));
  }
  json.push("\n]");
  if (projects.length) json.push(`,"projects":${JSON.stringify(projects)}`);
  json.push("}\n");
  // chats.json first, so a reader that stops early still finds it.
  files.unshift({ name: CHATS_ENTRY, data: new Blob(json, { type: "application/json" }), deflate: true });
  return zipBlob(files, now);
}

function pictureName(hash: string, mime: string) {
  return `${PICTURES}${hash}.${EXT[mime] ?? "bin"}`;
}

function mapAttachments(chat: Chat, fn: (a: Attachment) => ZipAttachment): Chat {
  if (!chat.messages.some((m) => m.attachments?.length)) return chat;
  return {
    ...chat,
    messages: chat.messages.map((m) => (m.attachments?.length ? { ...m, attachments: m.attachments.map(fn) as Attachment[] } : m)),
  };
}

/** Whether a .zip is one of this app's exports (chats.json at its top), not a ChatGPT or Claude one. */
export async function isChatsZip(blob: Blob) {
  return (await zipEntries(blob)).some((e) => e.name === CHATS_ENTRY);
}

/** chats.json from one of this app's .zip exports, parsed, each picture put back as a data URL
 *  (what the page keeps in memory). A picture missing from the .zip leaves its attachment by name. */
export async function readChatsZip(blob: Blob): Promise<unknown> {
  const unreadable = "Chat couldn't read chats.json from this .zip file. Unzip it yourself, then import the chats.json inside.";
  const entries = new Map<string, ZipEntry>((await zipEntries(blob)).map((e) => [e.name, e]));
  const main = entries.get(CHATS_ENTRY);
  if (!main) throw new Error("This .zip file has no chats.json in it.");
  let data: unknown;
  try {
    data = JSON.parse(await new Response(await zipEntryStream(blob, main, unreadable)).text());
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error("Chat can't read this file: it isn't a chats export, or it is damaged or cut short.");
    throw e;
  }
  const urls = new Map<string, string | null>();
  const picture = async (path: string, mime: string) => {
    if (!urls.has(path)) {
      const entry = path.startsWith(PICTURES) ? entries.get(path) : undefined;
      let url: string | null = null;
      if (entry) {
        const bytes = new Uint8Array(await new Response(await zipEntryStream(blob, entry, unreadable)).arrayBuffer());
        const type = mime.startsWith("image/") ? mime : (MIME[path.split(".").pop() ?? ""] ?? "application/octet-stream");
        url = pictureToDataUrl({ mime: type, bytes });
      }
      urls.set(path, url);
    }
    return urls.get(path)!;
  };
  const chats = (data as { chats?: unknown } | null)?.chats;
  if (!Array.isArray(chats)) return data;
  for (const chat of chats) {
    const messages = (chat as { messages?: unknown } | null)?.messages;
    if (!Array.isArray(messages)) continue;
    for (const m of messages) {
      const attachments = (m as { attachments?: unknown } | null)?.attachments;
      if (!Array.isArray(attachments)) continue;
      for (const a of attachments as ZipAttachment[]) {
        if (!a || typeof a.picture !== "string") continue;
        const url = await picture(a.picture, typeof a.mime === "string" ? a.mime : "");
        delete a.picture;
        if (url) a.dataUrl = url;
      }
    }
  }
  return data;
}
