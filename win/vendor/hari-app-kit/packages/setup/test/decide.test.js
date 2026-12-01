// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src');

const PC = { os: 'win32', ramGb: 32, gpu: { vramGb: 12 }, tailscaleUp: true, lanAvailable: true, claudeCliLoggedIn: true, hasVoice: true };
const MAC = { os: 'darwin', ramGb: 16, gpu: null, tailscaleUp: true, lanAvailable: true, claudeCliLoggedIn: true, hasVoice: true };

const hariMac = () => { const p = S.preset('hari', { deviceKind: 'mac' }); p.device.id = 'mac'; return p; };
const hariPc = () => { const p = S.preset('hari', { deviceKind: 'pc' }); p.device.id = 'pc'; p.hub = { id: 'mac', tailscaleName: 'mac-mini', lanAddress: null }; return p; };
const friend = () => { const p = S.preset('friend'); p.device.id = 'fpc'; return p; };
const hubPeer = (o = {}) => ({ id: 'mac', role: 'hub', online: true, ...o });
const binds = (d, name) => d.listeners.filter((l) => l.name === name).map((l) => l.bind);

test('loopback local-api is always present and nothing ever binds all interfaces', () => {
  for (const [p, c] of [[hariMac(), MAC], [hariPc(), PC], [friend(), PC], [S.defaults(), PC]]) {
    const d = S.decide(p, c, [hubPeer()]);
    assert.ok(d.listeners.some((l) => l.name === 'local-api' && l.bind === 'loopback'));
    assert.ok(d.listeners.every((l) => ['loopback', 'tailscale', 'lan'].includes(l.bind)));
  }
});

test('Hari Mac hub: serves sync + home brain on Tailscale only (LAN is opt-in)', () => {
  const d = S.decide(hariMac(), MAC, [{ id: 'pc', role: 'connected', online: true }]);
  assert.equal(d.mode, 'hub');
  assert.equal(d.services.syncServer, true); assert.equal(d.services.homeBrainServer, true);
  assert.deepEqual(binds(d, 'sync'), ['tailscale']); assert.deepEqual(binds(d, 'home-brain'), ['tailscale']);
  assert.equal(d.services.localModel, false);
  assert.equal(d.services.pcManager, false);
  assert.equal(d.personality, 'hub-source');
  assert.equal(d.hidden.includes('hub-admin'), false);
});

test('LAN opt-in adds LAN listeners; without Tailscale up and LAN off the hub binds nothing remote', () => {
  const p = hariMac(); p.transports.lan = true;
  assert.deepEqual(binds(S.decide(p, MAC), 'sync').sort(), ['lan', 'tailscale']);
  const q = hariMac();
  const d = S.decide(q, { ...MAC, tailscaleUp: false });
  assert.deepEqual(binds(d, 'sync'), []); assert.equal(d.services.syncServer, false);
  assert.ok(d.cards.includes('add_tailscale'));
});

test('Hari PC connected: Claude CLI is the default brain; hub reachable but Claude logged out -> home brain; sync client, no remote listeners, still PC Manager + Game Mode', () => {
  const first = S.decide(hariPc(), PC, [hubPeer()]);
  assert.equal(first.brain.use, 'claude-cli'); assert.equal(first.brain.reason, 'primary');
  const d = S.decide(hariPc(), { ...PC, claudeCliLoggedIn: false }, [hubPeer()]);
  assert.equal(d.mode, 'connected'); assert.equal(d.hubReachable, true);
  assert.equal(d.brain.use, 'home'); assert.equal(d.brain.via, 'hub'); assert.equal(d.brain.reason, 'fallback');
  assert.equal(d.services.syncClient, true); assert.equal(d.services.syncServer, false); assert.equal(d.services.homeBrainServer, false);
  assert.equal(d.services.pcManager, true); assert.equal(d.services.gameModeWatcher, true);
  assert.equal(d.services.localModel, false);
  assert.deepEqual(binds(d, 'sync'), []);
  assert.equal(d.personality, 'synced');
  assert.ok(d.hidden.includes('hub-admin'));
});

test('Hari PC: local AI turns on only when enabled and hardware allows (full citizen)', () => {
  const p = hariPc(); p.brain.localModelEnabled = true; p.brain.localModel = 'm1'; p.brain.fallback = 'local';
  p.brain.primary = 'home';
  const d = S.decide(p, PC, [hubPeer()]);
  assert.equal(d.services.localModel, true);
  assert.equal(d.hidden.includes('local-model-picker'), false);
  const weak = S.decide(p, { ...PC, ramGb: 4, gpu: null }, [hubPeer()]);
  assert.equal(weak.services.localModel, false); assert.ok(weak.cards.includes('low_hardware'));
});

test('hub offline: connected PC falls back to local (Claude CLI), queues writes', () => {
  const d = S.decide(hariPc(), PC, [hubPeer({ online: false })]);
  assert.equal(d.mode, 'local-fallback'); assert.equal(d.queueWrites, true);
  assert.equal(d.brain.use, 'claude-cli'); assert.equal(d.brain.reason, 'primary');
  assert.equal(d.services.syncClient, false);
  assert.ok(d.cards.includes('hub_offline'));
  assert.ok(d.conflicts.some((c) => c.code === 'hub_offline'));
});

test('hub offline with no local brain: read-only', () => {
  const p = hariPc(); p.brain.fallback = null;
  const d = S.decide(p, { ...PC, claudeCliLoggedIn: false }, []);
  assert.equal(d.mode, 'read-only'); assert.equal(d.brain.use, null);
  assert.ok(d.cards.includes('add_model'));
  assert.ok(d.conflicts.some((c) => c.code === 'hub_unknown'));
});

test('hub up but its brain is not serving: connected uses Claude CLI, hub data still syncs', () => {
  const d = S.decide(hariPc(), PC, [hubPeer({ brainServing: false })]);
  assert.equal(d.mode, 'connected'); assert.equal(d.brain.use, 'claude-cli'); assert.equal(d.services.syncClient, true);
});

test('hub peer reachable only through a transport that is down -> not reachable', () => {
  const d = S.decide(hariPc(), { ...PC, tailscaleUp: false }, [hubPeer()]);
  assert.equal(d.hubReachable, false); assert.notEqual(d.mode, 'connected');
});

test('Friend simple: PC is hub, nothing syncs, Claude off, local model picker shown', () => {
  const d = S.decide(friend(), PC, []);
  assert.equal(d.mode, 'hub');
  assert.equal(d.services.syncServer, false); assert.equal(d.services.syncClient, false);
  assert.equal(d.services.claudeCli, false); assert.ok(d.hidden.includes('claude-login'));
  assert.equal(d.hidden.includes('local-model-picker'), false);
  assert.equal(d.services.localModel, true); assert.equal(d.brain.use, 'local');
  assert.ok(d.cards.includes('pick_model'));
  assert.equal(d.personality, 'local');
  assert.ok(d.hidden.includes('personality-sync'));
});

test('Friend simple on weak PC: low_hardware and add_model cards, no local model', () => {
  const d = S.decide(friend(), { ...PC, ramGb: 6, gpu: null }, []);
  assert.equal(d.services.localModel, false); assert.equal(d.brain.use, null);
  assert.ok(d.cards.includes('low_hardware')); assert.ok(d.cards.includes('add_model'));
});

test('standalone: loopback only, sync/peer UI hidden', () => {
  const p = S.defaults(); p.brain.primary = 'claude-cli';
  const d = S.decide(p, PC);
  assert.equal(d.mode, 'standalone');
  assert.deepEqual(d.listeners, [{ name: 'local-api', bind: 'loopback' }]);
  assert.ok(d.hidden.includes('sync-settings') && d.hidden.includes('peer-list'));
  assert.equal(d.services.syncServer, false);
});

test('Game Mode pause holds only LOCAL AI: Claude-routed brain and hub serving continue', () => {
  const d = S.decide(hariMac(), { ...MAC, gameModeActive: true }, []);
  assert.equal(d.brain.use, 'claude-cli'); assert.equal(d.localAiHeld, true);
  assert.equal(d.services.homeBrainServer, true); assert.equal(d.services.claudeCli, true);
});
test('Game Mode pause with only a local model: no brain, held card shown, hub stops serving', () => {
  const p = friend(); p.gameMode.behavior = 'pause';
  const d = S.decide(p, { ...PC, gameModeActive: true }, []);
  assert.equal(d.localAiHeld, true); assert.equal(d.brain.use, null);
  assert.equal(d.services.homeBrainServer, false); assert.equal(d.services.localModel, false);
  assert.ok(d.cards.includes('paused_game_mode'));
});

test('Game Mode light: local model off, cloud still works; ignore changes nothing', () => {
  const p = friend(); p.brain.fallback = 'claude-cli'; p.gameMode.behavior = 'light';
  const d = S.decide(p, { ...PC, gameModeActive: true }, []);
  assert.equal(d.services.localModel, false); assert.equal(d.brain.use, 'claude-cli'); assert.equal(d.localAiHeld, true);
  const q = friend(); q.gameMode.behavior = 'ignore';
  const e = S.decide(q, { ...PC, gameModeActive: true }, []);
  assert.equal(e.brain.use, 'local'); assert.equal(e.services.gameModeWatcher, false); assert.ok(e.hidden.includes('game-mode-status'));
});

test('Game Mode inactive: behaviour setting does not pause', () => {
  const d = S.decide(hariMac(), { ...MAC, gameModeActive: false }, []);
  assert.equal(d.localAiHeld, false); assert.equal(d.brain.use, 'claude-cli');
});

test('brain choices: own key, claude not logged in', () => {
  const p = S.defaults(); p.brain = { primary: 'own-key', fallback: 'claude-cli', localModelEnabled: false, localModel: null, keyRef: 'k' };
  let d = S.decide(p, { ...PC, keyPresent: true, claudeCliLoggedIn: false }, []);
  assert.equal(d.brain.use, 'own-key'); assert.equal(d.services.ownKeyBrain, true);
  assert.ok(d.cards.includes('claude_login')); assert.equal(d.hidden.includes('api-key'), false);
  d = S.decide(p, { ...PC, keyPresent: false, claudeCliLoggedIn: false }, []);
  assert.equal(d.brain.use, null); assert.ok(d.cards.includes('add_key') && d.cards.includes('add_model'));
});

test('cards come in spec order', () => {
  const p = S.defaults(); p.brain = { primary: 'local', fallback: null, localModelEnabled: true, localModel: 'm', keyRef: null };
  const d = S.decide(p, { ...PC, tailscaleUp: false, hasVoice: false, gameModeActive: true }, []);
  const order = ['add_model', 'add_tailscale', 'add_voice', 'paused_game_mode'];
  const got = d.cards.filter((c) => order.includes(c));
  assert.deepEqual(got, ['add_model', 'add_tailscale', 'add_voice', 'paused_game_mode']);
  const e = S.decide(S.defaults(), { ...PC, tailscaleUp: false, hasVoice: false }, []);
  assert.deepEqual(e.cards.filter((c) => order.includes(c)), ['add_model', 'add_tailscale', 'add_voice']);
});

test('PC Manager is Windows-only and respects the setting', () => {
  const p = friend();
  assert.equal(S.decide(p, PC).services.pcManager, true);
  assert.equal(S.decide(p, MAC).services.pcManager, false);
  p.pcManager.enabled = false; assert.equal(S.decide(p, PC).services.pcManager, false); assert.ok(S.decide(p, PC).hidden.includes('pc-manager'));
});

test('log rotation follows privacy.logDays; decide never mutates the profile', () => {
  const p = friend(); p.privacy.logDays = 0; const snap = JSON.stringify(p);
  assert.equal(S.decide(p, PC).services.logRotation, false);
  assert.equal(JSON.stringify(p), snap);
});

test('local model capability thresholds', () => {
  assert.equal(S.localModelCapable({ ramGb: 16 }), true);
  assert.equal(S.localModelCapable({ ramGb: 8, gpu: { vramGb: 4 } }), true);
  assert.equal(S.localModelCapable({ ramGb: 8, gpu: { vramGb: 2 } }), false);
  assert.equal(S.localModelCapable({}), false);
});

test('hub in Game Mode pause/light does not offer a local model as the home brain; a Claude-routed brain is fine', () => {
  for (const behavior of ['pause', 'light']) {
    const local = friend(); local.gameMode.behavior = behavior; local.brain.localModelEnabled = true;
    assert.equal(S.decide(local, { ...PC, gameModeActive: true }, []).services.homeBrainServer, false, behavior + ' local only');
    const claude = friend(); claude.gameMode.behavior = behavior; claude.brain.primary = 'local'; claude.brain.fallback = 'claude-cli';
    const d = S.decide(claude, { ...PC, gameModeActive: true }, []);
    assert.equal(d.services.homeBrainServer, true, behavior + ' with claude fallback: Claude-routed requests are served');
    assert.equal(d.brain.use, 'claude-cli');
    assert.equal(d.services.localModel, false);
  }
  const idle = friend(); idle.brain.localModelEnabled = true;
  assert.equal(S.decide(idle, { ...PC, gameModeActive: false }, []).services.homeBrainServer, true, 'no game: local model may be served');
});

test('legacy sync:true never turns personality sync on; an explicit list can', () => {
  const { migrate } = require('../src/migrate');
  const a = migrate({ version: 1, role: 'hub', sync: true }).profile;
  assert.equal(a.sync.personality, false); assert.equal(a.sync.memory, true); assert.equal(a.sync.notes, true);
  const b = migrate({ version: 1, role: 'hub', sync: ['personality'] }).profile;
  assert.equal(b.sync.personality, true);
});
