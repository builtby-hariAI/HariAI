// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createUpdater, signManifest, verifyManifest, compareVersions, parseManifest } = require('../src');
const { signDir } = require('../../../scripts/sign-update');
const { generate } = require('../../../scripts/gen-update-key');

const kp = crypto.generateKeyPairSync('ed25519');
const privPem = kp.privateKey.export({ type: 'pkcs8', format: 'pem' });
const rawPub = kp.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
const SHA = 'AbCdEf0123456789+/AbCdEf0123456789+/AbCdEf0123456789+/AbCdEf0123456789+/AbCdEf0123456789+/AbCdEf01234567==';
const yml = (v, sha = SHA, app = 'o/r', ch = 'stable') => `version: ${v}\nfiles:\n  - url: App-Setup-${v}.exe\n    sha512: ${sha}\n    size: 123\npath: App-Setup-${v}.exe\nsha512: ${sha}\nreleaseDate: '2026-11-30T00:00:00.000Z'\nhariExpires: '2099-01-01T00:00:00.000Z'\nhariAppId: '${app}'\nhariChannel: '${ch}'\n`;

function mockAu() {
  const au = new EventEmitter();
  au.downloads = 0; au.checkForUpdates = async () => {}; au.quitAndInstall = () => {};
  au.downloadUpdate = async () => { au.downloads++; };
  return au;
}
function make({ manifest, sig, current = '1.0.0', key = rawPub }) {
  const au = mockAu();
  const urls = [];
  const u = createUpdater({ autoUpdater: au, publicKey: key, owner: 'o', repo: 'r', currentVersion: current,
    fetchManifest: async (url) => { urls.push(url); return url.endsWith('.sig') ? sig : manifest; } });
  const events = [];
  u.on('update-available', (e) => events.push(['available', e.version]));
  u.on('error', (e) => events.push(['error', e.code, e.message]));
  return { au, u, events, urls };
}
const announce = (au, v, sha = SHA) => { au.emit('update-available', { version: v, files: [{ sha512: sha }] }); return new Promise((r) => setTimeout(r, 20)); };

test('sign and verify: valid, tampered manifest, wrong key, junk signature', () => {
  const m = yml('1.1.0'); const sig = signManifest(m, privPem);
  assert.equal(verifyManifest(m, sig, rawPub), true);
  assert.equal(verifyManifest(m.replace('123', '124'), sig, rawPub), false);
  const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  assert.equal(verifyManifest(m, sig, other), false);
  assert.equal(verifyManifest(m, 'not a signature', rawPub), false);
  assert.equal(verifyManifest(m, '', rawPub), false);
});

test('a correctly signed newer update is downloaded', async () => {
  const m = yml('1.1.0'); const t = make({ manifest: m, sig: signManifest(m, privPem) });
  await announce(t.au, '1.1.0');
  assert.equal(t.au.downloads, 1);
  assert.deepEqual(t.events, [['available', '1.1.0']]);
  assert.ok(t.urls[0].endsWith('/releases/download/v1.1.0/latest.yml'));
});

test('bad signature: refused, nothing downloaded', async () => {
  const m = yml('1.1.0'); const t = make({ manifest: m + '#', sig: signManifest(m, privPem) });
  await announce(t.au, '1.1.0');
  assert.equal(t.au.downloads, 0);
  assert.equal(t.events[0][0], 'error'); assert.equal(t.events[0][1], 'UPDATE_SIGNATURE');
});

test('missing signature file: refused', async () => {
  const au = mockAu();
  const u = createUpdater({ autoUpdater: au, publicKey: rawPub, owner: 'o', repo: 'r', currentVersion: '1.0.0',
    fetchManifest: async (url) => { if (url.endsWith('.sig')) throw new Error('manifest http 404'); return yml('1.1.0'); } });
  const errs = []; u.on('error', (e) => errs.push(e.code));
  await announce(au, '1.1.0');
  assert.equal(au.downloads, 0); assert.deepEqual(errs, ['UPDATE_SIGNATURE']);
});

test('no downgrade and no replay: an old or same signed version is refused', async () => {
  for (const [offered, current] of [['0.9.0', '1.0.0'], ['1.0.0', '1.0.0'], ['1.0.0-beta.2', '1.0.0']]) {
    const m = yml(offered); const t = make({ manifest: m, sig: signManifest(m, privPem), current });
    await announce(t.au, offered);
    assert.equal(t.au.downloads, 0, offered + ' vs ' + current);
  }
});

test('expiry is mandatory: no expiry or a past expiry is refused, a future one passes', async () => {
  const noExp = yml('1.1.0').replace(/hariExpires:.*\n/, '');
  let t = make({ manifest: noExp, sig: signManifest(noExp, privPem) }); await announce(t.au, '1.1.0');
  assert.equal(t.au.downloads, 0); assert.equal(t.events[0][0], 'error'); assert.match(t.events[0][2], /expiry/);
  const past = yml('1.1.0').replace('2099-01-01', '2020-01-01');
  t = make({ manifest: past, sig: signManifest(past, privPem) }); await announce(t.au, '1.1.0');
  assert.equal(t.au.downloads, 0); assert.match(t.events[0][2], /expired/);
  const junk = yml('1.1.0').replace('2099-01-01T00:00:00.000Z', 'soon');
  t = make({ manifest: junk, sig: signManifest(junk, privPem) }); await announce(t.au, '1.1.0');
  assert.equal(t.au.downloads, 0);
});

test('key rotation: a next key announced in a validly signed manifest is trusted afterwards (and persisted)', async () => {
  const kp2 = crypto.generateKeyPairSync('ed25519');
  const priv2 = kp2.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const raw2 = kp2.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-rot-'));
  const keysFile = path.join(dir, 'keys.json');
  try {
    const mk = (manifest, sig) => { const au = mockAu(); const u = createUpdater({ autoUpdater: au, publicKey: rawPub, owner: 'o', repo: 'r', currentVersion: '1.0.0', keysFile, fetchManifest: async (url) => (url.endsWith('.sig') ? sig : manifest) }); const ev = []; u.on('key-rotation', (e) => ev.push(e.publicKey)); u.on('error', () => {}); return { au, ev }; };
    // signed by the NEW key only: refused before the rotation is announced
    const m2 = yml('1.2.0'); let t = mk(m2, signManifest(m2, priv2)); await announce(t.au, '1.2.0'); assert.equal(t.au.downloads, 0);
    // old key announces the new one
    const m1 = yml('1.1.0') + `hariNextKey: '${raw2}'\n`; t = mk(m1, signManifest(m1, privPem)); await announce(t.au, '1.1.0');
    assert.equal(t.au.downloads, 1); assert.deepEqual(t.ev, [raw2]);
    assert.deepEqual(JSON.parse(fs.readFileSync(keysFile, 'utf8')).keys, [raw2]);
    // after a restart the new key alone is enough
    t = mk(m2, signManifest(m2, priv2)); await announce(t.au, '1.2.0'); assert.equal(t.au.downloads, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('announced checksum or version that the signed manifest does not contain is refused', async () => {
  const m = yml('1.1.0'); const sig = signManifest(m, privPem);
  let t = make({ manifest: m, sig }); await announce(t.au, '1.1.0', 'ZZZZ' + SHA.slice(4));
  assert.equal(t.au.downloads, 0);
  t = make({ manifest: m, sig }); await announce(t.au, '1.2.0');
  assert.equal(t.au.downloads, 0);
});

test('createUpdater fails closed without a key, owner and repo, or with a malformed key', () => {
  assert.throws(() => createUpdater({ autoUpdater: mockAu() }), /must be signed/);
  assert.throws(() => createUpdater({ autoUpdater: mockAu(), publicKey: rawPub }), /must be signed/);
  assert.throws(() => createUpdater({ autoUpdater: mockAu(), publicKey: 'abc', owner: 'o', repo: 'r' }), /public key/);
  const au = mockAu(); createUpdater({ autoUpdater: au, publicKey: rawPub, owner: 'o', repo: 'r' });
  assert.equal(au.autoDownload, false); assert.equal(au.allowDowngrade, false);
});

test('version compare and manifest parse', () => {
  assert.equal(compareVersions('1.2.0', '1.10.0'), -1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.2'), 1);
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
  assert.deepEqual(parseManifest(yml('1.1.0')), { version: '1.1.0', sha512: [SHA, SHA], expires: '2099-01-01T00:00:00.000Z', appId: 'o/r', channel: 'stable', nextKey: null });
});

test('release scripts: key pair never goes into a git work tree; sign-update writes .sig that verifies', () => {
  // Keys are only ever generated in os.tmpdir() and always removed, never inside the repo tree, and the
  // test does not depend on being in a git checkout (the git check is stubbed).
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-key-'));
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-dist-'));
  const refused = path.join(os.tmpdir(), 'upd-key-refused-' + process.pid);
  try {
    assert.throws(() => generate(refused, { insideGit: () => true }), /inside a git work tree/);
    assert.ok(!fs.existsSync(path.join(refused, 'update-signing.key')), 'no key may be written when refused');
    const r = generate(keyDir, { insideGit: () => false });
    assert.throws(() => generate(keyDir, { insideGit: () => false }), /overwrite/);
    fs.writeFileSync(path.join(dist, 'latest.yml'), yml('1.1.0'));
    fs.writeFileSync(path.join(dist, 'beta-mac.yml'), yml('1.2.0-beta.1'));
    fs.writeFileSync(path.join(dist, 'other.yml'), 'x');
    assert.deepEqual(signDir(dist, r.keyFile, { appId: 'o/r' }).sort(), ['beta-mac.yml', 'latest.yml']);
    assert.equal(verifyManifest(fs.readFileSync(path.join(dist, 'latest.yml')), fs.readFileSync(path.join(dist, 'latest.yml.sig'), 'utf8'), r.publicKey), true);
    assert.ok(!fs.existsSync(path.join(dist, 'other.yml.sig')));
    assert.throws(() => signDir(dist, ''), /HARI_UPDATE_KEY_FILE|HARI_UPDATE_APP_ID/);
    assert.throws(() => signDir(dist, r.keyFile, { appId: '' }), /HARI_UPDATE_APP_ID/);
    const mf = fs.readFileSync(path.join(dist, 'beta-mac.yml'), 'utf8');
    assert.match(mf, /hariAppId: 'o\/r'/); assert.match(mf, /hariChannel: 'beta'/);
    assert.match(fs.readFileSync(path.join(dist, 'latest.yml'), 'utf8'), /hariChannel: 'stable'/);
  } finally {
    for (const d of [keyDir, dist, refused]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('key generation passes the real git check outside a checkout (tmp dir, always deleted)', () => {
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-key2-'));
  try {
    const r = generate(keyDir); // real insideGit: tmpdir is not a work tree
    assert.ok(fs.existsSync(r.keyFile));
    assert.ok(!path.resolve(r.keyFile).startsWith(path.resolve(__dirname, '..', '..', '..') + path.sep), 'key must not be in the repo tree');
  } finally { fs.rmSync(keyDir, { recursive: true, force: true }); }
});

test('binding: a signature for another app or another channel is refused (replay)', async () => {
  for (const [name, m, opts] of [
    ['other app', yml('1.1.0', SHA, 'o/other'), {}],
    ['beta manifest on stable', yml('1.1.0', SHA, 'o/r', 'beta'), {}],
    ['no binding at all', yml('1.1.0').replace(/hariAppId:.*\n/, '').replace(/hariChannel:.*\n/, ''), {}],
  ]) {
    const t = make({ manifest: m, sig: signManifest(m, privPem) }); await announce(t.au, '1.1.0');
    assert.equal(t.au.downloads, 0, name); assert.equal(t.events[0][1], 'UPDATE_SIGNATURE', name);
  }
  // a stable manifest must not be accepted by an updater on the beta channel either
  const au = mockAu(); const m = yml('1.1.0');
  const u = createUpdater({ autoUpdater: au, publicKey: rawPub, owner: 'o', repo: 'r', beta: true, currentVersion: '1.0.0', fetchManifest: async (url) => (url.endsWith('.sig') ? signManifest(m, privPem) : m) });
  u.on('error', () => {}); await announce(au, '1.1.0'); assert.equal(au.downloads, 0);
  // explicit appId option
  const au2 = mockAu(); const m2 = yml('1.1.0', SHA, 'com.example.app');
  const u2 = createUpdater({ autoUpdater: au2, publicKey: rawPub, owner: 'o', repo: 'r', appId: 'com.example.app', currentVersion: '1.0.0', fetchManifest: async (url) => (url.endsWith('.sig') ? signManifest(m2, privPem) : m2) });
  u2.on('error', () => {}); await announce(au2, '1.1.0'); assert.equal(au2.downloads, 1);
});

test('pinned download: refuses when electron-updater cached a different update than the verified one', async () => {
  const m = yml('1.1.0'); const t = make({ manifest: m, sig: signManifest(m, privPem) });
  const OTHER = 'Zz' + SHA.slice(2);
  t.au.updateInfoAndProvider = { info: { version: '1.2.0', files: [{ sha512: OTHER }] } }; // a later check replaced the cache
  await announce(t.au, '1.1.0');
  assert.equal(t.au.downloads, 0);
  assert.equal(t.events.at(-1)[0], 'error'); assert.equal(t.events.at(-1)[1], 'UPDATE_MISMATCH');
  // the matching cache is fine
  const t2 = make({ manifest: m, sig: signManifest(m, privPem) });
  t2.au.updateInfoAndProvider = { info: { version: '1.1.0', files: [{ sha512: SHA }] } };
  await announce(t2.au, '1.1.0');
  assert.equal(t2.au.downloads, 1);
});

test('pinned download: a second announcement while one is in flight is ignored; a mismatching download is never installed', async () => {
  const m = yml('1.1.0'); const t = make({ manifest: m, sig: signManifest(m, privPem) });
  await announce(t.au, '1.1.0');
  await announce(t.au, '1.1.0'); // still busy (no update-downloaded yet)
  assert.equal(t.au.downloads, 1);
  assert.equal(t.au.autoInstallOnAppQuit, false, 'install-on-quit stays off until the download is confirmed');
  t.au.emit('update-downloaded', { version: '1.3.0', files: [{ sha512: SHA }] });
  assert.equal(t.au.autoInstallOnAppQuit, false);
  assert.equal(t.events.at(-1)[1], 'UPDATE_MISMATCH');
  // the genuine one is accepted
  const t2 = make({ manifest: m, sig: signManifest(m, privPem) });
  await announce(t2.au, '1.1.0');
  const ready = []; t2.u.on('update-ready', (e) => ready.push(e.version));
  t2.au.emit('update-downloaded', { version: '1.1.0', files: [{ sha512: SHA }] });
  assert.deepEqual(ready, ['1.1.0']); assert.equal(t2.au.autoInstallOnAppQuit, true);
});
