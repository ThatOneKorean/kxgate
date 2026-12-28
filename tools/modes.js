// Snapshot a target in every colour depth / compression combination.
// Usage: node tools/modes.js <host> <userFile> <passFile> <portName> <outDir>
import fs from 'node:fs';
import { KxWebSession } from '../src/kx/web.js';
import { KxConsole } from '../src/kx/rfb.js';
import { encodePng } from './png.js';
const [host, uf, pf, portName, outDir] = process.argv.slice(2);
const web = new KxWebSession({ host });
const sid = await web.login(fs.readFileSync(uf, 'utf8').trim(), fs.readFileSync(pf, 'utf8').trim());
const st = await web.status();
const port = st.ports.find((p) => p.name === portName);
const c = new KxConsole({ host, sessionId: sid, portId: port.id });
let err = null,
  bytes = 0;
c.sock?.on('data', (d) => (bytes += d.length));
c.on('close', (e) => (err = e));
c.on('log', (m) => console.log('[kx]', m));
await c.connect();
c.sock.on('data', (d) => (bytes += d.length));
await new Promise((r) => setTimeout(r, 3000));
for (const depth of ['15bit', '7bit', '4bit', 'grey4', 'grey2', 'bw']) {
  for (const compression of [0, 6]) {
    bytes = 0;
    c.setVideo({ depth, compression });
    await new Promise((r) => setTimeout(r, 2500));
    if (err) {
      console.log('ERROR', depth, compression, err.message);
      process.exit(1);
    }
    const f = `${outDir}/${portName}-${depth}-c${compression}.png`;
    fs.writeFileSync(f, encodePng(c.fb, c.stride, c.width, c.height));
    console.log(depth, 'c' + compression, 'ok', c.width + 'x' + c.height, 'bytes', bytes);
  }
}
c.setVideo({ depth: '15bit', compression: 0 });
await new Promise((r) => setTimeout(r, 500));
c.close();
await web.logout();
process.exit(0);
