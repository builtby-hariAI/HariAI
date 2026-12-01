// Built by Hari - MIT License
'use strict';
// The setup profile: shape, constants, defaults and the two presets. Pure data, no I/O, no secrets,
// no personal data (identity fields are filled at pairing time, never shipped in a preset).

const PROFILE_VERSION = 2;
const ROLES = ['hub', 'connected', 'standalone'];
const BRAINS = ['claude-cli', 'own-key', 'local', 'home', 'none'];
const SYNC_ITEMS = ['memory', 'notes', 'settings', 'chatHistory', 'personality'];
const GAME_MODES = ['pause', 'light', 'ignore'];
const CHANNELS = ['stable', 'beta'];
const LOG_DAYS_MAX = 365;

const clone = (o) => JSON.parse(JSON.stringify(o));
const allSync = (v) => Object.fromEntries(SYNC_ITEMS.map((k) => [k, v]));

// Voice is never always-on: no preset or default carries any listening option; the mic is used only when the user starts it (push-to-talk, hotkey, tap).
// The only keys a profile may carry. Unknown keys are rejected by validate().
function defaults() {
  return {
    version: PROFILE_VERSION,
    device: { id: null, name: null, kind: null },   // kind: 'pc' | 'mac' | 'phone' | null
    role: 'standalone',
    hub: null,                                       // { id, tailscaleName, lanAddress } of the hub; null when standalone or when this device is the hub
    transports: { tailscale: true, lan: false },
    sync: allSync(false),
    brain: { primary: 'none', fallback: null, localModelEnabled: false, localModel: null, keyRef: null },
    gameMode: { behavior: 'pause' },                 // pause and light both hold only the LOCAL AI (local model, on-device voice); hub chat and Claude-routed requests continue | ignore
    pcManager: { enabled: true },
    privacy: { logDays: 30, encryption: true },
    updates: { channel: 'stable', daily: true },
  };
}

// "Hari's setup": Mac mini is the hub, the PC is a connected device (still a full citizen: Game Mode,
// PC Manager, local AI once enabled). Sync everything incl. personality. Claude CLI first and on by default. Local models off until enabled.
function hariPreset(deviceKind = 'pc') {
  const p = defaults();
  p.device.kind = deviceKind;
  p.role = deviceKind === 'mac' ? 'hub' : 'connected';
  p.sync = allSync(true);
  // Claude (the logged-in `claude -p` CLI, never an API key) is always the default brain, enabled and first.
  // Order: claude-cli, then the hub (home), then local only if the user enables it later.
  p.brain = deviceKind === 'mac'
    ? { primary: 'claude-cli', fallback: null, localModelEnabled: false, localModel: null, keyRef: null }
    : { primary: 'claude-cli', fallback: 'home', localModelEnabled: false, localModel: null, keyRef: null };
  p.updates = { channel: 'beta', daily: true };
  return p;
}

// "Friend simple": this PC is the hub, nothing syncs, Claude off, local model picker (model chosen later).
function friendPreset() {
  const p = defaults();
  p.device.kind = 'pc';
  p.role = 'hub';
  p.brain = { primary: 'local', fallback: null, localModelEnabled: true, localModel: null, keyRef: null };
  return p;
}

const PRESETS = { hari: hariPreset, friend: friendPreset };
function preset(name, opts = {}) {
  const f = PRESETS[name];
  if (!f) throw new Error('unknown preset: ' + name);
  return f(opts.deviceKind);
}

module.exports = { PROFILE_VERSION, ROLES, BRAINS, SYNC_ITEMS, GAME_MODES, CHANNELS, LOG_DAYS_MAX, defaults, preset, hariPreset, friendPreset, clone, allSync };
