// Starts the real server against a temporary data directory and checks the
// web UI sign-in, permissions and security headers. Needs no KVM.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let proc;
let base;

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kxgate-srv-'));
  proc = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dataDir, LISTEN_HOST: '127.0.0.1', LISTEN_PORT: '0', KX_CONFIG: path.join(dataDir, 'none.json') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  base = await new Promise((resolve, reject) => {
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d;
      const m = /KXGate \S+(?: \(\w+\))? on (http:\/\/[\d.]+:\d+)/.exec(out);
      if (m) resolve(m[1]);
    });
    proc.on('exit', (c) => reject(new Error(`server exited (${c}): ${out}`)));
  });
});

after(() => proc?.kill());

async function call(method, p, { body, cookie, origin = base } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (origin) headers.Origin = origin;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

let admin;
let viewer;

test('first run: setup creates the administrator once', async () => {
  assert.deepEqual((await call('GET', '/api/info')).json, { setup: true, user: null });
  assert.equal((await call('GET', '/api/kvms')).status, 401);
  assert.equal((await call('POST', '/api/setup', { body: { username: 'admin', password: 'short' } })).status, 400);
  const r = await call('POST', '/api/setup', { body: { username: 'admin', password: 'admin-pass-123' } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  admin = r.cookie;
  assert.equal((await call('POST', '/api/setup', { body: { username: 'x', password: 'xxxxxxxxxx' } })).status, 409);
  const info = (await call('GET', '/api/info', { cookie: admin })).json;
  assert.deepEqual(info.user, { username: 'admin', admin: true });
  assert.match(info.version.version, /^\d+\.\d+\.\d+/);
  assert.equal((await call('GET', '/api/info')).json.version, undefined, 'version hidden before sign-in');
});

test('sign-in and sign-out', async () => {
  assert.equal((await call('POST', '/api/login', { body: { username: 'admin', password: 'wrong' } })).status, 401);
  const r = await call('POST', '/api/login', { body: { username: 'admin', password: 'admin-pass-123' } });
  assert.equal(r.status, 200);
  assert.equal((await call('POST', '/api/logout', { cookie: r.cookie })).status, 200);
  assert.equal((await call('GET', '/api/kvms', { cookie: r.cookie })).status, 401);
});

test('cross-origin writes are refused', async () => {
  assert.equal((await call('POST', '/api/users', { cookie: admin, origin: 'http://evil.example', body: {} })).status, 403);
});

test('administrators manage users; users cannot change settings', async () => {
  assert.equal((await call('POST', '/api/users', { cookie: admin, body: { username: 'viewer', password: 'viewer-pass-1' } })).status, 200);
  viewer = (await call('POST', '/api/login', { body: { username: 'viewer', password: 'viewer-pass-1' } })).cookie;
  assert.deepEqual((await call('GET', '/api/kvms', { cookie: viewer })).json, { kvms: [] });
  for (const [m, p] of [
    ['GET', '/api/users'],
    ['POST', '/api/kvms/probe'],
    ['POST', '/api/kvms'],
    ['POST', '/api/users'],
    ['POST', '/api/kvms/nope/rename'],
  ]) {
    assert.equal((await call(m, p, { cookie: viewer, body: m === 'GET' ? undefined : {} })).status, 403, `${m} ${p}`);
  }
  assert.equal((await call('DELETE', '/api/users/admin', { cookie: admin })).status, 400, 'cannot delete yourself');
  assert.equal((await call('GET', '/api/kvms/nope/status', { cookie: viewer })).status, 404);
});

test('adding a KVM requires a confirmed certificate', async () => {
  const r = await call('POST', '/api/kvms', { cookie: admin, body: { host: '192.0.2.1', username: 'u', password: 'p' } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /certificate/);
});

test('changing a password ends the other sessions of that user', async () => {
  const other = (await call('POST', '/api/login', { body: { username: 'viewer', password: 'viewer-pass-1' } })).cookie;
  const r = await call('POST', '/api/account/password', { cookie: viewer, body: { current: 'viewer-pass-1', password: 'viewer-pass-2' } });
  assert.equal(r.status, 200);
  assert.equal((await call('GET', '/api/kvms', { cookie: other })).status, 401);
  assert.equal((await call('GET', '/api/kvms', { cookie: viewer })).status, 200);
});

test('pages are served with a strict content security policy', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(base + '/../package.json')).status, 404);
});

test('repeated failed sign-ins are throttled', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await call('POST', '/api/login', { body: { username: 'admin', password: 'nope' } });
  assert.equal(last.status, 429);
});

test('console websocket needs a session', async () => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/console?kvm=x&port=y`);
  const code = await new Promise((r) => {
    ws.onerror = () => r('refused');
    ws.onopen = () => r('open');
  });
  assert.equal(code, 'refused');
});
