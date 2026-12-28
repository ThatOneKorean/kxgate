// KVMs added on the Settings page, and the gateway's logins to them.
//
// Each KVM has one device login (stored encrypted) that the gateway uses on
// behalf of every web UI user. The web session is opened when someone first
// needs that KVM, kept alive while it is in use, and closed after it has been
// idle for a while with no console open.
//
// A KVM that rejects the stored credentials is not retried automatically:
// the KX II locks accounts after repeated failures.

import { KxWebSession } from './kx/web.js';
import { connectLegacyTls } from './kx/tls.js';

const FILE = 'kvms.json';
const IDLE_MS = 10 * 60_000;
const NET_RETRY_MS = 30_000;

function slug(s) {
  return (
    String(s)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'kvm'
  );
}

export function normFingerprint(fp) {
  const hex = String(fp ?? '')
    .replace(/[^0-9a-f]/gi, '')
    .toUpperCase();
  return hex.length === 64 ? hex.match(/../g).join(':') : '';
}

/** Connect to a KVM, read its certificate and close again. */
export async function probeKvm(host, port = 443) {
  const sock = await Promise.race([
    connectLegacyTls(host, port),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`No answer from ${host}:${port}`)), 8000)),
  ]);
  const cert = sock.getPeerCertificate();
  const out = {
    host,
    port,
    protocol: sock.getProtocol(),
    cipher: sock.getCipher()?.name,
    fingerprint: cert.fingerprint256,
    subject: [cert.subject?.CN, cert.subject?.O].filter(Boolean).join(', '),
    issuer: [cert.issuer?.CN, cert.issuer?.O].filter(Boolean).join(', '),
    validFrom: cert.valid_from,
    validTo: cert.valid_to,
  };
  sock.destroy();
  return out;
}

export class KvmManager {
  constructor(store, log) {
    this.store = store;
    this.log = log;
    this.list = store.read(FILE, { kvms: [] }).kvms;
    /** id -> { web, loginP, lastUsed, failure, bridges:Set } */
    this.state = new Map();
    this.timer = setInterval(() => this.#tick(), 60_000);
    this.timer.unref();
  }

  #save() {
    this.store.write(FILE, { kvms: this.list });
  }

  get(id) {
    return this.list.find((k) => k.id === id);
  }

  #st(id) {
    let s = this.state.get(id);
    if (!s) this.state.set(id, (s = { web: null, loginP: null, lastUsed: 0, failure: null, bridges: new Set() }));
    return s;
  }

  /** What the browser may see about a KVM (never the password). */
  public(k, { admin = false } = {}) {
    const base = { id: k.id, name: k.name, host: k.host, port: k.port };
    if (!admin) return base;
    return { ...base, username: k.username, certSha256: k.certSha256, hasPassword: !!k.password, added: k.added };
  }

  all(opts) {
    return this.list.map((k) => this.public(k, opts));
  }

  // ------------------------------------------------------------ editing

  #clean(input, existing) {
    const name = String(input.name ?? existing?.name ?? '').trim();
    const host = String(input.host ?? existing?.host ?? '').trim();
    const port = Number(input.port ?? existing?.port ?? 443);
    const username = String(input.username ?? existing?.username ?? '').trim();
    const certSha256 = normFingerprint(input.certSha256 ?? existing?.certSha256);
    if (!host || !/^[A-Za-z0-9.:[\]-]{1,253}$/.test(host)) throw new Error('Enter the KVM host name or IP address');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be 1–65535');
    if (!username) throw new Error('Enter the KVM username');
    if (!certSha256) throw new Error('Fetch and confirm the KVM certificate first');
    let password;
    if (typeof input.password === 'string' && input.password !== '') password = input.password;
    else if (existing) password = this.store.decrypt(existing.password);
    else throw new Error('Enter the KVM password');
    return { name: name || host, host, port, username, password, certSha256 };
  }

  /** Sign in with these settings and read the status, without saving anything. */
  async test(cfg) {
    const web = new KxWebSession(cfg);
    try {
      await web.login(cfg.username, cfg.password);
      const st = await web.status();
      return { device: st.device, ports: st.ports.length };
    } finally {
      await web.logout();
    }
  }

  async add(input) {
    const c = this.#clean(input);
    const result = await this.test(c);
    let id = slug(input.name || c.name);
    for (let i = 2; this.get(id) || id === 'probe'; i++) id = `${slug(c.name)}-${i}`;
    const k = { id, ...c, password: this.store.encrypt(c.password), added: new Date().toISOString() };
    this.list.push(k);
    this.#save();
    this.log(`[${id}] added ${c.host}:${c.port}`);
    return { kvm: this.public(k, { admin: true }), ...result };
  }

  async update(id, input) {
    const k = this.get(id);
    if (!k) throw new Error('No such KVM');
    const c = this.#clean(input, k);
    const changedLink =
      c.host !== k.host || c.port !== k.port || c.username !== k.username || c.certSha256 !== k.certSha256 || input.password;
    const result = changedLink ? await this.test(c) : {};
    if (changedLink) await this.disconnect(id, 'KVM settings changed');
    Object.assign(k, c, { password: this.store.encrypt(c.password) });
    this.#save();
    this.#st(id).failure = null;
    this.log(`[${id}] updated`);
    return { kvm: this.public(k, { admin: true }), ...result };
  }

  async remove(id) {
    if (!this.get(id)) throw new Error('No such KVM');
    await this.disconnect(id, 'KVM removed');
    this.list = this.list.filter((k) => k.id !== id);
    this.state.delete(id);
    this.#save();
    this.log(`[${id}] removed`);
  }

  move(id, dir) {
    const i = this.list.findIndex((k) => k.id === id);
    const j = i + (dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= this.list.length) return;
    [this.list[i], this.list[j]] = [this.list[j], this.list[i]];
    this.#save();
  }

  // ------------------------------------------------------------ sessions

  /** A signed-in web session for this KVM, logging in if needed. */
  async session(id, { retry = false } = {}) {
    const k = this.get(id);
    if (!k) throw Object.assign(new Error('No such KVM'), { status: 404 });
    const s = this.#st(id);
    s.lastUsed = Date.now();
    if (s.web?.sessionId) return s.web;
    if (s.loginP) return s.loginP;
    if (s.failure && !retry) {
      const wait = s.failure.auth ? Infinity : NET_RETRY_MS - (Date.now() - s.failure.at);
      if (wait > 0) throw Object.assign(new Error(s.failure.message), { kvmFailure: s.failure });
    }
    s.loginP = (async () => {
      const web = new KxWebSession(k);
      try {
        await web.login(k.username, this.store.decrypt(k.password));
        s.web = web;
        s.failure = null;
        this.log(`[${id}] signed in as ${k.username}`);
        return web;
      } catch (e) {
        // A reply from the device means it rejected the login itself.
        const auth = !/respond|ECONN|EHOST|ENET|ETIMEDOUT|socket|fingerprint|TLS/i.test(e.message);
        s.failure = { message: e.message, auth, at: Date.now() };
        this.log(`[${id}] sign-in failed: ${e.message}`);
        throw Object.assign(e, { kvmFailure: s.failure });
      } finally {
        s.loginP = null;
      }
    })();
    return s.loginP;
  }

  #drop(id) {
    const s = this.state.get(id);
    if (!s?.web) return;
    const web = s.web;
    s.web = null;
    web.logout().catch(() => {});
  }

  async status(id, opts) {
    let web = await this.session(id, opts);
    let st = await web.status();
    if (!st.alive) {
      this.log(`[${id}] KVM web session expired, signing in again`);
      this.state.get(id).web = null;
      web = await this.session(id);
      st = await web.status();
    }
    return st;
  }

  async power(id, portId, op) {
    const web = await this.session(id);
    await web.powerOp(String(portId), op);
  }

  async renamePort(id, portId, name) {
    const web = await this.session(id);
    const st = await web.status();
    const port = st.ports.find((p) => p.id === String(portId));
    if (!port) throw Object.assign(new Error('No such port'), { status: 404 });
    const before = port.name;
    const now = await web.renamePort(port, name);
    this.log(`[${id}] renamed port ${port.number} "${before}" to "${now.name}"`);
    return now;
  }

  addBridge(id, bridge) {
    const s = this.#st(id);
    s.bridges.add(bridge);
    bridge.on('closed', () => {
      s.bridges.delete(bridge);
      s.lastUsed = Date.now();
    });
  }

  bridgeCount(id) {
    return this.state.get(id)?.bridges.size ?? 0;
  }

  async disconnect(id, reason) {
    const s = this.state.get(id);
    if (!s) return;
    for (const b of s.bridges) b.close(reason);
    const web = s.web;
    s.web = null;
    if (web) {
      await web.logout();
      this.log(`[${id}] signed out`);
    }
  }

  async #tick() {
    for (const [id, s] of this.state) {
      if (!s.web) continue;
      if (s.bridges.size === 0 && Date.now() - s.lastUsed > IDLE_MS) {
        this.log(`[${id}] idle, signing out of the KVM`);
        this.#drop(id);
        continue;
      }
      try {
        if (!(await s.web.keepAlive())) {
          this.log(`[${id}] KVM ended the web session`);
          s.web = null;
        }
      } catch (e) {
        this.log(`[${id}] keepalive error: ${e.message}`);
      }
    }
  }

  async shutdown() {
    clearInterval(this.timer);
    await Promise.allSettled([...this.state.keys()].map((id) => this.disconnect(id, 'gateway shutting down')));
  }
}
