import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeLrle } from '../src/kx/lrle.js';
import { BufReader, StreamReader } from '../src/kx/reader.js';
import { parseCron } from '../src/kx/web.js';

const rgba = (r, g, b) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;

test('15-bit colour + repeat runs fill a tile', () => {
  // pixel 0x7c00 (pure red in RGB555), then 7 x "repeat 32" and 1 x "repeat 31"
  const bytes = [0x7c, 0x00, ...Array(7).fill(0xdf), 0xde];
  const fb = new Uint32Array(16 * 16);
  decodeLrle(new BufReader(Buffer.from(bytes)), fb, 16, 16, 1, 0, 0, 16, 16);
  const red = rgba(Math.trunc((31 * 33) / 4), 0, 0);
  assert.ok(fb.every((p) => p === red));
});

test('grey pixels and copy-from-row-above', () => {
  // Row 0: 16 grey pixels with levels 0..15 (codes 0x80|level), row 1..15: copy
  const row0 = Array.from({ length: 16 }, (_, i) => 0x80 | i);
  const bytes = [...row0, 0xff, 239]; // copy 240 pixels (15 rows)
  const fb = new Uint32Array(16 * 16);
  decodeLrle(new BufReader(Buffer.from(bytes)), fb, 16, 16, 1, 0, 0, 16, 16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const v = Math.trunc((x * 65) / 16);
      assert.equal(fb[y * 16 + x], rgba(v, v, v), `pixel ${x},${y}`);
    }
  }
});

test('1-bit packed mode, MSB first, partial tiles', () => {
  // 10x2 rect: each row = 1 full byte (8 px) + 1 byte holding 2 px in its low bits
  const bytes = [0b10000001, 0b01, 0b11111111, 0b10];
  const fb = new Uint32Array(16 * 16);
  decodeLrle(new BufReader(Buffer.from(bytes)), fb, 16, 16, 13, 0, 0, 10, 2);
  const W = rgba(255, 255, 255),
    B = rgba(0, 0, 0);
  assert.deepEqual([...fb.subarray(0, 10)], [W, B, B, B, B, B, B, W, B, W]);
  assert.deepEqual([...fb.subarray(16, 26)], [W, W, W, W, W, W, W, W, W, B]);
});

test('palette-run mode (4-bit colour) packs index and run', () => {
  // 0xd9: index 9 (bright red), run 13 -> 14 px; 0x19: index 9, run 1 -> 2 px; then copy 15 rows
  const fb = new Uint32Array(16 * 16);
  decodeLrle(new BufReader(Buffer.from([0xd9, 0x19, 0xff, 239])), fb, 16, 16, 5, 0, 0, 16, 16);
  assert.ok(fb.every((p) => p === rgba(255, 0, 0)));
});

test('VarLen decoding', async () => {
  const r = new StreamReader();
  r.push(Buffer.from([0x05, 0x81, 0x01, 0xff, 0xff, 0x03]));
  assert.equal(await r.VarLen(), 5);
  assert.equal(await r.VarLen(), 129);
  assert.equal(await r.VarLen(), 0x7f | (0x7f << 7) | (3 << 14));
});

test('parseCron extracts device facts and KVM ports without eval', () => {
  const body = `updateSidebarPanel('cron_device', 'Device Name:  LX<br>Firmware:  2.7.0<br>Device Model:  DLX-216<br>');
updateSidebarPanel('cron_users', 'admin (10.0.0.2) <br>&nbsp;&nbsp;   3 min idle <br>');
ports.addPortNew(J('hIndex','1'),J('PortId','dev_FG_0'),J('Name','FG'),J('PortIndex',1),J('PortNumber',0),J('PortType','FG'),J('PortTypeHex',65536),J('Class','KVM'),J('Status',0),J('StatAvailable',0));
ports.addPortNew(J('hIndex','2'),J('PortId','P_dev_0'),J('Name','Web \\'01\\''),J('PortIndex',0),J('PortNumber',1),J('PortType','DCIM'),J('PortTypeHex',8),J('Class','KVM'),J('Status',1),J('StatAvailable',0),J('SerialNo','S1'),J('AssociatedOutlets',0));`;
  const { device, ports } = parseCron(body);
  assert.equal(device['Device Model'], 'DLX-216');
  assert.deepEqual(device.users, ['admin (10.0.0.2)']);
  assert.equal(ports.length, 1);
  assert.equal(ports[0].id, 'P_dev_0');
  assert.equal(ports[0].name, "Web '01'");
  assert.equal(ports[0].connected, true);
});
