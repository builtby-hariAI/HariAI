// Built by Hari - MIT License
'use strict';
/**
 * The app's setup profile (@hari/setup, vendored under vendor/hari-app-kit). Read at startup from <userData>/setup-profile.json.
 * No file yet = first run: the "friend" preset (this PC is the hub, local model) is used in memory only, and needsSetup() is true so the
 * window opens the setup wizard. The wizard saves the real profile through the setup host (then reload()). HARIAI_PRESET=hari|friend
 * on first start counts as a chosen setup and is saved. apply('hari'|'friend') saves too. Nothing here touches the network.
 */
const fs = require('node:fs');
const path = require('node:path');
const setup = require('../vendor/hari-app-kit/packages/setup/src');

const FILE = 'setup-profile.json';
const FLAVOR_SAVED = 'flavor.json';
const PRESETS_OK = ['hari', 'friend'];
const FLAVOR_FILE = path.join(__dirname, '..', 'build-flavor.json');

/** The preset baked into this build, or null (missing/unreadable/unknown value = no flavour). */
function bakedFlavor(file = FLAVOR_FILE) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return PRESETS_OK.includes(j && j.preset) ? j.preset : null; } catch { return null; }
}

/**
 * Which installer this install started as. Written once (<dataDir>/flavor.json) from the shipped build-flavor.json, then the saved
 * value wins, so an auto-update to the public installer can never turn Hari's build into a friend build (or the other way round).
 * A missing/unknown shipped flavour is not saved (a later build may still set one); the answer is then 'friend'.
 */
function persistedFlavor(dataDir, flavorFile) {
  const f = path.join(dataDir, FLAVOR_SAVED);
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j && PRESETS_OK.includes(j.flavor)) return j.flavor; } catch { /* none yet */ }
  const baked = bakedFlavor(flavorFile);
  if (!baked) return 'friend';
  try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f, JSON.stringify({ flavor: baked }) + '\n'); } catch { /* read-only disk: use it in memory */ }
  return baked;
}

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

function createProfileStore({ dataDir, env = process.env, flavorFile }) {
  const file = path.join(dataDir, FILE);
  const flavor = persistedFlavor(dataDir, flavorFile);
  let profile = null; let source = 'file'; let needs = false;
  const r = setup.loadProfile(file);
  if (r.profile) { profile = r.profile; if (r.migrated) setup.saveProfile(file, profile); }
  else {
    const chosen = PRESETS_OK.includes(String(env.HARIAI_PRESET));
    const want = chosen ? String(env.HARIAI_PRESET) : flavor;
    profile = withHub(setup.preset(want, { deviceKind: 'pc' })); source = 'preset:' + want + (r.reason && r.reason !== 'missing' ? ' (' + r.reason + ')' : '');
    if (chosen) { try { setup.saveProfile(file, profile); } catch { /* read-only disk: keep it in memory */ } }
    else needs = true; // nobody has set this PC up yet: the window shows the setup wizard
  }
  return {
    file, flavor: () => flavor, get: () => profile, source: () => source, brainOrder: () => brainOrder(profile),
    /** True until a setup profile has been saved (first run). */
    needsSetup: () => needs,
    /** Read the file again after the setup wizard saved it. Returns the profile, or null when there is still no valid file. */
    reload() {
      const x = setup.loadProfile(file);
      if (!x.profile) return null;
      profile = x.profile; source = 'file'; needs = false;
      return profile;
    },
    /** Select a preset ('hari' | 'friend'); keeps this PC's device id/name. Returns the new profile. */
    apply(name, { hub } = {}) {
      const next = withHub(setup.preset(name, { deviceKind: 'pc' }), hub);
      next.device = { ...next.device, id: profile.device.id, name: profile.device.name };
      setup.saveProfile(file, next); profile = next; source = 'preset:' + name; needs = false;
      return profile;
    },
  };
}

module.exports = { createProfileStore, brainOrder, bakedFlavor, persistedFlavor, FILE };
