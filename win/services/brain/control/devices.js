// Built by Hari - MIT License
'use strict';
// Paired-device store for hub control. Same file as the brain's (<dataDir>/brain/devices.json, same format as the
// Swift hub): only a SHA-256 of each token is kept. Adds: tokens derived at pairing, the Tailscale node a device paired
// from, rotation, and revoke (= unpair). Extends the brain's DeviceStore so the existing /api/chat auth keeps working.
const crypto = require('node:crypto');
const { DeviceStore } = require('../devices');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const cleanName = (n) => String(n || 'phone').replace(/[^\w .-]/g, '').slice(0, 40) || 'phone';

class ControlDevices extends DeviceStore {
  /** Commit-then-reveal pairing: the token was derived on both sides and never crossed the wire. */
  addDerived(token, name, node = null, now = Date.now()) {
    const id = crypto.randomBytes(8).toString('hex');
    this.data.devices[id] = { id, name: cleanName(name), hash: sha(token), pairedAt: now, ...(node ? { node: String(node) } : {}) };
    this._save();
    return id;
  }
  verify(token) {
    const d = super.verify(token);
    if (!d) return null;
    const rec = this.data.devices[d.id];
    return { ...d, node: rec && rec.node ? rec.node : null };
  }
  /** New random token for an existing device; the old one stops working at once. Returns the one-time token. */
  rotate(id) {
    const d = this.data.devices[id];
    if (!d) return null;
    const token = crypto.randomBytes(32).toString('base64url');
    d.hash = sha(token); d.rotatedAt = Date.now();
    this._save();
    return token;
  }
  /** Unpair: the record, and so the token, is gone. */
  revoke(id) { return this.remove(id); }
}
module.exports = { ControlDevices };
