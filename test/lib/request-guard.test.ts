import { describe, expect, it } from "vitest";
import { ownHost, refused } from "@/lib/request-guard";

const ask = (headers: Record<string, string>, hosted = false) => refused(new Headers(headers), hosted);
const host = "127.0.0.1:4848";

describe("request guard", () => {
  it("answers this app's own pages and programs that aren't browsers", () => {
    expect(ask({ host, "sec-fetch-site": "same-origin", origin: `http://${host}` })).toBe(false);
    expect(ask({ host, "sec-fetch-site": "none" })).toBe(false);
    expect(ask({ host, origin: `http://${host}` })).toBe(false);
    expect(ask({ host })).toBe(false);
  });

  it("refuses other sites, other ports and sandboxed frames", () => {
    expect(ask({ host, "sec-fetch-site": "cross-site" })).toBe(true);
    expect(ask({ host, "sec-fetch-site": "same-site", origin: "http://127.0.0.1:3000" })).toBe(true);
    expect(ask({ host, origin: "https://evil.example" })).toBe(true);
    expect(ask({ host, origin: "http://127.0.0.1:3000" })).toBe(true);
    expect(ask({ host, origin: "null" })).toBe(true);
  });

  it("refuses a name another site points at this machine, even same-origin", () => {
    const evil = "evil.example:4848";
    expect(ask({ host: evil, "sec-fetch-site": "same-origin", origin: `http://${evil}` })).toBe(true);
    for (const h of ["localhost.evil.example", "127.0.0.1.evil.example", "evil-ts.net", ""]) expect(ownHost(h), h).toBe(false);
    for (const h of ["localhost:3000", "[::1]:4848", "192.168.1.5:3000", "mac.tail1.ts.net"]) expect(ownHost(h), h).toBe(true);
  });

  it("lets the hosted site use its own name, but not other sites", () => {
    expect(ask({ host: "chat.example.com", "sec-fetch-site": "same-origin" }, true)).toBe(false);
    expect(ask({ host: "chat.example.com", "sec-fetch-site": "cross-site" }, true)).toBe(true);
  });
});
