// The /api routes forward requests to the model server the user configured. That is the right
// thing on your own machine (desktop app, `npm run dev`), but on a public deployment it would be an
// open proxy, so it's off there unless CHAT_APP_PROXY=1.
export function proxyEnabled() {
  if (process.env.CHAT_APP_PROXY === "1") return true;
  if (process.env.CHAT_APP_PROXY === "0") return false;
  return !process.env.VERCEL;
}

export function badBaseUrl(baseUrl: unknown): string | null {
  if (typeof baseUrl !== "string" || !baseUrl) return "Missing baseUrl";
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "baseUrl must be http(s)";
  } catch {
    return "baseUrl is not a URL";
  }
  return null;
}

/** With no key from the page, the Anthropic routes may use this machine's own credentials
 *  (ANTHROPIC_API_KEY or `ant auth login`), but never on a hosted deployment. */
export function serverCredentialsAllowed() {
  return !process.env.VERCEL;
}
