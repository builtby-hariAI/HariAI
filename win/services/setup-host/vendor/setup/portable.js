// Built by Hari - MIT License
'use strict';
// Export/import so a setup can be copied to another device over an already-paired (authenticated, encrypted)
// channel. The bundle never carries the device identity, secrets or key material. It carries an integrity hash,
// and an HMAC when both sides hold the pairing key (so a bundle cannot be altered in transit or forged).
const crypto = require('node:crypto');
const P = require('./profile');
const { migrate } = require('./migrate');
const { validate } = require('./validate');

const FORMAT = 'hari-setup';
const FORMAT_VERSION = 1;

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest('hex');

// self: this device's reachable identity { id, tailscaleName?, lanAddress? }. Needed so the target knows who the hub is.
function exportSetup(profile, { self, pairKey } = {}) {
  const p = P.clone(profile);
  const hub = p.role === 'hub'
    ? (self && self.id ? { id: self.id, tailscaleName: self.tailscaleName || null, lanAddress: self.lanAddress || null } : null)
    : p.hub;
  const portable = { ...p, device: { id: null, name: null, kind: null }, hub, sourceRole: p.role };
  delete portable.version;
  const body = { format: FORMAT, formatVersion: FORMAT_VERSION, profileVersion: P.PROFILE_VERSION, profile: portable };
  const text = canonical(body);
  const out = { ...body, sha256: sha(text) };
  if (pairKey) out.hmac = hmac(pairKey, text);
  return out;
}

class ImportError extends Error { constructor(code, message, errors) { super(message); this.code = code; this.errors = errors; } }

// device: { id, name?, kind? } this device. role: optional override ('hub' | 'connected' | 'standalone').
// Default: a hub's setup lands as 'connected' pointing at that hub; others keep their role.
function importSetup(bundle, { device, role, pairKey, requireHmac = false } = {}) {
  if (!bundle || bundle.format !== FORMAT) throw new ImportError('bad_format', 'not a Hari setup bundle');
  if (bundle.formatVersion !== FORMAT_VERSION) throw new ImportError('bad_format_version', 'unsupported bundle format version');
  if (!device || !device.id) throw new ImportError('no_device', 'importing device identity is required');
  const { sha256, hmac: mac, ...body } = bundle;
  const text = canonical(body);
  if (sha(text) !== sha256) throw new ImportError('bad_hash', 'bundle was altered or damaged');
  if (mac || requireHmac || pairKey) {
    if (!mac || !pairKey) throw new ImportError('bad_signature', 'bundle is not signed with the pairing key');
    const a = Buffer.from(hmac(pairKey, text)); const b = Buffer.from(String(mac));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new ImportError('bad_signature', 'bundle signature does not match the pairing key');
  }
  const { sourceRole, ...rest } = body.profile;
  const src = { ...rest, version: body.profileVersion };
  const { profile } = migrate(src);
  const p = profile;
  p.device = { id: device.id, name: device.name || null, kind: device.kind || null };

  const target = role || (sourceRole === 'hub' ? 'connected' : sourceRole);
  if (!P.ROLES.includes(target)) throw new ImportError('bad_role', 'unknown role');
  const hub = p.hub; p.role = target;
  if (target === 'hub') p.hub = null;
  else if (target === 'standalone') { p.hub = null; p.sync = P.allSync(false); }
  else p.hub = hub;
  if (target === 'connected' && hub && hub.id === device.id) throw new ImportError('self_hub', 'a device cannot be its own hub when connected');
  // Brains that depend on a hub make no sense without one.
  if (target !== 'connected') {
    if (p.brain.primary === 'home') { p.brain.primary = p.brain.fallback || 'none'; p.brain.fallback = null; }
    if (p.brain.fallback === 'home') p.brain.fallback = null;
  }
  if (p.brain.fallback && p.brain.fallback === p.brain.primary) p.brain.fallback = null;

  const v = validate(p);
  if (!v.ok) throw new ImportError('invalid_profile', 'imported setup does not fit this device', v.errors);
  return { profile: p, warnings: v.warnings };
}

module.exports = { exportSetup, importSetup, ImportError, canonical };
