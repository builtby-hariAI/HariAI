// Built by Hari - MIT License
'use strict';
// The paired-hub record: who the hub is, so a different machine on the tailnet can never stand in for it.
// File: <dataDir>/hubclient/hub.json (no secrets). The token is in the secrets store under `hub-token`.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_PORT = 47822;
const TOKEN = 'hub-token';

class HubRecordStore {
  constructor(dataDir, secrets) {
    this.dir = path.join(dataDir, 'hubclient');
    this.file = path.join(this.dir, 'hub.json');
    this.secrets = secrets;
  }
  load() {
    try {
      const r = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return r && typeof r === 'object' ? r : null;
    } catch { return null; }
  }
  token() { return this.secrets.get(TOKEN); }
  // rec: {name, tailscaleName?, lanAddress?, port?, scheme?, stableId?, loginName?, deviceId?}
  save(rec, token) {
    fs.mkdirSync(this.dir, { recursive: true });
    const clean = {
      name: String(rec.name || 'hub').slice(0, 40), tailscaleName: rec.tailscaleName || null, lanAddress: rec.lanAddress || null,
      port: Number(rec.port) || DEFAULT_PORT, scheme: rec.scheme === 'https' ? 'https' : 'http', stableId: rec.stableId || null,
      loginName: rec.loginName || null, deviceId: rec.deviceId || null, pairedAt: rec.pairedAt || Date.now(),
    };
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2));
    fs.renameSync(tmp, this.file);
    if (token) this.secrets.set(TOKEN, token);
    return clean;
  }
  // Forget the hub on this device (unpair). Does not touch the hub's side.
  clear() { try { fs.unlinkSync(this.file); } catch { /* absent */ } this.secrets.delete(TOKEN); }
}

module.exports = { HubRecordStore, DEFAULT_PORT };
