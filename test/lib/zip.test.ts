import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { CHATS_ENTRY, chatsZip, isChatsZip, readChatsZip } from "@/lib/chats-zip";
import { isZip, readZipText, zipEntries, zipEntryStream } from "@/lib/importers/zip";
import { parseImportData } from "@/lib/portable";
import { crc32, zipBlob } from "@/lib/zip-writer";
import { chat, msg, picture, pngDataUrl, project } from "../helpers";

const text = (s: string) => new Blob([s]);
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const entryText = async (blob: Blob, name: string) => {
  const entry = (await zipEntries(blob)).find((e) => e.name === name)!;
  return new Response(await zipEntryStream(blob, entry)).text();
};

describe("crc32", () => {
  it("matches the standard check value, and carries on across pieces", () => {
    const all = new TextEncoder().encode("123456789");
    expect(crc32(all)).toBe(0xcbf43926);
    expect(crc32(all.subarray(4), crc32(all.subarray(0, 4)))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe("zipBlob → the repo's own zip reader", () => {
  it("writes stored and deflated entries that read back the same, UTF-8 names included", async () => {
    const long = "chat ".repeat(5000);
    const zip = await zipBlob(
      [
        { name: "notes.txt", data: text("hello") },
        { name: "big.txt", data: text(long), deflate: true },
        { name: "dir/café ☕.txt", data: text("unicode") },
        { name: "tiny.txt", data: text("x"), deflate: true }, // deflate would grow it: kept stored
      ],
      new Date(2026, 0, 2, 3, 4, 6),
    );
    expect(zip.type).toBe("application/zip");
    expect(await isZip(zip)).toBe(true);
    const entries = await zipEntries(zip);
    expect(entries.map((e) => [e.name, e.method])).toEqual([
      ["notes.txt", 0],
      ["big.txt", 8],
      ["dir/café ☕.txt", 0],
      ["tiny.txt", 0],
    ]);
    expect(entries[1].compressed).toBeLessThan(long.length / 10);
    expect(await entryText(zip, "notes.txt")).toBe("hello");
    expect(await entryText(zip, "big.txt")).toBe(long);
    expect(await entryText(zip, "dir/café ☕.txt")).toBe("unicode");
  });

  it("writes headers another reader agrees with: sizes, CRC, raw deflate, DOS time", async () => {
    const body = "abc".repeat(1000);
    const zip = await bytesOf(await zipBlob([{ name: "a.txt", data: text(body), deflate: true }], new Date(2026, 0, 2, 3, 4, 6)));
    const v = new DataView(zip.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    expect(v.getUint16(6, true) & 0x0800).toBe(0x0800); // UTF-8 names
    expect(v.getUint16(8, true)).toBe(8);
    const time = v.getUint16(10, true);
    const date = v.getUint16(12, true);
    expect([time >> 11, (time >> 5) & 63, (time & 31) * 2]).toEqual([3, 4, 6]);
    expect([(date >> 9) + 1980, (date >> 5) & 15, date & 31]).toEqual([2026, 1, 2]);
    const crc = v.getUint32(14, true);
    const compressed = v.getUint32(18, true);
    expect(v.getUint32(22, true)).toBe(body.length);
    const data = zip.subarray(30 + 5, 30 + 5 + compressed);
    const inflated = inflateRawSync(data);
    expect(inflated.toString()).toBe(body);
    expect(crc).toBe(crc32(new Uint8Array(inflated)));
  });

  it.skipIf(!hasUnzip())("passes `unzip -t`", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-app-zip-"));
    try {
      const file = path.join(dir, "t.zip");
      const zip = await zipBlob([
        { name: "a.txt", data: text("a".repeat(10_000)), deflate: true },
        { name: "b/c.json", data: text("{}") },
      ]);
      fs.writeFileSync(file, await bytesOf(zip));
      expect(execFileSync("unzip", ["-t", file]).toString()).toMatch(/No errors detected/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an empty archive is still a zip", async () => {
    const zip = await zipBlob([]);
    expect(zip.size).toBe(22);
    expect(await isZip(zip)).toBe(true);
    expect(await zipEntries(zip)).toEqual([]);
  });
});

function hasUnzip() {
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("reading other zips", () => {
  it("finds the shallowest conversations.json, skipping __MACOSX", async () => {
    const zip = await zipBlob([
      { name: "__MACOSX/conversations.json", data: text("junk") },
      { name: "export/deep/conversations.json", data: text("deep") },
      { name: "export/conversations.json", data: text("[1]"), deflate: true },
    ]);
    expect(await readZipText(zip, "conversations.json")).toEqual({ path: "export/conversations.json", text: "[1]" });
    expect(await readZipText(zip, "missing.json")).toBeNull();
  });

  it("refuses what isn't a zip", async () => {
    expect(await isZip(text("hello"))).toBe(false);
    expect(await isZip(text("PK"))).toBe(false);
    await expect(zipEntries(text("not a zip at all, just some words"))).rejects.toThrow("This .zip file is damaged or isn't a zip file.");
  });

  it("says a password-locked entry can't be read", async () => {
    const zip = await bytesOf(await zipBlob([{ name: "conversations.json", data: text("[]") }]));
    // Set the encrypted flag (bit 0) in the central directory entry.
    const v = new DataView(zip.buffer);
    const central = zip.length - 22 - (46 + "conversations.json".length);
    expect(v.getUint32(central, true)).toBe(0x02014b50);
    v.setUint16(central + 8, v.getUint16(central + 8, true) | 1, true);
    await expect(readZipText(new Blob([zip]), "conversations.json")).rejects.toThrow(/locked with a password/);
  });
});

describe("chatsZip ↔ readChatsZip", () => {
  const a = pngDataUrl(1);
  const b = pngDataUrl(2);
  const chats = [
    chat({
      title: "Photos",
      messages: [
        msg({ role: "user", content: "Two pictures", attachments: [picture(a, "a.png"), picture(b, "b.png")] }),
        msg({ role: "assistant", content: "Nice." }),
      ],
    }),
    chat({ title: "Same picture again", messages: [msg({ role: "user", content: "Again", attachments: [picture(a, "again.png")] })] }),
    chat({ title: "Words only", messages: [msg({ role: "user", content: "Hi" })] }),
  ];
  const projects = [{ ...project({ name: "Album" }), files: [] }];

  it("stores each picture once, by hash, and puts them back on import", async () => {
    const zip = await chatsZip(chats, projects, {}, new Date("2026-05-06T07:08:09Z"));
    expect(await isChatsZip(zip)).toBe(true);
    const names = (await zipEntries(zip)).map((e) => e.name);
    expect(names[0]).toBe(CHATS_ENTRY);
    const pictures = names.filter((n) => n.startsWith("pictures/"));
    expect(pictures).toHaveLength(2);
    for (const n of pictures) expect(n).toMatch(/^pictures\/[0-9a-f]{64}\.png$/);

    const json = JSON.parse(await entryText(zip, CHATS_ENTRY));
    expect(json.exportedAt).toBe("2026-05-06T07:08:09.000Z");
    const first = json.chats[0].messages[0].attachments[0];
    expect(first.dataUrl).toBeUndefined();
    expect(pictures).toContain(first.picture);

    const parsed = parseImportData(await readChatsZip(zip));
    expect(parsed.damaged).toEqual([]);
    expect(parsed.chats).toEqual(chats);
    expect(parsed.projects).toEqual(projects);
  });

  it("without pictures, keeps attachments by name only", async () => {
    const zip = await chatsZip(chats, [], { pictures: false });
    expect((await zipEntries(zip)).map((e) => e.name)).toEqual([CHATS_ENTRY]);
    const parsed = parseImportData(await readChatsZip(zip));
    const att = parsed.chats[0].messages[0].attachments!;
    expect(att.map((x) => x.name)).toEqual(["a.png", "b.png"]);
    expect(att.every((x) => x.dataUrl === undefined)).toBe(true);
    expect(parsed.projects).toEqual([]);
  });

  it("a picture missing from the zip leaves its attachment by name", async () => {
    const full = await chatsZip(chats.slice(2, 3).concat(chats[1]), []);
    const json = await entryText(full, CHATS_ENTRY);
    const onlyJson = await zipBlob([{ name: CHATS_ENTRY, data: text(json) }]);
    const parsed = parseImportData(await readChatsZip(onlyJson));
    const att = parsed.chats[1].messages[0].attachments![0];
    expect(att.name).toBe("again.png");
    expect(att.dataUrl).toBeUndefined();
    expect(att).not.toHaveProperty("picture");
  });

  it("refuses a zip with no chats.json, or a broken one", async () => {
    const other = await zipBlob([{ name: "conversations.json", data: text("[]") }]);
    expect(await isChatsZip(other)).toBe(false);
    await expect(readChatsZip(other)).rejects.toThrow("This .zip file has no chats.json in it.");
    const broken = await zipBlob([{ name: CHATS_ENTRY, data: text('{"format": "chat-app.ch') }]);
    await expect(readChatsZip(broken)).rejects.toThrow(/damaged or cut short/);
  });
});
