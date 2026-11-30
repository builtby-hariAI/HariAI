// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSetupHost, decideForHost, S } = require('../host');
const { mockHub, mockModels, mockCreds, MAC, CAPS } = require('./mocks');

const tick = () => new Promise((r) => setImmediate(r));
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hari-setup-')), 'profile.json');

function mk({ peers, hub, caps = CAPS, withFile = true } = {}) {
  const hubClient = hub || mockHub(peers);
  const credentials = mockCreds();
  const profilePath = withFile ? tmpFile() : undefined;
  const host = createSetupHost({ hubClient, models: mockModels(), credentials, detect: async () => caps, profilePath, device: { id: 'this-pc', name: 'Hari PC' } });
  return { host, hubClient, credentials, profilePath };
}
async function pair(host, hub, code) {
  const p = host.startPairing();
  await tick();
  assert.equal(host.view().pairing.status, 'waiting-code');
  assert.equal(host.view().pairing.shownCode, hub.code);
  host.submitCode(code == null ? hub.code : code);
  return p;
}
const ok = (r) => { assert.equal(r.ok, true, r.error && r.error.message); return r; };

// ---------------- presets, end to end ----------------

test('simple preset (friends): "this PC does everything" ends in a valid saved profile', async () => {
  const { host, profilePath } = mk({ peers: [] });
  await host.scan();
  assert.equal(host.view().screen, 'role');
  ok(await host.chooseSimple());
  assert.equal(host.view().screen, 'review');
  const v = host.view();
  assert.deepEqual(v.screens, ['role', 'review']);
  assert.ok(v.summary.find((r) => r.id === 'role').value === 'Main device');
  const r = ok(await host.next());
  const p = r.result.profile;
  assert.equal(p.role, 'hub');
  assert.equal(p.hub, null);
  assert.deepEqual(Object.values(p.sync), [false, false, false, false, false]);
  assert.equal(p.brain.primary, 'local');
  assert.equal(p.brain.localModel, 'qwen-8b');          // the model manager's recommendation, Standard flavour
  assert.equal(p.device.id, 'this-pc');
  assert.equal(S.validate(p).ok, true);
  assert.deepEqual(S.loadProfile(profilePath).profile, p); // really saved, and loadable
  assert.equal(host.view().done, true);
  assert.equal(r.result.decisions.brain.use, 'local');
});

test("Hari's preset: pairs with the Mac mini, personality stays off until opted in", async () => {
  const hub = mockHub();
  const { host, profilePath } = mk({ hub });
  await host.scan();
  ok(await host.chooseHari());
  let v = host.view();
  assert.equal(v.screen, 'pair');
  assert.deepEqual(v.screens, ['role', 'pair', 'review']);
  assert.equal(v.drafts.pair.hubId, 'mac-mini');       // the one main device found is pre-picked
  assert.equal((await host.next()).error.code, 'pair_needed');
  ok(await pair(host, hub));
  ok(await host.next());
  v = host.view();
  assert.equal(v.screen, 'review');
  assert.equal(v.sync.personality, false);
  const r = ok(await host.next());
  const p = r.result.profile;
  assert.equal(p.role, 'connected');
  assert.equal(p.hub.id, 'mac-mini');
  assert.equal(p.hub.tailscaleName, 'mac-mini.tail');
  assert.deepEqual([p.sync.memory, p.sync.notes, p.sync.settings, p.sync.chatHistory, p.sync.personality], [true, true, true, true, false]);
  assert.equal(p.brain.primary, 'home');                // brain order from the profile: hub, then Claude CLI
  assert.equal(p.brain.fallback, 'claude-cli');
  assert.equal(p.brain.localModelEnabled, false);       // local only if enabled
  assert.equal(r.result.pendingPairing, false);
  assert.equal(r.result.decisions.brain.use, 'home');
  assert.equal(r.result.decisions.sync.active, true);
  assert.equal(S.loadProfile(profilePath).profile.hub.id, 'mac-mini');
  assert.equal(JSON.stringify(p).includes('pairkey'), false); // the pair key never lands in the profile
});

test("Hari's preset with the personality opt-in turned on at review", async () => {
  const hub = mockHub();
  const { host } = mk({ hub });
  await host.scan(); await host.chooseHari(); await pair(host, hub); await host.next();
  host.setPersonality(true);
  assert.equal(host.view().sync.personality, true);
  const r = ok(await host.next());
  assert.equal(r.result.profile.sync.personality, true);
  assert.equal(r.result.decisions.personality, 'synced');
});

test('custom connected path: every screen in order, own key goes to the credential store only', async () => {
  const hub = mockHub();
  const { host, credentials, profilePath } = mk({ hub });
  await host.scan();
  host.chooseRole('connected');
  assert.deepEqual(host.view().screens, ['role', 'pair', 'sync', 'brain', 'privacy', 'updates', 'review']);
  host.setTransports({ tailscale: true, lan: true });
  ok(await host.next());
  assert.equal(host.view().screen, 'pair');
  host.selectHub('mac-mini');
  await pair(host, hub);
  ok(await host.next());
  assert.equal(host.view().screen, 'sync');
  host.setSync('chatHistory', false);
  ok(await host.next());
  assert.equal(host.view().screen, 'brain');
  host.setBrain({ primary: 'own-key', fallback: 'claude-cli' });
  assert.equal((await host.next()).error.code, 'key_missing');
  const KEY = 'sk-ant-test-0123456789abcdef0123456789';
  host.setKey(KEY);
  assert.equal(host.view().hasKey, true);
  assert.equal(JSON.stringify(host.view()).includes(KEY), false); // the key is never in what the screen can see
  ok(await host.next());
  host.setPrivacy({ logDays: 7, encryption: true });
  ok(await host.next());
  host.setUpdates({ channel: 'beta', daily: false });
  ok(await host.next());
  assert.equal(host.view().screen, 'review');
  const r = ok(await host.next());
  const p = r.result.profile;
  assert.equal(p.role, 'connected');
  assert.deepEqual(p.transports, { tailscale: true, lan: true });
  assert.equal(p.brain.keyRef, 'hariai-own-key');
  assert.deepEqual(credentials.saved, { 'hariai-own-key': KEY });
  assert.equal(fs.readFileSync(profilePath, 'utf8').includes(KEY), false);
  assert.equal(JSON.stringify(r.result).includes(KEY), false);
  assert.deepEqual(p.privacy, { logDays: 7, encryption: true });
  assert.deepEqual(p.updates, { channel: 'beta', daily: false });
  assert.equal(p.sync.chatHistory, false);
});

test('custom hub and standalone paths; standalone skips pair and sync and cannot use the hub brain', async () => {
  const a = mk({ peers: [] }); await a.host.scan();
  a.host.chooseRole('standalone');
  assert.deepEqual(a.host.view().screens, ['role', 'brain', 'privacy', 'updates', 'review']);
  a.host.setBrain({ primary: 'home' });
  ok(await a.host.next());
  assert.equal((await a.host.next()).error.code, 'home_needs_hub');
  a.host.setBrain({ primary: 'claude-cli' });
  ok(await a.host.next()); ok(await a.host.next()); ok(await a.host.next());
  const r = ok(await a.host.next());
  assert.equal(r.result.profile.role, 'standalone');
  assert.equal(r.result.profile.hub, null);

  const b = mk({ peers: [] }); await b.host.scan();
  b.host.chooseRole('hub');
  assert.deepEqual(b.host.view().screens, ['role', 'sync', 'brain', 'privacy', 'updates', 'review']);
  ok(await b.host.next());
  b.host.setSync('notes', true);
  ok(await b.host.next());
  b.host.setBrain({ primary: 'local', flavor: 'uncensored' });
  assert.equal(b.host.view().drafts.brain.localModel, 'abl-8b'); // recommendation for the new flavour
  ok(await b.host.next()); ok(await b.host.next()); ok(await b.host.next());
  const rb = ok(await b.host.next());
  assert.equal(rb.result.profile.role, 'hub');
  assert.equal(rb.result.profile.brain.localModel, 'abl-8b');
  assert.equal(rb.result.profile.sync.notes, true);
});

// ---------------- validation errors ----------------

test('validation: every screen refuses bad input in plain words and does not move', async () => {
  const hub = mockHub();
  const { host } = mk({ hub });
  await host.scan();
  host.chooseRole('connected');
  host.setTransports({ tailscale: false, lan: false });
  let r = await host.next();
  assert.equal(r.error.code, 'no_transport');
  assert.match(r.error.message, /Tailscale or the home network/);
  assert.equal(host.view().screen, 'role');
  host.setTransports({ tailscale: true, lan: false });
  ok(await host.next());
  // pair screen (the only main device found was picked for us; un-pick it)
  assert.equal(host.view().drafts.pair.hubId, 'mac-mini');
  host.selectHub(null);
  assert.equal((await host.next()).error.code, 'hub_missing');
  host.selectHub('mac-mini');
  assert.equal((await host.next()).error.code, 'pair_needed');
  let p = host.startPairing(); await tick();
  assert.equal(host.submitCode('12 34').error.code, 'code_format');   // not 6 digits: the pairing keeps waiting
  assert.equal(host.submitCode('abcdef').error.code, 'code_format');
  assert.equal((await host.next()).error.code, 'pair_in_progress');
  host.submitCode('000000');                                           // wrong digits
  const out = await p;
  assert.equal(out.ok, false);
  assert.equal(host.view().pairing.status, 'failed');
  assert.equal(host.view().pairing.error.code, 'pair_mismatch');
  assert.equal(host.view().drafts.pair.later, false);
  assert.equal((await host.next()).error.code, 'pair_needed');
  ok(await pair(host, hub));                                           // start again and get it right
  ok(await host.next());
  // sync + privacy interplay
  host.setSync('chatHistory', true);
  host.setPrivacy({ encryption: false });
  assert.equal((await host.next()).error.code, 'sync_needs_encryption');
  host.setSync('chatHistory', false);
  host.setPersonality(true);
  assert.equal((await host.next()).error.code, 'sync_needs_encryption');
  host.setPersonality(false);
  ok(await host.next());
  // brain
  host.setBrain({ primary: 'none' });
  host.setBrain({ primary: 'local', fallback: 'local' });
  assert.equal(host.view().drafts.brain.fallback, null);               // same brain twice is dropped
  host.setBrain({ localModel: 'nope' });
  assert.equal((await host.next()).error.code, 'model_missing');
  host.setBrain({ localModel: 'qwen-3b', gameMode: 'sometimes' });
  assert.equal((await host.next()).error.code, 'game_mode_bad');
  host.setBrain({ gameMode: 'light' });
  host.setBrain({ primary: 'claude-cli', fallback: 'claude-cli' });
  host.setBrain({ primary: 'own-key' });
  host.setKey('short');
  r = await host.next();
  assert.equal(r.error.code, 'key_missing');
  host.setBrain({ primary: 'claude-cli' });
  ok(await host.next());
  // privacy
  for (const bad of [-1, 366, 1.5, null, NaN]) {
    host.setPrivacy({ logDays: bad, encryption: false });
    assert.equal((await host.next()).error.code, 'log_days_bad', String(bad));
  }
  host.setPrivacy({ logDays: 0, encryption: false });
  ok(await host.next());
  // updates
  host.setUpdates({ channel: 'nightly' });
  assert.equal((await host.next()).error.code, 'channel_bad');
  host.setUpdates({ channel: 'stable' });
  ok(await host.next());
  assert.throws(() => host.setSync('bogus', true), /unknown sync item/);
});

test('review refuses to finish when the profile is not valid', async () => {
  const { host } = mk(); await host.scan();
  host.chooseRole('connected');
  host.selectHub('mac-mini');
  host.pairLater();
  assert.ok(host.view().drafts.pair.later);
  // drive to review, then break privacy in the drafts via back/forward
  for (const _ of ['role', 'pair', 'sync', 'brain', 'privacy', 'updates']) { ok(await host.next()); }
  assert.equal(host.view().screen, 'review');
  host.setPrivacy({ encryption: false });                 // chats sync is on by default for a connected device
  const r = await host.next();
  assert.equal(r.error.code, 'fix_first');
  assert.match(r.error.message, /encryption/i);
  assert.equal(host.view().done, false);
});

// ---------------- back and forward ----------------

test('back and forward keep what you entered; changing the role clears what no longer applies', async () => {
  const hub = mockHub();
  const { host } = mk({ hub });
  await host.scan();
  assert.equal(host.back().ok, false);
  host.chooseRole('connected');
  ok(await host.next());
  host.selectHub('mac-mini'); await pair(host, hub);
  ok(await host.next());
  host.setSync('notes', false);
  ok(await host.next());
  assert.equal(host.view().screen, 'brain');
  host.setBrain({ primary: 'claude-cli', fallback: null });
  // back to the sync screen: the draft is still there
  ok(host.back()); assert.equal(host.view().screen, 'sync');
  assert.equal(host.view().drafts.sync.notes, false);
  ok(host.back()); assert.equal(host.view().screen, 'pair');
  assert.equal(host.view().pairing.status, 'paired');                 // pairing survives going back
  ok(host.back()); assert.equal(host.view().screen, 'role');
  // forward again: same screens, values still there
  ok(await host.next()); ok(await host.next());
  assert.equal(host.view().screen, 'sync');
  assert.equal(host.view().drafts.sync.notes, false);
  ok(await host.next());
  assert.equal(host.view().drafts.brain.primary, 'claude-cli');
  // go back to the start and switch to standalone: pair and sync disappear, pairing is dropped
  while (host.view().index > 0) host.back();
  host.chooseRole('standalone');
  assert.deepEqual(host.view().screens, ['role', 'brain', 'privacy', 'updates', 'review']);
  assert.equal(host.view().pairing.status, 'idle');
  assert.equal(host.view().drafts.pair.hubId, null);
  ok(await host.next());
  assert.equal(host.view().screen, 'brain');
  assert.equal(host.view().index, 1);
});

test('back from the finished screen reopens the review; finishing twice is refused', async () => {
  const { host } = mk({ peers: [] }); await host.scan(); await host.chooseSimple();
  ok(await host.next());
  assert.equal((await host.next()).error.code, 'already_done');
  ok(host.back());
  assert.equal(host.view().done, false);
  assert.equal(host.view().screen, 'role');
});

// ---------------- conflicts ----------------

test('conflict: another main device blocks "this is my main device" and offers to connect instead', async () => {
  const { host } = mk(); await host.scan();
  host.chooseRole('hub');
  let v = host.view();
  const c = v.conflicts.find((x) => x.code === 'two_hubs');
  assert.ok(c); assert.equal(c.severity, 'error'); assert.equal(c.blocking, true);
  assert.deepEqual(c.fix, ['make_this_connected']);                    // only fixes the wizard can really do
  assert.match(c.message, /Two devices think they are the main device/);
  const r = await host.next();
  assert.equal(r.error.code, 'two_hubs_role');
  assert.match(r.error.message, /Mac mini/);
  // the simple setup is also a main device, so it is refused the same way
  assert.equal((await host.chooseSimple()).error.code, 'two_hubs_role');
  host.applyFix('make_this_connected');
  assert.equal(host.view().drafts.role.role, 'connected');
  assert.equal(host.view().mode, 'custom');
  assert.equal(host.view().conflicts.some((x) => x.code === 'two_hubs'), false);
  ok(await host.next());
  assert.equal(host.view().screen, 'pair');
});

test('conflict: main device offline. Pairing is refused, "pair later" carries on, finish says pairing is pending', async () => {
  const offline = { ...MAC, online: false };
  const hub = mockHub([offline]);
  const { host } = mk({ hub });
  await host.scan();
  ok(await host.chooseHari());
  assert.equal(host.view().drafts.pair.hubId, 'mac-mini');
  const r = await host.startPairing();
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'hub_offline');
  assert.equal(hub.pairCalls, 0);                                      // never even tried the network
  assert.ok(host.view().conflicts.some((c) => c.code === 'hub_offline' && c.severity === 'warn'));
  assert.equal((await host.next()).error.code, 'pair_needed');
  ok(host.pairLater());
  ok(await host.next());
  const v = host.view();
  assert.equal(v.screen, 'review');
  assert.equal(v.pendingPairing, true);
  assert.ok(v.warnings.some((w) => /main device is offline/.test(w)));
  const fin = ok(await host.next());
  assert.equal(fin.result.pendingPairing, true);
  const d = fin.result.decisions;
  assert.equal(d.hubReachable, false);
  assert.ok(['local-fallback', 'read-only'].includes(d.mode));
  assert.equal(d.queueWrites, true);
  assert.equal(d.brain.use, 'claude-cli');                             // hub down: the profile's next brain
});

test('conflict: a device picked as hub that is not acting as one is blocked at review', async () => {
  const hub = mockHub([{ ...MAC, id: 'phone', name: 'Phone', role: 'connected', online: true, tailscaleName: 'phone.tail' }, MAC]);
  const { host } = mk({ hub });
  await host.scan();
  host.chooseRole('connected');
  ok(await host.next());
  assert.equal(host.view().hubCandidates.length, 1);                   // only real main devices are offered
  host.selectHub('mac-mini'); await pair(host, hub);
  assert.equal(host.view().conflicts.length, 0);
  // the Mac stops being a hub after pairing
  hub.peers = [{ ...MAC, role: 'connected' }];
  await host.scan();
  assert.ok(host.view().conflicts.some((c) => c.code === 'hub_not_hub' && c.blocking));
  for (const _ of ['pair', 'sync', 'brain', 'privacy', 'updates']) ok(await host.next());
  const r = await host.next();
  assert.equal(r.error.code, 'conflict_blocks');
  assert.match(r.error.message, /not acting as a main device/);
});

test('conflict: two main devices seen by a connected PC is a warning once the person has chosen and paired', async () => {
  const hub = mockHub([MAC, { ...MAC, id: 'old-hub', name: 'Old laptop', tailscaleName: 'old.tail' }]);
  const { host } = mk({ hub });
  await host.scan();
  host.chooseRole('connected');
  ok(await host.next());
  assert.equal(host.view().drafts.pair.hubId, null);                   // two candidates: no auto-pick
  host.selectHub('mac-mini');
  assert.ok(host.view().conflicts.some((c) => c.code === 'two_hubs' && c.blocking));
  await pair(host, hub);
  const c = host.view().conflicts.find((x) => x.code === 'two_hubs');
  assert.equal(c.severity, 'warn'); assert.equal(c.blocking, false);
  for (const _ of ['pair', 'sync', 'brain', 'privacy', 'updates']) ok(await host.next());
  ok(await host.next());
});

test('discovery failure is shown in words, and Tailscale being down is a warning, not a crash', async () => {
  const hub = mockHub(); hub.discoverFails = true;
  const { host } = mk({ hub, caps: { ...CAPS, tailscaleUp: false } });
  const v = await host.scan();
  assert.equal(v.scanError.code, 'scan_failed');
  assert.deepEqual(v.hubCandidates, []);
  host.chooseRole('connected');
  host.selectHub('ghost');
  assert.ok(host.view().conflicts.some((c) => c.code === 'no_route'));
});

// ---------------- the decisions the lead made ----------------

test('Game Mode pause/light holds only the local AI; the brain order stays the profile order', () => {
  const base = S.preset('friend'); base.device.id = 'pc'; base.brain = { primary: 'local', fallback: 'claude-cli', localModelEnabled: true, localModel: 'qwen-8b', keyRef: null };
  for (const behavior of ['pause', 'light']) {
    const p = JSON.parse(JSON.stringify(base)); p.gameMode.behavior = behavior;
    const idle = decideForHost(p, { ...CAPS, gameModeActive: false }, []);
    assert.equal(idle.brain.use, 'local');
    const gaming = decideForHost(p, { ...CAPS, gameModeActive: true }, []);
    assert.equal(gaming.assistantPaused, undefined, 'rc2: assistantPaused is gone; only the local model is held (localAiHeld)');
    assert.equal(gaming.brain.use, 'claude-cli', behavior);            // local is held, Claude carries on
    assert.equal(gaming.services.localModel, false);
    assert.equal(gaming.services.claudeCli, true);
    assert.equal(gaming.gameMode.localAiHeld, true);
    assert.ok(gaming.cards.includes('paused_game_mode'));
  }
  const ig = JSON.parse(JSON.stringify(base)); ig.gameMode.behavior = 'ignore';
  assert.equal(decideForHost(ig, { ...CAPS, gameModeActive: true }, []).brain.use, 'local');
  // a Mac hub-served brain survives pause too
  const hari = S.preset('hari'); hari.device.id = 'pc'; hari.hub = { id: 'mac-mini', tailscaleName: 'mac.tail', lanAddress: null };
  const g = decideForHost(hari, { ...CAPS, gameModeActive: true }, [{ ...MAC }]);
  assert.equal(g.brain.use, 'home');
});

test('brain order comes from the profile: hub, then Claude CLI, local only if enabled', () => {
  const hari = S.preset('hari'); hari.device.id = 'pc'; hari.hub = { id: 'mac-mini', tailscaleName: 'mac.tail', lanAddress: null };
  const up = decideForHost(hari, CAPS, [{ ...MAC }]);
  assert.equal(up.brain.use, 'home');
  const down = decideForHost(hari, CAPS, [{ ...MAC, online: false }]);
  assert.equal(down.brain.use, 'claude-cli');
  const noCli = decideForHost(hari, { ...CAPS, claudeCliLoggedIn: false }, [{ ...MAC, online: false }]);
  assert.equal(noCli.brain.use, null);                                 // local is not in the order, so it is never used silently
  assert.equal(noCli.services.localModel, false);
});

test('personality sync is its own opt-in in every preset and path', async () => {
  for (const flow of ['hari', 'custom']) {
    const hub = mockHub(); const { host } = mk({ hub });
    await host.scan();
    if (flow === 'hari') { await host.chooseHari(); await pair(host, hub); await host.next(); }
    else {
      host.chooseRole('connected'); await host.next(); host.selectHub('mac-mini'); await pair(host, hub);
      for (const _ of ['pair', 'sync', 'brain', 'privacy', 'updates']) ok(await host.next());
    }
    assert.equal(host.view().screen, 'review');
    const r = ok(await host.next());
    assert.equal(r.result.profile.sync.personality, false, flow);
    assert.equal(r.result.decisions.personality, 'ask-hub');
  }
  // a standalone device can never sync personality, even if the draft says so
  const { host } = mk({ peers: [] }); await host.scan();
  host.chooseRole('standalone'); host.setPersonality(true);
  for (const _ of ['role', 'brain', 'privacy', 'updates']) { if (host.view().screen === 'brain') host.setBrain({ primary: 'claude-cli' }); ok(await host.next()); }
  const r = ok(await host.next());
  assert.equal(r.result.profile.sync.personality, false);
});

// ---------------- export / import ----------------

test('export then import: a signed, confirmed setup fills the wizard; unsigned or unconfirmed ones that change sharing are refused', async () => {
  const hub = mockHub();
  const a = mk({ hub }); await a.host.scan(); await a.host.chooseHari(); await pair(a.host, hub); await a.host.next(); await a.host.next();
  const bundle = a.host.exportBundle();
  assert.equal(bundle.format, 'hari-setup');
  assert.ok(bundle.hmac);                                              // signed with the pairing key
  assert.equal(JSON.stringify(bundle).includes('pairkey'), false);

  const b = mk({ hub }); await b.host.scan();
  assert.throws(() => b.host.importBundle(bundle, {}), (e) => e.code === 'bad_signature' || e.code === 'confirm_required' || e.code === 'signature_required');
  const unsigned = { ...bundle }; delete unsigned.hmac;
  assert.throws(() => b.host.importBundle(unsigned, {}), (e) => e.code === 'signature_required');
  assert.throws(() => b.host.importBundle(bundle, { pairKey: 'pairkey-mac-mini', confirm: () => false }), (e) => e.code === 'confirm_required');
  const tampered = JSON.parse(JSON.stringify(bundle)); tampered.profile.hub.id = 'evil';
  assert.throws(() => b.host.importBundle(tampered, { pairKey: 'pairkey-mac-mini', confirm: () => true }), (e) => e.code === 'bad_hash');
  const seen = [];
  const res = b.host.importBundle(bundle, { pairKey: 'pairkey-mac-mini', confirm: (c) => { seen.push(c); return true; } });
  assert.ok(seen[0].includes('role') && seen[0].includes('sync'));
  assert.equal(res.profile.role, 'connected');
  assert.equal(b.host.view().screen, 'review');
  const fin = ok(await b.host.next());
  assert.equal(fin.result.profile.hub.id, 'mac-mini');
  assert.equal(fin.result.pendingPairing, true);                        // this PC still has to pair for itself
});

test('export works on a simple setup too and never carries the device identity', async () => {
  const { host } = mk({ peers: [] }); await host.scan(); await host.chooseSimple(); await host.next();
  const b = host.exportBundle();
  assert.equal(b.profile.device.id, null);
  assert.equal(b.hmac, undefined);
});

test('addHubAddress: a typed address joins the list and is picked; bad ones are refused', async () => {
  const hub = { ...mockHub([]), async addAddress(t) { if (!/^100\./.test(t)) { const e = new Error('x'); e.code = 'address_not_allowed'; throw e; } return { id: 'addr:' + t, name: 'Typed Mac', role: 'hub', online: true }; } };
  const { host } = mk({ hub });
  assert.equal((await host.addHubAddress('8.8.8.8')).ok, false);
  assert.equal((await host.addHubAddress('100.64.0.7')).ok, true);
  assert.equal(host.view().drafts.pair.hubId, 'addr:100.64.0.7');
  assert.equal(host.view().hubCandidates[0].name, 'Typed Mac');
});
