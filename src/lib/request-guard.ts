// Which requests the /api routes answer (src/proxy.ts). On your own machine they forward to model
// servers and may use the machine's own Anthropic credentials, and any page open in a browser can
// send a request to 127.0.0.1. So a browser's request must come from this app's own pages, under a
// name only this machine has. The desktop app's own checks and scripts send no browser headers and pass.

/** "host:port" or "[::1]:port" as the bare lower-case name ("" when unreadable). */
function hostname(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(1, Math.max(1, h.indexOf("]")));
  return h.replace(/:\d*$/, "");
}

/** Whether `host` names this machine: localhost, an IP address, or its Tailscale name. Another
 *  site can only reach us under a name of its own that it points here (DNS rebinding). */
export function ownHost(host: string): boolean {
  const name = hostname(host);
  if (!name) return false;
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".ts.net")) return true;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.includes(":");
}

/** Whether another site's page sent this. Older browsers send only Origin. */
export function crossSite(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== headers.get("host");
  } catch {
    return true; // "null": a sandboxed frame
  }
}

/** Whether to refuse the request. A hosted copy has a name of its own, so only the site is checked. */
export function refused(headers: Headers, hosted: boolean): boolean {
  if (crossSite(headers)) return true;
  const host = headers.get("host");
  return !hosted && host !== null && !ownHost(host);
}
