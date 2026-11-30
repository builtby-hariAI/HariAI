// Built by Hari - MIT License
'use strict';
/**
 * The app's setup profile (@hari/setup, vendored under vendor/hari-app-kit). Read at startup from <userData>/setup-profile.json.
 * No file yet: the "friend" preset (this PC is the hub, local model) is used and saved. The "hari" preset (Mac mini hub, this PC
 * connected, Claude CLI fallback) is selectable with apply('hari') or HARIAI_PRESET=hari on first start. Nothing here touches the network.
 */
const path = require('node:path');
const setup = require('../vendor/hari-app-kit/packages/setup/src');

const FILE = 'setup-profile.json';
const PRESETS_OK = ['hari', 'friend'];

/** Brain order for this profile: hub first when connected, then claude-cli, then local only if enabled. */
function brainOrder(p) {
  const b = p.brain || {};
  const order = [];
  if (p.role === 'connected' || b.primary === 'home' || b.fallback === 'home') order.push('hub');
  for (const id of [b.primary, b.fallback]) if (id === 'claude-cli' && !order.includes(id)) order.push(id);
  if (b.localModelEnabled || b.primary === 'local') order.push('local');
  return [...new Set(order)];
}

/** A connected preset needs a hub record; until this PC is paired with the real one it points at a placeholder (hubclient treats it as unpaired). */
function withHub(p, hub) { if (p.role === 'connected' && !p.hub) p.hub = hub || { id: 'unpaired-hub', tailscaleName: null, lanAddress: null }; return p; }

function createProfileStore({ dataDir, env = process.env }) {
  const file = path.join(dataDir, FILE);
  let profile = null; let source = 'file';
  const r = setup.loadProfile(file);
  if (r.profile) { profile = r.profile; if (r.migrated) setup.saveProfile(file, profile); }
  else {
    const want = PRESETS_OK.includes(String(env.HARIAI_PRESET)) ? String(env.HARIAI_PRESET) : 'friend';
    profile = withHub(setup.preset(want, { deviceKind: 'pc' })); source = 'preset:' + want + (r.reason && r.reason !== 'missing' ? ' (' + r.reason + ')' : '');
    try { setup.saveProfile(file, profile); } catch { /* read-only disk: keep it in memory */ }
  }
  return {
    file, get: () => profile, source: () => source, brainOrder: () => brainOrder(profile),
    /** Select a preset ('hari' | 'friend'); keeps this PC's device id/name. Returns the new profile. */
    apply(name, { hub } = {}) {
      const next = withHub(setup.preset(name, { deviceKind: 'pc' }), hub);
      next.device = { ...next.device, id: profile.device.id, name: profile.device.name };
      setup.saveProfile(file, next); profile = next; source = 'preset:' + name;
      return profile;
    },
  };
}

module.exports = { createProfileStore, brainOrder, FILE };
