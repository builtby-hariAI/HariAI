// Built by Hari - MIT License
'use strict';
// Paired-device store for hub control. It IS the brain's DeviceStore (same file <dataDir>/brain/devices.json, same format as the
// Swift hub; addDerived/verify with the Tailscale node live there), plus rotation and revoke (= unpair).
const crypto = require('node:crypto');
const { DeviceStore } = require('../devices');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

class ControlDevices extends DeviceStore {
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
