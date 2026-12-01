// Built by Hari - MIT License
'use strict';
// Device roles and capability cards.
//  hub        holds the sensitive data (memory, notes, personality profile, history) and serves the
//             home brain. Hari's hub is his Mac; for a friend, their own PC is the hub.
//  satellite  caches only what it needs; unpairing it wipes that cache.
// A role is only ever decided from LOCAL records (this device's setting, the role the person recorded
// for each peer when pairing); nothing a peer sends can set or change it.
// Role choice: Settings can force 'hub' or 'satellite'; 'auto' means the first device is the hub,
// a device that pairs into an existing one joins as a satellite, and a device whose name matches a
// configured hub name (e.g. Hari's config lists his Mac) is always the hub. Any device works alone.
const ROLES = ['hub', 'satellite'];
const SETTINGS = ['auto', ...ROLES];

// Chosen explicitly, else by hub-name hint, else the auto role stored by the pairing flow.
function effectiveRole({ setting, auto }, deviceName, hubNames = []) {
  if (ROLES.includes(setting)) return setting;
  const n = String(deviceName || '').toLowerCase();
  if (hubNames.some((h) => h && n.includes(String(h).toLowerCase()))) return 'hub';
  return auto === 'satellite' ? 'satellite' : 'hub';
}

// Sensitive data only flows between a hub and a satellite (or two hubs the person set up);
// never satellite to satellite.
const sensitiveAllowed = (selfRole, peerRole) => !(selfRole === 'satellite' && peerRole === 'satellite');

// What can this device do, and what is missing?
// have: {tailscale, model, voice, peers} booleans; undefined means "unknown", which is not shown as missing.
// peers: [{name, role, capabilities}] of paired devices; a hub that has a model offers the home brain.
function describeCapabilities({ role, have = {}, peers = [] }) {
  const ids = []; const missing = [];
  const add = (id, ok, card) => { if (ok) ids.push(id); else if (ok === false) missing.push({ id, ...card }); };
  // 'brain' is the wire name (caps-r features); 'model' the older local name.
  const hub = peers.find((p) => p.role === 'hub' && (p.capabilities || []).some((c) => c === 'model' || c === 'brain'));
  add('tailscale', have.tailscale, { title: 'Connect your devices', why: 'Tailscale is not running, so other devices cannot reach this one.', action: 'install_tailscale' });
  if (have.model === false && hub) {
    ids.push('home-brain');
  } else add('model', have.model, { title: 'Add an AI model', why: 'No model is installed on this device.', action: 'add_model' });
  add('voice', have.voice, { title: 'Add voice', why: 'Voice input and output are not set up.', action: 'add_voice' });
  if (have.peers === false || (have.peers === undefined && !peers.length)) {
    missing.push({ id: 'peers', title: 'Pair another device', why: 'This device works alone. Pair a second device to share memory and notes.', action: 'pair_device' });
  } else ids.push('peers');
  if (role === 'satellite' && !peers.some((p) => p.role === 'hub')) {
    missing.push({ id: 'hub', title: 'Choose a hub', why: 'A satellite needs a hub to hold your memory and notes.', action: 'choose_hub' });
  }
  return { role, have: ids, missing };
}

module.exports = { ROLES, SETTINGS, effectiveRole, sensitiveAllowed, describeCapabilities };
