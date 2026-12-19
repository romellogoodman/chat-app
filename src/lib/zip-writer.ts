// Just enough of the zip format to write one in the page: each entry's local header and bytes,
// then the central directory and the end record. Entries are stored as they are, or deflated with
// the browser's own CompressionStream when asked (text, which shrinks a lot; pictures are already
// compressed). The archive is a Blob made of parts, so nothing is copied into one big buffer.
// No Zip64: an archive stops at 4 GB and 65,535 entries, and saying so is the error.

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;
/** Bit 11: names are UTF-8. */
const UTF8 = 0x0800;
const LIMIT = 0xffffffff;

export const TOO_BIG = "This export is over 4 GB, too big for one .zip file. Export without pictures instead.";

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 of `bytes`, carrying on from `crc` (the CRC of what came before). */
export function crc32(bytes: Uint8Array, crc = 0) {
  let c = ~crc;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function crcOf(blob: Blob) {
  let crc = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return crc;
    crc = crc32(value, crc);
  }
}

/** MS-DOS time and date, in local time as zip tools expect. */
function dosTime(d: Date) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export type ZipInput = { name: string; data: Blob; deflate?: boolean };

/** The files as one .zip. Throws TOO_BIG past 4 GB or 65,535 files. */
export async function zipBlob(files: ZipInput[], when = new Date()): Promise<Blob> {
  if (files.length > 0xffff) throw new Error(TOO_BIG);
  const { time, date } = dosTime(when);
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = await crcOf(file.data);
    let method = 0;
    let body = file.data;
    if (file.deflate) {
      const packed = await new Response(file.data.stream().pipeThrough(new CompressionStream("deflate-raw"))).blob();
      if (packed.size < file.data.size) {
        method = 8;
        body = packed;
      }
    }
    if (body.size >= LIMIT || file.data.size >= LIMIT || offset >= LIMIT) throw new Error(TOO_BIG);

    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, LOCAL, true);
    l.setUint16(4, 20, true); // version needed: 2.0
    l.setUint16(6, UTF8, true);
    l.setUint16(8, method, true);
    l.setUint16(10, time, true);
    l.setUint16(12, date, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, body.size, true);
    l.setUint32(22, file.data.size, true);
    l.setUint16(26, name.length, true);
    l.setUint16(28, 0, true);
    local.set(name, 30);

    const entry = new Uint8Array(46 + name.length);
    const c = new DataView(entry.buffer);
    c.setUint32(0, CENTRAL, true);
    c.setUint16(4, (3 << 8) | 20, true); // made by: Unix, 2.0 (so the permissions below count)
    c.setUint16(6, 20, true);
    c.setUint16(8, UTF8, true);
    c.setUint16(10, method, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, body.size, true);
    c.setUint32(24, file.data.size, true);
    c.setUint16(28, name.length, true);
    // extra, comment, disk number, internal attributes: 0
    c.setUint32(38, (0o100644 << 16) >>> 0, true); // a plain file, rw-r--r--
    c.setUint32(42, offset, true);
    entry.set(name, 46);

    parts.push(local, body);
    central.push(entry);
    offset += local.length + body.size;
  }
  const dirSize = central.reduce((n, e) => n + e.length, 0);
  if (offset + dirSize >= LIMIT) throw new Error(TOO_BIG);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, EOCD, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, dirSize, true);
  e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}
