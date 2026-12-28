// End-to-end check through the gateway.
//
//   node tools/e2e.js <base> <uiUser> <uiPass> <kvmId> <portName> <out.png> [seconds]
//
// Signs in to the web UI, reads the KVM's status, opens a console on the
// port (view only; sends no input) and saves the last frame as a PNG.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { encodePng } from './png.js';

const [base, user, pass, kvmId, portName, out, secs = '5'] = process.argv.slice(2);
const H = { 'Content-Type': 'application/json', Origin: base };
const login = await fetch(`${base}/api/login`, { method: 'POST', headers: H, body: JSON.stringify({ username: user, password: pass }) });
console.log('login', login.status);
const cookie = login.headers.get('set-cookie').split(';')[0];
const st = await (await fetch(`${base}/api/kvms/${kvmId}/status`, { headers: { Cookie: cookie } })).json();
if (!st.ok) throw new Error(st.error);
console.log(st.ports.map((p) => `${p.number} ${p.name} up=${p.connected}`).join(', '));
const port = st.ports.find((p) => p.name === portName);
const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/console?kvm=${kvmId}&port=${encodeURIComponent(port.id)}`, {
  headers: { Cookie: cookie },
});
ws.binaryType = 'arraybuffer';
let W = 0,
  Ht = 0,
  fb = null,
  frames = 0,
  bytes = 0;
ws.onmessage = (ev) => {
  if (typeof ev.data === 'string') {
    const m = JSON.parse(ev.data);
    if (m.t === 'ready' || m.t === 'resize') {
      W = Number(m.width);
      Ht = Number(m.height);
      fb = new Uint32Array(W * Ht);
      console.log(m.t === 'ready' ? 'ready' : 'resize', W, Ht);
    }
    return;
  }
  const buf = Buffer.from(ev.data);
  bytes += buf.length;
  frames++;
  const n = buf.readUInt16LE(2);
  const rgb = zlib.inflateSync(buf.subarray(4 + n * 8));
  let p = 0;
  for (let i = 0; i < n; i++) {
    const o = 4 + i * 8;
    const x = buf.readUInt16LE(o),
      y = buf.readUInt16LE(o + 2),
      w = buf.readUInt16LE(o + 4),
      h = buf.readUInt16LE(o + 6);
    for (let r = 0; r < h; r++)
      for (let c = 0; c < w; c++) {
        fb[(y + r) * W + x + c] = 0xff000000 | (rgb[p + 2] << 16) | (rgb[p + 1] << 8) | rgb[p];
        p += 3;
      }
  }
  ws.send(JSON.stringify({ t: 'ack' }));
};
ws.onclose = (e) => console.log('ws closed', e.code, e.reason);
await new Promise((r) => setTimeout(r, Number(secs) * 1000));
if (fb) fs.writeFileSync(out, encodePng(fb, W, W, Ht));
console.log('frames', frames, 'bytes', bytes);
ws.close();
await fetch(`${base}/api/logout`, { method: 'POST', headers: { Cookie: cookie, Origin: base } });
process.exit(0);
