"use client";
// What's typed but not sent, one draft per chat (and one for a new chat, in a project or not).
// Text is kept in localStorage, one item per draft so two tabs don't wipe each other's; attached
// files stay in memory. Incognito drafts never reach localStorage. The store (./store.ts) says
// when a chat or project is gone, so this module knows nothing about chats itself.
import { useSyncExternalStore } from "react";
import type { Attachment } from "./types";

export const DRAFT_PREFIX = "chat-app:draft:";
/** The new chat's draft, and the new incognito chat's (memory only). */
export const NEW_DRAFT = "new";
export const INCOGNITO_DRAFT = "incognito";
export const projectDraft = (projectId: string) => `project:${projectId}`;

/** Which draft the composer holds: the chat's, else the new chat's where it would be made. */
export function draftKey({ chatId, projectId, incognito }: { chatId?: string; projectId?: string; incognito?: boolean }) {
  return chatId ?? (projectId ? projectDraft(projectId) : incognito ? INCOGNITO_DRAFT : NEW_DRAFT);
}

const PAUSE = 400;
const NO_FILES: Attachment[] = [];

/** Read from localStorage on first use; after that this is the truth for this tab. */
const texts = new Map<string, string>();
const files = new Map<string, Attachment[]>();
/** Typed here and not written yet. */
const dirty = new Set<string>();
/** Drafts of deleted chats, for Undo. Gone with the page. */
const deleted = new Map<string, { text: string; files: Attachment[] }>();
/** Incognito chats already forgotten: words that turn up late (dictation still being transcribed)
 *  must not be saved for them, and nothing would show them. */
const forgotten = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let shown: string | null = null;
let isPrivate: (key: string) => boolean = () => false;

/** The store's answer to "is this an incognito chat?". */
export function setPrivateDraftCheck(fn: (key: string) => boolean) {
  isPrivate = fn;
}

const memoryOnly = (key: string) => key === INCOGNITO_DRAFT || isPrivate(key);
const emit = () => listeners.forEach((l) => l());

function stored(key: string) {
  try {
    return localStorage.getItem(DRAFT_PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

function write(key: string, text: string) {
  try {
    if (text) localStorage.setItem(DRAFT_PREFIX + key, text);
    else localStorage.removeItem(DRAFT_PREFIX + key);
  } catch (e) {
    console.warn("Couldn't save a draft", e);
  }
}

export function getDraft(key: string): string {
  let text = texts.get(key);
  if (text === undefined) {
    text = memoryOnly(key) ? "" : stored(key);
    texts.set(key, text);
  }
  return text;
}

export function setDraft(key: string, text: string) {
  if (forgotten.has(key) || getDraft(key) === text) return;
  texts.set(key, text);
  if (!memoryOnly(key)) {
    dirty.add(key);
    clearTimeout(timer);
    timer = setTimeout(flushDrafts, PAUSE);
  }
  emit();
}

/** Adds text from outside the composer (a quote, a note, a stopped message put back) below
 *  whatever is already typed. */
export function insertIntoDraft(key: string, text: string) {
  const draft = getDraft(key).replace(/\s+$/, "");
  setDraft(key, draft ? `${draft}\n\n${text}` : text);
}

/** Writes what was typed since the last pause: also when the page hides or closes. */
export function flushDrafts() {
  clearTimeout(timer);
  for (const key of dirty) if (!memoryOnly(key)) write(key, texts.get(key) ?? "");
  dirty.clear();
}

export function getDraftFiles(key: string) {
  return files.get(key) ?? NO_FILES;
}

export function setDraftFiles(key: string, items: Attachment[]) {
  // Leaving a chat that was just deleted: its files wait with its text, for Undo.
  const gone = deleted.get(key);
  if (gone) gone.files = items;
  else if (items.length) files.set(key, items);
  else files.delete(key);
  emit();
}

/** Forgets a draft: it was sent, or what it belonged to is gone for good. */
export function clearDraft(key: string) {
  texts.set(key, "");
  files.delete(key);
  dirty.delete(key);
  deleted.delete(key);
  write(key, "");
  emit();
}

/** An incognito chat is gone: so is its draft, along with anything still on its way to it. */
export function forgetDraft(key: string) {
  clearDraft(key);
  forgotten.add(key);
}

/** A deleted chat's draft: off the disk now, kept in memory in case of Undo. */
export function deleteDraft(key: string) {
  const text = getDraft(key);
  const attached = getDraftFiles(key);
  clearDraft(key);
  deleted.set(key, { text, files: attached });
}

export function restoreDraft(key: string) {
  const was = deleted.get(key);
  if (!was) return;
  deleted.delete(key);
  if (was.files.length) files.set(key, was.files);
  texts.set(key, "");
  setDraft(key, was.text);
  emit();
}

/** The new chat turned incognito, or back: what's typed goes along. */
export function moveDraft(from: string, to: string) {
  const text = getDraft(from);
  const attached = getDraftFiles(from);
  clearDraft(from);
  if (text) insertIntoDraft(to, text);
  if (attached.length) setDraftFiles(to, [...getDraftFiles(to), ...attached]);
}

/** At start: removes saved drafts whose chat or project no longer exists. */
export function pruneDrafts(exists: (key: string) => boolean) {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const item of keys) {
      if (!item?.startsWith(DRAFT_PREFIX)) continue;
      const key = item.slice(DRAFT_PREFIX.length);
      if (key !== NEW_DRAFT && !exists(key)) localStorage.removeItem(item);
    }
  } catch {}
}

/** The draft the composer on screen holds; null when no composer is (the Projects pages). */
export function setShownDraftKey(key: string | null) {
  shown = key;
}
export function shownDraftKey() {
  return shown;
}

let watching = false;
function watch() {
  if (watching || typeof window === "undefined" || !window.addEventListener) return;
  watching = true;
  window.addEventListener("pagehide", flushDrafts);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushDrafts();
  });
  // Another tab wrote a draft: read it again when it's next wanted, but never change the box
  // the person is in front of, or words not yet written.
  window.addEventListener("storage", (e) => {
    if (!e.key?.startsWith(DRAFT_PREFIX)) return;
    const key = e.key.slice(DRAFT_PREFIX.length);
    if (key !== shown && !dirty.has(key)) texts.delete(key);
  });
}

function subscribe(listener: () => void) {
  watch();
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useDraft(key: string) {
  return useSyncExternalStore(subscribe, () => getDraft(key), () => "");
}

export function useDraftFiles(key: string) {
  return useSyncExternalStore(subscribe, () => getDraftFiles(key), () => NO_FILES);
}
