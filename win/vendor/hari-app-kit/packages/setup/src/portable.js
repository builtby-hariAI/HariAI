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

// Default-deny: EVERY profile field except the device identity (set by the importer), the daily-check flag and the
// profile version counts as sensitive. That covers who this device talks to (role, hub, transports, sync), the
// update channel, encryption and log retention, the brain (primary, fallback, local model, keyRef), Game Mode and
// PC Manager. Returns the names of the sections that differ from the device's current profile.
const COSMETIC = new Set(['device', 'version']);
function sensitiveChanges(cur, next) {
  const out = [];
  for (const k of new Set([...Object.keys(cur), ...Object.keys(next)])) {
    if (COSMETIC.has(k)) continue;
    if (k === 'updates') {
      const c = cur.updates || {}; const n = next.updates || {};
      if (c.channel !== n.channel) out.push('updates.channel');
      const { daily: _d1, channel: _c1, ...cr } = c; const { daily: _d2, channel: _c2, ...nr } = n;
      if (canonical(cr) !== canonical(nr)) out.push('updates');
    } else if (canonical(cur[k] === undefined ? null : cur[k]) !== canonical(next[k] === undefined ? null : next[k])) out.push(k);
  }
  return out;
}

class ImportError extends Error { constructor(code, message, errors) { super(message); this.code = code; this.errors = errors; } }

// device: { id, name?, kind? } this device. role: optional override ('hub' | 'connected' | 'standalone').
// Default: a hub's setup lands as 'connected' pointing at that hub; others keep their role.
// current: this device's existing profile (default: factory defaults). confirm(changes) -> boolean is the user's yes.
// Anything that changes role, hub, transports or sync (who this device talks to / sends data to) needs BOTH a valid
// pairing-key HMAC and a confirm. An unsigned bundle may only change cosmetic settings (those equal to `current`
// for the sensitive fields), so a forged bundle can never point a device at an attacker hub.
function importSetup(bundle, { device, role, pairKey, requireHmac = false, current, confirm } = {}) {
  if (!bundle || bundle.format !== FORMAT) throw new ImportError('bad_format', 'not a Hari setup bundle');
  if (bundle.formatVersion !== FORMAT_VERSION) throw new ImportError('bad_format_version', 'unsupported bundle format version');
  if (!device || !device.id) throw new ImportError('no_device', 'importing device identity is required');
  const { sha256, hmac: mac, ...body } = bundle;
  const text = canonical(body);
  if (sha(text) !== sha256) throw new ImportError('bad_hash', 'bundle was altered or damaged');
  const signed = Boolean(mac && pairKey);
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
  // An unsigned bundle is judged against the device's REAL profile: with no `current` it would be compared with factory
  // defaults and could silently reset a connected device. So `current` is required unless the bundle is signed.
  if (!signed && (!current || typeof current !== 'object')) throw new ImportError('current_required', 'the current profile of this device is required to import an unsigned setup');
  const changes = sensitiveChanges(current || P.defaults(), p);
  if (changes.length) {
    if (!signed) throw new ImportError('signature_required', 'an unsigned setup cannot change anything but cosmetic settings; it would change: ' + changes.join(', '), changes);
    if (typeof confirm !== 'function' || confirm(changes) !== true) throw new ImportError('confirm_required', 'the user must confirm: ' + changes.join(', '), changes);
  }
  return { profile: p, warnings: v.warnings, changes };
}

module.exports = { exportSetup, importSetup, ImportError, canonical };
