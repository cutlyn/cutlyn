// A small zip reader (stored and deflated entries), so Cutlyn needs no unzip program on any system.
const zlib = require("zlib");
const fsp = require("fs/promises");

/** The entries of a zip file: [{ name, read() → Buffer }]. Reads at most `max` bytes of the file; an entry unpacks to at most `maxEntry` bytes. */
async function readZip(file, max = 200 * 1024 * 1024, maxEntry = 64 * 1024 * 1024) {
  const buf = await fsp.readFile(file); if (buf.length > max) return [];
  // end-of-central-directory record: last 22..65557 bytes
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let k = 0; k < count && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const flags = buf.readUInt16LE(p + 8);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString(flags & 0x800 ? "utf8" : "latin1");
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/")) continue;
    out.push({ name, size: usize, read: () => {
      if (buf.readUInt32LE(local) !== 0x04034b50) return Buffer.alloc(0);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) { try { return zlib.inflateRawSync(data, { maxOutputLength: maxEntry }); } catch { return Buffer.alloc(0); } }
      return Buffer.alloc(0);
    } });
  }
  return out;
}
module.exports = { readZip };
