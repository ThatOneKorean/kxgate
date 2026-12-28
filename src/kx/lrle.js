// Decoder for Raritan's "LRLE" hardware video encoding (RFB encoding 0x80/0x0B).
//
// Reimplemented from the behaviour of the vendor client. Pixels are written
// into a Uint32Array framebuffer whose words are RGBA bytes on little-endian
// hosts (0xAABBGGRR), so the buffer can be handed straight to an ImageData.
//
// A rectangle is split into 16x16 tiles, left-to-right, top-to-bottom. Each
// tile is a stream of one-byte codes (some with a follow-up byte):
//   111xxxxx       copy the pixel from the row above (within the tile column)
//                  1+xxxxx times; 0xFF takes the count from the next byte
//   0xxxxxxx       a colour from the palette (15-bit colour uses 2 bytes)
//   10xxxxxx       a grey level
//   110xxxxx       repeat the previous op 1+xxxxx more times
// Low-colour "palette run" modes pack a palette index and a run length into
// one byte, and the 1- and 2-bit modes pack several grey pixels per byte.

const opaque = 0xff000000;

function rgba(r, g, b) {
  return (opaque | (b << 16) | (g << 8) | r) >>> 0;
}

function fromArgb(c) {
  return rgba((c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff);
}

// [compact, paletteRun, grey, depth, greyDepth] indexed by colour type
// (bits 12-15 of the encoding number).
const MODES = [
  [false, false, false, 15, 6],
  [false, false, false, 15, 6],
  [false, false, false, 7, 4],
  [false, false, false, 7, 4],
  [false, true, false, 4, 4],
  [false, true, false, 4, 4],
  [false, true, true, 4, 4],
  [false, true, true, 4, 4],
  [false, true, true, 3, 3],
  [false, true, true, 3, 3],
  [true, false, true, 2, 2],
  [true, false, true, 2, 2],
  [true, false, true, 1, 1],
  [true, false, true, 1, 1],
];

const PALETTE16 = [
  0xff000000, 0xff7f0000, 0xff007f00, 0xff7f7f00, 0xff00007f, 0xff7f007f, 0xff007f7f, 0xff7f7f7f, 0xffc0c0c0, 0xffff0000, 0xff00ff00,
  0xffffff00, 0xff0000ff, 0xffff00ff, 0xff00ffff, 0xffffffff,
].map(fromArgb);

const tableCache = new Map();

function tables(type) {
  let t = tableCache.get(type);
  if (t) return t;
  const m = MODES[type];
  if (!m) throw new Error(`LRLE: unsupported colour type ${type}`);
  const [compact, paletteRun, grey, depth, greyDepth] = m;

  const greyT = new Uint32Array(1 << greyDepth);
  for (let n = 0; n < greyT.length; n++) {
    let v;
    switch (greyDepth) {
      case 1:
        v = n * 255;
        break;
      case 2:
        v = n * 85;
        break;
      case 3:
        v = Math.trunc((n * 73) / 2);
        break;
      case 4:
        v = n * 17;
        break;
      case 5:
        v = Math.trunc((n * 33) / 4);
        break;
      case 6:
        v = Math.trunc((n * 65) / 16);
        break;
      default:
        v = -1;
    }
    greyT[n] = v < 0 ? rgba(255, 0, 255) : rgba(v, v, v);
  }

  let colorT;
  if (grey) {
    colorT = greyT;
  } else {
    colorT = new Uint32Array(1 << depth);
    if (depth === 4) {
      colorT.set(PALETTE16);
    } else if (depth === 7) {
      const lv = [0, 64, 128, 192, 255];
      for (let n = 0; n < 125; n++) colorT[n] = rgba(lv[Math.trunc(n / 25)], lv[Math.trunc(n / 5) % 5], lv[n % 5]);
      for (let n = 125; n < 128; n++) colorT[n] = rgba(255, 0, 0);
    } else if (depth === 15) {
      for (let n = 0; n < 1 << 15; n++) {
        colorT[n] = rgba(
          Math.trunc((((n & 0x7c00) >> 10) * 33) / 4),
          Math.trunc((((n & 0x3e0) >> 5) * 33) / 4),
          Math.trunc(((n & 0x1f) * 33) / 4),
        );
      }
    }
  }
  t = { compact, paletteRun, depth, greyDepth, greyT, colorT };
  tableCache.set(type, t);
  return t;
}

/**
 * Decode one LRLE rectangle.
 * @param {{u8: () => number}} r   byte source holding the whole rectangle
 * @param {Uint32Array} fb         framebuffer
 * @param {number} stride          framebuffer row length in pixels
 * @param {number} fbHeight        framebuffer rows (for bounds checks)
 */
export function decodeLrle(r, fb, stride, fbHeight, colorType, x, y, w, h) {
  const t = tables(colorType);
  const above = new Uint32Array(16);
  const limit = stride * fbHeight;
  let run = 0;
  let copy = false;
  let pixel = opaque;

  for (let ty = y; ty < y + h; ty += 16) {
    for (let tx = x; tx < x + w; tx += 16) {
      const base = ty * stride + tx;
      const tw = Math.min(16, x + w - tx);
      const th = Math.min(16, y + h - ty);

      if (t.compact) {
        const bits = t.greyDepth;
        const per = 8 / bits;
        const mask = (1 << bits) - 1;
        const full = Math.trunc(tw / per);
        const rest = tw % per;
        for (let row = 0; row < th; row++) {
          const o = base + row * stride;
          for (let i = 0; i < full; i++) {
            let b = r.u8();
            for (let k = per - 1; k >= 0; k--) {
              fb[o + i * per + k] = t.greyT[b & mask];
              b >>= bits;
            }
          }
          if (rest) {
            let b = r.u8();
            for (let k = rest - 1; k >= 0; k--) {
              fb[o + full * per + k] = t.greyT[b & mask];
              b >>= bits;
            }
          }
        }
        continue;
      }

      let row = 0;
      let col = 0;
      for (;;) {
        if (col === 0 && row === th) break;
        let code = r.u8();
        if ((code & 0xe0) === 0xe0) {
          copy = true;
          run = code === 0xff ? r.u8() : code & 0x1f;
        } else if (t.paletteRun) {
          copy = false;
          if (t.depth <= 3) {
            pixel = t.colorT[code & 7];
            run = code >> 3;
          } else {
            pixel = t.colorT[code & 0xf];
            run = code >> 4;
          }
        } else {
          switch (code >> 6) {
            case 0:
            case 1:
              if (t.depth > 7) code = (code << 8) | r.u8();
              pixel = t.colorT[code];
              run = 0;
              copy = false;
              break;
            case 2:
              pixel = t.greyT[code & 0x3f];
              run = 0;
              copy = false;
              break;
            case 3:
              run = code & 0x1f;
              break;
          }
        }
        for (let n = 0; n <= run; n++) {
          if (!copy) above[col] = pixel;
          const idx = base + row * stride + col;
          if (row < th && idx < limit) fb[idx] = above[col];
          if (++col === tw) {
            col = 0;
            row++;
          }
        }
      }
    }
  }
}

/** Raw encoding, 16 bpp (RGB565) or 8 bpp (BGR233), as negotiated. */
export function decodeRaw(buf, fb, stride, x, y, w, h, bpp, bigEndian = true) {
  let p = 0;
  for (let row = 0; row < h; row++) {
    let o = (y + row) * stride + x;
    for (let col = 0; col < w; col++) {
      let r, g, b;
      if (bpp === 16) {
        const v = bigEndian ? (buf[p] << 8) | buf[p + 1] : buf[p] | (buf[p + 1] << 8);
        p += 2;
        r = (((v >> 11) & 31) * 255) / 31;
        g = (((v >> 5) & 63) * 255) / 63;
        b = ((v & 31) * 255) / 31;
      } else {
        const v = buf[p++];
        r = ((v & 7) * 255) / 7;
        g = (((v >> 3) & 7) * 255) / 7;
        b = (((v >> 6) & 3) * 255) / 3;
      }
      fb[o++] = rgba(r | 0, g | 0, b | 0);
    }
  }
}
