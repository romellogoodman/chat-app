// Pictures are kept apart from the chats that hold them: once each, by the SHA-256 of the picture,
// as bytes rather than base64 text. In memory a chat still carries each picture as a data URL; a
// database copy of the chat carries `picture:<hash>` in its place.
import type { Chat } from "../types";

const PREFIX = "picture:";

export type Picture = { hash: string; mime: string; bytes: Uint8Array };

/** data URL → its hash, so a picture already split isn't hashed again on every save. */
const hashes = new Map<string, string>();

export const isPictureRef = (value: string | undefined): value is string => Boolean(value?.startsWith(PREFIX));

export function dataUrlToPicture(dataUrl: string): { mime: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]+)?(;base64)?,([^]*)$/.exec(dataUrl);
  if (!m) return null;
  const mime = m[1] || "application/octet-stream";
  if (!m[2]) return { mime, bytes: new TextEncoder().encode(decodeURIComponent(m[3])) };
  const text = atob(m[3]);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return { mime, bytes };
}

export function pictureToDataUrl(p: { mime: string; bytes: Uint8Array }) {
  let text = "";
  const step = 0x8000;
  for (let i = 0; i < p.bytes.length; i += step) text += String.fromCharCode(...p.bytes.subarray(i, i + step));
  return `data:${p.mime};base64,${btoa(text)}`;
}

async function sha256(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The chats as a database keeps them (pictures as `picture:<hash>`), and the pictures in them.
 *  A chat with no pictures comes back as the same object. */
export async function splitPictures(chats: Chat[]): Promise<{ chats: Chat[]; pictures: Picture[] }> {
  const pictures = new Map<string, Picture>();
  const out: Chat[] = [];
  for (const chat of chats) {
    if (!chat.messages.some((m) => m.attachments?.some((a) => a.dataUrl && !isPictureRef(a.dataUrl)))) {
      out.push(chat);
      continue;
    }
    const messages = await Promise.all(
      chat.messages.map(async (m) => {
        if (!m.attachments?.some((a) => a.dataUrl && !isPictureRef(a.dataUrl))) return m;
        const attachments = await Promise.all(
          m.attachments.map(async (a) => {
            if (!a.dataUrl || isPictureRef(a.dataUrl)) return a;
            const picture = dataUrlToPicture(a.dataUrl);
            if (!picture) return a;
            let hash = hashes.get(a.dataUrl);
            if (!hash) {
              hash = await sha256(picture.bytes);
              hashes.set(a.dataUrl, hash);
            }
            pictures.set(hash, { hash, ...picture });
            return { ...a, dataUrl: PREFIX + hash };
          }),
        );
        return { ...m, attachments };
      }),
    );
    out.push({ ...chat, messages });
  }
  return { chats: out, pictures: [...pictures.values()] };
}

/** Every picture hash the chats refer to. */
export function pictureHashes(chats: Chat[]): string[] {
  const found = new Set<string>();
  for (const c of chats) for (const m of c.messages) for (const a of m.attachments ?? []) {
    if (isPictureRef(a.dataUrl)) found.add(a.dataUrl.slice(PREFIX.length));
  }
  return [...found];
}

/** The chats as the page holds them: each `picture:<hash>` put back as a data URL. A picture the
 *  database no longer has leaves the attachment without one (shown by name only). */
export function joinPictures(chats: Chat[], get: (hash: string) => Picture | undefined): Chat[] {
  return chats.map((chat) => {
    if (!chat.messages.some((m) => m.attachments?.some((a) => isPictureRef(a.dataUrl)))) return chat;
    return {
      ...chat,
      messages: chat.messages.map((m) => {
        if (!m.attachments?.some((a) => isPictureRef(a.dataUrl))) return m;
        return {
          ...m,
          attachments: m.attachments.map((a) => {
            if (!isPictureRef(a.dataUrl)) return a;
            const picture = get(a.dataUrl.slice(PREFIX.length));
            if (!picture) {
              const rest = { ...a };
              delete rest.dataUrl;
              return rest;
            }
            const dataUrl = pictureToDataUrl(picture);
            hashes.set(dataUrl, picture.hash);
            return { ...a, dataUrl };
          }),
        };
      }),
    };
  });
}
