// Built by Hari - MIT License
'use strict';
// In-memory fs.promises subset with fault injection, for crash and Windows-retry simulations.
//   fs.crashAfterBytes = n  : the nth byte written through any handle succeeds, then the "process dies" (throws Crash)
//   fs.crashAtOp = n        : the nth mutating op (open for write, rename, copyFile, unlink, truncate) throws Crash first
//   fs.fail(op, code, times): the next `times` calls of op throw an error with that code (EBUSY, EPERM, ...)
const path = require('node:path');

class Crash extends Error { constructor() { super('simulated crash'); this.code = 'CRASH'; } }
const err = (code, p) => Object.assign(new Error(`${code}: ${p}`), { code });

class MemFs {
  constructor(clock = Date.now) {
    this.files = new Map(); this.clock = clock;
    this.crashAfterBytes = Infinity; this.crashAtOp = Infinity; this.ops = 0; this.failures = new Map(); this.calls = {};
    this.promises = this;
  }
  fail(op, code, times) { this.failures.set(op, { code, times }); }
  _k(p) { return path.resolve(p); }
  _enter(op, mutating) {
    this.calls[op] = (this.calls[op] || 0) + 1;
    const f = this.failures.get(op);
    if (f && f.times > 0) { f.times--; throw err(f.code, op); }
    if (mutating && this.ops++ >= this.crashAtOp) throw new Crash();
  }
  _isDir(k) { for (const f of this.files.keys()) if (f.startsWith(k + path.sep)) return true; return false; }
  _put(k, data) { this.files.set(k, { data, mtimeMs: this.clock() }); }
  async mkdir() {}
  async open(p, flags = 'r') {
    const k = this._k(p);
    const write = flags !== 'r';
    this._enter('open', write);
    const exists = this.files.has(k);
    if (flags === 'r') { if (!exists) throw err(this._isDir(k) ? 'EISDIR' : 'ENOENT', p); }
    if (flags === 'wx' && exists) throw err('EEXIST', p);
    if (flags === 'w' || flags === 'wx' || (flags === 'a' && !exists)) this._put(k, Buffer.alloc(0));
    const self = this;
    const w = async (buf) => {
      buf = Buffer.from(buf);
      const room = self.crashAfterBytes;
      const take = Math.min(buf.length, room);
      const f = self.files.get(k);
      f.data = Buffer.concat([f.data, buf.subarray(0, take)]); f.mtimeMs = self.clock();
      self.crashAfterBytes = room - take;
      if (take < buf.length) throw new Crash();
    };
    return { write: w, writeFile: w, sync: async () => {}, close: async () => {} };
  }
  async readFile(p, enc) {
    this._enter('readFile', false);
    const f = this.files.get(this._k(p)); if (!f) throw err('ENOENT', p);
    return enc ? f.data.toString(enc) : Buffer.from(f.data);
  }
  async stat(p) {
    this._enter('stat', false);
    const f = this.files.get(this._k(p)); if (!f) throw err('ENOENT', p);
    return { size: f.data.length, mtimeMs: f.mtimeMs };
  }
  async readdir(d) {
    const k = this._k(d); const out = new Set();
    for (const f of this.files.keys()) if (path.dirname(f) === k) out.add(path.basename(f));
    return [...out];
  }
  async rename(a, b) {
    this._enter('rename', true);
    const f = this.files.get(this._k(a)); if (!f) throw err('ENOENT', a);
    this.files.delete(this._k(a)); this.files.set(this._k(b), f);
  }
  async copyFile(a, b) {
    this._enter('copyFile', true);
    const f = this.files.get(this._k(a)); if (!f) throw err('ENOENT', a);
    this._put(this._k(b), Buffer.from(f.data));
  }
  async unlink(p) {
    this._enter('unlink', true);
    if (!this.files.delete(this._k(p))) throw err('ENOENT', p);
  }
  async truncate(p, n) {
    this._enter('truncate', true);
    const f = this.files.get(this._k(p)); if (!f) throw err('ENOENT', p);
    f.data = f.data.subarray(0, n);
  }
  async utimes(p, a, m) { const f = this.files.get(this._k(p)); if (!f) throw err('ENOENT', p); f.mtimeMs = +m; }
  // test helpers
  text(p) { const f = this.files.get(this._k(p)); return f ? f.data.toString('utf8') : null; }
  set(p, data, mtimeMs) { this.files.set(this._k(p), { data: Buffer.from(data), mtimeMs: mtimeMs ?? this.clock() }); }
}
module.exports = { MemFs, Crash };
