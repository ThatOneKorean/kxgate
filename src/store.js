// Persistent state in the data directory:
//
//   users.json   web UI accounts (scrypt password hashes)
//   kvms.json    KVMs added on the Settings page, with their device logins
//   secret.key   key that encrypts the stored KVM passwords (AES-256-GCM)
//
// Files are written atomically and readable only by the owner.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.key = this.#loadKey();
  }

  #file(name) {
    return path.join(this.dir, name);
  }

  #loadKey() {
    const env = process.env.KX_SECRET_KEY;
    if (env) {
      const k = Buffer.from(env, 'base64');
      if (k.length !== 32) throw new Error('KX_SECRET_KEY must be 32 bytes, base64-encoded');
      return k;
    }
    const f = this.#file('secret.key');
    const k = crypto.randomBytes(32);
    try {
      // 'wx' fails if the file exists, so two processes can't both create a key.
      fs.writeFileSync(f, k.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
      return k;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    return Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'base64');
  }

  read(name, fallback) {
    let text;
    try {
      text = fs.readFileSync(this.#file(name), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return structuredClone(fallback);
      throw e;
    }
    return JSON.parse(text);
  }

  write(name, value) {
    const f = this.#file(name);
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, f);
  }

  encrypt(text) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`;
  }

  decrypt(blob) {
    if (!blob) return '';
    const [v, data] = String(blob).split(':');
    if (v !== 'v1') throw new Error('unknown secret format');
    const b = Buffer.from(data, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
}

// ------------------------------------------------------------ passwords

const SCRYPT = { N: 16384, r: 8, p: 1, len: 32 };

function scrypt(password, salt, { N, r, p, len }) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, len, { N, r, p, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? reject(e) : resolve(k))),
  );
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    // Unknown user: spend the same time anyway so timing doesn't reveal it.
    await scrypt(password, 'x', SCRYPT);
    return false;
  }
  const [, N, r, p, salt, hash] = parts;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), { N: +N, r: +r, p: +p, len: want.length });
  return crypto.timingSafeEqual(got, want);
}
