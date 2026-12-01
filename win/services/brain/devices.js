// Built by Hari - MIT License
'use strict';
// Paired phone/browser devices for the home brain. Only a SHA-256 hash of each device token is
// stored (<dataDir>/brain/devices.json, owner-only); the token itself lives on the phone.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const { writeFileAtomic } = require('../../ai/core/src/atomic');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function restrict(file) {
  try {
    if (process.platform === 'win32') execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`], { stdio: 'ignore' });
    else fs.chmodSync(file, 0o600);
  } catch { /* best effort */ }
}

const cleanName = (n) => String(n || 'phone').replace(/[^\w .-]/g, '').slice(0, 40) || 'phone';

class DeviceStore {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'brain');
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, 'devices.json');
    this.data = this._read();
  }
  // A torn or null file must not crash the app or lose the list: fall back to the last good copy (.bak), else an empty list.
  _read() {
    for (const f of [this.file, this.file + '.bak']) {
      try { const d = JSON.parse(fs.readFileSync(f, 'utf8')); if (d && typeof d === 'object' && d.devices && typeof d.devices === 'object' && !Array.isArray(d.devices)) return d; } catch { /* next */ }
    }
    return { devices: {} };
  }
  _save() {
    try { if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.bak'); } catch { /* best effort */ }
    writeFileAtomic(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    restrict(this.file);
  }
  // Returns the one-time token to hand to the device.
  add(name) {
    const token = crypto.randomBytes(32).toString('base64url');
    const id = crypto.randomBytes(8).toString('hex');
    this.data.devices[id] = { id, name: cleanName(name), hash: sha(token), pairedAt: Date.now() };
    this._save();
    return { id, token };
  }
  // Commit-then-reveal pairing: the token was derived on both sides from the key exchange and never crossed the wire.
  // `node` = the Tailscale stable node id the device paired from (absent when it paired locally).
  // `login` = the Tailscale user behind a `tailscale serve` request (bound at pair time, checked on every call).
  addDerived(token, name, node, login) {
    const id = crypto.randomBytes(8).toString('hex');
    this.data.devices[id] = { id, name: cleanName(name), hash: sha(token), pairedAt: Date.now(), ...(node ? { node: String(node) } : {}), ...(login ? { login: String(login) } : {}) };
    this._save();
    return id;
  }
  verify(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    const h = Buffer.from(sha(token));
    for (const d of Object.values(this.data.devices)) {
      if (crypto.timingSafeEqual(h, Buffer.from(d.hash))) { this._seen(d); return { id: d.id, name: d.name, node: d.node || null, login: d.login || null }; }
    }
    return null;
  }
  // "Last seen": the last time this device's token was used. Kept in memory and written at most once a minute (not on every call).
  _seen(d) {
    const t = Date.now();
    if (!d.lastSeen || t - d.lastSeen >= 60000) { d.lastSeen = t; try { this._save(); } catch { /* the list still works */ } }
  }
  list() { return Object.values(this.data.devices).map((d) => ({ id: d.id, name: d.name, pairedAt: d.pairedAt, lastSeen: d.lastSeen || null, node: d.node || null })); }
  remove(id) { const had = !!this.data.devices[id]; delete this.data.devices[id]; if (had) this._save(); return had; }
}

module.exports = { DeviceStore };
