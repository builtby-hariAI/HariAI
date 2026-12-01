// Built by Hari - MIT License
'use strict';
// Decision engine: profile + detected capabilities + peers -> what each app turns on. Pure; no I/O.
//
// caps: { os: 'win32'|'darwin'|'linux', ramGb, gpu: {vramGb}|null, tailscaleUp, lanAvailable,
//         claudeCliLoggedIn, keyPresent, hasVoice, gameModeActive }
// peers: see conflicts.js (+ brainServing?: bool on the hub peer)
const { detectConflicts } = require('./conflicts');

const localModelCapable = (c) => (c.ramGb || 0) >= 16 || ((c.ramGb || 0) >= 8 && !!c.gpu && (c.gpu.vramGb || 0) >= 4);

function decide(profile, caps = {}, peers = []) {
  const c = { tailscaleUp: false, lanAvailable: false, claudeCliLoggedIn: false, keyPresent: false, hasVoice: true, gameModeActive: false, ...caps };
  const role = profile.role;
  const conflicts = detectConflicts(profile, peers, c);
  const cards = []; const warnings = [];

  const tsUsable = profile.transports.tailscale && c.tailscaleUp === true;
  const lanUsable = profile.transports.lan && c.lanAvailable === true;
  const remote = role !== 'standalone' && (tsUsable || lanUsable);

  // Is the hub reachable (connected devices only)?
  let hubReachable = false;
  if (role === 'connected' && profile.hub) {
    const hp = peers.find((p) => p && p.id === profile.hub.id);
    const route = (tsUsable && !!profile.hub.tailscaleName) || (lanUsable && !!profile.hub.lanAddress);
    hubReachable = !!hp && hp.online !== false && route && (hp.role == null || hp.role === 'hub');
  }
  const hubPeer = role === 'connected' && profile.hub ? peers.find((p) => p && p.id === profile.hub.id) : null;
  const hubBrainOk = hubReachable && !(hubPeer && hubPeer.brainServing === false);

  // Game Mode
  const gm = c.gameModeActive ? profile.gameMode.behavior : 'ignore';
  // Game Mode (pause or light) holds ONLY this device's local AI: the local model and on-device voice processing.
  // Hub chat and Claude-routed requests (claude-cli, own key) stay allowed. Pause and light behave the same here.
  const localHeld = gm === 'pause' || gm === 'light';
  const localAllowedNow = !localHeld;

  // Which brains are usable right now
  const usable = {
    'claude-cli': !!c.claudeCliLoggedIn,
    'own-key': !!c.keyPresent && !!profile.brain.keyRef,
    local: profile.brain.localModelEnabled && localModelCapable(c) && localAllowedNow,
    home: role === 'connected' && hubBrainOk,
    none: false,
  };
  const order = [profile.brain.primary, profile.brain.fallback].filter(Boolean);
  const chosen = order.find((k) => usable[k]) || null;
  const brain = { use: chosen, via: chosen === 'home' ? 'hub' : chosen ? 'this-device' : null, reason: chosen ? (chosen === order[0] ? 'primary' : 'fallback') : 'none-available' };

  // Mode
  let mode = role;
  if (role === 'connected' && !hubReachable) {
    const localOk = order.some((k) => k !== 'home' && usable[k]);
    mode = localOk ? 'local-fallback' : 'read-only';
  }
  const queueWrites = mode === 'local-fallback' || mode === 'read-only';

  // Services
  const syncItems = Object.keys(profile.sync).filter((k) => profile.sync[k]);
  // While Game Mode holds local AI, a hub refuses home-brain requests that would use its local model; Claude-routed ones are served.
  const hubServesBrain = role === 'hub' && remote && order.some((k) => k !== 'home' && usable[k] && !(localHeld && k === 'local'));
  const services = {
    syncServer: role === 'hub' && remote && syncItems.length > 0,
    syncClient: role === 'connected' && hubReachable && syncItems.length > 0,
    homeBrainServer: hubServesBrain,
    homeBrainClient: role === 'connected' && hubReachable && order.includes('home'),
    localModel: profile.brain.localModelEnabled && localModelCapable(c) && localAllowedNow && order.includes('local'),
    claudeCli: order.includes('claude-cli') && usable['claude-cli'],
    ownKeyBrain: order.includes('own-key') && usable['own-key'],
    nearby: tsUsable || lanUsable,
    pcManager: profile.pcManager.enabled && c.os === 'win32',
    gameModeWatcher: profile.gameMode.behavior !== 'ignore',
    updater: true,
    logRotation: profile.privacy.logDays > 0,
  };
  // A model the hub serves only counts when it is the chosen local brain.
  if (!order.includes('local')) services.localModel = false;

  // Listeners: never 0.0.0.0. Loopback always; remote binds only on an allowed, up transport.
  const listeners = [{ name: 'local-api', bind: 'loopback' }];
  const remoteBinds = [];
  if (tsUsable) remoteBinds.push('tailscale');
  if (lanUsable) remoteBinds.push('lan');
  if (role === 'hub' && remote) {
    for (const b of remoteBinds) {
      listeners.push({ name: 'pairing', bind: b });
      if (services.syncServer) listeners.push({ name: 'sync', bind: b });
      if (services.homeBrainServer) listeners.push({ name: 'home-brain', bind: b });
    }
  }
  if (services.nearby && profile.transports.lan && lanUsable) listeners.push({ name: 'nearby', bind: 'lan' });

  // Hidden UI
  const hidden = [];
  if (role !== 'hub') hidden.push('hub-admin', 'home-brain-status');
  if (role === 'standalone') hidden.push('sync-settings', 'peer-list');
  if (!order.includes('claude-cli')) hidden.push('claude-login');
  if (!order.includes('own-key')) hidden.push('api-key');
  if (!profile.brain.localModelEnabled) hidden.push('local-model-picker');
  if (!services.pcManager) hidden.push('pc-manager');
  if (profile.gameMode.behavior === 'ignore') hidden.push('game-mode-status');
  if (!profile.sync.personality) hidden.push('personality-sync');

  // Cards, in the spec order: add_model, add_tailscale, add_voice, paused_game_mode, then extras.
  if (!chosen && !(role === 'connected' && order.includes('home') && hubBrainOk)) cards.push('add_model');
  if (!tsUsable && !lanUsable) cards.push('add_tailscale');
  if (c.hasVoice === false) cards.push('add_voice');
  if (localHeld && profile.brain.localModelEnabled) cards.push('paused_game_mode'); // local AI is held, say so
  if (role === 'connected' && !hubReachable) cards.push('hub_offline');
  if (order.includes('claude-cli') && !c.claudeCliLoggedIn) cards.push('claude_login');
  if (order.includes('own-key') && !c.keyPresent) cards.push('add_key');
  if (profile.brain.localModelEnabled && !localModelCapable(c)) cards.push('low_hardware');
  if (profile.brain.localModelEnabled && localModelCapable(c) && !profile.brain.localModel) cards.push('pick_model');
  if (conflicts.some((x) => x.severity === 'error')) cards.push('fix_setup_conflict');

  // Personality: only on the hub unless sync.personality is on (and encryption is validated elsewhere).
  const personality = !profile.sync.personality ? (role === 'connected' ? 'ask-hub' : 'local')
    : role === 'standalone' ? 'local' : role === 'hub' ? 'hub-source' : 'synced';

  if (role === 'hub' && order[0] === 'home') warnings.push('home brain is meaningless on a hub; using fallback');
  if (c.gameModeActive && localHeld) warnings.push('game mode ' + gm + ': local model stopped, cloud or hub chat still available');

  return {
    mode, queueWrites, localAiHeld: localHeld,
    services, listeners, hidden, cards,
    brain, sync: { items: services.syncServer || services.syncClient ? syncItems : [], active: services.syncServer || services.syncClient },
    personality, hubReachable, conflicts, warnings,
  };
}

module.exports = { decide, localModelCapable };
