// The /api routes forward requests to the model server the user configured. That is the right
// thing on your own machine (desktop app, `npm run dev`), but on a public deployment it would be an
// open proxy, so it's off there unless CHAT_APP_PROXY=1.
import { BAD_ADDRESS, NO_ADDRESS } from "./messages";

export function proxyEnabled() {
  if (process.env.CHAT_APP_PROXY === "1") return true;
  if (process.env.CHAT_APP_PROXY === "0") return false;
  return !process.env.VERCEL;
}

/** What is wrong with a server address, in words for the person, or null when it will do. */
export function badBaseUrl(baseUrl: unknown): string | null {
  if (typeof baseUrl !== "string" || !baseUrl.trim()) return NO_ADDRESS;
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return BAD_ADDRESS;
  } catch {
    return BAD_ADDRESS;
  }
  return null;
}

/** With no key from the page, the Anthropic routes may use this machine's own credentials
 *  (ANTHROPIC_API_KEY or `ant auth login`), but never on a hosted deployment. */
export function serverCredentialsAllowed() {
  return !process.env.VERCEL;
}
