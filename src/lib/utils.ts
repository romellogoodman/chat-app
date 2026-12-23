export { cn } from "cn"

/** Puts text on the clipboard; false when the browser refused it (no permission, page not in front). */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Removes what localStorage keeps under `prefix` for things that no longer exist. */
export function pruneStored(prefix: string, exists: (key: string) => boolean) {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) if (key?.startsWith(prefix) && !exists(key.slice(prefix.length))) localStorage.removeItem(key);
  } catch {}
}
