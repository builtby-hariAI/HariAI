// Built by Hari - MIT License
'use strict';
// Version migration: pure steps N -> N+1. Newer-than-known versions are refused (never downgraded silently).
// The input is not mutated.
//
// v1 (legacy): { version:1, role:'solo'|'hub'|'satellite', hubId?, tailscale?:bool, lan?:bool, sync?:bool|string[],
//                brain?:'claude'|'local'|'home'|'key'|'none', logDays?, update?:'stable'|'beta' }
const P = require('./profile');

const STEPS = {
  1(o) {
    const n = P.defaults();
    n.role = { solo: 'standalone', hub: 'hub', satellite: 'connected' }[o.role] || 'standalone';
    if (n.role === 'connected' && o.hubId) n.hub = { id: String(o.hubId), tailscaleName: null, lanAddress: null };
    n.transports = { tailscale: o.tailscale !== false, lan: o.lan === true };
    // Legacy `sync: true` meant the old everyday items. Personality is a newer, separate opt-in: never inferred.
    if (o.sync === true) { n.sync = P.allSync(true); n.sync.personality = false; }
    else if (Array.isArray(o.sync)) for (const k of o.sync) if (P.SYNC_ITEMS.includes(k)) n.sync[k] = true;
    const b = { claude: 'claude-cli', local: 'local', home: 'home', key: 'own-key', none: 'none' }[o.brain] || 'none';
    n.brain.primary = b;
    if (b === 'local') n.brain.localModelEnabled = true;
    if (b === 'own-key') n.brain.keyRef = 'default';
    if (Number.isInteger(o.logDays)) n.privacy.logDays = Math.max(0, Math.min(P.LOG_DAYS_MAX, o.logDays));
    if (o.update === 'beta') n.updates.channel = 'beta';
    if (n.role === 'standalone') { n.sync = P.allSync(false); if (n.brain.primary === 'home') n.brain.primary = 'none'; }
    if (n.role === 'connected' && !n.hub) n.role = 'standalone', n.sync = P.allSync(false); // legacy satellite that never learned its hub
    return n;
  },
};

// migrate(profile) -> { profile, from, to, steps }. Throws on unknown or future versions.
function migrate(input) {
  if (!input || typeof input !== 'object') throw new Error('profile must be an object');
  let v = input.version;
  if (!Number.isInteger(v) || v < 1) throw new Error('profile has no valid version');
  if (v > P.PROFILE_VERSION) throw new Error('profile version ' + v + ' is newer than this app understands (' + P.PROFILE_VERSION + '); update the app');
  const from = v; let cur = P.clone(input);
  while (v < P.PROFILE_VERSION) { cur = STEPS[v](cur); cur.version = ++v; }
  return { profile: cur, from, to: v, steps: v - from };
}

module.exports = { migrate };
