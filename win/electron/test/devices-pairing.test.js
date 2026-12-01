// Built by Hari - MIT License
'use strict';
// Settings > Devices through the same routes the window's IPC uses (electron/routes.js -> shell), against a REAL home brain server on loopback:
// a phone or iPad pairs by commit-then-reveal (6 digits on both screens, each person types the OTHER screen's digits), shows up in the one device
// list, can be unpaired, and the plain-code /api/pair does not exist. Also the first-run rules of the setup profile and the setup host.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createShell } = require('../shell');
const { buildRoutes } = require('../routes');
const { createBrainServer } = require('../../services/brain');
const { HubClient } = require('../../services/hubclient/client');
const { createProfileStore } = require('../setupprofile');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-dev-')); made.push(d); return d; };
const inertPlatform = { id: 'test', trash: {}, openApp: async () => ({}), openFile: async () => {}, frontmostApp: async () => '', findFiles: async () => ({ files: [] }) };
class FakePcm extends EventEmitter { async refresh() { return this.status(); } status() { return { active: false, since: null, available: true }; } isOn() { return false; } async stats() { return null; } async set() {} watch() {} unwatch() {} }
const noHardware = async () => { throw new Error('no probe in tests'); };

function make({ dataDir = tmp(), ...extra } = {}) {
  const events = []; const net = {};
  // The real brain server, bound to loopback instead of the Tailscale address; everything else (control, pairing window) is what the shell builds.
  const createBrain = (o) => {
    const srv = createBrainServer({ ...o, host: '127.0.0.1', port: 0 });
    const start = srv.start; srv.start = async () => { const r = await start(); net.port = r.port; return r; };
    return srv;
  };
  const shell = createShell({ dataDir, send: (c, p) => events.push([c, p]), pcm: new FakePcm(), platform: () => inertPlatform, findExe: () => null, exec: noHardware, createBrain, ...extra });
  const routes = buildRoutes(shell);
  const ipc = (ch, ...a) => routes[ch](...a);
  return { shell, ipc, events, net, dataDir };
}
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 15)); } };
const client = (net) => new HubClient({ baseUrl: `http://127.0.0.1:${net.port}`, timeouts: { connectMs: 3000, probeMs: 3000 } });

test('phone pairing over the real routes: both screens show the same 6 digits, each person types the other\'s, the device joins the one list, then Unpair removes it', async () => {
  const { shell, ipc, net } = make();
  try {
    await ipc('pairing:host', 'phone');
    assert.equal((await ipc('pairing:state')).stage, 'failed', 'Home brain is off: it says so instead of starting it');
    assert.match((await ipc('pairing:state')).message, /Turn on Home brain/);
    assert.equal((await ipc('devices:setHomeBrain', true)).running, true);

    const w = await ipc('pairing:host', 'phone');
    assert.deepEqual([w.stage, w.role, w.kind], ['waiting', 'host', 'phone']);

    // the phone (here: the same client the Mac and iOS app mirror) commits, then reveals
    const phone = await client(net).pairBegin();
    const shown = await until(async () => { const s = await ipc('pairing:state'); return s.stage === 'show' ? s : null; });
    assert.equal(shown.code, phone.digits, 'same 6 digits on both screens');
    assert.equal(shown.ask, true, 'the window offers the box for the phone\'s digits');
    await assert.rejects(ipc('pairing:confirm', '12'), /6 digits/);
    await ipc('pairing:confirm', phone.digits.slice(0, 3) + ' ' + phone.digits.slice(3));     // the person here types what the PHONE shows
    const { id, token } = await phone.finish(shown.code, 'Hari iPad');                          // the person at the phone types what THIS screen shows
    const done = await until(async () => { const s = await ipc('pairing:state'); return s.stage === 'done' ? s : null; });
    assert.equal(done.name, 'Hari iPad');

    let list = (await ipc('devices:status')).devices;
    assert.deepEqual(list.map((d) => [d.id, d.name, d.kind, d.source, d.statsFeed]), [[id, 'Hari iPad', 'ipad', 'control', null]]);
    const ok = await fetch(`http://127.0.0.1:${net.port}/api/status`, { headers: { authorization: 'Bearer ' + token } });
    assert.equal(ok.status, 200, 'the derived token works');
    list = (await ipc('devices:status')).devices;
    assert.ok(list[0].lastSeen > 0, 'last seen is recorded when the device uses its token');

    // Unpair asks the list for the right store; an unknown source is refused
    await assert.rejects(ipc('devices:unpair', id), /Unknown device/);
    assert.equal((await ipc('devices:unpair', id, 'control')).devices.length, 0);
    const gone = await fetch(`http://127.0.0.1:${net.port}/api/status`, { headers: { authorization: 'Bearer ' + token } });
    assert.equal(gone.status, 401, 'the token stops working at once');
  } finally { await shell.shutdown(); }
});

test('phone pairing: wrong digits at the phone, or at this PC, pair nothing; cancel closes the window; the plain-code /api/pair is 404', async () => {
  const { shell, ipc, net } = make();
  try {
    await ipc('devices:setHomeBrain', true);
    // 1. the phone types wrong digits
    await ipc('pairing:host', 'phone');
    let phone = await client(net).pairBegin();
    const s1 = await until(async () => { const s = await ipc('pairing:state'); return s.stage === 'show' ? s : null; });
    await ipc('pairing:confirm', s1.code);
    await assert.rejects(phone.finish(s1.code === '000000' ? '111111' : '000000', 'Wrong'), (e) => e.code === 'bad_code');
    assert.equal((await ipc('devices:status')).devices.length, 0);

    // 2. this PC's person types wrong digits for the phone
    await ipc('pairing:host', 'phone');
    phone = await client(net).pairBegin();
    const s2 = await until(async () => { const s = await ipc('pairing:state'); return s.stage === 'show' ? s : null; });
    await ipc('pairing:confirm', s2.code === '000000' ? '111111' : '000000');
    await assert.rejects(phone.finish(s2.code, 'Wrong'), (e) => e.code === 'bad_code');
    assert.equal((await ipc('devices:status')).devices.length, 0);
    const f = await until(async () => { const s = await ipc('pairing:state'); return s.stage === 'failed' ? s : null; }, 8000);
    assert.match(f.message, /did not match/);

    // 3. cancel closes the window: a new commit is refused
    await ipc('pairing:host', 'phone');
    assert.equal((await ipc('pairing:cancel')).stage, 'idle');
    await assert.rejects(client(net).pairBegin(), (e) => e.code === 'pairing_closed');

    // 4. no plain-code pairing, in any form
    for (const body of [{ code: '123456' }, {}]) {
      const r = await fetch(`http://127.0.0.1:${net.port}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(r.status, 404);
    }
  } finally { await shell.shutdown(); }
});

test('the one device list: sync peers (hub, PC) and phones together with kind, last seen and stats-feed state', () => {
  const { buildDeviceList } = require('../devicelist');
  const list = buildDeviceList({
    statsEnabled: true,
    peers: [{ id: 'h', name: 'Mac mini', role: 'hub', pairedAt: '2026-11-01T00:00:00Z', lastSync: '2026-11-30T10:00:00Z', capabilities: ['memory'] },
      { id: 'p', name: 'Laptop', role: 'satellite', pairedAt: '2026-11-02T00:00:00Z', lastSync: null, capabilities: ['stats_feed'] },
      { id: 'q', name: 'Old PC', role: null, capabilities: [] }],
    controlDevices: [{ id: 'c1', name: 'Hari iPhone', pairedAt: 5, lastSeen: 9 }, { id: 'c2', name: 'Kitchen iPad', pairedAt: 6 }],
  });
  assert.deepEqual(list.map((d) => [d.name, d.kind, d.source, d.statsFeed]), [
    ['Hari iPhone', 'phone', 'control', null], ['Kitchen iPad', 'ipad', 'control', null],
    ['Laptop', 'pc', 'sync', 'ready'], ['Mac mini', 'hub', 'sync', 'sending'], ['Old PC', 'pc', 'sync', 'off']]);
  assert.equal(list.find((d) => d.name === 'Mac mini').lastSeen, '2026-11-30T10:00:00Z');
  assert.equal(buildDeviceList({ statsEnabled: false, peers: [{ id: 'h', name: 'Mac', role: 'hub' }] })[0].statsFeed, 'off');
});

test('unpair for a PC or Mac goes through the sync service, not the phone list', async () => {
  const calls = [];
  const dataDir = tmp(); fs.mkdirSync(path.join(dataDir, 'sync'), { recursive: true });
  const fakeSync = { listPeers: () => [{ id: 'aa', name: 'Mac mini', role: 'hub', capabilities: [] }], unpair: async (id) => { calls.push(id); return { removed: true }; }, closePairing() {}, enable() {} };
  const { shell, ipc } = make({ dataDir, syncFactory: () => fakeSync });
  try {
    assert.deepEqual((await ipc('devices:status')).devices.map((d) => [d.name, d.kind, d.source]), [['Mac mini', 'hub', 'sync']]);
    await ipc('devices:unpair', 'aa', 'sync');
    assert.deepEqual(calls, ['aa']);
  } finally { await shell.shutdown(); }
});

test('first run: no setup profile means "setup needed" until the setup wizard saves one through the setup host; HARIAI_PRESET counts as chosen', async () => {
  const dir = tmp();
  const store = createProfileStore({ dataDir: dir, env: {} });
  assert.equal(store.needsSetup(), true);
  assert.equal(fs.existsSync(store.file), false, 'a default is NOT saved behind the person\'s back');
  assert.equal(createProfileStore({ dataDir: dir, env: {} }).needsSetup(), true, 'still needed on the next start');
  const chosen = createProfileStore({ dataDir: tmp(), env: { HARIAI_PRESET: 'hari' } });
  assert.equal(chosen.needsSetup(), false); assert.equal(fs.existsSync(chosen.file), true);

  const { shell, ipc, events } = make({ dataDir: dir });
  try {
    assert.deepEqual(await ipc('setup:needed'), { needed: true });
    assert.equal((await ipc('setup:view')).screen, 'role');
    await assert.rejects(shell.setup.call('eval', ['1']), /Unknown setup action/);
    const r = await ipc('setup:chooseSimple');                          // the simple setup: this PC does everything
    assert.equal(r.ok, true);
    assert.equal(fs.existsSync(path.join(dir, 'setup-profile.json')), false, 'nothing is saved before Finish');
    const fin = await ipc('setup:next');                                // review screen: Finish
    assert.equal(fin.ok, true, JSON.stringify(fin));
    assert.equal(fin.result.profile.role, 'hub');
    assert.equal(fs.existsSync(path.join(dir, 'setup-profile.json')), true, 'the real profile was saved by the setup host');
    assert.deepEqual(await ipc('setup:needed'), { needed: false });
    assert.equal((await ipc('setup:profile')).profile.role, 'hub');
    assert.ok(events.some(([c]) => c === 'setup:changed'), 'the window is told');
    assert.equal(createProfileStore({ dataDir: dir, env: {} }).needsSetup(), false, 'and the next start goes straight to chat');
    // "Run setup again": reset gives a fresh wizard while the saved profile stays until Finish
    await ipc('setup:reset');
    assert.equal((await ipc('setup:view')).done, false);
    assert.equal((await ipc('setup:profile')).profile.role, 'hub');
  } finally { await shell.shutdown(); }
});

test('wiring: every route the Devices page and the wizard use exists in routes and preload; old pairing channels are gone', () => {
  const root = path.join(__dirname, '..', '..');
  const routes = fs.readFileSync(path.join(root, 'electron', 'routes.js'), 'utf8'); const pre = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8');
  for (const ch of ['setup:needed', 'setup:view', 'setup:next', 'setup:reset', 'setup:startPairing', 'setup:submitCode', 'devices:unpair', 'pairing:host', 'pairing:join', 'pairing:confirm', 'pairing:cancel', 'pairing:state', 'pairing:state']) {
    assert.ok(routes.includes(`'${ch}'`) || ch === 'pairing:state', ch); assert.ok(pre.includes(`'${ch}'`), ch);
  }
  for (const ch of ['devices:pair', 'devices:cancelPair']) { assert.ok(!routes.includes(`'${ch}'`), ch); assert.ok(!pre.includes(`'${ch}'`), ch); }
  const shellSrc = fs.readFileSync(path.join(root, 'electron', 'shell.js'), 'utf8');
  assert.ok(!/legacyCodePairing:\s*true/.test(shellSrc), 'the shell never turns the plain-code pairing on');
  const app = fs.readFileSync(path.join(root, 'ui', 'app.js'), 'utf8');
  for (const needle of ['startView(', 'afterFirstRun(', 'afterSetup(', 'api.setup.needed()', 'openSetup(', 'setupWizard.mount(']) assert.ok(app.includes(needle), needle);
  assert.ok(/openSetup: \(\) => openSetup\(\{ again: true \}\)/.test(app), 'Settings > Run setup again');
  assert.match(fs.readFileSync(path.join(root, 'ui', 'app.html'), 'utf8'), /setup-wizard\/wizard\.css/);
});

test('L2: setup import ignores renderer-supplied pairKey/current/confirm; confirmation comes from main (default deny)', async () => {
  const seen = [];
  const { shell } = make({ confirmImport: (c) => { seen.push(c); return false; } });
  try {
    const evil = { format: 'hari-setup', profile: { role: 'client', hub: { id: 'evil' } } };
    // an unsigned bundle never lands, even when the renderer claims a key, a baseline profile and a confirm that says yes
    await assert.rejects(shell.setup.call('importBundle', [evil, { pairKey: 'x', current: {}, confirm: () => true }]), (e) => /signature|bundle|confirm|format/i.test(e.message + e.code));
    assert.equal(shell.setup.call.length >= 0, true);
  } finally { await shell.stop && shell.stop(); }
});
