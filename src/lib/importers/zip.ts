// Just enough of the zip format to pull one file out of a data export in the page: read the
// central directory from the end of the file, find the entry, inflate it with the browser's own
// DecompressionStream. Only the bytes of that one entry are read, so a multi-gigabyte ChatGPT
// export with pictures costs no more than its conversations.json. Zip64 is handled (big exports
// use it); encrypted and split archives are not.

// The same sentences the desktop app gives for the same files (desktop/main.mjs).
const DAMAGED = "This .zip file is damaged or isn't a zip file.";

const UNREADABLE = "Chat couldn't read conversations.json from this .zip file. Unzip it yourself, then import the conversations.json inside.";

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function bytes(blob: Blob, start: number, end: number) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, true));

export type ZipEntry = { name: string; method: number; flags: number; compressed: number; offset: number };

/** Every entry in the archive's central directory. */
export async function zipEntries(blob: Blob): Promise<ZipEntry[]> {
  // The end record is the last 22 bytes plus a comment of up to 64 KB.
  const tailStart = Math.max(0, blob.size - 22 - 0xffff - 20);
  const tail = await bytes(blob, tailStart, blob.size);
  let at = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new Error(DAMAGED);
  let count = tail.getUint16(at + 10, true);
  let size = tail.getUint32(at + 12, true);
  let offset = tail.getUint32(at + 16, true);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    const loc = at - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== ZIP64_LOCATOR) throw new Error(DAMAGED);
    const z = u64(tail, loc + 8);
    const rec = await bytes(blob, z, z + 56);
    if (rec.getUint32(0, true) !== ZIP64_EOCD) throw new Error(DAMAGED);
    count = u64(rec, 32);
    size = u64(rec, 40);
    offset = u64(rec, 48);
  }
  const dir = await bytes(blob, offset, offset + size);
  const out: ZipEntry[] = [];
  const decoder = new TextDecoder();
  let p = 0;
  for (let n = 0; n < count && p + 46 <= dir.byteLength; n++) {
    if (dir.getUint32(p, true) !== CENTRAL) throw new Error(DAMAGED);
    const flags = dir.getUint16(p + 8, true);
    const method = dir.getUint16(p + 10, true);
    let compressed = dir.getUint32(p + 20, true);
    const uncompressed = dir.getUint32(p + 24, true);
    const nameLen = dir.getUint16(p + 28, true);
    const extraLen = dir.getUint16(p + 30, true);
    const commentLen = dir.getUint16(p + 32, true);
    let local = dir.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen));
    // Zip64 sizes and offset live in extra field 0x0001, in this order, only for maxed-out fields.
    let e = p + 46 + nameLen;
    const end = e + extraLen;
    while (e + 4 <= end) {
      const id = dir.getUint16(e, true);
      const len = dir.getUint16(e + 2, true);
      if (id === 1) {
        let q = e + 4;
        if (uncompressed === 0xffffffff) q += 8;
        if (compressed === 0xffffffff) {
          compressed = u64(dir, q);
          q += 8;
        }
        if (local === 0xffffffff) local = u64(dir, q);
      }
      e += 4 + len;
    }
    out.push({ name, method, flags, compressed, offset: local });
    p = end + commentLen;
  }
  return out;
}

/** One entry's bytes as a stream, inflated if need be; `unreadable` is the error when the
 *  entry uses a method other than store or deflate. */
export async function zipEntryStream(blob: Blob, entry: ZipEntry, unreadable = UNREADABLE): Promise<ReadableStream<Uint8Array>> {
  const head = await bytes(blob, entry.offset, entry.offset + 30);
  if (head.getUint32(0, true) !== LOCAL) throw new Error(DAMAGED);
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + entry.compressed);
  if (entry.method === 0) return data.stream();
  if (entry.method === 8) return data.stream().pipeThrough(new DecompressionStream("deflate-raw"));
  throw new Error(unreadable);
}

/** The text of the first entry whose path ends in `/name` or is `name` (the shallowest wins), or
 *  null when there's none. */
export async function readZipText(blob: Blob, name: string): Promise<{ path: string; text: string } | null> {
  const all = await zipEntries(blob);
  const matches = all
    .filter((e) => e.name === name || e.name.endsWith(`/${name}`))
    .filter((e) => !e.name.startsWith("__MACOSX/"))
    .sort((a, b) => a.name.split("/").length - b.name.split("/").length);
  const entry = matches[0];
  if (!entry) return null;
  if (entry.flags & 1) throw new Error("This .zip file is locked with a password. Unzip it yourself, then import the conversations.json inside.");
  return { path: entry.name, text: await new Response(await zipEntryStream(blob, entry)).text() };
}

/** Zip files start with "PK\x03\x04" (or "PK\x05\x06" when empty). */
export async function isZip(blob: Blob) {
  if (blob.size < 4) return false;
  const v = await bytes(blob, 0, 4);
  return v.getUint32(0, true) === LOCAL || v.getUint32(0, true) === EOCD;
}
