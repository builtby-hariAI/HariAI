// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createUpdater, createFileLogger } = require('../src');

function mockAu() {
  const au = new EventEmitter();
  au.checks = 0;
  au.installs = 0;
  au.checkForUpdates = async () => { au.checks++; };
  au.quitAndInstall = () => { au.installs++; };
  return au;
}

test('defaults: quiet download, install on next launch, stable channel', () => {
  const au = mockAu();
  createUpdater({ insecureAllowUnsigned: true, autoUpdater: au });
  assert.equal(au.autoDownload, true);
  assert.equal(au.autoInstallOnAppQuit, true);
  assert.equal(au.channel, 'latest');
  assert.equal(au.allowPrerelease, false);
});

test('beta opt-in sets channel and allowPrerelease, and persists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const settingsFile = path.join(dir, 's.json');
  const au = mockAu();
  const u = createUpdater({ insecureAllowUnsigned: true, autoUpdater: au, settingsFile });
  u.setBeta(true);
  assert.equal(au.channel, 'beta');
  assert.equal(au.allowPrerelease, true);
  const au2 = mockAu();
  createUpdater({ insecureAllowUnsigned: true, autoUpdater: au2, settingsFile });
  assert.equal(au2.channel, 'beta');
  fs.rmSync(dir, { recursive: true });
});

test('start checks on launch and on the interval', async () => {
  const au = mockAu();
  const u = createUpdater({ insecureAllowUnsigned: true, autoUpdater: au, intervalMs: 20 });
  u.start();
  await new Promise((r) => setTimeout(r, 90));
  u.stop();
  assert.ok(au.checks >= 3, `checks=${au.checks}`);
});

test('update-downloaded emits update-ready', () => {
  const au = mockAu();
  const u = createUpdater({ insecureAllowUnsigned: true, autoUpdater: au });
  let got;
  u.on('update-ready', (e) => { got = e; });
  au.emit('update-downloaded', { version: '1.2.3' });
  assert.deepEqual(got, { version: '1.2.3' });
  assert.equal(u.getReadyVersion(), '1.2.3');
});

test('paused: no check, no install-on-quit, no installNow; resume runs the deferred check', async () => {
  const au = mockAu();
  const u = createUpdater({ insecureAllowUnsigned: true, autoUpdater: au });
  u.setPaused(true);
  assert.equal(au.autoInstallOnAppQuit, false);
  assert.equal(await u.check(), false);
  assert.equal(au.checks, 0);
  au.emit('update-downloaded', { version: '2.0.0' });
  assert.equal(u.installNow(), false);
  assert.equal(au.installs, 0);
  u.setPaused(false);
  assert.equal(au.autoInstallOnAppQuit, true);
  await new Promise((r) => setImmediate(r));
  assert.equal(au.checks, 1);
  assert.equal(u.installNow(), true);
});

test('check errors are emitted, not thrown; concurrent checks are coalesced', async () => {
  const au = mockAu();
  let release;
  au.checkForUpdates = () => new Promise((r) => { au.checks++; release = r; });
  const u = createUpdater({ insecureAllowUnsigned: true, autoUpdater: au });
  const p = u.check();
  assert.equal(await u.check(), false);
  release();
  assert.equal(await p, true);

  const au2 = mockAu();
  au2.checkForUpdates = async () => { throw new Error('offline'); };
  const u2 = createUpdater({ insecureAllowUnsigned: true, autoUpdater: au2 });
  let err;
  u2.on('error', (e) => { err = e; });
  assert.equal(await u2.check(), false);
  assert.equal(err.message, 'offline');
});

test('two instances are independent (add-on use)', () => {
  const a = mockAu();
  const b = mockAu();
  const u1 = createUpdater({ insecureAllowUnsigned: true, autoUpdater: a });
  const u2 = createUpdater({ insecureAllowUnsigned: true, autoUpdater: b, beta: true });
  u1.setPaused(true);
  assert.equal(a.autoInstallOnAppQuit, false);
  assert.equal(b.autoInstallOnAppQuit, true);
  assert.equal(b.channel, 'beta');
  assert.equal(u2.isPaused(), false);
});

test('file logger rotates and never throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-'));
  const file = path.join(dir, 'sub', 'u.log');
  const l = createFileLogger(file, { maxBytes: 200 });
  for (let i = 0; i < 20; i++) l.info('line number', i, 'padding padding padding');
  assert.ok(fs.existsSync(file));
  assert.ok(fs.existsSync(file + '.1'));
  assert.ok(fs.statSync(file).size < 600);
  assert.doesNotThrow(() => createFileLogger(path.join(dir, 'u.log', 'x', 'y')).info('x'));
  fs.rmSync(dir, { recursive: true });
});
