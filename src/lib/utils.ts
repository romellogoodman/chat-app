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
