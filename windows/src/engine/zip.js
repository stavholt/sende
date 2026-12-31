'use strict';
// Writes a ZIP straight to a stream, without compressing (photos and videos don't get smaller).
// Sizes follow each file, and ZIP64 is always used, so any size works without knowing it beforehand.
const fs = require('fs');
const zlib = require('zlib');
const { once } = require('events');

const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

function dosTime(ms) {
  const d = new Date(ms || Date.now()), y = Math.max(1980, d.getFullYear());
  return Buffer.concat([u16((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)), u16(((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate())]);
}

/** files: [{ path, name, mtime }]. onBytes(file, n) after every piece, onFile(file) after every file. */
async function writeZip(out, files, { onBytes = () => {}, onFile = () => {} } = {}) {
  let at = 0;
  const put = async b => {
    at += b.length;
    if (out.destroyed) throw new Error('connection closed');
    if (!out.write(b)) await Promise.race([once(out, 'drain'), once(out, 'close').then(() => { throw new Error('connection closed'); })]);
  };
  const index = [];
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), time = dosTime(f.mtime), start = at;
    let crc = 0, size = 0;
    const room = Buffer.concat([u16(1), u16(16), u64(0), u64(0)]);
    await put(Buffer.concat([u32(0x04034b50), u16(45), u16(0x0808), u16(0), time, u32(0), u32(0xffffffff), u32(0xffffffff), u16(name.length), u16(room.length), name, room]));
    for await (const piece of fs.createReadStream(f.path, { highWaterMark: 1 << 20 })) {
      crc = zlib.crc32(piece, crc); size += piece.length;
      await put(piece);
      onBytes(f, piece.length);
    }
    await put(Buffer.concat([u32(0x08074b50), u32(crc), u64(size), u64(size)]));
    index.push({ name, time, crc, size, start });
    onFile(f);
  }
  const dir = at;
  for (const e of index) {
    const more = Buffer.concat([u16(1), u16(24), u64(e.size), u64(e.size), u64(e.start)]);
    await put(Buffer.concat([u32(0x02014b50), u16(45), u16(45), u16(0x0808), u16(0), e.time, u32(e.crc), u32(0xffffffff), u32(0xffffffff), u16(e.name.length), u16(more.length), u16(0), u16(0), u16(0), u32(0), u32(0xffffffff), e.name, more]));
  }
  const len = at - dir, end = at, n = index.length;
  await put(Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(n), u64(n), u64(len), u64(dir), u32(0x07064b50), u32(0), u64(end), u32(1),
    u32(0x06054b50), u16(0), u16(0), u16(Math.min(n, 0xffff)), u16(Math.min(n, 0xffff)), u32(0xffffffff), u32(0xffffffff), u16(0)]));
}

module.exports = { writeZip };
