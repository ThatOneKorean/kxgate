// Bridges one browser WebSocket to one KVM console session.
//
// Video: the KVM's framebuffer is decoded here; changed rectangles are
// coalesced and sent to the browser as deflate-compressed RGB, paced by how
// fast the browser drains its socket (slow links just get fewer, larger
// updates instead of a growing backlog).
//
// Browser -> server messages are small JSON objects (see onMessage).

import { EventEmitter } from 'node:events';
import zlib from 'node:zlib';
import { KxConsole } from './kx/rfb.js';

const MAX_BUFFERED = 4 * 1024 * 1024;
const MAX_RECTS = 24;
const MAX_IN_FLIGHT = 2; // frames sent but not yet drawn by the browser

export class ConsoleBridge extends EventEmitter {
  constructor(ws, opts) {
    super();
    this.ws = ws;
    this.opts = opts;
    this.kx = null;
    this.pending = [];
    this.flushScheduled = false;
    this.closed = false;
    this.stats = { frames: 0, bytesIn: 0, bytesOut: 0 };
    this.macroQueue = Promise.resolve();
    this.held = new Set();
    this.inFlight = 0;
  }

  json(o) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o));
  }

  async start() {
    const { log } = this.opts;
    this.ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m;
      try {
        m = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      try {
        this.onMessage(m);
      } catch (e) {
        log(`bad message: ${e.message}`);
      }
    });
    this.ws.on('close', () => this.close('browser disconnected'));

    const kx = (this.kx = new KxConsole({
      host: this.opts.host,
      port: this.opts.port,
      certSha256: this.opts.certSha256,
      sessionId: this.opts.sessionId,
      portId: this.opts.portId,
    }));

    kx.on('log', (m) => log(m));
    kx.on('resize', ({ width, height }) => {
      this.pending = [];
      this.inFlight = 0;
      this.json({ t: 'resize', width, height });
    });
    kx.on('rect', (r) => this.#addRect(r));
    kx.on('frame', () => {
      this.stats.frames++;
      this.#scheduleFlush();
    });
    kx.on('osd', (o) => this.json({ t: 'osd', ...o }));
    kx.on('notice', (n) => {
      // Unknown codes are informational chatter (e.g. 0x1202000b on every connect).
      if (n.known) this.json({ t: 'notice', ...n });
      else log(n.text);
    });
    kx.on('message', (m) => this.json({ t: 'message', text: m }));
    kx.on('leds', (l) => this.json({ t: 'leds', leds: l }));
    kx.on('mouseModes', (m) => this.json({ t: 'mouseModes', modes: m }));
    kx.on('mouseMode', (m) => this.json({ t: 'mouseMode', mode: m }));
    kx.on('exclusive', (on) => this.json({ t: 'exclusive', on }));
    kx.on('users', (n) => this.json({ t: 'users', count: n }));
    kx.on('videoSettings', (v) => this.json({ t: 'videoSettings', settings: v }));
    kx.on('command', (k, v) => {
      if (/^video$/i.test(k)) this.json({ t: 'videoState', state: v });
      if (/^rc_users$/i.test(k)) this.json({ t: 'users', count: Number(v) });
    });
    kx.on('close', (e) => {
      log(`console closed: ${e?.message}`);
      this.json({ t: 'closed', reason: e?.message ?? 'closed' });
      this.close(e?.message);
    });

    this.statsTimer = setInterval(() => {
      this.json({ t: 'stats', fps: this.stats.frames, kbps: Math.round((this.stats.bytesOut * 8) / 1000) });
      this.stats.frames = 0;
      this.stats.bytesOut = 0;
    }, 1000);

    try {
      await kx.connect();
    } catch (e) {
      log(`connect failed: ${e.message}`);
      this.json({ t: 'closed', reason: e.message });
      return this.close(e.message);
    }
    log(`connected, ${kx.width}x${kx.height}, protocol ${kx.version}`);
    this.json({
      t: 'ready',
      width: kx.width,
      height: kx.height,
      version: kx.version,
      device: kx.params.devicename ?? kx.params.BOARD_NAME,
      macros: parseMacros(kx.params),
      mouseModes: [...kx.mouseModes],
      mouseMode: kx.mouseMode,
      leds: kx.leds,
      videoControls: /^yes$/i.test(kx.params.video_settings ?? ''),
    });
  }

  // --------------------------------------------------------- video out

  #addRect(r) {
    this.pending.push(r);
    if (this.pending.length > MAX_RECTS) {
      // Too fragmented; fall back to one bounding box.
      let x = Infinity,
        y = Infinity,
        x2 = 0,
        y2 = 0;
      for (const p of this.pending) {
        x = Math.min(x, p.x);
        y = Math.min(y, p.y);
        x2 = Math.max(x2, p.x + p.w);
        y2 = Math.max(y2, p.y + p.h);
      }
      this.pending = [{ x, y, w: x2 - x, h: y2 - y }];
    }
  }

  #scheduleFlush() {
    if (this.flushScheduled || this.closed) return;
    this.flushScheduled = true;
    setImmediate(() => this.#flush());
  }

  #flush() {
    this.flushScheduled = false;
    if (this.closed || !this.pending.length || !this.kx?.fb) return;
    if (this.inFlight >= MAX_IN_FLIGHT) return; // the next ack flushes
    if (this.ws.bufferedAmount > MAX_BUFFERED) {
      // Browser is behind. Keep accumulating and retry shortly.
      this.flushScheduled = true;
      setTimeout(() => this.#flush(), 15);
      return;
    }
    const rects = this.pending;
    this.pending = [];
    const { fb, stride } = this.kx;
    const fb8 = new Uint8Array(fb.buffer, fb.byteOffset, fb.byteLength);

    let total = 0;
    for (const r of rects) total += r.w * r.h * 3;
    const rgb = Buffer.allocUnsafe(total);
    let o = 0;
    for (const r of rects) {
      for (let row = 0; row < r.h; row++) {
        let p = ((r.y + row) * stride + r.x) * 4;
        for (let col = 0; col < r.w; col++, p += 4) {
          rgb[o++] = fb8[p];
          rgb[o++] = fb8[p + 1];
          rgb[o++] = fb8[p + 2];
        }
      }
    }
    const packed = zlib.deflateSync(rgb, { level: 1 });
    const head = Buffer.alloc(4 + rects.length * 8);
    head[0] = 1; // message type: rectangles
    head.writeUInt16LE(rects.length, 2);
    rects.forEach((r, i) => {
      head.writeUInt16LE(r.x, 4 + i * 8);
      head.writeUInt16LE(r.y, 6 + i * 8);
      head.writeUInt16LE(r.w, 8 + i * 8);
      head.writeUInt16LE(r.h, 10 + i * 8);
    });
    const msg = Buffer.concat([head, packed]);
    this.stats.bytesOut += msg.length;
    this.inFlight++;
    this.ws.send(msg);
  }

  // ---------------------------------------------------------- input in

  onMessage(m) {
    const kx = this.kx;
    if (m.t === 'ack') {
      this.inFlight = Math.max(0, this.inFlight - 1);
      if (this.pending.length) this.#scheduleFlush();
      return;
    }
    if (!kx || kx.handshaking) return;
    switch (m.t) {
      case 'key': {
        const code = m.code | 0;
        if (code < 0 || code > 255) return;
        if (m.down) this.held.add(code);
        else this.held.delete(code);
        kx.key(code, !!m.down);
        break;
      }
      case 'releaseAll':
        for (const c of this.held) kx.key(c, false);
        this.held.clear();
        break;
      case 'ptr':
        kx.pointer(clamp(m.x, 0, kx.width - 1), clamp(m.y, 0, kx.height - 1), m.b & 7);
        break;
      case 'rel':
        kx.pointerRelative(clamp(m.dx, -2048, 2047), clamp(m.dy, -2048, 2047), m.b & 7, clamp(m.w ?? 0, -127, 127));
        break;
      case 'wheel':
        kx.pointerRelative(0, 0, m.b & 7, clamp(m.d, -127, 127));
        break;
      case 'sync':
        kx.mouseSync(m.mode === 'fast' ? 2 : m.mode === 'hard' ? 1 : 0);
        break;
      case 'mouseMode':
        if (['auto', 'direct', 'absolute'].includes(m.mode)) kx.setMouseMode(m.mode);
        break;
      case 'macro':
        if (Array.isArray(m.keys)) this.#playMacro(m.keys.map((k) => k | 0).slice(0, 64));
        break;
      case 'video':
        kx.setVideo({ depth: m.depth, compression: m.compression, lossy: !!m.lossy });
        break;
      case 'refresh':
        kx.refreshVideo();
        kx.requestUpdate(false);
        break;
      case 'autosense':
        kx.autoSenseVideo();
        break;
      case 'calibrate':
        kx.calibrateColor();
        break;
      case 'videoSettings':
        kx.videoSettingsUpdates(!!m.on);
        break;
      case 'videoSet':
        if ((m.id | 0) >= 0 && (m.id | 0) <= 17) kx.videoCommand(m.id | 0, m.value | 0);
        break;
    }
  }

  /**
   * Play a key sequence the way the vendor client plays hotkeys:
   * keys are pressed in order (0xF2 = 100 ms pause, 0xF1 = release all
   * held keys, 0xF0 = no-op) and everything is released at the end in
   * reverse order.
   */
  #playMacro(seq) {
    this.macroQueue = this.macroQueue.then(async () => {
      const kx = this.kx;
      const stack = [];
      const releaseAll = () => {
        while (stack.length) kx.key(stack.pop(), false);
      };
      for (const c of seq) {
        if (c === 0xf0) continue;
        if (c === 0xf2) await sleep(100);
        else if (c === 0xf1 || c === 0xf3) releaseAll();
        else {
          kx.key(c, true);
          stack.push(c);
          await sleep(20);
        }
      }
      await sleep(50);
      releaseAll();
    });
  }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.statsTimer);
    try {
      if (this.kx && !this.kx.closed) {
        for (const c of this.held) this.kx.key(c, false);
        this.kx.close();
      }
    } catch {
      /* ignore */
    }
    if (this.ws.readyState <= 1) this.ws.close(1000, String(reason ?? '').slice(0, 120));
    this.emit('closed');
  }
}

function clamp(v, lo, hi) {
  v = Number(v) | 0;
  return v < lo ? lo : v > hi ? hi : v;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** HOTKEY_n / HOTKEYCODE_n / HOTKEYNAME_n parameters -> macro list */
function parseMacros(params) {
  const out = [];
  const lc = Object.fromEntries(Object.entries(params).map(([k, v]) => [k.toLowerCase(), v]));
  for (let i = 0; i < 64; i++) {
    const code = lc[`hotkeycode_${i}`];
    if (!code) continue;
    let label = lc[`hotkey_${i}`] ?? '';
    let confirm = false;
    if (label.startsWith('confirm')) {
      confirm = true;
      label = label.slice('confirm'.length).trim();
    }
    const keys = code
      .trim()
      .split(/\s+/)
      .map((h) => parseInt(h, 16))
      .filter((n) => !Number.isNaN(n));
    out.push({ name: lc[`hotkeyname_${i}`] || label.replace(/\*/g, ''), keys, confirm });
  }
  return out;
}
