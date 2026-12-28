// Client for the KX II / Dominion LX web interface (GoAhead-Webs on :443).
//
// We use it for: logging in (which yields the pp_session_id that the console
// protocol authenticates with), listing ports and their status, power control
// and logging out. Everything else the old UI offers stays reachable through
// the device's own pages.

import https from 'node:https';
import tls from 'node:tls';
import { legacyTlsOptions, checkPin } from './tls.js';
import { version } from '../version.js';
import { buildRenameForm, PortRenameError } from './ports.js';

/** HTTPS agent that verifies the pinned certificate on every new TLS connection. */
class PinnedAgent extends https.Agent {
  constructor(opts, pin) {
    super(opts);
    this.pin = pin;
  }
  createConnection(options) {
    const sock = tls.connect({ ...options, ...legacyTlsOptions(options.host, options.port) });
    sock.once('secureConnect', () => {
      try {
        checkPin(sock, this.pin);
      } catch (e) {
        sock.destroy(e);
      }
    });
    return sock;
  }
}

export class KxWebSession {
  constructor({ host, port = 443, certSha256, timeout = 8000 } = {}) {
    this.timeout = timeout;
    this.host = host;
    this.port = port;
    this.certSha256 = certSha256;
    this.sessionId = null;
    this.username = null;
    this.agent = new PinnedAgent({ keepAlive: true, maxSockets: 2 }, certSha256);
  }

  request(path, { method = 'GET', body, headers = {}, timeout = this.timeout } = {}) {
    return new Promise((resolve, reject) => {
      const h = { 'User-Agent': `kxgate/${version}`, ...headers };
      if (this.sessionId) h.Cookie = `pp_session_id=${this.sessionId}`;
      if (body != null) {
        h['Content-Type'] = 'application/x-www-form-urlencoded';
        h['Content-Length'] = Buffer.byteLength(body);
      }
      const req = https.request({ host: this.host, port: this.port, path, method, headers: h, agent: this.agent }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      });
      req.setTimeout(timeout, () => req.destroy(new Error('KVM did not respond (is it powered on and reachable?)')));
      req.on('error', reject);
      if (body != null) req.write(body);
      req.end();
    });
  }

  async login(username, password) {
    this.sessionId = null;
    // Prime the device (it expects the login page to have been fetched).
    await this.request('/auth.asp');
    const form = new URLSearchParams({
      is_dotnet: '0',
      is_standalone_client: '0',
      login: username,
      password,
      action_login: 'Login',
    }).toString();
    const res = await this.request('/auth.asp', { method: 'POST', body: form });
    const cookies = [].concat(res.headers['set-cookie'] ?? []);
    const m = cookies.map((c) => /pp_session_id=([0-9A-Fa-f]+)/.exec(c)).find(Boolean);
    const loc = res.headers.location ?? '';
    if (res.status !== 302 || !m || /auth\.asp/.test(loc)) {
      const msg = /response_msg_begin(.*?)response_msg_end/s.exec(res.body)?.[1]?.trim();
      throw new Error(msg || 'Login failed (check username/password)');
    }
    this.sessionId = m[1];
    this.username = username;
    // Completes the login handshake on the device side.
    await this.request('/cookiecheck.asp');
    return this.sessionId;
  }

  adoptSession(sessionId, username) {
    this.sessionId = sessionId;
    this.username = username;
  }

  /** Returns { alive, device, ports } parsed from the sidebar update script. */
  async status() {
    const res = await this.request('/webs_cron.asp?_portsstatushash=full&_devicesstatushash=full&webs_job=sidebarupdates');
    const alive = (res.headers['eric-session'] ?? '').trim() !== 'no';
    if (!alive) return { alive: false, device: {}, ports: [] };
    return { alive: true, ...parseCron(res.body) };
  }

  async keepAlive() {
    const res = await this.request('/webs_cron.asp?webs_job=sidebarupdates');
    return (res.headers['eric-session'] ?? '').trim() !== 'no';
  }

  async powerOp(portId, op) {
    const q = new URLSearchParams({ webs_job: 'powerop', _power_op: op, _port_id: portId });
    return this.request(`/webs_cron.asp?${q}`);
  }

  /**
   * Rename a port (target) on the KVM, as Device Settings > Port Configuration
   * does. `port` is an entry from status().ports. Resolves once the KVM reports
   * the new name.
   */
  async renamePort(port, name) {
    if (!port.renamable) throw new PortRenameError('The KVM only allows renaming ports with a target (CIM) attached');
    const q = new URLSearchParams({ pnumber: String(port.number), _port_id: port.id, _port_subtype: port.type });
    const page = await this.request(`/port_edit.asp?${q}`);
    if (page.status !== 200) throw new Error(`KVM returned HTTP ${page.status} for the port settings page`);
    const body = buildRenameForm(page.body, port, name);
    const res = await this.request('/port_edit.asp', {
      method: 'POST',
      body,
      headers: { Referer: `https://${this.host}/port_edit.asp?${q}` },
    });
    const st = await this.status();
    const now = st.ports.find((p) => p.id === port.id);
    if (now?.name !== name) {
      const msg = /response_msg_begin(.*?)response_msg_end/s
        .exec(res.body)?.[1]
        ?.replace(/<[^>]*>/g, ' ')
        .trim();
      throw new Error(msg || `The KVM did not accept the new name (HTTP ${res.status})`);
    }
    return now;
  }

  async logout() {
    if (!this.sessionId) return;
    try {
      await this.request('/logout');
    } catch {
      /* best effort */
    }
    this.sessionId = null;
    this.agent.destroy();
  }
}

function decodeJsString(s) {
  return s.replace(/\\(.)/g, '$1');
}

/** Plain text from the device's HTML fragments (only ever shown as text). */
function stripHtml(s) {
  s = s.replace(/<br\s*\/?>/gi, '\n');
  // Repeat until stable, so nested fragments like "<<b>b>" can't leave a tag behind.
  for (let prev; prev !== s;) {
    prev = s;
    s = s.replace(/<[^<>]*>/g, '');
  }
  // Decode &amp; last, so "&amp;lt;" becomes "&lt;" rather than "<".
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Parse the JavaScript the device returns from webs_cron.asp without
 * evaluating it. We only pick out the calls we understand.
 */
export function parseCron(body) {
  const device = {};
  const panel = /updateSidebarPanel\('cron_device',\s*'((?:[^'\\]|\\.)*)'\)/.exec(body);
  if (panel) {
    for (const line of stripHtml(decodeJsString(panel[1])).split('\n')) {
      const m = /^\s*([^:]+):\s*(.*?)\s*$/.exec(line);
      if (m) device[m[1].trim()] = m[2];
    }
  }
  const users = /updateSidebarPanel\('cron_users',\s*'((?:[^'\\]|\\.)*)'\)/.exec(body);
  if (users) {
    device.users = stripHtml(decodeJsString(users[1]))
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => /\(.*\)/.test(s)); // "name (ip)" lines; the others are idle times
  }

  const ports = [];
  const re = /ports\.addPortNew\(((?:J\('[^']*',(?:'(?:[^'\\]|\\.)*'|-?\d+)\),?)+)\);/g;
  let m;
  while ((m = re.exec(body))) {
    const p = {};
    const fre = /J\('([^']*)',(?:'((?:[^'\\]|\\.)*)'|(-?\d+))\)/g;
    let f;
    while ((f = fre.exec(m[1]))) p[f[1]] = f[2] !== undefined ? decodeJsString(f[2]) : Number(f[3]);
    ports.push(p);
  }

  return {
    device,
    ports: ports
      .filter((p) => p.Class === 'KVM' && p.PortTypeHex !== 65536 /* the device itself */)
      .map((p) => ({
        id: p.PortId,
        name: p.Name,
        number: p.PortNumber,
        index: p.PortIndex,
        type: p.PortType,
        status: p.Status, // 1 = up (target powered / CIM present), 0 = down
        available: p.StatAvailable, // 0 = idle, otherwise busy/connected
        serial: p.SerialNo,
        outlets: p.AssociatedOutlets,
        connected: p.Status === 1 && p.PortType !== 'Not Available',
        connection: p.Connection ?? '',
        // The KVM's own port settings only allow editing ports with a CIM attached.
        renamable: p.Status !== 0 && p.PortType !== 'TierDevice' && p.PortType !== 'Not Available',
      })),
  };
}
