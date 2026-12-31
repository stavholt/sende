'use strict';
// A room over the internet. link.mjs is a copy of the room page's link.js; here files come from and go to the disk.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { safeName, safeDir, uniquePath, workFolder, expand } = require('./names');

const PIECE = 16 * 1024 * 1024;

const disk = dest => ({
  async begin(t) {
    const dir = path.join(dest(), ...safeDir(t.dir).split('/').filter(Boolean)), name = safeName(t.name), target = path.join(dir, name);
    const there = await fsp.stat(target).catch(() => null);
    if (there?.isFile() && there.size === t.size) { t.path = target; return { at: -1 }; }
    const part = path.join(await workFolder(dest()), crypto.createHash('sha1').update(`${t.dir}|${t.name}|${t.size}`).digest('hex').slice(0, 16) + '.room.part');
    // Whole pieces of an earlier try still count.
    const have = Math.floor((await fsp.stat(part).catch(() => ({ size: 0 }))).size / PIECE) * PIECE;
    const f = await fsp.open(part, have ? 'r+' : 'w');
    await f.truncate(have);
    let at = have;
    return {
      at: have,
      async write(b) { await f.write(b, 0, b.length, at); at += b.length; },
      async finish() {
        await f.close();
        await fsp.mkdir(dir, { recursive: true });
        const to = await uniquePath(target);
        await fsp.rename(part, to);
        if (t.m > 0) await fsp.utimes(to, t.m / 1000, t.m / 1000).catch(() => {});
        return to;
      },
    };
  },
});

/** opts: { server, code, create, name, dest(), onChange } */
async function openRoom({ dest, ...opts }) {
  const { RoomLink } = await import('./link.mjs');
  const r = new RoomLink({ ...opts, disk: disk(dest) });
  r.sendPaths = async paths => {
    const files = await expand(paths);
    // Read from the disk piece by piece, never all at once.
    r.send(await Promise.all(files.map(async f => {
      const blob = await fs.openAsBlob(f.path);
      return { dir: f.dir, file: { name: f.name, size: f.size, lastModified: f.mtime, path: f.path, slice: (a, b) => blob.slice(a, b) } };
    })));
    return files.length;
  };
  return r;
}

module.exports = { openRoom };
