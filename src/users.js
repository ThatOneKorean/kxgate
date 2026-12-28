// Web UI accounts. These are separate from the KVMs' own accounts: the
// gateway signs in to each KVM with the login stored for it on the Settings
// page.

import { hashPassword, verifyPassword } from './store.js';

const FILE = 'users.json';
export const MIN_PASSWORD = 8;

export class Users {
  constructor(store) {
    this.store = store;
    this.list = store.read(FILE, { users: [] }).users;
  }

  #save() {
    this.store.write(FILE, { users: this.list });
  }

  get empty() {
    return this.list.length === 0;
  }

  find(username) {
    const u = String(username ?? '').toLowerCase();
    return this.list.find((x) => x.username.toLowerCase() === u);
  }

  public(u) {
    return { username: u.username, admin: !!u.admin, created: u.created };
  }

  all() {
    return this.list.map((u) => this.public(u));
  }

  static validate(username, password) {
    if (typeof username !== 'string' || !/^[A-Za-z0-9._@-]{1,64}$/.test(username)) {
      throw new Error('Username may use letters, digits and . _ @ - (up to 64 characters)');
    }
    if (password !== undefined) Users.validatePassword(password);
  }

  static validatePassword(password) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
      throw new Error(`Password must be at least ${MIN_PASSWORD} characters`);
    }
  }

  async verify(username, password) {
    const u = this.find(username);
    const ok = await verifyPassword(String(password ?? ''), u?.hash);
    return ok && u ? u : null;
  }

  async add({ username, password, admin }) {
    Users.validate(username, password);
    if (this.find(username)) throw new Error('That username is taken');
    const u = { username, hash: await hashPassword(password), admin: !!admin, created: new Date().toISOString() };
    this.list.push(u);
    this.#save();
    return this.public(u);
  }

  async update(username, { password, admin }) {
    const u = this.find(username);
    if (!u) throw new Error('No such user');
    if (admin === false && u.admin && this.list.filter((x) => x.admin).length === 1) {
      throw new Error('At least one administrator is required');
    }
    if (password !== undefined) {
      Users.validatePassword(password);
      u.hash = await hashPassword(password);
    }
    if (admin !== undefined) u.admin = !!admin;
    this.#save();
    return this.public(u);
  }

  remove(username) {
    const u = this.find(username);
    if (!u) throw new Error('No such user');
    if (u.admin && this.list.filter((x) => x.admin).length === 1) throw new Error('At least one administrator is required');
    this.list = this.list.filter((x) => x !== u);
    this.#save();
  }
}
