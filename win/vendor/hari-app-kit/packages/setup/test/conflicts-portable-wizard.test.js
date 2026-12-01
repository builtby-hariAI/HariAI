// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const S = require('../src');

const hari = (kind, id) => { const p = S.preset('hari', { deviceKind: kind }); p.device.id = id; return p; };
const pcConnected = () => { const p = hari('pc', 'pc'); p.hub = { id: 'mac', tailscaleName: 'mac-mini', lanAddress: null }; return p; };
const has = (list, code) => list.some((c) => c.code === code);
const UP = { tailscaleUp: true, lanAvailable: true };

test('conflict: two hubs (this device is hub and a peer is too)', () => {
  const c = S.detectConflicts(hari('mac', 'mac'), [{ id: 'pc2', role: 'hub', online: true }], UP);
  assert.ok(has(c, 'two_hubs')); assert.equal(c[0].severity, 'error');
});
test('conflict: two hubs seen from a connected device', () => {
  const c = S.detectConflicts(pcConnected(), [{ id: 'mac', role: 'hub' }, { id: 'x', role: 'hub' }], UP);
  assert.ok(has(c, 'two_hubs'));
});
test('no conflict when exactly one hub', () => {
  assert.deepEqual(S.detectConflicts(pcConnected(), [{ id: 'mac', role: 'hub', online: true }], UP), []);
});
test('conflict: hub not seen / offline / not acting as hub / disagreement', () => {
  assert.ok(has(S.detectConflicts(pcConnected(), [], UP), 'hub_unknown'));
  assert.ok(has(S.detectConflicts(pcConnected(), [{ id: 'mac', role: 'hub', online: false }], UP), 'hub_offline'));
  assert.ok(has(S.detectConflicts(pcConnected(), [{ id: 'mac', role: 'connected', online: true }], UP), 'hub_not_hub'));
  assert.ok(has(S.detectConflicts(pcConnected(), [{ id: 'mac', role: 'hub' }, { id: 'ph', role: 'connected', hubId: 'other' }], UP), 'hub_disagreement'));
});
test('conflict: transport mismatch and no route', () => {
  const p = pcConnected(); p.transports = { tailscale: false, lan: true };
  assert.ok(has(S.detectConflicts(p, [{ id: 'mac', role: 'hub' }], UP), 'transport_mismatch'));
  assert.ok(has(S.detectConflicts(pcConnected(), [{ id: 'mac', role: 'hub' }], { tailscaleUp: false }), 'no_route'));
  assert.equal(has(S.detectConflicts(S.defaults(), [], { tailscaleUp: false }), 'no_route'), false);
});
test('conflicts sort errors first and surface as a card in decide', () => {
  const c = S.detectConflicts(pcConnected(), [{ id: 'mac', role: 'connected', online: false }], UP);
  assert.equal(c[0].severity, 'error');
  const d = S.decide(pcConnected(), { os: 'win32', ramGb: 16, tailscaleUp: true }, [{ id: 'mac', role: 'connected', online: true }]);
  assert.ok(d.cards.includes('fix_setup_conflict'));
});
test('self is ignored in peer list', () => {
  assert.deepEqual(S.detectConflicts(hari('mac', 'mac'), [{ id: 'mac', role: 'hub' }], UP), []);
});

// ---------- export / import ----------
const KEY = crypto.createHash('sha256').update('test pairing key').digest();
const YES = () => true;
test('export hub setup, import onto PC -> connected, points at the hub, own identity', () => {
  const mac = hari('mac', 'mac-id');
  const b = S.exportSetup(mac, { self: { id: 'mac-id', tailscaleName: 'mac-mini' }, pairKey: KEY });
  assert.equal(b.profile.device.id, null);
  const { profile } = S.importSetup(JSON.parse(JSON.stringify(b)), { device: { id: 'pc-id', name: 'PC', kind: 'pc' }, pairKey: KEY, confirm: YES });
  assert.equal(profile.role, 'connected'); assert.equal(profile.hub.id, 'mac-id'); assert.equal(profile.hub.tailscaleName, 'mac-mini');
  assert.equal(profile.device.id, 'pc-id'); assert.equal(S.validate(profile).ok, true);
  assert.ok(S.SYNC_ITEMS.every((k) => profile.sync[k]));
});
test('import as standalone clears hub, sync and home brain', () => {
  const b = S.exportSetup(pcConnected(), { pairKey: KEY });
  const { profile } = S.importSetup(b, { device: { id: 'z' }, role: 'standalone', pairKey: KEY, confirm: YES });
  assert.equal(profile.role, 'standalone'); assert.equal(profile.hub, null);
  assert.ok(S.SYNC_ITEMS.every((k) => !profile.sync[k])); assert.equal(profile.brain.primary, 'claude-cli');
});
test('import as hub clears hub pointer', () => {
  const { profile } = S.importSetup(S.exportSetup(pcConnected(), { pairKey: KEY }), { device: { id: 'z' }, role: 'hub', pairKey: KEY, confirm: YES });
  assert.equal(profile.role, 'hub'); assert.equal(profile.hub, null);
});
test('import refuses to make a device its own hub', () => {
  const b = S.exportSetup(hari('mac', 'same'), { self: { id: 'same', tailscaleName: 't' } });
  assert.throws(() => S.importSetup(b, { device: { id: 'same' }, role: 'connected' }), (e) => e.code === 'self_hub');
});
test('bundle carries no device identity, no secrets, and is stable JSON', () => {
  const p = hari('mac', 'secret-device-id'); p.device.name = 'Hari Mac';
  const text = JSON.stringify(S.exportSetup(p, { self: { id: 'secret-device-id' } }));
  assert.ok(!text.includes('Hari Mac'));
  assert.ok(!/api[_-]?key|password|token/i.test(text.replace(/"keyRef"/g, '')));
});
test('integrity: tampering and wrong format are rejected', () => {
  const b = S.exportSetup(pcConnected());
  const t = JSON.parse(JSON.stringify(b)); t.profile.updates.channel = 'stable';
  assert.throws(() => S.importSetup(t, { device: { id: 'q' } }), (e) => e.code === 'bad_hash');
  assert.throws(() => S.importSetup({ format: 'x' }, { device: { id: 'q' } }), (e) => e.code === 'bad_format');
  assert.throws(() => S.importSetup({ ...b, formatVersion: 7 }, { device: { id: 'q' } }), (e) => e.code === 'bad_format_version');
  assert.throws(() => S.importSetup(b, {}), (e) => e.code === 'no_device');
  assert.throws(() => S.importSetup(b, { device: { id: 'q' }, role: 'king' }), (e) => e.code === 'bad_role');
});
test('HMAC with pairing key: good, wrong key, missing', () => {
  const key = crypto.randomBytes(32);
  const b = S.exportSetup(pcConnected(), { pairKey: key });
  assert.ok(b.hmac);
  assert.ok(S.importSetup(b, { device: { id: 'q' }, pairKey: key, confirm: YES }).profile);
  assert.throws(() => S.importSetup(b, { device: { id: 'q' }, pairKey: crypto.randomBytes(32) }), (e) => e.code === 'bad_signature');
  assert.throws(() => S.importSetup(b, { device: { id: 'q' } }), (e) => e.code === 'bad_signature');
  const unsigned = S.exportSetup(pcConnected());
  assert.throws(() => S.importSetup(unsigned, { device: { id: 'q' }, pairKey: key }), (e) => e.code === 'bad_signature');
  assert.throws(() => S.importSetup(unsigned, { device: { id: 'q' }, requireHmac: true }), (e) => e.code === 'bad_signature');
});
test('unsigned import cannot change hub/role/transports/sync (attacker hub), only cosmetic settings', () => {
  const evil = S.exportSetup(pcConnected()); // unsigned bundle pointing at some hub
  for (const opts of [{}, { role: 'connected' }, { confirm: YES }]) {
    assert.throws(() => S.importSetup(evil, { device: { id: 'q' }, current: S.defaults(), ...opts }), (e) => e.code === 'signature_required' && e.errors.includes('hub'), JSON.stringify(Object.keys(opts)));
  }
  // transports-only change is also sensitive
  const t = S.defaults(); t.transports = { tailscale: true, lan: true };
  assert.throws(() => S.importSetup(S.exportSetup(t), { device: { id: 'q' }, current: S.defaults() }), (e) => e.code === 'signature_required' && e.errors.includes('transports'));
  // cosmetic-only: same role/hub/transports/sync as the device already has -> allowed unsigned, no confirm
  const cur = S.defaults(); cur.device.id = 'q';
  const cosmetic = S.defaults(); cosmetic.updates.daily = false; cosmetic.device.name = 'Renamed';
  const r = S.importSetup(S.exportSetup(cosmetic), { device: { id: 'q' }, current: cur });
  assert.equal(r.profile.updates.daily, false); assert.deepEqual(r.changes, []);
});
test('unsigned import cannot change channel, encryption, log days, brain, keyRef, game mode or PC Manager; current is required', () => {
  const cur = S.defaults(); cur.device.id = 'q';
  const edits = {
    'updates.channel': (p) => { p.updates.channel = 'beta'; },
    privacy: (p) => { p.privacy.encryption = false; },
    brain: (p) => { p.brain.keyRef = 'other-key'; },
    gameMode: (p) => { p.gameMode.behavior = 'light'; },
    pcManager: (p) => { p.pcManager.enabled = false; },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const p = S.defaults(); edit(p);
    assert.throws(() => S.importSetup(S.exportSetup(p), { device: { id: 'q' }, current: cur }), (e) => e.code === 'signature_required' && e.errors.includes(name), name);
  }
  assert.throws(() => S.importSetup(S.exportSetup(S.defaults()), { device: { id: 'q' } }), (e) => e.code === 'current_required');
  // signed + confirmed: allowed, and the confirm sees the section names
  const p = S.defaults(); p.updates.channel = 'beta'; p.brain.keyRef = 'k2';
  let shown = null;
  S.importSetup(S.exportSetup(p, { pairKey: KEY }), { device: { id: 'q' }, pairKey: KEY, current: cur, confirm: (c) => { shown = c; return true; } });
  assert.ok(shown.includes('updates.channel') && shown.includes('brain'));
});
test('signed import that changes the hub needs a confirm; declining refuses it', () => {
  const b = S.exportSetup(pcConnected(), { pairKey: KEY });
  assert.throws(() => S.importSetup(b, { device: { id: 'q' }, pairKey: KEY }), (e) => e.code === 'confirm_required');
  assert.throws(() => S.importSetup(b, { device: { id: 'q' }, pairKey: KEY, confirm: () => false }), (e) => e.code === 'confirm_required');
  let shown = null;
  const r = S.importSetup(b, { device: { id: 'q' }, pairKey: KEY, confirm: (c) => { shown = c; return true; } });
  assert.ok(shown.includes('hub') && shown.includes('role')); assert.equal(r.profile.role, 'connected');
});
test('old-version bundles migrate on import', () => {
  const old = { format: 'hari-setup', formatVersion: 1, profileVersion: 1, profile: { role: 'solo', sync: false, brain: 'claude', sourceRole: 'standalone' } };
  const { canonical } = require('../src/portable');
  const sealed = { ...old, sha256: crypto.createHash('sha256').update(canonical(old)).digest('hex') };
  const { profile } = S.importSetup(sealed, { device: { id: 'n' }, pairKey: undefined, current: Object.assign(S.defaults(), { brain: Object.assign(S.defaults().brain, { primary: 'claude-cli' }) }) });
  assert.equal(profile.version, 2); assert.equal(profile.role, 'standalone'); assert.equal(profile.brain.primary, 'claude-cli');
});

// ---------- wizard ----------
const run = (answers, opts) => {
  let s = S.wizard.start();
  for (const a of answers) { const r = S.wizard.answer(s, a); assert.equal(r.error, null, JSON.stringify(a)); s = r.state; }
  return { s, ...S.wizard.finish(s, opts) };
};
test('wizard: Friend preset path is preset -> review', () => {
  const r = run(['friend', true], { deviceId: 'f1' });
  assert.equal(S.wizard.current(r.s).done, true);
  assert.equal(r.profile.role, 'hub'); assert.equal(r.profile.device.id, 'f1'); assert.equal(r.validation.ok, true);
  assert.deepEqual(r.profile, Object.assign(S.preset('friend'), { device: { id: 'f1', name: null, kind: 'pc' } }));
});
test('wizard: Hari preset asks device kind (mac hub / pc connected)', () => {
  const mac = run(['hari', 'mac', true], { deviceId: 'm' });
  assert.equal(mac.profile.role, 'hub'); assert.equal(mac.validation.ok, true);
  const pc = run(['hari', 'pc', true], { deviceId: 'p' });
  assert.equal(pc.profile.role, 'connected');
  assert.equal(pc.validation.ok, false); // hub not chosen yet: the pairing step supplies it
  assert.ok(pc.validation.errors.some((e) => e.code === 'hub_required'));
});
test('wizard: custom connected path includes hub + sync steps; standalone skips them', () => {
  assert.deepEqual(S.wizard.stepsFor({ preset: 'custom', role: 'connected' }), ['preset', 'device-kind', 'role', 'hub', 'transports', 'sync', 'brain', 'game-mode', 'privacy', 'updates', 'review']);
  assert.deepEqual(S.wizard.stepsFor({ preset: 'custom', role: 'standalone' }), ['preset', 'device-kind', 'role', 'transports', 'brain', 'game-mode', 'privacy', 'updates', 'review']);
  const r = run(['custom', 'pc', 'connected', { id: 'mac', tailscaleName: 'mac-mini' }, { tailscale: true, lan: false },
    { memory: true, notes: true, settings: false, chatHistory: false, personality: false },
    { primary: 'home', fallback: 'local' }, 'light', { logDays: 14, encryption: true }, { channel: 'stable', daily: true }, true], { deviceId: 'p' });
  assert.equal(r.validation.ok, true, JSON.stringify(r.validation.errors));
  assert.equal(r.profile.brain.localModelEnabled, true); assert.equal(r.profile.gameMode.behavior, 'light'); assert.equal(r.profile.privacy.logDays, 14);
});
test('wizard: invalid answers keep the state and explain', () => {
  const s = S.wizard.start();
  const r = S.wizard.answer(s, 'banana');
  assert.ok(r.error); assert.equal(r.state, s);
  const s2 = S.wizard.answer(s, 'custom').state;
  const bad = S.wizard.answer(S.wizard.answer(s2, 'pc').state, 'boss'); assert.ok(bad.error);
});
test('wizard: back, and changing role drops stale answers', () => {
  let s = S.wizard.start();
  s = S.wizard.answer(s, 'custom').state; s = S.wizard.answer(s, 'pc').state; s = S.wizard.answer(s, 'connected').state;
  s = S.wizard.answer(s, { id: 'mac' }).state;
  assert.equal(S.wizard.current(s).id, 'transports');
  s = S.wizard.back(s); assert.equal(S.wizard.current(s).id, 'hub');
  s = S.wizard.back(S.wizard.back(s)); assert.equal(S.wizard.current(s).id, 'device-kind');
  assert.equal(S.wizard.back(S.wizard.start()).index, 0);
  let t = S.wizard.answer(S.wizard.answer(S.wizard.answer(S.wizard.start(), 'custom').state, 'pc').state, 'connected').state;
  t = S.wizard.answer(t, { id: 'mac' }).state;
  while (S.wizard.current(t).id !== 'role') t = S.wizard.back(t);
  t = S.wizard.answer(t, 'standalone').state;
  assert.equal(t.answers.hub, undefined);
});
test('wizard: state is JSON-safe and review can be reopened with back()', () => {
  const r = run(['friend', true]);
  const reopened = S.wizard.back(JSON.parse(JSON.stringify(r.s)));
  assert.equal(S.wizard.current(reopened).done, false);
  assert.equal(S.wizard.answer(r.s, true).error, 'already finished');
});
test('wizard: standalone custom produces valid profile and no sync', () => {
  const r = run(['custom', 'pc', 'standalone', { tailscale: true, lan: false }, { primary: 'claude-cli' }, 'pause', { logDays: 0, encryption: true }, { channel: 'stable', daily: false }, true], { deviceId: 's' });
  assert.equal(r.validation.ok, true, JSON.stringify(r.validation.errors));
  assert.ok(S.SYNC_ITEMS.every((k) => !r.profile.sync[k]));
});
test('end to end: wizard -> save -> decide', () => {
  const r = run(['friend', true], { deviceId: 'f' });
  const d = S.decide(r.profile, { os: 'win32', ramGb: 16, gpu: { vramGb: 8 }, tailscaleUp: true }, []);
  assert.equal(d.mode, 'hub'); assert.equal(d.brain.use, 'local');
});
