/**
 * Problems that aren't tied to one reply. Two kinds: a standing problem that puts the person's
 * work at risk (a bar across the top of the chat, there until it's fixed) and a note about
 * something that just happened (a small card in the corner that leaves by itself).
 */
import { useSyncExternalStore } from "react";

/** storage: the chats couldn't be saved (this browser's storage, or the desktop's database). */
export type Standing = "storage";

export type Note = {
  id: number;
  text: string;
  /** One thing to do about it, such as Undo. Running it closes the note. */
  action?: { label: string; run: () => void };
};

type State = { standing: readonly Standing[]; notes: readonly Note[] };

const NOTE_MS = 8000;
let state: State = { standing: [], notes: [] };
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function set(next: State) {
  state = next;
  listeners.forEach((l) => l());
}

export function setStanding(what: Standing, on: boolean) {
  if (state.standing.includes(what) === on) return;
  set({ ...state, standing: on ? [...state.standing, what] : state.standing.filter((s) => s !== what) });
}

/** Shows a note for a few seconds. Returns its id, for closing it early. */
export function note(text: string, action?: Note["action"]) {
  const id = nextId++;
  // One note at a time is enough to read; a second pushes the first out.
  for (const old of state.notes) clearTimeout(timers.get(old.id));
  timers.clear();
  set({ ...state, notes: [{ id, text, action }] });
  holdNote(id, false);
  return id;
}

export function closeNote(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (state.notes.some((n) => n.id === id)) set({ ...state, notes: state.notes.filter((n) => n.id !== id) });
}

/** A note waits while the pointer or the keyboard is on it, then gets its full time again. */
export function holdNote(id: number, held: boolean) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (!held) timers.set(id, setTimeout(() => closeNote(id), NOTE_MS));
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const empty: State = { standing: [], notes: [] };

export function useNotices() {
  return useSyncExternalStore(subscribe, () => state, () => empty);
}

const watchOnline = (l: () => void) => {
  window.addEventListener("online", l);
  window.addEventListener("offline", l);
  return () => {
    window.removeEventListener("online", l);
    window.removeEventListener("offline", l);
  };
};

/** Whether the computer says it has a network. True while the page is prerendered. */
export function useOnline() {
  return useSyncExternalStore(watchOnline, () => navigator.onLine, () => true);
}

/** Whether a server address is on this computer or its own network, so it works offline. */
export function isLocalAddress(baseUrl: string) {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return true; // No address yet: nothing to be offline from.
  }
  return (
    host === "localhost" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost") ||
    !host.includes(".") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  );
}
