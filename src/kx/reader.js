// Pull-style reader over a push-style socket. Protocol code awaits `need(n)`
// and then reads synchronously from the buffered bytes.

export class StreamReader {
  constructor() {
    this.buf = Buffer.alloc(0);
    this.pos = 0;
    this.waiter = null;
    this.closed = null;
  }

  push(chunk) {
    if (this.pos > 0 && this.pos === this.buf.length) {
      this.buf = chunk;
      this.pos = 0;
    } else {
      this.buf = Buffer.concat([this.buf.subarray(this.pos), chunk]);
      this.pos = 0;
    }
    this.#wake();
  }

  close(err) {
    this.closed = err ?? new Error('connection closed');
    this.#wake();
  }

  #wake() {
    const w = this.waiter;
    if (w && (this.available >= w.n || this.closed)) {
      this.waiter = null;
      if (this.available >= w.n) w.resolve();
      else w.reject(this.closed);
    }
  }

  get available() {
    return this.buf.length - this.pos;
  }

  need(n) {
    if (this.available >= n) return Promise.resolve();
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      this.waiter = { n, resolve, reject };
    });
  }

  u8() {
    return this.buf[this.pos++];
  }
  s8() {
    return this.buf.readInt8(this.pos++);
  }
  u16() {
    const v = this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  s16() {
    const v = this.buf.readInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  u32() {
    const v = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  s32() {
    const v = this.buf.readInt32BE(this.pos);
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

  // Async convenience wrappers.
  async U8() {
    await this.need(1);
    return this.u8();
  }
  async U16() {
    await this.need(2);
    return this.u16();
  }
  async S32() {
    await this.need(4);
    return this.s32();
  }
  async U32() {
    await this.need(4);
    return this.u32();
  }
  async Bytes(n) {
    await this.need(n);
    return Buffer.from(this.bytes(n));
  }
  async UTF() {
    const n = await this.U16();
    return (await this.Bytes(n)).toString('utf8');
  }
  /** Raritan's 1–3 byte variable-length length prefix. */
  async VarLen() {
    let b = await this.U8();
    let v = b & 0x7f;
    if (b & 0x80) {
      b = await this.U8();
      v |= (b & 0x7f) << 7;
      if (b & 0x80) {
        b = await this.U8();
        v |= (b & 0xff) << 14;
      }
    }
    return v;
  }
}

/** Synchronous reader over a fully available buffer. */
export class BufReader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }
  get available() {
    return this.buf.length - this.pos;
  }
  u8() {
    if (this.pos >= this.buf.length) throw new Error('LRLE: unexpected end of data');
    return this.buf[this.pos++];
  }
}
