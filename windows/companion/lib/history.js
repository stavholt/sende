'use strict';
// When the phone was connected and what was used. Never a name, a number, a text or a file's name.
const fs = require('fs');

const DAYS = 90, MAX = 2000;

class History {
  constructor(file) {
    this.file = file; this.list = []; this.going = new Map();
    try { const l = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(l)) this.list = l.filter(x => x && Number.isFinite(x.at) && typeof x.what === 'string'); } catch { /* the first time */ }
    // Sende ended without closing these.
    for (const x of this.list) if (x.until === 0) x.until = x.at;
  }
  save() {
    this.list = this.list.filter(x => x.at > Date.now() - DAYS * 864e5).slice(-MAX);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 500);
  }
  flush() { clearTimeout(this.timer); try { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.list)); fs.renameSync(this.file + '.tmp', this.file); } catch { /* not worth an error */ } }

  /** Something that happened. The same thing again within five minutes counts as one. */
  add(what, where = '') {
    const last = this.list.findLast(x => x.what === what && x.until === undefined);
    if (last && Date.now() - last.at < 5 * 60000 && this.list.at(-1) === last) return;
    this.list.push({ at: Date.now(), what, ...(where ? { where } : {}) }); this.save();
  }
  /** Something that goes on for a while. */
  begin(what, where = '') { if (this.going.has(what)) return; const x = { at: Date.now(), what, until: 0, ...(where ? { where } : {}) }; this.going.set(what, x); this.list.push(x); this.save(); }
  end(what) { const x = this.going.get(what); if (!x) return; x.until = Date.now(); this.going.delete(what); this.save(); }
  /** Begins and ends things, so that exactly these are going on. Gives what changed. */
  now(all) {
    const began = all.filter(w => !this.going.has(w)), ended = [...this.going.keys()].filter(w => !w.startsWith('Connected') && !all.includes(w));
    began.forEach(w => this.begin(w)); ended.forEach(w => this.end(w));
    return { began, ended };
  }
  clear() { this.list = [...this.going.values()]; this.save(); }
}
module.exports = { History };
