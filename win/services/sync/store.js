// Built by Hari - MIT License
'use strict';
// Device identity, paired peers and per-peer sync base state, kept in <dataDir>/sync/.
// Pair keys live in the OS keychain adapter when one works (see keychain.js); otherwise peers.json
// holds them, written with owner-only permissions. peers.json is never synced.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function restrict(file) {
  try {
    if (process.platform === 'win32') execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`], { stdio: 'ignore' });
    else fs.chmodSync(file, 0o600);
  } catch { /* best effort */ }
}

const ACCOUNT = (id) => `pair:${id}`;

class Store {
  constructor(dataDir, deviceName, { keychain = null } = {}) {
    this.keychain = keychain;
    this.dir = path.join(dataDir, 'sync');
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, 'peers.json');
    this.deviceName = deviceName;
    this.data = this._load();
    if (!this.data.self) this._freshIdentity();
    else if (deviceName && deviceName !== this.data.self.name) { this.data.self.name = deviceName; this._save(); }
    if (!this.data.role) { this.data.role = { setting: 'auto', auto: 'hub' }; this._save(); }
    this._migrateKeys();
  }
  // Move any plain-file pair keys into the keychain once one is available.
  _migrateKeys() {
    if (!this.keychain) return;
    let changed = false;
    for (const p of Object.values(this.data.peers)) {
      if (p.pairKey && this._toKeychain(p.id, p.pairKey)) { delete p.pairKey; changed = true; }
    }
    if (changed) this._save();
  }
  _toKeychain(id, key) {
    try { this.keychain.set(ACCOUNT(id), key); return this.keychain.get(ACCOUNT(id)) === key; } catch { return false; }
  }
  _pairKey(p) {
    if (p.pairKey) return p.pairKey;
    if (!this.keychain) return null;
    try { return this.keychain.get(ACCOUNT(p.id)); } catch { return null; }
  }
  get keyStorage() { return this.keychain ? this.keychain.name : 'file'; }
  _freshIdentity() {
    const id = crypto.randomBytes(16).toString('hex');
    this.data.self = { id, name: this.deviceName || `HariAI-${id.slice(0, 4)}` };
    this.data.role = { setting: 'auto', auto: 'hub' };
    this._save();
  }
  // Only a missing file means "new device". Any other read problem (antivirus lock, EACCES, a torn write) is retried, then the
  // .bak is tried, and then we THROW: a new identity is never made over a file we could not read, and pairings are never cleared.
  _load() {
    const readOnce = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
    const sleep = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* none */ } };
    let last = null;
    for (let i = 0; i < 4; i++) {
      try { const d = readOnce(this.file); if (d && typeof d === 'object' && d.peers && typeof d.peers === 'object') return d; last = new Error('peers.json has the wrong shape'); }
      catch (e) { if (e.code === 'ENOENT') { last = null; break; } last = e; }
      if (i < 3) sleep(50 * (i + 1));
    }
    if (last === null) { // no file: first run, unless a .bak says otherwise
      try { return readOnce(this.file + '.bak'); } catch { return { self: null, peers: {} }; }
    }
    try { const d = readOnce(this.file + '.bak'); if (d && d.peers) { try { fs.copyFileSync(this.file, this.file + '.corrupt-' + Date.now()); } catch { /* keep going */ } return d; } } catch { /* no usable backup */ }
    const err = new Error('sync_store_unreadable: ' + (last && last.message)); err.code = 'sync_store_unreadable'; throw err;
  }
  _save() {
    const first = !fs.existsSync(this.file);
    const tmp = this.file + '.tmp';
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeSync(fd, JSON.stringify(this.data, null, 2)); try { fs.fsyncSync(fd); } catch { /* best effort */ } } finally { fs.closeSync(fd); }
    if (!first) { try { fs.copyFileSync(this.file, this.file + '.bak'); } catch { /* best effort */ } }
    fs.renameSync(tmp, this.file);
    if (first) restrict(this.file); // icacls once per file, not on every save
  }
  get self() { return this.data.self; }
  // Peers with a queued wipe/unpair notice are hidden: they are no longer paired, we only keep the key to deliver it.
  listPeers() {
    return Object.values(this.data.peers).filter((p) => !p.pending).map((p) => ({ id: p.id, name: p.name, host: p.host || null, port: p.port || null,
      pairedAt: p.pairedAt, lastSync: p.lastSync || null, role: p.role || null, capabilities: p.caps || [], protocolVersion: p.proto || 1 }));
  }
  // Returns the peer record with its pair key resolved (from the keychain or the file).
  getPeer(id) {
    const p = this.data.peers[id];
    return p ? { ...p, pairKey: this._pairKey(p) } : null;
  }
  addPeer(p) {
    const { pairKey, ...rest } = p;
    const cur = { ...this.data.peers[p.id], ...rest };
    if (pairKey) { if (this.keychain && this._toKeychain(p.id, pairKey)) delete cur.pairKey; else cur.pairKey = pairKey; }
    this.data.peers[p.id] = cur; this._save();
  }
  setPending(id, kind) {
    const p = this.data.peers[id];
    if (p) { p.pending = kind; if (!p.pendingSince) p.pendingSince = new Date().toISOString(); this._save(); }
  }
  // Queued wipe/unpair notices, for the Settings list. A wipe stays here until it is delivered or the person cancels it.
  pendingList() { return this.pending().map((p) => ({ id: p.id, name: p.name, kind: p.pending, since: p.pendingSince || null, hasAddress: !!(p.host && p.port) })); }
  pending() { return Object.keys(this.data.peers).filter((id) => this.data.peers[id].pending).map((id) => this.getPeer(id)); }
  touchPeer(id, patch) { if (this.data.peers[id]) { Object.assign(this.data.peers[id], patch); this._save(); } }
  // Unpair + forget: removes the key and the sync base state for that peer.
  removePeer(id) {
    delete this.data.peers[id]; this._save();
    if (this.keychain) { try { this.keychain.delete(ACCOUNT(id)); } catch { /* best effort */ } }
    try { fs.unlinkSync(this._baseFile(id)); } catch { /* none */ }
  }
  forgetAll() {
    for (const id of Object.keys(this.data.peers)) this.removePeer(id);
    this.data = { self: null, peers: {} };
    try { fs.unlinkSync(this.file + '.bak'); } catch { /* none */ }
    this._freshIdentity(); // the running service keeps working with a new identity and role
  }
  _baseFile(id) { return path.join(this.dir, `base-${id.replace(/[^0-9a-f]/g, '')}.json`); }
  getBase(id) { try { return JSON.parse(fs.readFileSync(this._baseFile(id), 'utf8')); } catch { return {}; } }
  setBase(id, base) { fs.writeFileSync(this._baseFile(id), JSON.stringify(base)); }
}

module.exports = { Store };
