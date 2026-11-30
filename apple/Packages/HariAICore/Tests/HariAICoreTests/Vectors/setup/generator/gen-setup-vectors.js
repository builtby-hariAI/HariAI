// Built by Hari - MIT License
'use strict';
// Generates the Swift setup-profile vectors from the REAL kit package (hari-app-kit feat/setup-profile, packages/setup/src).
// Usage: node gen-setup-vectors.js <path to a COPY of packages/setup/src> <output dir>
// decide() comes from ./decide-local-ai.js (kit decide + the Game Mode decision: pause/light hold only local AI).
// Never run against the kit tree itself; copy src somewhere temporary first.
const fs = require('node:fs');
const path = require('node:path');
const kit = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
const P = require(path.join(kit, 'profile.js'));
const { validate } = require(path.join(kit, 'validate.js'));
const { migrate } = require(path.join(kit, 'migrate.js'));
const { detectConflicts } = require(path.join(kit, 'conflicts.js'));
const { exportSetup, importSetup, ImportError } = require(path.join(kit, 'portable.js'));
const wizard = require(path.join(kit, 'wizard.js'));
const { decide, localModelCapable } = require('./decide-local-ai.js')(kit);

const J = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
const write = (name, obj) => fs.writeFileSync(path.join(out, name), JSON.stringify(obj, null, 1) + '\n');

// ---------- helpers ----------
function good(over = {}) { // a valid connected profile
  const p = P.hariPreset('pc');
  p.device = { id: 'pc-1', name: 'Gaming PC', kind: 'pc' };
  p.hub = { id: 'mac-1', tailscaleName: 'mac-mini', lanAddress: '192.168.1.10' };
  p.transports = { tailscale: true, lan: true };
  return Object.assign(p, over);
}
const pcConnected = () => good();
const macHub = () => { const p = P.hariPreset('mac'); p.device = { id: 'mac-1', name: 'Mac mini', kind: 'mac' }; return p; };
const friendHub = () => { const p = P.friendPreset(); p.device = { id: 'friend-pc', name: 'Friend PC', kind: 'pc' }; return p; };
const standalone = (brain) => { const p = P.defaults(); p.device = { id: 'solo-1', name: 'Solo', kind: 'pc' }; if (brain) p.brain = { ...p.brain, ...brain }; return p; };

// ---------- validation ----------
const vcases = [];
const vc = (name, fn, base = good) => { const p = base(); const r = fn(p); vcases.push({ name, profile: J(r === undefined ? p : r) }); };
vc('valid connected', () => {});
vc('valid hub mac', () => {}, macHub);
vc('valid friend hub', () => {}, friendHub);
vc('valid standalone', () => {}, () => standalone());
vc('valid standalone local brain', () => {}, () => standalone({ primary: 'local', localModelEnabled: true, localModel: 'llama3' }));
vc('not an object (string)', () => 'nope');
vc('not an object (array)', () => []);
vc('not an object (null)', () => null);
vc('unknown top key', (p) => { p.extra = 1; });
vc('bad version', (p) => { p.version = 1; });
vc('missing version', (p) => { delete p.version; });
vc('device not object', (p) => { p.device = 'x'; });
vc('device id empty', (p) => { p.device.id = ''; });
vc('device id too long', (p) => { p.device.id = 'x'.repeat(201); });
vc('device id 200 ok', (p) => { p.device.id = 'x'.repeat(200); });
vc('device id number', (p) => { p.device.id = 5; });
vc('device kind bad', (p) => { p.device.kind = 'tablet'; });
vc('device kind phone', (p) => { p.device.kind = 'phone'; });
vc('role bad', (p) => { p.role = 'boss'; });
vc('role missing', (p) => { delete p.role; });
vc('hub not object', (p) => { p.hub = 'mac'; });
vc('hub id missing', (p) => { p.hub = { tailscaleName: 'x' }; });
vc('hub tailscaleName empty', (p) => { p.hub.tailscaleName = ''; });
vc('hub lanAddress weird', (p) => { p.hub.lanAddress = '10.0.0.1 /x'; });
vc('hub lanAddress ipv6 ok', (p) => { p.hub.lanAddress = 'fe80::1'; });
vc('hub lanAddress null ok', (p) => { p.hub.lanAddress = null; });
vc('connected without hub', (p) => { p.hub = null; });
vc('standalone with hub', (p) => { p.role = 'standalone'; p.sync = P.allSync(false); p.brain = { ...p.brain, primary: 'none', fallback: null }; });
vc('hub pointing at other hub', (p) => { p.role = 'hub'; p.brain.primary = 'claude-cli'; p.brain.fallback = null; });
vc('hub pointing at itself', (p) => { p.role = 'hub'; p.hub = { id: 'pc-1', tailscaleName: null, lanAddress: null }; p.brain.primary = 'claude-cli'; p.brain.fallback = null; });
vc('hub with null ids both', (p) => { p.role = 'hub'; p.device.id = null; p.hub = { id: 'x' }; p.brain.primary = 'claude-cli'; p.brain.fallback = null; });
vc('transports missing', (p) => { delete p.transports; });
vc('transports not boolean', (p) => { p.transports.lan = 'yes'; });
vc('no transport connected', (p) => { p.transports = { tailscale: false, lan: false }; });
vc('no transport standalone ok', () => {}, () => { const p = standalone(); p.transports = { tailscale: false, lan: false }; return p; });
vc('sync not object', (p) => { p.sync = []; });
vc('sync item missing', (p) => { delete p.sync.notes; });
vc('sync item string', (p) => { p.sync.notes = 'yes'; });
vc('sync unknown item', (p) => { p.sync.photos = true; });
vc('standalone with sync', () => {}, () => { const p = standalone(); p.sync.memory = true; return p; });
vc('brain not object', (p) => { p.brain = 3; });
vc('brain primary bad', (p) => { p.brain.primary = 'gpt'; });
vc('brain fallback none', (p) => { p.brain.fallback = 'none'; });
vc('brain fallback bad', (p) => { p.brain.fallback = 'zzz'; });
vc('brain fallback same', (p) => { p.brain.fallback = 'home'; });
vc('brain localModelEnabled not bool', (p) => { p.brain.localModelEnabled = 'no'; });
vc('brain localModel empty', (p) => { p.brain.localModel = ''; });
vc('brain keyRef secret sk-', (p) => { p.brain = { ...p.brain, keyRef: 'sk-abc123' }; });
vc('brain keyRef secret ghp_', (p) => { p.brain = { ...p.brain, keyRef: 'ghp_abc' }; });
vc('brain keyRef secret xoxb-', (p) => { p.brain = { ...p.brain, keyRef: 'xoxb-1' }; });
vc('brain keyRef secret AIza', (p) => { p.brain = { ...p.brain, keyRef: 'AIzaSy' }; });
vc('brain keyRef private key', (p) => { p.brain = { ...p.brain, keyRef: 'x BEGIN RSA PRIVATE KEY x' }; });
vc('brain keyRef normal name', (p) => { p.brain = { ...p.brain, primary: 'own-key', keyRef: 'my-key' }; });
vc('brain keyRef sk in middle ok', (p) => { p.brain = { ...p.brain, primary: 'own-key', keyRef: 'my-sk-key' }; });
vc('own-key without keyRef', (p) => { p.brain = { ...p.brain, primary: 'own-key' }; });
vc('own-key fallback without keyRef', (p) => { p.brain = { ...p.brain, fallback: 'own-key' }; });
vc('local brain but models off', (p) => { p.brain = { ...p.brain, primary: 'local' }; });
vc('local fallback but models off', (p) => { p.brain = { ...p.brain, fallback: 'local' }; });
vc('model without enable', (p) => { p.brain.localModel = 'llama3'; });
vc('home brain standalone', () => {}, () => standalone({ primary: 'home' }));
vc('home fallback standalone', () => {}, () => standalone({ primary: 'claude-cli', fallback: 'home' }));
vc('home on hub warns', (p) => { p.role = 'hub'; p.hub = null; p.device.id = 'pc-1'; p.brain = { ...p.brain, primary: 'home', fallback: 'claude-cli' }; });
vc('gameMode bad', (p) => { p.gameMode.behavior = 'stop'; });
vc('gameMode missing', (p) => { delete p.gameMode; });
vc('gameMode light', (p) => { p.gameMode.behavior = 'light'; });
vc('pcManager not bool', (p) => { p.pcManager.enabled = 1; });
vc('privacy not object', (p) => { p.privacy = null; });
vc('logDays negative', (p) => { p.privacy.logDays = -1; });
vc('logDays 365', (p) => { p.privacy.logDays = 365; });
vc('logDays 366', (p) => { p.privacy.logDays = 366; });
vc('logDays fraction', (p) => { p.privacy.logDays = 1.5; });
vc('logDays string', (p) => { p.privacy.logDays = '30'; });
vc('logDays zero', (p) => { p.privacy.logDays = 0; });
vc('encryption not bool', (p) => { p.privacy.encryption = 'on'; });
vc('encryption off with personality', (p) => { p.privacy.encryption = false; });
vc('encryption off chat history only', (p) => { p.privacy.encryption = false; p.sync.personality = false; });
vc('encryption off, no sensitive sync', (p) => { p.privacy.encryption = false; p.sync.personality = false; p.sync.chatHistory = false; });
vc('updates bad channel', (p) => { p.updates.channel = 'nightly'; });
vc('updates daily not bool', (p) => { p.updates.daily = 'daily'; });
vc('updates missing', (p) => { delete p.updates; });
vc('many errors', (p) => { p.role = 'x'; p.transports = 1; p.sync = 2; p.brain = 3; p.gameMode = 4; p.pcManager = 5; p.privacy = 6; p.updates = 7; p.device = 8; });
write('validation.json', { cases: vcases.map((c) => ({ ...c, expected: J(validate(c.profile)) })) });

// ---------- presets ----------
const presets = [];
for (const [name, kind] of [['hari', undefined], ['hari', 'pc'], ['hari', 'mac'], ['hari', 'phone'], ['friend', undefined], ['friend', 'mac']]) {
  const opts = kind === undefined ? {} : { deviceKind: kind };
  const p = P.preset(name, opts);
  presets.push({ name, deviceKind: kind === undefined ? null : kind, expected: J(p), validation: J(validate(p)) });
}
write('presets.json', { cases: presets, unknownPreset: (() => { try { P.preset('nope'); } catch (e) { return e.message; } })(), defaults: J(P.defaults()) });

// ---------- migration ----------
const mig = [];
const mc = (name, input) => {
  let expected;
  try { const m = migrate(J(input)); expected = { ok: true, profile: J(m.profile), from: m.from, to: m.to, steps: m.steps, validation: J(validate(m.profile)) }; }
  catch (e) { expected = { ok: false, kind: /newer/.test(e.message) ? 'too_new' : /object/.test(e.message) ? 'not_object' : 'no_version' }; }
  mig.push({ name, input: J(input), expected });
};
mc('solo minimal', { version: 1, role: 'solo' });
mc('solo with sync (cleared)', { version: 1, role: 'solo', sync: true, brain: 'claude' });
mc('solo home brain -> none', { version: 1, role: 'solo', brain: 'home' });
mc('solo local brain', { version: 1, role: 'solo', brain: 'local' });
mc('solo key brain', { version: 1, role: 'solo', brain: 'key' });
mc('hub claude all sync', { version: 1, role: 'hub', brain: 'claude', sync: true, tailscale: true, lan: true });
mc('hub sync list', { version: 1, role: 'hub', sync: ['memory', 'notes', 'bogus'], lan: true, tailscale: false });
mc('satellite with hub', { version: 1, role: 'satellite', hubId: 'mac-1', brain: 'home', sync: ['settings'], logDays: 7, update: 'beta' });
mc('satellite numeric hubId', { version: 1, role: 'satellite', hubId: 42, brain: 'claude' });
mc('satellite without hub', { version: 1, role: 'satellite', brain: 'home', sync: true });
mc('unknown role', { version: 1, role: 'wizard' });
mc('no role', { version: 1 });
mc('logDays clamp high', { version: 1, role: 'hub', logDays: 9999 });
mc('logDays clamp low', { version: 1, role: 'hub', logDays: -5 });
mc('logDays fraction ignored', { version: 1, role: 'hub', logDays: 2.5 });
mc('update stable', { version: 1, role: 'hub', update: 'stable' });
mc('tailscale false', { version: 1, role: 'hub', tailscale: false, lan: false });
mc('already v2 passes through', J(P.hariPreset('mac')));
mc('future version', { version: 3, role: 'hub' });
mc('version zero', { version: 0 });
mc('version fraction', { version: 1.5 });
mc('version string', { version: '1' });
mc('no version', { role: 'solo' });
mc('null', null);
mc('number', 5);
mc('array', []);
write('migration.json', { cases: mig });

// ---------- conflicts ----------
const cf = [];
const cc = (name, profile, peers, ctx) => cf.push({ name, profile: J(profile), peers: J(peers), ctx: ctx === undefined ? null : J(ctx), expected: J(detectConflicts(profile, peers, ctx === undefined ? undefined : ctx)) });
const hubPeer = (o = {}) => ({ id: 'mac-1', role: 'hub', online: true, ...o });
cc('connected, hub fine', pcConnected(), [hubPeer()], { tailscaleUp: true, lanAvailable: true });
cc('connected, no peers', pcConnected(), [], { tailscaleUp: true });
cc('connected, hub offline', pcConnected(), [hubPeer({ online: false })], { tailscaleUp: true });
cc('connected, hub not hub', pcConnected(), [hubPeer({ role: 'connected' })], { tailscaleUp: true });
cc('connected, hub role unknown', pcConnected(), [{ id: 'mac-1' }], { tailscaleUp: true });
cc('connected, two hubs', pcConnected(), [hubPeer(), { id: 'other', role: 'hub' }], { tailscaleUp: true });
cc('connected, peers disagree', pcConnected(), [hubPeer(), { id: 'p2', role: 'connected', hubId: 'zzz' }, { id: 'p3', role: 'connected', hubId: 'mac-1' }], { tailscaleUp: true });
cc('connected, transport mismatch', (() => { const p = pcConnected(); p.hub.lanAddress = null; p.transports = { tailscale: false, lan: true }; return p; })(), [hubPeer()], { lanAvailable: true });
cc('connected, hub tailscale only, ts off', (() => { const p = pcConnected(); p.hub.lanAddress = null; p.transports.tailscale = false; return p; })(), [hubPeer()], {});
cc('hub vs other hub', macHub(), [{ id: 'other', role: 'hub' }], { tailscaleUp: true });
cc('hub self listed as peer', macHub(), [{ id: 'mac-1', role: 'hub' }], { tailscaleUp: true });
cc('hub clean', macHub(), [{ id: 'pc-1', role: 'connected', hubId: 'mac-1' }], { tailscaleUp: true });
cc('hub no route', macHub(), [], { tailscaleUp: false, lanAvailable: false });
cc('standalone two hubs', standalone(), [{ id: 'a', role: 'hub' }, { id: 'b', role: 'hub' }], {});
cc('standalone one hub', standalone(), [{ id: 'a', role: 'hub' }], {});
cc('standalone no route skipped', standalone(), [], { tailscaleUp: false });
cc('no ctx at all', pcConnected(), [hubPeer()]);
cc('ctx lan unspecified ts down', (() => { const p = pcConnected(); p.transports = { tailscale: false, lan: true }; return p; })(), [hubPeer()], { tailscaleUp: false });
cc('ctx lan explicitly false', (() => { const p = pcConnected(); p.transports = { tailscale: false, lan: true }; return p; })(), [hubPeer()], { lanAvailable: false });
cc('severity sorting', pcConnected(), [hubPeer({ online: false, role: 'connected' })], { tailscaleUp: false, lanAvailable: false });
cc('peers with falsy ids ignored', macHub(), [{ role: 'hub' }, { id: '', role: 'hub' }, null], { tailscaleUp: true });
write('conflicts.json', { cases: cf });

// ---------- decide ----------
const profiles = {
  'hari-mac-hub': (() => { const p = macHub(); p.transports = { tailscale: true, lan: false }; return p; })(),
  'hari-pc-connected': pcConnected(),
  'hari-pc-ts-only': (() => { const p = pcConnected(); p.transports = { tailscale: true, lan: false }; return p; })(),
  'hari-pc-local-first': (() => { const p = pcConnected(); p.brain = { primary: 'local', fallback: 'home', localModelEnabled: true, localModel: 'llama3', keyRef: null }; return p; })(),
  'hari-pc-lightgame': (() => { const p = pcConnected(); p.gameMode.behavior = 'light'; p.brain = { primary: 'local', fallback: 'home', localModelEnabled: true, localModel: 'qwen', keyRef: null }; return p; })(),
  'hari-pc-ignoregame': (() => { const p = pcConnected(); p.gameMode.behavior = 'ignore'; p.brain = { primary: 'local', fallback: 'claude-cli', localModelEnabled: true, localModel: null, keyRef: null }; return p; })(),
  'friend-hub': friendHub(),
  'friend-hub-lan-model': (() => { const p = friendHub(); p.transports = { tailscale: false, lan: true }; p.brain.localModel = 'phi'; p.sync.notes = true; return p; })(),
  'hub-own-key-claude': (() => { const p = macHub(); p.brain = { primary: 'own-key', fallback: 'claude-cli', localModelEnabled: false, localModel: null, keyRef: 'main' }; p.transports.lan = true; return p; })(),
  'hub-home-warn': (() => { const p = macHub(); p.brain = { primary: 'home', fallback: 'claude-cli', localModelEnabled: false, localModel: null, keyRef: null }; return p; })(),
  'standalone-claude': standalone({ primary: 'claude-cli' }),
  'standalone-local': standalone({ primary: 'local', fallback: 'claude-cli', localModelEnabled: true, localModel: 'llama3' }),
  'standalone-none': (() => { const p = standalone(); p.gameMode.behavior = 'ignore'; p.privacy.logDays = 0; p.pcManager.enabled = false; return p; })(),
  'phone-connected-home': (() => { const p = pcConnected(); p.device = { id: 'phone-1', name: 'iPhone', kind: 'phone' }; p.brain = { primary: 'home', fallback: null, localModelEnabled: false, localModel: null, keyRef: null }; p.pcManager.enabled = false; return p; })(),
};
const capsSet = {
  'win-big-all-up': { os: 'win32', ramGb: 32, gpu: { vramGb: 12 }, tailscaleUp: true, lanAvailable: true, claudeCliLoggedIn: true, keyPresent: true, hasVoice: true },
  'win-weak-ts': { os: 'win32', ramGb: 8, gpu: null, tailscaleUp: true, claudeCliLoggedIn: false, hasVoice: false },
  'win-mid-gpu-game': { os: 'win32', ramGb: 8, gpu: { vramGb: 6 }, tailscaleUp: true, lanAvailable: false, claudeCliLoggedIn: true, gameModeActive: true },
  'mac-claude-ts': { os: 'darwin', ramGb: 16, tailscaleUp: true, claudeCliLoggedIn: true },
  'mac-offline': { os: 'darwin', ramGb: 16 },
  'ios-lan-only': { os: 'ios', ramGb: 6, lanAvailable: true, hasVoice: true },
  'win-nothing': {},
  'win-gamemode-claude': { os: 'win32', ramGb: 64, gpu: { vramGb: 24 }, tailscaleUp: true, lanAvailable: true, claudeCliLoggedIn: true, keyPresent: true, gameModeActive: true },
};
const peerSets = {
  'none': [],
  'hub-online': [{ id: 'mac-1', role: 'hub', online: true }],
  'hub-offline': [{ id: 'mac-1', role: 'hub', online: false }],
  'hub-no-brain': [{ id: 'mac-1', role: 'hub', online: true, brainServing: false }],
  'hub-wrong-role': [{ id: 'mac-1', role: 'standalone', online: true }],
  'two-hubs': [{ id: 'mac-1', role: 'hub', online: true }, { id: 'other', role: 'hub', online: true }],
  'hub-plus-clients': [{ id: 'mac-1', role: 'hub' }, { id: 'phone-1', role: 'connected', hubId: 'zzz' }],
};
const dcases = [];
for (const [pn, prof] of Object.entries(profiles)) for (const [cn, caps] of Object.entries(capsSet)) for (const [en, peers] of Object.entries(peerSets)) {
  dcases.push({ name: `${pn} | ${cn} | ${en}`, profile: pn, caps: cn, peers: en, expected: J(decide(prof, caps, peers)) });
}
// caps omitted entirely and peers omitted entirely
dcases.push({ name: 'defaults: no caps, no peers', profile: 'hari-pc-connected', caps: null, peers: null, expected: J(decide(profiles['hari-pc-connected'])) });
const lm = [];
for (const [ram, gpu] of [[0, null], [7.9, null], [8, null], [8, { vramGb: 3.9 }], [8, { vramGb: 4 }], [15.9, null], [16, null], [32, { vramGb: 0 }], [undefined, null], [4, { vramGb: 24 }]]) {
  const caps = { ramGb: ram, gpu }; lm.push({ caps: J(caps), expected: localModelCapable(caps) });
}
fs.writeFileSync(path.join(out, 'decide.json'), JSON.stringify({ profiles: J(profiles), caps: J(capsSet), peers: J(peerSets), cases: dcases, localModelCapable: lm }) + '\n');

// ---------- export / import ----------
const KEY = 'pairing-key-0123456789';
const exps = [];
const ec = (name, profile, opts) => {
  const o = opts || {};
  const bundle = exportSetup(profile, { self: o.self, pairKey: o.pairKey });
  exps.push({ name, profile: J(profile), self: J(o.self === undefined ? null : o.self), pairKey: o.pairKey === undefined ? null : o.pairKey, expected: J(bundle) });
  return bundle;
};
const selfMac = { id: 'mac-1', tailscaleName: 'mac-mini', lanAddress: '10.0.0.5' };
const bHub = ec('hub export with self', macHub(), { self: selfMac });
const bHubKey = ec('hub export with self and key', macHub(), { self: selfMac, pairKey: KEY });
const bHubNoSelf = ec('hub export without self', macHub());
const bHubPartialSelf = ec('hub export partial self', macHub(), { self: { id: 'mac-1' } });
const bConn = ec('connected export', pcConnected(), { pairKey: KEY });
const bFriend = ec('friend export', friendHub(), { self: { id: 'friend-pc', tailscaleName: 'fpc' } });
const bSolo = ec('standalone export', standalone({ primary: 'claude-cli' }));
const bUni = ec('unicode strings', (() => { const p = macHub(); p.device.name = 'Mac mini éè ☃ 😀 "q" \\ \n'; p.brain.localModel = null; p.brain.keyRef = 'küï'; return p; })(), { self: selfMac });
write('portable-export.json', { cases: exps });

const imps = [];
const dev = { id: 'pc-1', name: 'Gaming PC', kind: 'pc' };
// kit rc2: anything that changes role, hub, transports or sync needs a valid pairing-key HMAC AND the user's confirm.
// `options.confirmYes` means "the user said yes" (the Swift test passes confirm: { _ in true }). Besides the plain case,
// every case that the gate refuses as unsigned also gets a "[signed + confirmed]" twin (re-signed with KEY), so the
// profile outputs (role rules, brain collapse, warnings) stay covered.
const runImport = (bundle, o) => {
  const real = Object.assign({}, o);
  delete real.confirmYes;
  if (o.confirmYes) real.confirm = () => true;
  try { const r = importSetup(J(bundle), real); return { ok: true, profile: J(r.profile), warnings: J(r.warnings), changes: J(r.changes) }; }
  catch (e) { return e instanceof ImportError ? { ok: false, code: e.code, errors: J(e.errors === undefined ? null : e.errors) } : { ok: false, code: 'migrate_error', errors: null }; }
};
const ic = (name, bundle, opts) => {
  const o = opts || {};
  const expected = runImport(bundle, o);
  imps.push({ name, bundle: J(bundle), options: J(o), expected });
  if (!expected.ok && expected.code === 'signature_required' && !o.pairKey) {
    const signed = rehash(bundle, true);
    const so = Object.assign({}, o, { pairKey: KEY, requireHmac: true, confirmYes: true });
    imps.push({ name: name + ' [signed + confirmed]', bundle: J(signed), options: J(so), expected: runImport(signed, so) });
  }
};
const tamper = (b, fn) => { const c = J(b); fn(c); return c; };
const rehash = (b, withKey) => { // rebuild a bundle with a valid hash after editing its body (so deeper checks are reached)
  const c = J(b); delete c.sha256; delete c.hmac;
  const probe = exportSetup(P.defaults(), {});
  const { canonical } = require(path.join(kit, 'portable.js'));
  const crypto = require('node:crypto');
  const text = canonical(c);
  c.sha256 = crypto.createHash('sha256').update(text).digest('hex');
  if (withKey) c.hmac = crypto.createHmac('sha256', KEY).update(text).digest('hex');
  void probe; return c;
};
ic('hub setup lands as connected', bHub, { device: dev });
ic('hub setup with key and requireHmac', bHubKey, { device: dev, pairKey: KEY, requireHmac: true });
ic('signed bundle imported without key', bHubKey, { device: dev });
ic('signed bundle wrong key', bHubKey, { device: dev, pairKey: 'other-key' });
ic('unsigned bundle with key', bHub, { device: dev, pairKey: KEY });
ic('unsigned bundle requireHmac', bHub, { device: dev, requireHmac: true });
ic('hub setup without self (hub null) -> invalid', bHubNoSelf, { device: dev });
ic('hub partial self', bHubPartialSelf, { device: dev });
ic('role override hub', bHub, { device: dev, role: 'hub' });
ic('role override standalone', bHub, { device: dev, role: 'standalone' });
ic('role override connected', bHub, { device: dev, role: 'connected' });
ic('role override bogus', bHub, { device: dev, role: 'king' });
ic('self hub', bHub, { device: { id: 'mac-1', name: 'Mac mini' } });
ic('connected export keeps hub', bConn, { device: dev, pairKey: KEY });
ic('connected export as hub', bConn, { device: dev, role: 'hub', pairKey: KEY });
ic('connected export as standalone', bConn, { device: dev, role: 'standalone', pairKey: KEY });
ic('friend hub imported', bFriend, { device: { id: 'pc-9', name: 'Mine', kind: 'phone' } });
ic('friend hub as standalone', bFriend, { device: dev, role: 'standalone' });
ic('standalone export imported', bSolo, { device: dev });
ic('standalone export as hub', bSolo, { device: dev, role: 'hub' });
ic('unicode bundle', bUni, { device: dev });
ic('device without name/kind', bHub, { device: { id: 'x' } });
ic('no device', bHub, {});
ic('device without id', bHub, { device: { name: 'x' } });
ic('not a bundle', { hello: 1 });
ic('wrong format', tamper(bHub, (b) => { b.format = 'other'; }), { device: dev });
ic('wrong format version', tamper(bHub, (b) => { b.formatVersion = 2; }), { device: dev });
ic('altered body', tamper(bHub, (b) => { b.profile.brain.primary = 'local'; }), { device: dev });
ic('missing sha', tamper(bHub, (b) => { delete b.sha256; }), { device: dev });
ic('altered sha', tamper(bHub, (b) => { b.sha256 = b.sha256.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')); }), { device: dev });
ic('altered hmac', tamper(bHubKey, (b) => { b.hmac = b.hmac.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')); }), { device: dev, pairKey: KEY });
ic('hmac wrong length', tamper(bHubKey, (b) => { b.hmac = 'abcd'; }), { device: dev, pairKey: KEY });
ic('rehashed invalid: personality without encryption', rehash(tamper(bHub, (b) => { b.profile.privacy.encryption = false; })), { device: dev });
ic('rehashed invalid: bad brain', rehash(tamper(bHub, (b) => { b.profile.brain.primary = 'gpt'; })), { device: dev });
ic('rehashed: home brain dropped for standalone', rehash(tamper(bConn, (b) => {})), { device: dev, role: 'standalone' });
ic('rehashed: same brain collapse', rehash(tamper(bConn, (b) => { b.profile.brain.primary = 'claude-cli'; b.profile.brain.fallback = 'home'; })), { device: dev, role: 'hub' });
ic('rehashed: fallback equals primary dropped', rehash(tamper(bConn, (b) => { b.profile.brain.primary = 'claude-cli'; b.profile.brain.fallback = 'claude-cli'; })), { device: dev });
ic('rehashed with key', rehash(tamper(bConn, (b) => { b.profile.updates.channel = 'stable'; }), true), { device: dev, pairKey: KEY });
ic('rehashed: no sourceRole', rehash(tamper(bHub, (b) => { delete b.profile.sourceRole; })), { device: dev });
ic('rehashed: no sourceRole with role', rehash(tamper(bHub, (b) => { delete b.profile.sourceRole; })), { device: dev, role: 'standalone' });
ic('rehashed: v1 profile inside bundle', rehash(tamper(bHub, (b) => { b.profileVersion = 1; b.profile = { role: 'satellite', hubId: 'mac-1', brain: 'claude', sync: true, sourceRole: 'hub' }; })), { device: dev });
ic('rehashed: future profile version', rehash(tamper(bHub, (b) => { b.profileVersion = 9; })), { device: dev });
write('portable-import.json', { pairKey: KEY, cases: imps });

// ---------- wizard ----------
const norm = (s) => J({ answers: s.answers, index: s.index, done: s.done === true });
const wcases = [];
const wc = (name, actions, finishOpts) => {
  let s = wizard.start();
  const steps = [{ op: 'start', state: norm(s), current: J(wizard.current(s)) }];
  for (const a of actions) {
    if (a.op === 'answer') { const r = wizard.answer(s, J(a.value)); s = r.state; steps.push({ op: 'answer', value: J(a.value), state: norm(s), error: r.error === undefined ? null : r.error, current: J(wizard.current(s)) }); }
    else if (a.op === 'back') { s = wizard.back(s); steps.push({ op: 'back', state: norm(s), current: J(wizard.current(s)) }); }
    else if (a.op === 'preview' || a.op === 'finish') { const r = wizard[a.op](s, a.opts); steps.push({ op: a.op, opts: J(a.opts === undefined ? null : a.opts), result: J(r) }); }
  }
  wcases.push({ name, actions: J(actions), steps });
};
const A = (value) => ({ op: 'answer', value });
const B = { op: 'back' };
const F = (opts) => ({ op: 'finish', opts });
const PV = (opts) => ({ op: 'preview', opts });
const customAll = (role) => [A('custom'), A('pc'), A(role)].concat(role === 'connected' ? [A({ id: 'mac-1', tailscaleName: 'mac-mini', lanAddress: '10.0.0.5' })] : [])
  .concat([A({ tailscale: true, lan: false })]).concat(role === 'standalone' ? [] : [A({ memory: true, notes: true, settings: true, chatHistory: false, personality: false })])
  .concat([A({ primary: role === 'standalone' ? 'local' : 'claude-cli', fallback: null, localModel: 'llama3' }), A('light'), A({ logDays: 14, encryption: true }), A({ channel: 'beta', daily: false }), A(true), F({ deviceId: 'dev-1', deviceName: 'My device' })]);
wc('hari mac full', [A('hari'), A('mac'), PV({ deviceId: 'mac-1' }), A(true), F({ deviceId: 'mac-1', deviceName: 'Mac mini' })]);
wc('hari pc full', [A('hari'), A('pc'), A(true), F({ deviceId: 'pc-1' })]);
wc('hari phone', [A('hari'), A('phone'), A(true), F()]);
wc('friend full', [A('friend'), A(true), F({ deviceId: 'f-1', deviceName: 'Friend PC' })]);
wc('custom connected', customAll('connected'));
wc('custom hub', customAll('hub'));
wc('custom standalone', customAll('standalone'));
wc('custom brain local fallback', [A('custom'), A('mac'), A('standalone'), A({ tailscale: false, lan: true }), A({ primary: 'claude-cli', fallback: 'local' }), A('ignore'), A({ logDays: 0, encryption: false }), A({ channel: 'stable', daily: true }), A(true), F({ deviceId: 'd' })]);
wc('custom own-key without keyRef -> invalid', [A('custom'), A('pc'), A('standalone'), A({ tailscale: true, lan: false }), A({ primary: 'own-key' }), A('pause'), A({ logDays: 30, encryption: true }), A({ channel: 'stable', daily: true }), A(true), F()]);
wc('custom connected, hub from wrong kind', [A('custom'), A('pc'), A('connected'), A({ id: 'h', lanAddress: null }), PV()]);
wc('invalid answers rejected', [A('nope'), A('hari'), A('tablet'), A('pc'), A(false), A('x'), A(true), A(true)]);
wc('invalid custom answers', [A('custom'), A('robot'), A('pc'), A('boss'), A('hub'), A({ tailscale: false, lan: false }), A({ tailscale: true }), A({ tailscale: true, lan: false }), A({ memory: true }), A({ memory: true, notes: true, settings: true, chatHistory: true, personality: true }), A({ primary: 'gpt' }), A({ primary: 'none' }), A('stop'), A('light'), A({ logDays: 1.5, encryption: true }), A({ logDays: 400, encryption: true }), A({ logDays: 1, encryption: 'y' }), A({ channel: 'x', daily: true }), A({ channel: 'beta', daily: true }), A(false), A(true)]);
wc('invalid hub answers', [A('custom'), A('pc'), A('connected'), A(null), A('mac'), A({ id: '' }), A({ id: 5 }), A({ id: 'ok' })]);
wc('back and forth', [A('hari'), B, B, A('friend'), B, A('custom'), A('mac'), B, B, B, B, B]);
wc('back at start', [B, B, A('friend'), B, B]);
wc('change preset prunes answers', [A('custom'), A('pc'), A('standalone'), A({ tailscale: true, lan: true }), B, B, B, B, A('hari'), A('mac'), PV({ deviceId: 'x' })]);
wc('change role prunes hub and sync', [A('custom'), A('pc'), A('connected'), A({ id: 'h1' }), A({ tailscale: true, lan: true }), A({ memory: true, notes: false, settings: false, chatHistory: false, personality: false }), B, B, B, B, A('standalone'), PV()]);
wc('change role to hub keeps rest', [A('custom'), A('mac'), A('standalone'), A({ tailscale: true, lan: false }), B, B, A('hub'), A({ tailscale: true, lan: true }), PV({ deviceId: 'h' })]);
wc('answer after done', [A('friend'), A(true), A(true), B, A(true)]);
wc('back from done then review again', [A('friend'), A(true), B, A(true), F({ deviceId: 'z' })]);
wc('review needs true', [A('friend'), A(false), A('yes'), A(true)]);
wc('preview mid-way custom', [A('custom'), PV(), A('pc'), PV(), A('connected'), PV({ deviceId: 'q', deviceName: 'Q' }), A({ id: 'hub-9', tailscaleName: 'h9' }), PV()]);
wc('hari mac to pc by back', [A('hari'), A('mac'), B, A('pc'), A(true), F({ deviceId: 'p' })]);
write('wizard.json', { cases: wcases });

console.log('vectors written to ' + out);
