// Built by Hari - MIT License
'use strict';
// Device identity, paired peers and per-peer sync base state, kept in <dataDir>/sync/.
// peers.json holds pair keys: it is written with owner-only permissions and never synced.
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

class Store {
  constructor(dataDir, deviceName) {
    this.dir = path.join(dataDir, 'sync');
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, 'peers.json');
    this.data = this._load();
    if (!this.data.self) {
      const id = crypto.randomBytes(16).toString('hex');
      this.data.self = { id, name: deviceName || `HariAI-${id.slice(0, 4)}` };
      this._save();
    } else if (deviceName && deviceName !== this.data.self.name) { this.data.self.name = deviceName; this._save(); }
  }
  _load() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return { self: null, peers: {} }; } }
  _save() {
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    restrict(this.file);
  }
  get self() { return this.data.self; }
  listPeers() { return Object.values(this.data.peers).map((p) => ({ id: p.id, name: p.name, host: p.host || null, port: p.port || null, pairedAt: p.pairedAt, lastSync: p.lastSync || null })); }
  getPeer(id) { return this.data.peers[id] || null; }
  addPeer(p) { this.data.peers[p.id] = { ...this.data.peers[p.id], ...p }; this._save(); }
  touchPeer(id, patch) { if (this.data.peers[id]) { Object.assign(this.data.peers[id], patch); this._save(); } }
  // Unpair + forget: removes the key and the sync base state for that peer.
  removePeer(id) { delete this.data.peers[id]; this._save(); try { fs.unlinkSync(this._baseFile(id)); } catch { /* none */ } }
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
