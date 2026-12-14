import type { Chat } from "../types";

/** What an importer made of another app's export. */
export type Imported = {
  source: "ChatGPT" | "Claude";
  chats: Chat[];
  /** Conversations that couldn't be read at all, with why. */
  damaged: { title: string; reason: string }[];
  /** Messages kept, across all chats. */
  messages: number;
  /** Conversations with no text from either side (left out). */
  empty: number;
  /** Pieces left out of kept messages: pictures, files, tool output. */
  skippedParts: number;
};

export function emptyImport(source: Imported["source"]): Imported {
  return { source, chats: [], damaged: [], messages: 0, empty: 0, skippedParts: 0 };
}

/** Seconds since 1970 (ChatGPT), milliseconds, or an ISO string (Claude) → milliseconds. */
export function toMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.round(value < 1e12 ? value * 1000 : value);
  }
  if (typeof value === "string" && value) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? undefined : ms;
  }
  return undefined;
}

export function chatTitle(title: unknown, index: number) {
  return typeof title === "string" && title.trim() ? title.trim() : `Untitled ${index + 1}`;
}
