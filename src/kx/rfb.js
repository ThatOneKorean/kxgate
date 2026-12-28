// Native client for the Raritan "e-RIC RFB" remote console protocol
// (KX II / Dominion LX family, protocol 01.29 and nearby versions).
//
// Wire format: an RFB derivative carried over TLS on the web port (443).
// The client announces "e-RIC AUTH=", the device answers with its protocol
// version, then authenticates the web session (pp_session_id) through a
// challenge/response, selects a KVM port and streams framebuffer updates.

import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { connectLegacyTls } from './tls.js';
import { StreamReader, BufReader } from './reader.js';
import { decodeLrle, decodeRaw } from './lrle.js';
import { NOTICES } from './notices.js';

// Server -> client message types
const S = {
  FB_UPDATE: 0,
  NOTICE: 3,
  PORT_LIST: 4,
  USER_COUNT: 5,
  SERVER_MESSAGE: 7,
  VIDEO_SETTINGS: 8,
  KEYBOARD_LAYOUT: 9,
  OSD: 16,
  PARAMS: 18,
  PIXEL_FORMAT: 19,
  AUTH_CAPS: 32,
  AUTH_CHALLENGE: 33,
  AUTH_OK: 34,
  RESOLUTION: 128,
  RC_MESSAGE: 131,
  SERVER_COMMAND: 132,
  PING: 148,
  PONG: 149,
  BANDWIDTH: 150,
  VM_STATE: 166,
  VM_REQUESTS: 167,
  VM_DRIVES: 168,
  VM_TARGETS: 170,
};

export const QUIT_REASONS = {
  1: 'No permission',
  2: 'Exclusive access active',
  3: 'Manually rejected',
  4: 'Server password disabled',
  5: 'Loopback connection',
  6: 'Authentication failed',
  7: 'Access to this KVM port denied',
  8: 'Too many clients active simultaneously',
  16: 'Unexpected server error',
  17: 'Bad protocol version',
  18: 'Protocol error',
  19: 'Internal server error',
  20: 'Wrong replay parameters',
  21: 'Unable to establish SSL connection',
};

// Colour presets for the hardware (LRLE) encoder: [colourType, lossyType]
export const COLOR_DEPTHS = {
  '15bit': [1, 0],
  '7bit': [3, 2],
  '4bit': [5, 5],
  grey4: [7, 6],
  grey2: [11, 10],
  bw: [13, 12],
};

const ENC_LRLE = 128;

export class KxConsole extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.host
   * @param {number} [o.port=443]
   * @param {string} o.sessionId   pp_session_id from the web login
   * @param {string} o.portId      e.g. "P_000d5d0cdf8c_0"
   * @param {string} [o.certSha256]
   * @param {object} [o.video]     { depth: '15bit', compression: 0..9, lossy: false }
   */
  constructor(o) {
    super();
    this.o = { port: 443, video: { depth: '15bit', compression: 0, lossy: false }, ...o };
    this.r = new StreamReader();
    this.sock = null;
    this.handshaking = true;
    this.params = {};
    this.width = 0;
    this.height = 0;
    this.stride = 0;
    this.fb = null;
    this.hwenc = true;
    this.pixelFormat = null;
    this.inflater = null;
    this.mouseModes = new Set();
    this.leds = {};
    this.closed = false;
    this.pingTimer = null;
    this.pingCounter = 0;
    this.version = null;
  }

  // ---------------------------------------------------------------- I/O

  send(buf) {
    if (this.sock && !this.sock.destroyed) this.sock.write(buf);
  }

  async connect() {
    this.sock = await connectLegacyTls(this.o.host, this.o.port, { certSha256: this.o.certSha256 });
    this.sock.on('data', (d) => this.r.push(d));
    this.sock.on('error', (e) => this.r.close(e));
    this.sock.on('close', () => this.r.close(new Error('Connection closed by KVM')));

    // Version negotiation
    this.send(Buffer.from('e-RIC AUTH=', 'latin1'));
    const v = (await this.r.Bytes(16)).toString('latin1');
    const m = /^e-RIC RFB (\d\d)\.(\d\d)\n$/.exec(v);
    if (!m) throw new Error(`KVM did not answer with an e-RIC RFB version (${JSON.stringify(v)})`);
    this.version = `${m[1]}.${m[2]}`;
    this.send(Buffer.from(v, 'latin1'));
    this.emit('log', `protocol ${this.version}`);

    const ready = new Promise((resolve, reject) => {
      this.once('ready', resolve);
      this.once('_handshakeError', reject);
    });
    this.loop().catch((e) => {
      if (this.handshaking) this.emit('_handshakeError', e);
      this.#fail(e);
    });
    await ready;
  }

  #fail(e) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pingTimer);
    this.sock?.destroy();
    this.emit('close', e);
  }

  close() {
    this.#fail(new Error('closed by client'));
  }

  // ---------------------------------------------------------- main loop

  async loop() {
    const r = this.r;
    for (;;) {
      const type = await r.U8();
      switch (type) {
        case S.AUTH_CAPS: {
          const caps = await r.U8();
          this.#auth(caps);
          break;
        }
        case S.AUTH_CHALLENGE: {
          const n = await r.U8();
          const challenge = n > 0 ? await r.Bytes(n) : null;
          this.#authResponse(challenge);
          break;
        }
        case S.AUTH_OK: {
          await r.need(7);
          r.skip(7);
          this.emit('log', 'authenticated');
          break;
        }
        case S.SERVER_MESSAGE: {
          await r.need(1);
          r.skip(1);
          const msg = await r.UTF();
          this.emit('message', msg);
          if (this.handshaking) {
            // Session init + KVM port selection
            this.send(Buffer.from([7, 0, 0, 0]));
            const id = Buffer.from(this.o.portId, 'latin1');
            const b = Buffer.alloc(4 + id.length);
            b[0] = 137;
            b.writeUInt16BE(id.length, 2);
            id.copy(b, 4);
            this.send(b);
          }
          break;
        }
        case S.NOTICE: {
          await r.need(7);
          const flags = r.u8();
          r.skip(2);
          const code = r.s32() >>> 0;
          const text = NOTICES[code] ?? `KVM notification 0x${code.toString(16)}`;
          if (flags & 1) throw new Error(text);
          this.emit('notice', { code, text, known: code in NOTICES });
          break;
        }
        case S.PARAMS: {
          const n = await r.U8();
          for (let i = 0; i < n; i++) {
            await r.need(2);
            const kl = r.u8();
            const vl = r.u8();
            const k = (await r.Bytes(kl)).toString('latin1');
            const v = (await r.Bytes(vl)).toString('latin1');
            this.params[k] = v;
          }
          if (this.params.hwenc != null || this.params.hw_enc != null) {
            this.hwenc = /^yes$/i.test(this.params.hwenc ?? this.params.hw_enc);
          }
          this.emit('params', this.params);
          break;
        }
        case S.PIXEL_FORMAT: {
          await r.need(19);
          r.skip(3);
          this.pixelFormat = {
            bpp: r.u8(),
            depth: r.u8(),
            bigEndian: r.u8() !== 0,
            trueColor: r.u8() !== 0,
          };
          r.skip(15);
          break;
        }
        case S.RESOLUTION: {
          await r.need(21);
          r.skip(1);
          const w = r.u16();
          const h = r.u16();
          r.skip(16);
          this.#resize(w, h);
          if (this.handshaking) {
            this.#sendEncodings();
            this.#sendPixelFormat();
            this.requestUpdate(false);
            this.handshaking = false;
            this.pingTimer = setInterval(() => this.#ping(), 20000);
            this.emit('ready', { width: w, height: h, params: this.params, version: this.version });
          } else {
            this.requestUpdate(false);
          }
          break;
        }
        case S.FB_UPDATE:
          await this.#framebufferUpdate();
          break;
        case S.PORT_LIST: {
          await r.need(3);
          r.skip(1);
          const n = r.u16();
          const ports = [];
          for (let i = 0; i < n; i++) {
            await r.need(8);
            const kvm = r.u8();
            const vm = r.u8();
            const id = r.u16();
            const l1 = r.u16();
            const l2 = r.u16();
            const a = (await r.Bytes(l1)).toString('latin1');
            const b = (await r.Bytes(l2)).toString('latin1');
            ports.push({ id, a, b, kvm, vm });
          }
          this.emit('ports', ports);
          break;
        }
        case S.USER_COUNT: {
          await r.need(7);
          r.skip(3);
          this.emit('users', r.s32());
          break;
        }
        case S.VIDEO_SETTINGS: {
          await r.need(27);
          r.skip(1);
          const u8 = Array.from({ length: 8 }, () => r.u8());
          const u16 = Array.from({ length: 9 }, () => r.u16());
          this.videoSettings = {
            brightness: { r: u8[0], g: u8[1], b: u8[2] },
            contrast: { r: u8[3], g: u8[4], b: u8[5] },
            autoColorCalibration: u8[6] !== 0,
            autoAdjust: u8[7] !== 0,
            clock: u16[0],
            phase: u16[1],
            offsetX: u16[2],
            offsetY: u16[3],
            hRes: u16[4],
            vRes: u16[5],
            refresh: u16[6],
            noiseFilter: u16[7],
            offsetYMax: u16[8],
          };
          this.emit('videoSettings', this.videoSettings);
          break;
        }
        case S.KEYBOARD_LAYOUT: {
          await r.need(3);
          r.skip(1);
          const n = r.u16();
          this.emit('keyboardLayout', (await r.Bytes(n)).toString('latin1'));
          break;
        }
        case S.OSD: {
          await r.need(5);
          const blank = r.u8() === 1;
          const timeout = r.u16();
          const n = r.u16();
          const text = (await r.Bytes(n)).toString('utf8');
          this.emit('osd', { text, timeout, blank });
          break;
        }
        case S.RC_MESSAGE: {
          await r.need(7);
          r.skip(3);
          const n = r.s32();
          this.emit('message', (await r.Bytes(n)).toString('utf8'));
          break;
        }
        case S.SERVER_COMMAND: {
          await r.need(5);
          r.skip(1);
          const l1 = r.u16();
          const l2 = r.u16();
          const k = (await r.Bytes(l1)).toString('latin1');
          const v = (await r.Bytes(l2)).toString('latin1');
          this.#serverCommand(k, v);
          break;
        }
        case S.PING: {
          await r.need(7);
          r.skip(3);
          const n = r.s32();
          const b = Buffer.alloc(8);
          b[0] = 149;
          b.writeInt32BE(n, 4);
          this.send(b);
          break;
        }
        case S.PONG:
          await r.need(7);
          r.skip(7);
          break;
        case S.BANDWIDTH: {
          this.send(Buffer.from([151, 1]));
          await r.need(3);
          r.skip(1);
          const n = r.s16();
          await r.need(n);
          r.skip(n);
          this.send(Buffer.from([151, 2]));
          break;
        }
        case S.VM_STATE:
          await r.need(7);
          r.skip(7);
          break;
        case S.VM_REQUESTS: {
          const n = await r.U8();
          for (let i = 0; i < n; i++) {
            await r.need(2);
            const a = r.u8();
            const b = r.u8();
            await r.need(a + b);
            r.skip(a + b);
          }
          break;
        }
        case S.VM_DRIVES: {
          const n = await r.U8();
          await r.need(n);
          r.skip(n);
          break;
        }
        case S.VM_TARGETS: {
          const n = await r.U16();
          for (let i = 0; i < n; i++) {
            await r.need(6);
            const a = r.u8();
            const b = r.u16();
            r.skip(3);
            await r.need(a + b);
            r.skip(a + b);
          }
          break;
        }
        default:
          throw new Error(`Protocol error: unknown message type ${type}`);
      }
    }
  }

  // --------------------------------------------------------------- auth

  #auth(caps) {
    // Prefer the web session ID (no password crosses this link at all).
    if (caps & 1 && this.o.sessionId) {
      this.authMethod = 'session';
      this.#sendAuthRequest('', 1);
    } else if (caps & 4 && this.o.username && this.o.password) {
      this.authMethod = 'md5';
      this.#sendAuthRequest(this.o.username, 4);
    } else {
      throw new Error(`No usable authentication method offered by KVM (caps=0x${caps.toString(16)})`);
    }
  }

  #sendAuthRequest(user, method) {
    const u = Buffer.from(user, 'latin1');
    const b = Buffer.alloc(8 + u.length + 1);
    b[0] = 32;
    b[1] = method;
    b[2] = u.length + 1;
    b[3] = 0;
    b.writeUInt32BE(0, 4);
    u.copy(b, 8);
    this.send(b);
  }

  #authResponse(challenge) {
    let answer;
    if (this.authMethod === 'session') {
      if (!challenge || challenge.length !== 65) throw new Error('Protocol error: bad challenge size');
      const alg = challenge.subarray(0, 8).toString('latin1') === '{SHA256}' ? 'sha256' : 'md5';
      const h = crypto.createHash(alg);
      h.update(challenge.subarray(0, 64));
      h.update(Buffer.from(this.o.sessionId, 'latin1'));
      answer = h.digest('hex').toUpperCase() + '\0';
    } else {
      const h = crypto.createHash('md5');
      if (challenge) h.update(challenge);
      h.update(Buffer.from(this.o.password, 'latin1'));
      answer = h.digest('hex').toUpperCase();
    }
    const a = Buffer.from(answer, 'latin1');
    this.send(Buffer.concat([Buffer.from([33, a.length]), a]));
  }

  // -------------------------------------------------------------- video

  #resize(w, h) {
    this.width = w;
    this.height = h;
    this.stride = Math.ceil(w / 16) * 16;
    const rows = Math.ceil(h / 16) * 16;
    this.fb = new Uint32Array(this.stride * rows).fill(0xff000000);
    this.fbRows = rows;
    this.emit('resize', { width: w, height: h });
  }

  #sendEncodings() {
    const v = this.o.video;
    const [type, lossyType] = COLOR_DEPTHS[v.depth] ?? COLOR_DEPTHS['15bit'];
    const ct = v.lossy ? lossyType : type;
    const comp = Math.max(0, Math.min(9, v.compression | 0));
    const encs = [ENC_LRLE | (comp << 8) | (ct << 12), 0, 0, 0];
    const b = Buffer.alloc(4 + 4 * encs.length);
    b[0] = 2;
    b.writeUInt16BE(encs.length, 2);
    encs.forEach((e, i) => b.writeInt32BE(e, 4 + 4 * i));
    this.send(b);
  }

  #sendPixelFormat() {
    // 16 bpp, depth 16, big endian, true colour, 565
    const b = Buffer.from([0, 0, 0, 0, 16, 16, 1, 1, 0, 31, 0, 63, 0, 31, 11, 5, 0, 0, 0, 0]);
    this.send(b);
    this.clientPixelFormat = { bpp: 16, bigEndian: true };
  }

  setVideo(video) {
    this.o.video = { ...this.o.video, ...video };
    this.#sendEncodings();
    this.requestUpdate(false);
  }

  requestUpdate(incremental = true, x = 0, y = 0, w = this.width, h = this.height) {
    const b = Buffer.alloc(10);
    b[0] = 3;
    b[1] = incremental ? 1 : 0;
    b.writeUInt16BE(x, 2);
    b.writeUInt16BE(y, 4);
    b.writeUInt16BE(w, 6);
    b.writeUInt16BE(h, 8);
    this.send(b);
  }

  async #inflateChunks(total) {
    // Persistent zlib stream shared by the whole session; data arrives as
    // varlen-prefixed chunks until `total` decompressed bytes are produced.
    if (!this.inflater) this.inflater = new SyncInflater();
    const out = [];
    let got = 0;
    while (got < total) {
      const n = await this.r.VarLen();
      const chunk = await this.r.Bytes(n);
      const d = await this.inflater.push(chunk);
      out.push(d);
      got += d.length;
    }
    return Buffer.concat(out);
  }

  async #framebufferUpdate() {
    const r = this.r;
    await r.need(7);
    const flags = r.s8();
    const nrects = r.u16();
    const size = r.u32();
    if (flags & 1) {
      await r.need(8);
      r.skip(8);
    }
    // Ask for the next update straight away, as the vendor client does.
    this.requestUpdate(true);

    let src = r; // StreamReader, or a BufStream over an inflated update
    let fromSocket = true;
    if (flags & 4) {
      const n = size > 0 ? size : await r.VarLen();
      src = new BufStream(await this.#inflateChunks(n));
      fromSocket = false;
    }

    let dirty = null;
    for (let i = 0; i < nrects; i++) {
      await src.need(16);
      const x = src.u16();
      const y = src.u16();
      const w = src.u16();
      const h = src.u16();
      const enc = src.s32();
      let len = src.u32() | 0;
      if (x + w > this.stride || y + h > this.fbRows) {
        throw new Error(`Framebuffer update rectangle too large: ${w}x${h} at (${x},${y})`);
      }
      const type = enc & 0xff;
      const colorType = (enc & 0xf000) >> 12;
      const zl = fromSocket && (enc & 0xf00) !== 0;
      const cmp = fromSocket && (enc & 0x20000) !== 0;

      let payload;
      if (zl) {
        if (len <= 0) len = await r.VarLen();
        payload = await this.#inflateChunks(len);
      } else if (cmp) {
        await r.need(8);
        const clen = r.u32();
        const ulen = r.u32();
        payload = zlib.inflateSync(await r.Bytes(clen));
        if (payload.length !== ulen) this.emit('log', `compress: expected ${ulen}, got ${payload.length}`);
      }

      if (type === 128 || type === 11) {
        if (!payload) {
          if (len <= 0) {
            await src.need(4);
            len = src.s32();
          }
          await src.need(len);
          payload = Buffer.from(src.bytes(len));
          // Uncompressed LRLE is padded to a 4-byte boundary.
          const pad = (4 - (len % 4)) % 4;
          if (pad) {
            await src.need(pad);
            src.skip(pad);
          }
        }
        decodeLrle(new BufReader(payload), this.fb, this.stride, this.fbRows, colorType, x, y, w, h);
      } else if (type === 0) {
        const bpp = this.clientPixelFormat?.bpp ?? 16;
        const n = (w * h * bpp) / 8;
        if (!payload) {
          await src.need(n);
          payload = Buffer.from(src.bytes(n));
        }
        decodeRaw(payload, this.fb, this.stride, x, y, w, h, bpp, true);
      } else {
        // Encodings we never request. Skip by size if we can.
        if (!payload) {
          if (len < 0) throw new Error(`Unknown rectangle encoding 0x${enc.toString(16)}`);
          await src.need(len);
          src.skip(len);
        }
        this.emit('log', `skipped rectangle with encoding 0x${enc.toString(16)}`);
        continue;
      }
      const rx = x,
        ry = y,
        rw = Math.min(w, this.width - x),
        rh = Math.min(h, this.height - y);
      if (rw <= 0 || rh <= 0) continue;
      if (!dirty) dirty = { x: rx, y: ry, x2: rx + rw, y2: ry + rh };
      else {
        dirty.x = Math.min(dirty.x, rx);
        dirty.y = Math.min(dirty.y, ry);
        dirty.x2 = Math.max(dirty.x2, rx + rw);
        dirty.y2 = Math.max(dirty.y2, ry + rh);
      }
      this.emit('rect', { x: rx, y: ry, w: rw, h: rh });
    }
    if (dirty) this.emit('frame', { x: dirty.x, y: dirty.y, w: dirty.x2 - dirty.x, h: dirty.y2 - dirty.y });
  }

  // -------------------------------------------------------------- input

  /** key: Raritan key number (see keymap.js) */
  key(code, down) {
    const v = (code & 0x7fff) | (down ? 0x8000 : 0);
    this.send(Buffer.from([4, 0, (v >> 8) & 0xff, v & 0xff]));
  }

  /** Absolute pointer event. buttons: bit0 left, bit1 middle, bit2 right */
  pointer(x, y, buttons, wheel = 0) {
    const b = Buffer.alloc(8);
    b[0] = 5;
    b[1] = buttons;
    b.writeUInt16BE(Math.max(0, x | 0), 2);
    b.writeUInt16BE(Math.max(0, y | 0), 4);
    b.writeInt16BE(wheel | 0, 6);
    this.send(b);
  }

  /** Relative pointer event (for targets without absolute mouse). */
  pointerRelative(dx, dy, buttons, wheel = 0) {
    const b = Buffer.alloc(8);
    b[0] = 147;
    b[1] = buttons;
    b.writeInt16BE(dx | 0, 2);
    b.writeInt16BE(dy | 0, 4);
    b.writeInt16BE(wheel | 0, 6);
    this.send(b);
  }

  /** 0 = normal, 1 = hard (intelligent), 2 = fast */
  mouseSync(type = 0) {
    this.send(Buffer.from([134, type]));
  }

  setProperty(k, v) {
    const kb = Buffer.from(k, 'latin1');
    const vb = Buffer.from(v, 'latin1');
    this.send(Buffer.concat([Buffer.from([155, kb.length, vb.length]), kb, vb]));
  }

  setMouseMode(mode) {
    this.setProperty('current_mouse_mode', mode); // absolute | auto | direct
  }

  // ------------------------------------------------------- video control

  /**
   * Video adjustment / action commands (message 144).
   *  0-2 brightness R/G/B, 3-5 contrast R/G/B, 6 clock, 7 phase,
   *  8 offset X, 9 offset Y, 10 auto colour calibration, 11 auto-adjust,
   *  12 noise filter, 13 reset all modes, 14 reset this mode,
   *  15 reset this port, 16 save, 17 cancel, 18 auto-sense, 19 calibrate colour
   */
  videoCommand(id, value = 0) {
    const b = Buffer.alloc(4);
    b[0] = 144;
    b[1] = id;
    b.writeUInt16BE(value & 0xffff, 2);
    this.send(b);
  }

  autoSenseVideo() {
    this.videoCommand(18);
  }

  calibrateColor() {
    this.videoCommand(19);
  }

  /** Ask the KVM to resend the whole screen. */
  refreshVideo() {
    this.send(Buffer.from([146]));
  }

  /** Subscribe to (or stop) video settings updates (message 8). */
  videoSettingsUpdates(on) {
    this.send(Buffer.from([145, on ? 1 : 2]));
  }

  #ping() {
    const b = Buffer.alloc(8);
    b[0] = 148;
    b.writeInt32BE(this.pingCounter++, 4);
    this.send(b);
  }

  #serverCommand(k, v) {
    const key = k.toLowerCase();
    if (key.startsWith('support_mouse_')) {
      const mode = key.slice('support_mouse_'.length);
      if (/^yes$/i.test(v)) this.mouseModes.add(mode);
      else this.mouseModes.delete(mode);
      this.emit('mouseModes', [...this.mouseModes]);
    } else if (key === 'current_mouse_mode') {
      this.mouseMode = v;
      this.emit('mouseMode', v);
    } else if (key.endsWith('led')) {
      this.leds[key.replace(/led$/, '')] = /^on$/i.test(v);
      this.emit('leds', this.leds);
    } else if (key === 'exclusive_mode') {
      this.emit('exclusive', /^active$/i.test(v));
    }
    this.emit('command', k, v);
  }
}

/** Minimal stand-in for StreamReader over an already-complete buffer. */
class BufStream {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }
  need(n) {
    if (this.buf.length - this.pos < n) return Promise.reject(new Error('compressed update truncated'));
    return Promise.resolve();
  }
  u16() {
    const v = this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  s32() {
    const v = this.buf.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  u32() {
    const v = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  bytes(n) {
    const v = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
  skip(n) {
    this.pos += n;
  }
}

/** A persistent zlib inflate stream where each push returns what came out. */
class SyncInflater {
  constructor() {
    this.z = zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
    this.out = [];
    this.z.on('data', (d) => this.out.push(d));
    this.z.on('error', (e) => (this.err = e));
  }
  push(chunk) {
    return new Promise((resolve, reject) => {
      this.z.write(chunk);
      this.z.flush(zlib.constants.Z_SYNC_FLUSH, () => {
        if (this.err) return reject(this.err);
        const d = Buffer.concat(this.out);
        this.out = [];
        resolve(d);
      });
    });
  }
}
