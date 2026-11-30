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
    this.data = this._load();
    if (!this.data.self) {
      const id = crypto.randomBytes(16).toString('hex');
      this.data.self = { id, name: deviceName || `HariAI-${id.slice(0, 4)}` };
      this._save();
    } else if (deviceName && deviceName !== this.data.self.name) { this.data.self.name = deviceName; this._save(); }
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
  _load() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return { self: null, peers: {} }; } }
  _save() {
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    restrict(this.file);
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
    try { fs.unlinkSync(this.file); } catch { /* none */ }
  }
  _baseFile(id) { return path.join(this.dir, `base-${id.replace(/[^0-9a-f]/g, '')}.json`); }
  getBase(id) { try { return JSON.parse(fs.readFileSync(this._baseFile(id), 'utf8')); } catch { return {}; } }
  setBase(id, base) { fs.writeFileSync(this._baseFile(id), JSON.stringify(base)); }
}

module.exports = { Store };
