// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const updates = require('..');
const logs = require('../logs');
const { createShell } = require('../../shell');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-upd-')); made.push(d); return d; };
const fakeAu = () => { const au = new EventEmitter(); au.checks = 0; au.checkForUpdates = async () => { au.checks++; }; au.quitAndInstall = () => {}; return au; };
const fakeLink = (on = false) => ({ on, async refresh() { return {}; }, isOn() { return this.on; } });
const fakeSettings = (channel = 'stable') => ({ channel, get() { return { channel: this.channel }; } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = require('node:crypto').generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });

test('config: owner/repo and the daily interval', () => {
  assert.equal(updates.OWNER, 'builtby-hariAI'); assert.equal(updates.REPO, 'HariAI'); assert.equal(updates.DAILY_MS, 86400000);
});

test('devFeedUrl: only HARIAI_DEV=1 + http + 127.0.0.1/localhost', () => {
  const u = updates.devFeedUrl;
  assert.equal(u({ HARIAI_DEV: '1', HARIAI_DEV_UPDATE_URL: 'http://127.0.0.1:8123' }), 'http://127.0.0.1:8123/');
  assert.equal(u({ HARIAI_DEV_UPDATE_URL: 'http://127.0.0.1:8123' }), null);
  assert.equal(u({ HARIAI_DEV: '1', HARIAI_DEV_UPDATE_URL: 'https://127.0.0.1' }), null);
  assert.equal(u({ HARIAI_DEV: '1', HARIAI_DEV_UPDATE_URL: 'http://example.com/' }), null);
  assert.equal(u({ HARIAI_DEV: '1', HARIAI_DEV_UPDATE_URL: 'http://127.0.0.1.evil.com/' }), null);
  assert.equal(u({ HARIAI_DEV: '1', HARIAI_DEV_UPDATE_URL: 'garbage' }), null);
});

test('start: checks on launch, daily interval, quiet defaults, stable channel', async () => {
  const au = fakeAu(); let opt;
  const real = require('../../../vendor/hari-app-kit/packages/updater/src').createUpdater;
  const c = updates.start({ publicKey: KEY, settings: fakeSettings(), link: fakeLink(), userData: tmp(), autoUpdater: au, env: {}, createUpdater: (o) => { opt = o; return real(o); } });
  await c.started;
  assert.equal(opt.owner, 'builtby-hariAI'); assert.equal(opt.repo, 'HariAI'); assert.equal(opt.intervalMs, 86400000);
  assert.equal(au.checks, 1); assert.equal(au.channel, 'latest'); assert.equal(au.autoInstallOnAppQuit, false, 'kit 0.3.0: install-on-quit stays off until a download is verified');
  c.stop();
});

test('Game Mode on at launch: no check at all; ending it runs the deferred check; starting it blocks installs', async () => {
  const au = fakeAu(); const link = fakeLink(true);
  const c = updates.start({ publicKey: KEY, settings: fakeSettings(), link, userData: tmp(), autoUpdater: au, env: {}, pollMs: 15 });
  await c.started;
  assert.equal(au.checks, 0, 'no check while Game Mode is on');
  assert.equal(au.autoInstallOnAppQuit, false);
  assert.equal(c.state().state, 'paused');
  link.on = false; await sleep(120);
  assert.equal(c.state().paused, false); assert.equal(au.checks, 1); assert.equal(au.autoInstallOnAppQuit, true);
  link.on = true; await sleep(120);
  assert.equal(au.autoInstallOnAppQuit, false);
  c.stop();
});

test('PC Manager absent (link throws) reads as Game Mode off', async () => {
  const au = fakeAu();
  const c = updates.start({ publicKey: KEY, settings: fakeSettings(), link: { refresh: async () => { throw new Error('none'); }, isOn: () => false }, userData: tmp(), autoUpdater: au, env: {} });
  await c.started;
  assert.equal(au.checks, 1); c.stop();
});

test('Beta opt-in switches channel; a saved opt-in applies at launch', async () => {
  const au = fakeAu(); const c = updates.start({ publicKey: KEY, settings: fakeSettings(), link: fakeLink(), userData: tmp(), autoUpdater: au, env: {} });
  await c.started;
  c.setBeta(true);
  assert.equal(au.channel, 'beta'); assert.equal(au.allowPrerelease, true); assert.equal(c.state().channel, 'beta');
  c.setBeta(false); assert.equal(au.channel, 'latest'); c.stop();
  const au2 = fakeAu();
  updates.start({ publicKey: KEY, settings: fakeSettings('beta'), link: fakeLink(), userData: tmp(), autoUpdater: au2, env: {} }).stop();
  assert.equal(au2.channel, 'beta');
});

test('unverified update-downloaded is refused (kit 0.3.0 verified-only); HARIAI_NO_UPDATE_CHECK makes no check', async () => {
  const au = fakeAu(); const seen = [];
  const c = updates.start({ publicKey: KEY, settings: fakeSettings(), link: fakeLink(), userData: tmp(), autoUpdater: au, env: { HARIAI_NO_UPDATE_CHECK: '1' }, onState: (s) => seen.push(s) });
  await c.started;
  assert.equal(au.checks, 0); assert.equal(await c.checkNow(), false);
  au.emit('update-downloaded', { version: '0.1.1' });
  // kit 0.3.0 verified-only: a download nobody verified is refused, never shown as ready
  assert.equal(seen.at(-1).state, 'error'); assert.equal(au.autoInstallOnAppQuit, false);
  c.stop();
});

test('shell: Settings > channel drives the updater; getState/check reach it', async () => {
  const au = fakeAu(); const dir = tmp(); let u = null;
  const shell = createShell({ dataDir: dir, getUpdater: () => u, pcm: fakeLink(), platform: () => ({}), findExe: () => null });
  assert.deepEqual(await shell.updates.getState(), { state: 'idle', paused: false });
  u = updates.start({ publicKey: KEY, settings: shell._settings, link: shell._link, userData: dir, autoUpdater: au, env: {} });
  await u.started;
  await shell.settings.set({ channel: 'beta' });
  assert.equal(au.channel, 'beta');
  await shell.updates.check(); assert.ok(au.checks >= 2);
  assert.equal((await shell.updates.getState()).channel, 'beta');
  u.stop();
});

test('logs older than 30 days are removed, other files are not', () => {
  const dir = tmp(); const old = Date.now() - 31 * 864e5;
  for (const n of ['updater.log', 'updater.log.1', 'keep.json']) { fs.writeFileSync(path.join(dir, n), 'x'); fs.utimesSync(path.join(dir, n), old / 1000, old / 1000); }
  assert.equal(logs.cleanOldLogs(dir), 2);
  assert.deepEqual(fs.readdirSync(dir), ['keep.json']);
});

test('no public key = updates OFF (fail closed): nothing starts, no check, state stays idle', async () => {
  const au = fakeAu(); const dir = tmp();
  assert.equal(updates.PUBLIC_KEY, 'Y/rJhgXZYdwZXlD61wkPaMfRUDy1VGqJLb4DP7NfGF4=', 'the shipped key is the real update public key (base64 Ed25519, 32 bytes)');
  assert.equal(Buffer.from(updates.PUBLIC_KEY, 'base64').length, 32);
  const c = updates.start({ publicKey: '', settings: fakeSettings(), link: fakeLink(), userData: dir, autoUpdater: au, env: {} });
  await c.started;
  assert.equal(c.disabled, true); assert.equal(au.checks, 0); assert.equal(await c.checkNow(), false); assert.equal(c.state().state, 'idle');
  assert.match(fs.readFileSync(path.join(dir, 'logs', 'updater.log'), 'utf8'), /updates are off/);
});

test('signed mode: the kit downloads only after verification (autoDownload off); dev key only with a loopback dev feed', () => {
  const au = fakeAu();
  updates.start({ publicKey: KEY, settings: fakeSettings(), link: fakeLink(), userData: tmp(), autoUpdater: au, env: { HARIAI_NO_UPDATE_CHECK: '1' } }).stop();
  assert.equal(au.autoDownload, false);
  const e = { HARIAI_DEV_PUBLIC_KEY: 'K' };
  assert.equal(updates.devPublicKey(e), null);
  assert.equal(updates.devPublicKey({ ...e, HARIAI_DEV: '1' }), null);
  assert.equal(updates.devPublicKey({ ...e, HARIAI_DEV: '1', HARIAI_DEV_UPDATE_URL: 'http://127.0.0.1:1/' }), 'K');
});

test('default channel: pre-release version with no saved choice follows Beta; an explicit choice always wins', () => {
  const run = (version, channel) => { const au = fakeAu(); const c = updates.start({ publicKey: KEY, version, settings: fakeSettings(channel), link: fakeLink(), userData: tmp(), autoUpdater: au, env: { HARIAI_NO_UPDATE_CHECK: '1' } }); const st = c.state(); c.stop(); return { au, st }; };
  let r = run('0.1.0-beta.1', '');
  assert.equal(r.au.channel, 'beta'); assert.equal(r.st.channel, 'beta');
  r = run('0.1.0', '');
  assert.equal(r.au.channel, 'latest'); assert.equal(r.st.channel, 'latest');
  r = run('0.1.0-beta.1', 'stable');
  assert.equal(r.au.channel, 'latest'); assert.equal(r.st.channel, 'latest');
  r = run('0.1.0', 'beta');
  assert.equal(r.au.channel, 'beta'); assert.equal(r.st.channel, 'beta');
});

test('settings: no saved channel stays unset and Settings shows the channel actually followed', async () => {
  const dir = tmp();
  const sh = (v) => createShell({ dataDir: dir, appVersion: v, pcm: fakeLink(), platform: () => ({}), findExe: () => null });
  assert.equal((await sh('0.1.0-beta.1').settings.get()).channel, 'beta');
  assert.equal((await sh('0.1.0').settings.get()).channel, 'stable');
  const b = sh('0.1.0-beta.1'); assert.equal((await b.settings.set({ channel: 'stable' })).channel, 'stable');
  assert.equal((await sh('0.1.0-beta.1').settings.get()).channel, 'stable', 'explicit choice persists and wins');
});
