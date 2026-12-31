'use strict';
// Gets the two outside programs Sende works with, from their makers' own release pages, and checks every byte.
// npm run tools            both (30 MB)
// npm run tools -- scrcpy  only one
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process');

const TOOLS = {
  scrcpy: { to: 'companion/scrcpy', has: 'scrcpy.exe', size: 11573683, sha256: 'f5f70ed1f7fa09577f1b6d79743623bfd52f325c5e4d3c37eec6771d8234e0fa', url: 'https://github.com/Genymobile/scrcpy/releases/download/v5.2/scrcpy-win64-v5.2.zip' },
  voice: { to: 'companion/voice/run', has: 'transcribe.dll', size: 18044508, sha256: 'd30604227513b5b6545544940806379b5d4e2349efd47265d4db6611cdab453f', url: 'https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/transcribe-native-0.6.0-windows-x86_64-cpu-vulkan.tar.gz' },
};
const all = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? all(path.join(d, e.name)) : [path.join(d, e.name)]);

/** Unpacks an archive and puts the folder that holds the program in its place. */
function unpack(archive, t, root) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sende-tools-'));
  try {
    execFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', tmp]);
    const files = all(tmp), main = files.find(f => path.basename(f) === t.has);
    if (!main) throw new Error(`${t.has} isn't in the download.`);
    const to = path.join(root, t.to);
    fs.rmSync(to, { recursive: true, force: true });
    fs.cpSync(path.dirname(main), to, { recursive: true });
    // Licences travel with the programs, also when they lie in another folder of the archive.
    for (const f of files.filter(f => /licen[cs]e|copying|notice/i.test(path.relative(tmp, f)) && !f.startsWith(path.dirname(main) + path.sep))) { const at = path.join(to, 'licenses', path.relative(tmp, f).split(path.sep).slice(1).join('_') || path.basename(f)); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.copyFileSync(f, at); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function get(name, root = __dirname) {
  const t = TOOLS[name];
  if (!t) throw new Error(`Not known: ${name}. Choose ${Object.keys(TOOLS).join(' or ')}.`);
  if (fs.existsSync(path.join(root, t.to, t.has))) return console.log(`${name}: already here`);
  console.log(`${name}: getting ${(t.size / 1e6).toFixed(0)} MB from ${new URL(t.url).host}`);
  const r = await fetch(t.url);
  if (!r.ok) throw new Error(`${name}: the download failed (${r.status}). Try again later.`);
  const b = Buffer.from(await r.arrayBuffer());
  if (crypto.createHash('sha256').update(b).digest('hex') !== t.sha256) throw new Error(`${name}: the file isn't the one that was checked, so it wasn't used.`);
  const file = path.join(os.tmpdir(), `sende-${process.pid}-${path.basename(t.url)}`);
  try { fs.writeFileSync(file, b); unpack(file, t, root); } finally { fs.rmSync(file, { force: true }); }
  console.log(`${name}: ready`);
}

module.exports = { TOOLS, get, unpack };
if (require.main === module) (async () => { for (const n of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TOOLS)) await get(n); })().catch(e => { console.error(e.message); process.exitCode = 1; });
