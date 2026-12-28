// KXGate: web gateway for Raritan KX II / Dominion LX KVM switches.
//
//   browser  <-- HTTPS/WSS (modern) -->  this server  <-- TLS 1.0 (legacy) -->  KX II
//
// The browser never talks to the KVM directly, so it never needs Java or
// weakened TLS settings. This process speaks the legacy protocols on its
// behalf, and only to the KVMs added on the Settings page.
//
// People sign in to this web UI with their own accounts (users.json). The
// gateway signs in to each KVM with the device login stored for it.

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import { Store } from './store.js';
import { Users } from './users.js';
import { KvmManager, probeKvm } from './kvms.js';
import { ConsoleBridge } from './bridge.js';
import { PortRenameError } from './kx/ports.js';
import { version, revision, versionString } from './version.js';

const PUBLIC = path.join(config.root, 'public');
const COOKIE = 'kxgate_session';

// Every log entry is one line. Line breaks and other control characters in
// logged values (e.g. a username typed at sign-in) could forge extra entries.
function log(...a) {
  const line = a
    .map(String)
    .join(' ')
    .replace(/\r?\n\s*/g, ' | ')
    // eslint-disable-next-line no-control-regex -- matching control characters is the point
    .replace(/[\x00-\x1f\x7f]/g, '?')
    .replace(/\n|\r/g, '');
  console.log(new Date().toISOString(), line);
}

const store = new Store(config.dataDir);
const users = new Users(store);
const kvms = new KvmManager(store, log);

// ------------------------------------------------------------ sessions

/** token -> { token, username, lastSeen, bridges: Set<ConsoleBridge> } */
const sessions = new Map();

function getSession(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie ?? '');
  const s = m && sessions.get(m[1]);
  if (!s) return null;
  const u = users.find(s.username);
  if (!u) {
    destroySession(s.token, 'account removed');
    return null;
  }
  s.user = u;
  s.lastSeen = Date.now();
  return s;
}

function createSession(username, secure) {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, { token, username, lastSeen: Date.now(), bridges: new Set() });
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

function destroySession(token, reason = 'signed out') {
  const s = sessions.get(token);
  if (!s) return;
  sessions.delete(token);
  for (const b of s.bridges) b.close(reason);
}

function destroyUserSessions(username, reason, except) {
  for (const [t, s] of sessions) if (s.username.toLowerCase() === username.toLowerCase() && t !== except) destroySession(t, reason);
}

setInterval(() => {
  const idle = config.sessionIdleMinutes * 60_000;
  for (const [token, s] of sessions) {
    if (s.bridges.size === 0 && Date.now() - s.lastSeen > idle) destroySession(token, 'idle');
  }
}, 60_000).unref();

// Slow down password guessing: after 5 failures from one address, refuse
// further attempts for a minute.
const failures = new Map();
function throttled(ip) {
  const f = failures.get(ip);
  return f && f.count >= 5 && Date.now() - f.at < 60_000;
}
function noteFailure(ip) {
  const f = failures.get(ip);
  if (f && Date.now() - f.at < 15 * 60_000) {
    f.count++;
    f.at = Date.now();
  } else failures.set(ip, { count: 1, at: Date.now() });
}

// ------------------------------------------------------------- helpers

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  const data = isJson ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(data);
}

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        resolve(v && typeof v === 'object' ? v : {});
      } catch {
        reject(new HttpError(400, 'invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'keyboard-map=(self)',
};

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'not found');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'not found');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS,
    });
    fs.createReadStream(file).pipe(res);
  });
}

const me = (s) => ({ username: s.user.username, admin: !!s.user.admin });

// ----------------------------------------------------------------- API

async function api(req, res, pathname) {
  if (req.method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'bad origin');
  const secure = !!req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  const ip = req.socket.remoteAddress;
  const s = getSession(req);
  const route = `${req.method} ${pathname}`;

  // --- no sign-in needed

  if (route === 'GET /api/info') {
    // The version is only shown to signed-in users, to avoid advertising it.
    const info = { setup: users.empty, user: s ? me(s) : null };
    if (s) info.version = { version, revision };
    return send(res, 200, info);
  }

  if (route === 'POST /api/setup') {
    // Creates the first administrator. Only possible while there are no accounts.
    if (!users.empty) throw new HttpError(409, 'Setup is already done');
    const { username, password } = await readJson(req);
    const u = await users.add({ username, password, admin: true }).catch((e) => {
      throw new HttpError(400, e.message);
    });
    log(`setup: created administrator ${u.username}`);
    return send(res, 200, { user: u }, { 'Set-Cookie': createSession(u.username, secure) });
  }

  if (route === 'POST /api/login') {
    if (throttled(ip)) throw new HttpError(429, 'Too many failed sign-ins. Wait a minute and try again.');
    const { username, password } = await readJson(req);
    const u = await users.verify(username, password);
    if (!u) {
      noteFailure(ip);
      log(`sign-in failed for "${String(username).slice(0, 64)}" from ${ip}`);
      throw new HttpError(401, 'Wrong username or password');
    }
    failures.delete(ip);
    log(`signed in: ${u.username} from ${ip}`);
    return send(res, 200, { user: users.public(u) }, { 'Set-Cookie': createSession(u.username, secure) });
  }

  if (!s) throw new HttpError(401, 'not signed in');

  if (route === 'POST /api/logout') {
    destroySession(s.token);
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict` });
  }

  if (route === 'POST /api/account/password') {
    const { current, password } = await readJson(req);
    if (!(await users.verify(s.user.username, current))) throw new HttpError(400, 'Current password is wrong');
    await users.update(s.user.username, { password }).catch((e) => {
      throw new HttpError(400, e.message);
    });
    destroyUserSessions(s.user.username, 'password changed', s.token);
    return send(res, 200, { ok: true });
  }

  // --- KVM use (any signed-in user)

  if (route === 'GET /api/kvms') {
    return send(res, 200, { kvms: kvms.all({ admin: s.user.admin }) });
  }

  let m = /^\/api\/kvms\/([a-z0-9-]+)(?:\/(status|power|move|rename))?$/.exec(pathname);
  const kvmId = m?.[1];
  const action = m?.[2];

  if (m && action === 'status' && req.method === 'GET') {
    const k = kvms.get(kvmId);
    if (!k) throw new HttpError(404, 'No such KVM');
    const retry = new URL(req.url, 'http://x').searchParams.has('retry');
    try {
      const st = await kvms.status(kvmId, { retry });
      return send(res, 200, { id: kvmId, ok: true, device: st.device, ports: st.ports, consoles: kvms.bridgeCount(kvmId) });
    } catch (e) {
      const f = e.kvmFailure;
      return send(res, 200, { id: kvmId, ok: false, error: e.message, authFailed: !!f?.auth });
    }
  }

  if (m && action === 'power' && req.method === 'POST') {
    const { portId, op } = await readJson(req);
    if (!['on', 'off', 'cycle'].includes(op)) throw new HttpError(400, 'bad op');
    await kvms.power(kvmId, portId, op);
    log(`[${kvmId}] power ${op} port ${portId} by ${s.user.username}`);
    return send(res, 200, { ok: true });
  }

  // --- settings (administrators)

  if (!s.user.admin) throw new HttpError(403, 'Administrators only');
  const bad = (e) => {
    throw new HttpError(e.status ?? 400, e.message);
  };

  if (route === 'POST /api/kvms/probe') {
    const { host, port } = await readJson(req);
    if (!host) throw new HttpError(400, 'Enter the KVM host name or IP address');
    return send(res, 200, await probeKvm(String(host).trim(), Number(port) || 443).catch(bad));
  }

  if (route === 'POST /api/kvms') {
    return send(res, 200, await kvms.add(await readJson(req)).catch(bad));
  }

  if (m && !action && req.method === 'PUT') {
    return send(res, 200, await kvms.update(kvmId, await readJson(req)).catch(bad));
  }

  if (m && !action && req.method === 'DELETE') {
    await kvms.remove(kvmId).catch(bad);
    return send(res, 200, { ok: true });
  }

  if (m && action === 'rename' && req.method === 'POST') {
    const { portId, name } = await readJson(req);
    if (typeof portId !== 'string' || typeof name !== 'string') throw new HttpError(400, 'portId and name required');
    const port = await kvms.renamePort(kvmId, portId, name.trim()).catch((e) => {
      throw new HttpError(e.status ?? (e instanceof PortRenameError ? 400 : 502), e.message);
    });
    return send(res, 200, { port });
  }

  if (m && action === 'move' && req.method === 'POST') {
    const { dir } = await readJson(req);
    kvms.move(kvmId, Number(dir));
    return send(res, 200, { kvms: kvms.all({ admin: true }) });
  }

  if (route === 'GET /api/users') {
    return send(res, 200, { users: users.all(), me: s.user.username });
  }

  if (route === 'POST /api/users') {
    const { username, password, admin } = await readJson(req);
    const u = await users.add({ username, password, admin }).catch(bad);
    log(`user ${u.username} added by ${s.user.username}`);
    return send(res, 200, { user: u });
  }

  m = /^\/api\/users\/([^/]+)$/.exec(pathname);
  if (m) {
    const name = decodeURIComponent(m[1]);
    if (req.method === 'PUT') {
      const { password, admin } = await readJson(req);
      if (name.toLowerCase() === s.user.username.toLowerCase() && admin === false) {
        throw new HttpError(400, 'You cannot remove your own administrator rights');
      }
      const u = await users.update(name, { password: password || undefined, admin }).catch(bad);
      if (password) destroyUserSessions(name, 'password changed', s.token);
      return send(res, 200, { user: u });
    }
    if (req.method === 'DELETE') {
      if (name.toLowerCase() === s.user.username.toLowerCase()) throw new HttpError(400, 'You cannot delete your own account');
      users.remove(name);
      destroyUserSessions(name, 'account removed');
      log(`user ${name} removed by ${s.user.username}`);
      return send(res, 200, { ok: true });
    }
  }

  throw new HttpError(404, 'not found');
}

// -------------------------------------------------------------- server

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url.pathname);
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname);
    send(res, 405, 'method not allowed');
  } catch (e) {
    if (!(e instanceof HttpError)) log(`error ${req.method} ${url.pathname}: ${e.stack ?? e}`);
    if (!res.headersSent) send(res, e instanceof HttpError ? e.status : 502, { error: e.message });
    else res.destroy();
  }
}

const useTls = config.tlsCert && config.tlsKey;
const server = useTls
  ? https.createServer({ cert: fs.readFileSync(config.tlsCert), key: fs.readFileSync(config.tlsKey) }, handler)
  : http.createServer(handler);

const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1 << 20 });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const s = url.pathname === '/ws/console' && sameOrigin(req) ? getSession(req) : null;
  const portId = url.searchParams.get('port');
  const k = kvms.get(url.searchParams.get('kvm') ?? '');
  if (!s || !k || !portId) {
    socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return;
  }
  let web;
  try {
    web = await kvms.session(k.id);
  } catch (e) {
    socket.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n\r\n${e.message}`);
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const bridge = new ConsoleBridge(ws, {
      host: k.host,
      port: k.port,
      certSha256: k.certSha256,
      sessionId: web.sessionId,
      portId,
      log: (msg) => log(`[${k.id} ${s.user.username} ${portId}] ${msg}`),
    });
    s.bridges.add(bridge);
    kvms.addBridge(k.id, bridge);
    bridge.on('closed', () => s.bridges.delete(bridge));
    bridge.start();
  });
});

server.listen(config.listenPort, config.listenHost, () => {
  log(`KXGate ${versionString} on ${useTls ? 'https' : 'http'}://${config.listenHost}:${server.address().port}`);
  log(`data directory: ${config.dataDir}`);
  if (users.empty) log('no accounts yet: open the web UI to create the first administrator');
  for (const k of kvms.list) log(`  KVM ${k.id}: ${k.name} (${k.host}:${k.port})`);
  if (!useTls) log('note: serving plain HTTP; set TLS_CERT/TLS_KEY (or use a reverse proxy) before exposing beyond localhost');
});

async function shutdown() {
  log('shutting down, logging out of the KVMs');
  await kvms.shutdown();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
