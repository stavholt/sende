'use strict';
// The phone's own files: browse, open, copy both ways, delete. And new photos copied to the laptop by themselves.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { quote } = require('./phone');

const ROOT = '/sdcard';
const safe = n => String(n).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'file';
/** Only the phone's shared storage. */
function inside(p) { const n = path.posix.normalize(String(p)); if (n !== ROOT && !n.startsWith(ROOT + '/')) throw new Error('That folder can’t be opened.'); return n; }
async function free(p) { for (let i = 0; ; i++) { const { dir, name, ext } = path.parse(p), c = i ? path.join(dir, `${name} (${i})${ext}`) : p; if (!fs.existsSync(c)) return c; } }

class Files {
  constructor({ phone, set, save, changed, tell }) { Object.assign(this, { phone, set, save, changed, tell, busy: '', step: '', stopper: null, timer: setInterval(() => this.backup().catch(() => {}), 60000) }); }

  async list(dir) {
    const d = inside(dir), out = await this.phone.shell(`cd ${quote(d)} 2>/dev/null || exit 0; find . -maxdepth 1 -mindepth 1 -exec stat -c '%F|%s|%Y|%n' {} +; echo done`, 60000);
    if (!/done\s*$/.test(out)) throw new Error('The phone didn’t open this folder.');
    return out.split('\n').map(l => l.replace(/\r$/, '').match(/^([^|]+)\|(\d+)\|(\d+)\|\.\/(.+)$/)).filter(Boolean)
      .map(([, kind, size, at, name]) => ({ name, dir: kind === 'directory', size: +size, at: at * 1000 })).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  /** Copies with adb, so that cancel() can end it. -Z: photos and videos don't get smaller, so trying only costs time. */
  async copy(name, args, ms = 6 * 3600000) {
    const c = this.stopper = new AbortController();
    this.busy = name; this.changed();
    try { return await this.phone.adb(['-s', this.phone.now.serial, ...args], ms, { signal: c.signal }); }
    catch (e) { throw c.signal.aborted ? Object.assign(new Error('Cancelled'), { cancelled: true }) : e; }
    finally { if (this.stopper === c) this.stopper = null; this.busy = ''; this.changed(); }
  }
  /** Ends the copy that's running, and the rest of the same batch. */
  cancel() { this.cancelled = true; this.stopper?.abort(); }

  /** One batch at a time, each file with its place in the row. */
  async batch(paths, each) {
    if (this.batching) throw new Error('Something is still being copied. Wait for it, or cancel it first.');
    this.batching = true; this.cancelled = false;
    let n = 0;
    try { for (const p of paths) { this.step = paths.length > 1 ? `${n + 1} of ${paths.length}` : ''; if (this.cancelled) break; await each(p); n++; } }
    catch (e) { if (!e.cancelled) throw e; }
    finally { this.batching = false; this.step = ''; this.changed(); }
    return n;
  }

  /** Copies files and folders to the laptop. Gives the new paths. */
  async take(paths, to) {
    await fsp.mkdir(to, { recursive: true });
    const done = [];
    await this.batch(paths, async p => {
      const from = inside(p), name = path.posix.basename(from), target = await free(path.join(to, safe(name)));
      // A half copy would look like the real thing.
      try { await this.copy(name, ['pull', '-a', '-Z', from, target]); done.push(target); } catch (e) { await fsp.rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }).catch(() => {}); throw e; }
    });
    return done;
  }
  async put(paths, dir) {
    const d = inside(dir);
    const n = await this.batch(paths, async p => {
      const name = path.basename(p), there = await this.phone.shell(`[ -e ${quote(d + '/' + name)} ] && echo yes; true`);
      try { await this.copy(name, ['push', '-Z', p, d + '/']); } catch (e) { if (!/yes/.test(there)) await this.phone.shell(`rm -rf -- ${quote(d + '/' + name)}`).catch(() => {}); throw e; }
    });
    // So that the phone's gallery shows them. That can go on by itself.
    if (n) this.phone.shell(`content call --uri content://media --method scan_volume --arg external_primary >/dev/null 2>&1`, 120000).catch(() => {});
    return n;
  }
  async remove(paths) { for (const p of paths) { const f = inside(p); if (f === ROOT || path.posix.dirname(f) === ROOT && ['Android', 'DCIM', 'Download', 'Pictures', 'Documents', 'Movies', 'Music'].includes(path.posix.basename(f))) throw new Error('This folder belongs to Android and stays.'); 
    // Android stops halfway in very full folders, so again until it's gone.
    const left = await this.phone.shell(`for i in 1 2 3 4 5 6; do rm -rf -- ${quote(f)} 2>/dev/null; [ -e ${quote(f)} ] || break; done; [ -e ${quote(f)} ] && echo left; true`, 180000);
    if (/left/.test(left)) throw new Error('The phone didn’t delete ' + path.posix.basename(f) + '.');
  } }

  /** The file with this name and size, also if it was numbered because another one had its name. */
  async has(target, size) {
    const { dir, name, ext } = path.parse(target);
    for (let i = 0; ; i++) { const s = await fsp.stat(i ? path.join(dir, `${name} (${i})${ext}`) : target).catch(() => null); if (!s) return false; if (s.size === size) return true; }
  }

  /** Copies photos and videos taken since the last time. One at a time, and only counts what arrived whole. */
  async backup(everything, once) {
    if (!this.phone.now || (!this.set.backup && !everything && !once)) return 0;
    if (this.batching) { if (everything) throw new Error('Something is still being copied. Wait for it, or cancel it first.'); return 0; }
    if (!this.set.mark) this.save({ mark: Math.floor(Date.now() / 1000) - 60, marked: [] });
    // Several photos can have the same second, so that second is looked at again.
    const from = everything ? 0 : this.set.mark, marked = everything ? [] : this.set.marked || [];
    const out = await this.phone.shell(`content query --uri content://media/external/file --projection _size:date_added:_data --where "date_added>=${from} AND media_type IN (1,3) AND is_pending=0" --sort "date_added ASC"`, 60000);
    const list = [...out.matchAll(/^Row: \d+ _size=(\d+), date_added=(\d+), _data=(\/storage\/emulated\/0\/DCIM\/.+?)\r?$/gm)].map(m => ({ size: +m[1], at: +m[2], path: m[3] })).filter(f => !f.path.includes('/DCIM/Sende/') && !(f.at === from && marked.includes(f.path)));
    if (!list.length) return 0;
    let n = 0;
    try {
      await this.batch(list, async f => {
        const when = new Date(f.at * 1000), dir = path.join(this.set.backupTo, `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}`), name = safe(path.posix.basename(f.path)), target = path.join(dir, name);
        if (!(await this.has(target, f.size))) {
          await fsp.mkdir(dir, { recursive: true });
          const part = target + '.part';
          try {
            await this.copy(name, ['pull', '-a', '-Z', f.path, part], 1800000);
            if ((await fsp.stat(part)).size === f.size) { await fsp.rename(part, await free(target)); n++; }
          } finally { await fsp.rm(part, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }).catch(() => {}); }
        }
        if (!everything) this.save(f.at > this.set.mark ? { mark: f.at, marked: [f.path] } : { marked: [...(this.set.marked || []), f.path] });
      });
    } finally { if (n) this.save({ backedUp: (this.set.backedUp || 0) + n, backupAt: Date.now() }); }
    // Cancelling also means: don't start again a minute later.
    if (this.cancelled && !everything) this.save({ backup: false });
    if (everything && !this.cancelled) this.tell('Photos copied', n ? `${n} photos and videos are on this computer.` : 'Everything was already on this computer.');
    return n;
  }

  stop() { clearInterval(this.timer); }
}

module.exports = { Files, safe, free, inside };
