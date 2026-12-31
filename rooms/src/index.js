// Sende rooms: two devices, one 5-letter code. This server only passes messages on. They are locked
// with a key it never sees, nothing is stored, and a room forgets everything when it closes.
import { DurableObject } from 'cloudflare:workers';

const CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;
const ALONE_MS = 10 * 60_000;   // a code nobody used stops working
const LIFE_MS = 60 * 60_000;    // and a room closes after an hour
const MAX_BYTES = 2 * 1024 ** 3; // so one transfer can't use up the free plan for everyone
const MAX_MESSAGE = 256 * 1024;

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const m = /^\/room\/([A-Z]{5})$/.exec(u.pathname);
    if (!m || !CODE.test(m[1])) return new Response('Not found', { status: 404 });
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket only', { status: 426 });
    if (env.TRIES) {
      const { success } = await env.TRIES.limit({ key: req.headers.get('CF-Connecting-IP') || 'local' });
      if (!success) return new Response('Too many tries', { status: 429 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
};

export class Room extends DurableObject {
  bytes = 0;

  async fetch(req) {
    const q = new URL(req.url).searchParams, me = q.get('me') || '', create = q.get('role') === 'create';
    const { 0: theirs, 1: ours } = new WebSocketPair();
    // Closing with a code after accepting is the only way a web page can learn the reason.
    const no = code => { ours.accept(); ours.close(code); return new Response(null, { status: 101, webSocket: theirs }); };
    if (!/^[0-9a-f]{16,64}$/.test(me)) return no(4000);
    const made = await this.ctx.storage.get('made');
    if (create) {
      if (made && made.by !== me) return no(4009);
      if (!made) { await this.ctx.storage.put('made', { by: me, at: Date.now() }); await this.ctx.storage.setAlarm(Date.now() + ALONE_MS); }
    } else if (!made) return no(4004);
    // The same device coming back takes its own place.
    for (const w of this.inside()) if (w.deserializeAttachment().me === me) { w.serializeAttachment({ me: '' }); w.close(4001); }
    const others = this.inside();
    if (others.length >= 2) return no(4008);
    this.ctx.acceptWebSocket(ours);
    ours.serializeAttachment({ me });
    if (others.length) {
      if (!(await this.ctx.storage.get('met'))) { await this.ctx.storage.put('met', true); await this.ctx.storage.setAlarm((made?.at ?? Date.now()) + LIFE_MS); }
      for (const w of [...others, ours]) w.send('{"s":"ready"}');
    } else ours.send('{"s":"waiting"}');
    return new Response(null, { status: 101, webSocket: theirs });
  }

  inside() { return this.ctx.getWebSockets().filter(w => w.readyState === 1 && w.deserializeAttachment()?.me); }

  async webSocketMessage(from, data) {
    const size = typeof data === 'string' ? data.length : data.byteLength;
    if (size > MAX_MESSAGE || !from.deserializeAttachment()?.me) return from.close(4000);
    // Only devices may speak as the server does.
    if (typeof data === 'string' && data.includes('"s"')) return;
    if (!this.bytes) this.bytes = (await this.ctx.storage.get('bytes')) || 0;
    const before = this.bytes;
    this.bytes += size;
    if (this.bytes > MAX_BYTES) return this.shut(4011);
    if (before >> 26 !== this.bytes >> 26) this.ctx.storage.put('bytes', this.bytes); // every 64 MB, in case the room naps
    for (const w of this.inside()) if (w !== from) try { w.send(data); } catch { /* just left */ }
  }

  async webSocketClose(w) { this.gone(w); }
  async webSocketError(w) { this.gone(w); }

  gone(w) {
    const was = w.deserializeAttachment()?.me;
    try { w.close(1000); } catch { /* already closed */ }
    if (was) for (const o of this.inside()) if (o !== w) try { o.send('{"s":"left"}'); } catch { /* leaving too */ }
  }

  async alarm() { await this.shut(4010); }

  async shut(code) {
    for (const w of this.ctx.getWebSockets()) try { w.close(code); } catch { /* already closed */ }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.bytes = 0;
  }
}
