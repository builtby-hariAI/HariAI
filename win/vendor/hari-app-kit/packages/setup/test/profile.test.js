// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../src');

const codes = (r) => r.errors.map((e) => e.code);
const withId = (p, id = 'dev-a') => { p.device.id = id; return p; };

test('defaults are valid and standalone', () => {
  const r = S.validate(S.defaults());
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('both presets are valid for every device kind', () => {
  assert.equal(S.validate(withId(S.preset('friend'))).ok, true);
  const mac = withId(S.preset('hari', { deviceKind: 'mac' }), 'mac');
  assert.equal(S.validate(mac).ok, true);
  const pc = withId(S.preset('hari', { deviceKind: 'pc' }));
  pc.hub = { id: 'mac', tailscaleName: 'mac-hub', lanAddress: null };
  assert.equal(S.validate(pc).ok, true, JSON.stringify(S.validate(pc).errors));
});

test('Hari preset: Mac hub, PC connected, sync all incl personality, Claude on, local models off', () => {
  const mac = S.preset('hari', { deviceKind: 'mac' });
  const pc = S.preset('hari', { deviceKind: 'pc' });
  assert.equal(mac.role, 'hub'); assert.equal(pc.role, 'connected');
  for (const p of [mac, pc]) {
    assert.ok(S.SYNC_ITEMS.every((k) => p.sync[k]));
    assert.ok([p.brain.primary, p.brain.fallback].includes('claude-cli'));
    assert.equal(p.brain.localModelEnabled, false);
    assert.equal(p.pcManager.enabled, true);
  }
  assert.equal(pc.brain.primary, 'claude-cli'); assert.equal(pc.brain.fallback, 'home');
  assert.equal(mac.brain.primary, 'claude-cli');
  assert.equal(pc.brain.keyRef, null);
});

test('Friend preset: this PC is hub, no sync, Claude off, local model picker', () => {
  const p = S.preset('friend');
  assert.equal(p.role, 'hub');
  assert.ok(S.SYNC_ITEMS.every((k) => !p.sync[k]));
  assert.ok(![p.brain.primary, p.brain.fallback].includes('claude-cli'));
  assert.equal(p.brain.primary, 'local'); assert.equal(p.brain.localModelEnabled, true); assert.equal(p.brain.localModel, null);
});

test('presets carry no personal data or identity', () => {
  for (const p of [S.preset('friend'), S.preset('hari', { deviceKind: 'mac' }), S.preset('hari')]) {
    assert.equal(p.device.id, null); assert.equal(p.device.name, null); assert.equal(p.hub, null);
  }
  assert.throws(() => S.preset('nope'));
});

test('presets are fresh copies', () => {
  const a = S.preset('friend'); a.sync.memory = true;
  assert.equal(S.preset('friend').sync.memory, false);
});

test('validation rules', () => {
  const bad = (mut, code) => { const p = withId(S.defaults()); mut(p); const r = S.validate(p); assert.ok(codes(r).includes(code), code + ' in ' + JSON.stringify(r.errors)); };
  bad((p) => { p.role = 'boss'; }, 'bad_role');
  bad((p) => { p.extra = 1; }, 'unknown_key');
  bad((p) => { p.version = 9; }, 'bad_version');
  bad((p) => { p.role = 'connected'; }, 'hub_required');
  bad((p) => { p.hub = { id: 'x' }; }, 'hub_not_allowed');
  bad((p) => { p.role = 'hub'; p.hub = { id: 'other' }; }, 'hub_is_other');
  bad((p) => { p.role = 'hub'; p.transports = { tailscale: false, lan: false }; }, 'no_transport');
  bad((p) => { p.sync.memory = true; }, 'sync_needs_peers');
  bad((p) => { p.sync.bogus = true; }, 'unknown_key');
  bad((p) => { p.brain.primary = 'gpt'; }, 'bad_value');
  bad((p) => { p.brain.primary = 'claude-cli'; p.brain.fallback = 'claude-cli'; }, 'same_as_primary');
  bad((p) => { p.brain.primary = 'own-key'; }, 'key_ref_required');
  bad((p) => { p.brain.primary = 'own-key'; p.brain.keyRef = 'sk-abc123'; }, 'secret_in_profile');
  bad((p) => { p.brain.primary = 'local'; }, 'local_not_enabled');
  bad((p) => { p.brain.localModel = 'm'; }, 'model_without_enable');
  bad((p) => { p.brain.primary = 'home'; }, 'home_needs_hub');
  bad((p) => { p.gameMode.behavior = 'x'; }, 'bad_value');
  bad((p) => { p.privacy.logDays = 9999; }, 'bad_value');
  bad((p) => { p.privacy.logDays = 1.5; }, 'bad_value');
  bad((p) => { p.updates.channel = 'nightly'; }, 'bad_value');
  bad((p) => { p.role = 'hub'; p.sync.personality = true; p.privacy.encryption = false; }, 'encryption_required');
  assert.equal(S.validate(null).ok, false);
  assert.throws(() => S.assertValid({}));
});

test('hub peer address is checked', () => {
  const p = withId(S.defaults()); p.role = 'connected'; p.hub = { id: 'h', lanAddress: 'bad addr!' };
  assert.ok(codes(S.validate(p)).includes('bad_value'));
});

test('migration v1 -> v2', () => {
  const m = S.migrate({ version: 1, role: 'satellite', hubId: 'mac1', sync: ['memory', 'notes', 'junk'], brain: 'claude', logDays: 7, update: 'beta', lan: true });
  assert.equal(m.from, 1); assert.equal(m.to, 2);
  const p = m.profile;
  assert.equal(p.role, 'connected'); assert.equal(p.hub.id, 'mac1');
  assert.deepEqual([p.sync.memory, p.sync.notes, p.sync.personality], [true, true, false]);
  assert.equal(p.brain.primary, 'claude-cli'); assert.equal(p.privacy.logDays, 7); assert.equal(p.updates.channel, 'beta'); assert.equal(p.transports.lan, true);
  p.device.id = 'a'; p.hub.tailscaleName = 't';
  assert.equal(S.validate(p).ok, true, JSON.stringify(S.validate(p).errors));
});

test('migration edge cases', () => {
  const solo = S.migrate({ version: 1, role: 'solo', sync: true, brain: 'home' }).profile;
  assert.equal(solo.role, 'standalone'); assert.equal(solo.sync.memory, false); assert.equal(solo.brain.primary, 'none');
  solo.device.id = 'x'; assert.equal(S.validate(solo).ok, true);
  const orphan = S.migrate({ version: 1, role: 'satellite' }).profile;
  assert.equal(orphan.role, 'standalone');
  const loc = S.migrate({ version: 1, role: 'hub', brain: 'local' }).profile;
  assert.equal(loc.brain.localModelEnabled, true);
  assert.equal(S.migrate({ version: 1, role: 'hub', brain: 'key' }).profile.brain.keyRef, 'default');
  assert.equal(S.migrate({ version: 1, role: 'hub', logDays: 99999 }).profile.privacy.logDays, 365);
});

test('migration current version is a no-op copy; future/bad versions refused; input not mutated', () => {
  const p = S.defaults(); const m = S.migrate(p);
  assert.equal(m.steps, 0); assert.notEqual(m.profile, p); assert.deepEqual(m.profile, p);
  const v1 = { version: 1, role: 'solo' }; const snap = JSON.stringify(v1); S.migrate(v1); assert.equal(JSON.stringify(v1), snap);
  assert.throws(() => S.migrate({ version: 99 }), /newer/);
  assert.throws(() => S.migrate({}), /version/);
  assert.throws(() => S.migrate(null));
});

test('store: atomic save, load, backup, corrupt/missing/too_new/invalid, migrates on load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-setup-'));
  const f = path.join(dir, 'setup.json');
  assert.equal(S.loadProfile(f).reason, 'missing');
  const p = withId(S.preset('friend'));
  S.saveProfile(f, p);
  assert.deepEqual(S.loadProfile(f).profile, p);
  p.updates.channel = 'beta'; S.saveProfile(f, p);
  assert.ok(fs.existsSync(f + '.bak'));
  assert.throws(() => S.saveProfile(f, { nope: 1 }));
  fs.writeFileSync(f, '{not json'); assert.equal(S.loadProfile(f).reason, 'corrupt');
  fs.writeFileSync(f, JSON.stringify({ version: 50 })); assert.equal(S.loadProfile(f).reason, 'too_new');
  fs.writeFileSync(f, JSON.stringify({ ...p, role: 'zzz' })); assert.equal(S.loadProfile(f).reason, 'invalid');
  fs.writeFileSync(f, JSON.stringify({ version: 1, role: 'hub', brain: 'none' }));
  const l = S.loadProfile(f); assert.equal(l.migrated, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('no preset or default turns on always-on listening', () => {
  for (const p of [S.defaults(), S.preset('friend'), S.preset('hari', { deviceKind: 'mac' }), S.preset('hari')]) {
    assert.ok(!/always|listen|wake|hotword|continuous/i.test(JSON.stringify(Object.keys(p).concat(Object.keys(p.privacy), Object.keys(p.gameMode)))));
  }
});
