'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');

/** A file name from another device, made safe for Windows. It can never contain a path. */
function safeName(raw) {
  let n = String(raw).replace(/\\/g, '/').split('/').pop();
  n = n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[ .]+|[ .]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n; // names Windows keeps for itself
  if (n.length > 200) { const e = path.extname(n).slice(0, 20); n = n.slice(0, 200 - e.length) + e; }
  return n || 'file';
}

const safeDir = raw => String(raw || '').replace(/\\/g, '/').split('/')
  .filter(p => p.trim() && !['.', '..'].includes(p.trim())).slice(0, 10).map(safeName).join('/');

const exists = p => fsp.access(p).then(() => true, () => false);

async function uniquePath(p) {
  if (!(await exists(p))) return p;
  const { dir, name, ext } = path.parse(p);
  for (let k = 1; ; k++) {
    const c = path.join(dir, `${name} (${k})${ext}`);
    if (!(await exists(c))) return c;
  }
}

/** Every file under the given files and folders: { path, name, dir, size, mtime }. */
async function expand(paths) {
  const out = [];
  const walk = async (p, dir, depth) => {
    const st = await fsp.lstat(p).catch(() => null);
    if (!st || st.isSymbolicLink()) return;
    if (st.isFile()) out.push({ path: p, name: path.basename(p), dir, size: st.size, mtime: Math.round(st.mtimeMs) });
    else if (st.isDirectory() && depth < 20) {
      const inner = dir ? `${dir}/${path.basename(p)}` : path.basename(p);
      for (const n of await fsp.readdir(p).catch(() => [])) if (!/^(thumbs\.db|desktop\.ini|\.ds_store)$/i.test(n)) await walk(path.join(p, n), inner, depth + 1);
    }
  };
  for (const p of paths) await walk(p, '', 0);
  return out;
}

const WORK = '.incoming', KEEP_DAYS = 14;

/** Where half-received files wait. Hidden, so it doesn't clutter the folder people look in. */
async function workFolder(dest) {
  const d = path.join(dest, WORK);
  if (await fsp.mkdir(d, { recursive: true }) && process.platform === 'win32') execFile('attrib', ['+h', d], () => {});
  return d;
}

/** Drops half-received files nobody came back for. */
async function tidy(dest) {
  const d = path.join(dest, WORK);
  for (const n of await fsp.readdir(d).catch(() => [])) {
    if (!/\.(part|json)$/.test(n)) continue;
    const st = await fsp.stat(path.join(d, n)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > KEEP_DAYS * 864e5) await fsp.rm(path.join(d, n), { force: true }).catch(() => {});
  }
}

module.exports = { safeName, safeDir, exists, uniquePath, expand, workFolder, tidy };
