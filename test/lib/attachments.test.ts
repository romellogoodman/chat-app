import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  folderAttachment,
  formatSize,
  FOLDER_MAX_ENTRIES,
  IMAGE_MAX_BYTES,
  MAX_ATTACHMENTS,
  messageText,
  readFile,
  readFiles,
  refusal,
  splitDataUrl,
  TEXT_MAX_CHARS,
  toChatMessage,
} from "@/lib/attachments";
import type { Attachment } from "@/lib/types";
import { msg, picture, pngDataUrl } from "../helpers";

// Node has File and Blob but no FileReader; this one reads text the way the browser's does.
class TextReader {
  result: string | null = null;
  error: Error | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsText(blob: Blob) {
    blob.text().then((t) => {
      this.result = t;
      this.onload?.();
    });
  }
  readAsDataURL() {
    throw new Error("not used by these tests");
  }
}
beforeEach(() => {
  vi.stubGlobal("FileReader", TextReader);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const text = (name: string, a: Partial<Attachment> = {}): Attachment => ({ id: "t", name, kind: "text", mime: "text/plain", size: 1, text: "", ...a });

describe("reading files", () => {
  it("reads a text file whole when it's under the cap", async () => {
    const a = await readFile(new File(["hello"], "notes.md", { type: "" }));
    expect(a).toMatchObject({ name: "notes.md", kind: "text", mime: "text/plain", text: "hello", size: 5 });
    expect(a.truncated).toBeUndefined();
  });

  it("cuts text past 100,000 characters and marks it", async () => {
    const a = await readFile(new File(["x".repeat(TEXT_MAX_CHARS + 5)], "big.log", { type: "text/plain" }));
    expect(a.text).toHaveLength(TEXT_MAX_CHARS);
    expect(a.truncated).toBe(true);
  });

  it("refuses text files over 2 MB, and pictures over 20 MB, before reading them", async () => {
    await expect(readFile(new File([new Uint8Array(2 * 1024 * 1024 + 1)], "huge.txt", { type: "text/plain" }))).rejects.toThrow(
      "is over 2 MB",
    );
    const big = new File([new Uint8Array(IMAGE_MAX_BYTES + 1)], "huge.png", { type: "image/png" });
    await expect(readFile(big)).rejects.toThrow("is over 20 MB");
  });

  it("takes an unknown kind of file only if it reads as text", async () => {
    await expect(readFile(new File(["plain words"], "README", { type: "" }))).resolves.toMatchObject({ kind: "text" });
    await expect(readFile(new File(["a\u0000b"], "blob.bin", { type: "application/octet-stream" }))).rejects.toThrow(
      "isn't a picture or a text file",
    );
  });

  it("stops at the room left and says what wasn't attached", async () => {
    const files = ["a.txt", "b.txt", "c.txt"].map((n) => new File(["x"], n, { type: "text/plain" }));
    const r = await readFiles(files, 2);
    expect(r.added.map((a) => a.name)).toEqual(["a.txt", "b.txt"]);
    expect(r.failed).toEqual([`c.txt is past the limit of ${MAX_ATTACHMENTS} files`]);
    expect(r.error).toBe("Not attached: c.txt is past the limit of 10 files.");
  });

  it("says nothing when everything was attached", () => {
    expect(refusal([])).toBeNull();
    expect(refusal(["a is bad", "b is worse"])).toBe("Not attached: a is bad; b is worse.");
  });
});

describe("folders", () => {
  it("lists at most 200 names and says how many more", () => {
    const names = Array.from({ length: FOLDER_MAX_ENTRIES + 5 }, (_, i) => `f${i}`);
    const a = folderAttachment("src", names, "/Users/x/src", 10);
    expect(a).toMatchObject({ kind: "folder", mime: "inode/directory", size: 0, path: "/Users/x/src" });
    const lines = a.text!.split("\n");
    expect(lines).toHaveLength(FOLDER_MAX_ENTRIES + 1);
    expect(lines.at(-1)).toBe("… and 15 more");
  });

  it("has no path on the web", () => {
    expect(folderAttachment("src", ["a"])).not.toHaveProperty("path");
    expect(folderAttachment("src", ["a"]).text).toBe("a");
  });
});

describe("what goes to the model", () => {
  it("puts text files and folders after the words, fenced, with the file's language", () => {
    const out = messageText({
      content: "Look at these",
      attachments: [
        text("app.ts", { text: "const a = 1;" }),
        text("log.txt", { text: "cut", truncated: true }),
        { id: "f", name: "src", kind: "folder", mime: "inode/directory", size: 0, text: "a.ts\nb/", path: "/p/src" },
        picture(pngDataUrl()),
      ],
    });
    expect(out).toBe(
      [
        "Look at these",
        "Attached file `app.ts`:\n```ts\nconst a = 1;\n```",
        "Attached file `log.txt` (cut at 100000 characters):\n```txt\ncut\n```",
        "Attached folder `/p/src` (top-level names only, not their contents):\n```\na.ts\nb/\n```",
      ].join("\n\n"),
    );
  });

  it("uses a longer fence than any run of backticks in the file", () => {
    const out = messageText({ content: "", attachments: [text("README.md", { text: "```js\nx\n```\n````" })] });
    expect(out).toBe("Attached file `README.md`:\n`````md\n```js\nx\n```\n````\n`````");
  });

  it("sends pictures as images beside the text", () => {
    const url = pngDataUrl();
    const m = msg({ role: "user", content: "What's this?", attachments: [picture(url), { ...picture(""), dataUrl: undefined }] });
    expect(toChatMessage(m)).toEqual({ role: "user", content: "What's this?", images: [url] });
    expect(toChatMessage(msg({ role: "assistant", content: "Hi" }))).toEqual({ role: "assistant", content: "Hi" });
  });

  it("splits a base64 data URL into type and data", () => {
    expect(splitDataUrl("data:image/png;base64,AAAA")).toEqual({ mime: "image/png", data: "AAAA" });
    expect(splitDataUrl("data:text/plain,hello")).toBeNull();
    expect(splitDataUrl("https://example.com/a.png")).toBeNull();
  });

  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1 KB"],
    [1536, "2 KB"],
    [5 * 1024 * 1024, "5.0 MB"],
  ])("formatSize(%i) is %s", (n, s) => expect(formatSize(n)).toBe(s));
});
