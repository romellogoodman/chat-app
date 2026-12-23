"use client";
// Messages waiting for a reply or an agent run to finish, oldest first, per chat. Kept in
// localStorage (one item per chat, written at once, never debounced) so a reload or quit keeps the
// words; incognito chats' queues stay in memory. Whatever is read back comes paused, so nothing
// sends by surprise. ./queue-run.ts decides when a waiting message goes.
import { useSyncExternalStore } from "react";
import type { Attachment } from "./types";

export const QUEUE_PREFIX = "chat-app:queue:";
/** Past this, a chat's waiting attachments aren't written: localStorage is small, and drafts and
 *  settings share it. The words always are. */
const MAX_STORED = 2_000_000;

export type Waiting = {
  id: string;
  text: string;
  attachments?: Attachment[];
  /** Names of attachments that didn't fit in storage, after a reload. */
  lost?: string[];
  createdAt: number;
};

export type Queue = {
  items: readonly Waiting[];
  /** Nothing goes by itself until the person sends or presses Send now. */
  held: boolean;
  /** Storage refused the words: they're only in this window. */
  unsaved?: boolean;
};

const EMPTY: Queue = { items: [], held: false };
const queues = new Map<string, Queue>();
/** Queues of deleted chats, for Undo. Gone with the page. */
const deleted = new Map<string, readonly Waiting[]>();
/** Incognito chats already forgotten: nothing more is ever kept for them. */
const forgotten = new Set<string>();
const listeners = new Set<() => void>();
let isPrivate: (chatId: string) => boolean = () => false;

/** The store's answer to "is this an incognito chat?". */
export function setPrivateQueueCheck(fn: (chatId: string) => boolean) {
  isPrivate = fn;
}

const emit = () => listeners.forEach((l) => l());

/** What storage holds for a chat; null when storage can't be read. */
function stored(chatId: string): Waiting[] | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(QUEUE_PREFIX + chatId);
  } catch {
    return null;
  }
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(list)
      ? list.filter((i): i is Waiting => typeof i?.id === "string" && typeof i.text === "string" && typeof i.createdAt === "number")
      : [];
  } catch {
    return [];
  }
}

/** The copy of an item without its attachments' contents. */
function bare({ attachments, ...item }: Waiting): Waiting {
  const lost = [...(item.lost ?? []), ...(attachments ?? []).map((a) => a.name)];
  return { ...item, ...(lost.length && { lost }) };
}

/** False when not even the words could be written. */
function write(chatId: string, items: readonly Waiting[]) {
  const put = (list: readonly Waiting[]) => localStorage.setItem(QUEUE_PREFIX + chatId, JSON.stringify(list));
  try {
    if (!items.length) localStorage.removeItem(QUEUE_PREFIX + chatId);
    else if (JSON.stringify(items).length > MAX_STORED) put(items.map(bare));
    else put(items);
    return true;
  } catch {
    try {
      put(items.map(bare));
      return true;
    } catch (e) {
      console.warn("Couldn't save waiting messages", e);
      return false;
    }
  }
}

export function getQueue(chatId: string): Queue {
  let queue = queues.get(chatId);
  if (!queue) {
    const items = forgotten.has(chatId) || isPrivate(chatId) ? [] : (stored(chatId) ?? []);
    // Read back from storage (a reload, a quit): paused.
    queue = items.length ? { items, held: true } : EMPTY;
    queues.set(chatId, queue);
  }
  return queue;
}

function put(chatId: string, items: readonly Waiting[], held: boolean) {
  if (forgotten.has(chatId)) return;
  const memory = isPrivate(chatId);
  const unsaved = !memory && !write(chatId, items);
  queues.set(chatId, items.length ? { items, held, ...(unsaved && { unsaved }) } : EMPTY);
  emit();
}

/** Adds a message to the end. Sending is what un-pauses a queue, and this is sending. */
export function enqueue(chatId: string, message: Pick<Waiting, "text" | "attachments">) {
  const item: Waiting = {
    id: crypto.randomUUID(),
    text: message.text,
    ...(message.attachments?.length && { attachments: message.attachments }),
    createdAt: Date.now(),
  };
  put(chatId, [...getQueue(chatId).items, item], false);
  return item;
}

/** Takes a message out to be sent: the one named, else the first. Null if it's gone, including
 *  when another tab got there first. */
export function take(chatId: string, itemId?: string): Waiting | null {
  const { held, unsaved, ...queue } = getQueue(chatId);
  let { items } = queue;
  if (items.length && !unsaved && !isPrivate(chatId)) {
    const there = stored(chatId);
    if (there) items = items.filter((i) => there.some((t) => t.id === i.id));
  }
  const item = (itemId ? items.find((i) => i.id === itemId) : items[0]) ?? null;
  put(chatId, items.filter((i) => i !== item), held);
  return item;
}

export function removeWaiting(chatId: string, itemId: string) {
  const { items, held } = getQueue(chatId);
  put(chatId, items.filter((i) => i.id !== itemId), held);
}

export function toFront(chatId: string, itemId: string) {
  const { items, held } = getQueue(chatId);
  put(chatId, [...items.filter((i) => i.id === itemId), ...items.filter((i) => i.id !== itemId)], held);
}

function setHeld(chatId: string, held: boolean) {
  const queue = getQueue(chatId);
  if (!queue.items.length || queue.held === held) return;
  queues.set(chatId, { ...queue, held });
  emit();
}
export const hold = (chatId: string) => setHeld(chatId, true);
export const release = (chatId: string) => setHeld(chatId, false);

/** The chat (of those `ok` allows) whose unpaused message has waited longest. */
export function nextWaiting(ok: (chatId: string) => boolean): string | null {
  let best: { chatId: string; at: number } | null = null;
  for (const [chatId, { items, held }] of queues) {
    if (held || !items.length || !ok(chatId)) continue;
    if (!best || items[0].createdAt < best.at) best = { chatId, at: items[0].createdAt };
  }
  return best?.chatId ?? null;
}

/** A deleted chat's queue: off the disk now, kept in memory in case of Undo. */
export function deleteQueue(chatId: string) {
  const { items } = getQueue(chatId);
  put(chatId, [], false);
  if (items.length) deleted.set(chatId, items);
}

export function restoreQueue(chatId: string) {
  const items = deleted.get(chatId);
  if (!items) return;
  deleted.delete(chatId);
  put(chatId, items, true);
}

/** An incognito chat is gone: so is its queue. */
export function forgetQueue(chatId: string) {
  put(chatId, [], false);
  forgotten.add(chatId);
}

/** At start: removes saved queues whose chat no longer exists. */
export function pruneQueues(exists: (chatId: string) => boolean) {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) {
      if (key?.startsWith(QUEUE_PREFIX) && !exists(key.slice(QUEUE_PREFIX.length))) localStorage.removeItem(key);
    }
  } catch {}
}

/** Another tab or window changed a chat's queue: follow it, so nothing sends twice. A queue this
 *  one hadn't seen arrives paused. */
export function queueChanged(key: string | null) {
  if (!key?.startsWith(QUEUE_PREFIX)) return;
  const chatId = key.slice(QUEUE_PREFIX.length);
  const here = queues.get(chatId);
  const there = stored(chatId);
  if (!here || !there) return;
  // Ours still hold attachments that may not have fitted on disk.
  const items = there.map((t) => here.items.find((i) => i.id === t.id) ?? t);
  queues.set(chatId, items.length ? { items, held: here.items.length ? here.held : true } : EMPTY);
  emit();
}

let watching = false;
function subscribe(listener: () => void) {
  if (!watching && typeof window !== "undefined" && window.addEventListener) {
    watching = true;
    window.addEventListener("storage", (e) => queueChanged(e.key));
  }
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useQueue(chatId: string) {
  return useSyncExternalStore(subscribe, () => getQueue(chatId), () => EMPTY);
}
