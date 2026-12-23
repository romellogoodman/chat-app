// Asking the thread to land on one message: from Search, which closes and may switch chats before
// the thread that holds the message is drawn. A small store of its own, read by thread.tsx.
import { useSyncExternalStore } from "react";

export type Jump = {
  chatId: string;
  messageId: string;
  /** Words to mark in the message (queryTerms). */
  terms: string[];
};

let pending: Jump | null = null;
const listeners = new Set<() => void>();
function set(next: Jump | null) {
  pending = next;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const requestJump = (jump: Jump) => set(jump);
/** The thread took it (or it was for a chat that isn't the one on screen any more). */
export function clearJump() {
  if (pending) set(null);
}
export function useJump() {
  return useSyncExternalStore(subscribe, () => pending, () => null);
}
