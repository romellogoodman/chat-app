import { describe, expect, it } from "vitest";
import {
  MAX_HEIGHT,
  MIN_HEIGHT,
  pageDocument,
  previewDocument,
  previewScheme,
  readFrameMessage,
  setsOwnColors,
} from "@/lib/html-frame";

const POLICY = '<meta http-equiv="Content-Security-Policy"';

describe("the preview document", () => {
  it("puts the policy ahead of anything the page starts with", () => {
    for (const code of [
      "<p>hi</p>",
      '<!-- <head> --><img src="http://x">',
      '<script>"<head>"</script><!doctype html><html><head></head></html>',
      "</style></script>-->",
    ]) {
      const doc = pageDocument(code, "html", "light");
      expect(doc.startsWith("<!doctype html>")).toBe(true);
      expect(doc.indexOf(POLICY)).toBeLessThan(doc.indexOf("<script>"));
      expect(doc.endsWith(code)).toBe(true);
    }
  });

  it("allows no network, and no frame to be sent anywhere", () => {
    const doc = previewDocument("x", "html", "light");
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("frame-src 'none'");
    expect(doc).not.toContain("http:");
  });

  it("sandboxes the inner frame with scripts only", () => {
    const doc = previewDocument("x", "html", "light");
    expect([...doc.matchAll(/sandbox="([^"]*)"/g)].map((m) => m[1])).toEqual(["allow-scripts"]);
  });

  it("keeps the page inside its attribute", () => {
    const code = '"></iframe><img src=x onerror="top.x=1">&quot;';
    const doc = previewDocument(code, "html", "light");
    const srcdoc = /srcdoc="([^"]*)"><\/iframe>$/.exec(doc)?.[1] ?? "";
    const read = srcdoc.replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    expect(read).toBe(pageDocument(code, "html", "light"));
  });
});

describe("light and dark", () => {
  it("follows dark mode only for a page with no colours of its own", () => {
    expect(previewScheme("<h1>Hi</h1>", "html", true)).toBe("dark");
    expect(previewScheme("<h1>Hi</h1>", "html", false)).toBe("light");
    expect(previewScheme("<style>h1{color:#333}</style>", "html", true)).toBe("light");
    expect(previewScheme("<svg></svg>", "svg", true)).toBe("light");
  });

  it("knows what counts as a colour", () => {
    expect(setsOwnColors('<body bgcolor="white">')).toBe(true);
    expect(setsOwnColors("<canvas></canvas>")).toBe(true);
    expect(setsOwnColors("p{background: red}")).toBe(true);
    expect(setsOwnColors("p{margin:0;border-radius:4px}")).toBe(false);
  });
});

describe("messages from the frame", () => {
  it("takes a height within bounds, or that something was blocked", () => {
    expect(readFrameMessage({ preview: "height", height: 300.2 })).toEqual({ height: 301 });
    expect(readFrameMessage({ preview: "height", height: 1 })).toEqual({ height: MIN_HEIGHT });
    expect(readFrameMessage({ preview: "height", height: 1e9 })).toEqual({ height: MAX_HEIGHT });
    expect(readFrameMessage({ preview: "blocked", url: "x" })).toEqual({ blocked: true });
  });

  it("ignores everything else", () => {
    for (const data of [null, "blocked", 5, {}, { preview: "open", url: "x" }, { height: 300 }])
      expect(readFrameMessage(data)).toBeNull();
    for (const height of ["300", NaN, Infinity, -1, 0])
      expect(readFrameMessage({ preview: "height", height })).toBeNull();
  });
});
