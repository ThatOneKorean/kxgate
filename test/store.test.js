import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, hashPassword, verifyPassword } from '../src/store.js';
import { Users } from '../src/users.js';
import { normFingerprint } from '../src/kvms.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kxgate-test-'));

test('store encrypts and decrypts secrets, and creates a private key file', () => {
  const dir = tmp();
  const s = new Store(dir);
  const blob = s.encrypt('hunter2 ünïcode');
  assert.match(blob, /^v1:/);
  assert.ok(!blob.includes('hunter2'));
  assert.equal(s.decrypt(blob), 'hunter2 ünïcode');
  assert.notEqual(s.encrypt('x'), s.encrypt('x'), 'random IV per secret');
  assert.equal(fs.statSync(path.join(dir, 'secret.key')).mode & 0o077, 0);
  // Same directory, same key.
  assert.equal(new Store(dir).decrypt(blob), 'hunter2 ünïcode');
  // Another key cannot decrypt it.
  assert.throws(() => new Store(tmp()).decrypt(blob));
});

test('store rejects tampered secrets', () => {
  const s = new Store(tmp());
  const blob = s.encrypt('secret');
  const b = Buffer.from(blob.slice(3), 'base64');
  b[b.length - 1] ^= 1;
  assert.throws(() => s.decrypt(`v1:${b.toString('base64')}`));
});

test('store writes JSON atomically with private permissions', () => {
  const dir = tmp();
  const s = new Store(dir);
  assert.deepEqual(s.read('x.json', { a: [] }), { a: [] });
  s.write('x.json', { a: [1] });
  assert.deepEqual(s.read('x.json', {}), { a: [1] });
  assert.equal(fs.statSync(path.join(dir, 'x.json')).mode & 0o077, 0);
});

test('password hashing', async () => {
  const h = await hashPassword('correct horse');
  assert.match(h, /^scrypt\$/);
  assert.equal(await verifyPassword('correct horse', h), true);
  assert.equal(await verifyPassword('wrong horse', h), false);
  assert.equal(await verifyPassword('anything', undefined), false);
});

test('users: add, verify, roles and last-admin protection', async () => {
  const u = new Users(new Store(tmp()));
  assert.equal(u.empty, true);
  await assert.rejects(u.add({ username: 'bad name', password: 'longenough' }), /Username/);
  await assert.rejects(u.add({ username: 'admin', password: 'short' }), /at least 8/);
  await u.add({ username: 'admin', password: 'admin-pass', admin: true });
  await assert.rejects(u.add({ username: 'ADMIN', password: 'admin-pass' }), /taken/);
  await u.add({ username: 'viewer', password: 'viewer-pass' });
  assert.equal((await u.verify('Admin', 'admin-pass'))?.username, 'admin');
  assert.equal(await u.verify('admin', 'nope'), null);
  assert.equal(await u.verify('ghost', 'admin-pass'), null);
  assert.throws(() => u.remove('admin'), /administrator is required/);
  await assert.rejects(u.update('admin', { admin: false }), /administrator is required/);
  await u.update('viewer', { password: 'new-viewer-pass' });
  assert.ok(await u.verify('viewer', 'new-viewer-pass'));
  assert.ok(!JSON.stringify(u.all()).includes('scrypt'), 'hashes are never exposed');
  u.remove('viewer');
  assert.deepEqual(
    u.all().map((x) => x.username),
    ['admin'],
  );
});

test('certificate fingerprints are normalised', () => {
  const hex = 'ab'.repeat(32);
  assert.equal(normFingerprint(hex), 'AB:'.repeat(31) + 'AB');
  assert.equal(normFingerprint('AB:'.repeat(31) + 'AB'), 'AB:'.repeat(31) + 'AB');
  assert.equal(normFingerprint('abcd'), '');
  assert.equal(normFingerprint(undefined), '');
});
