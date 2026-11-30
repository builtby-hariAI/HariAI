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
const yml = (v, sha = SHA) => `version: ${v}\nfiles:\n  - url: App-Setup-${v}.exe\n    sha512: ${sha}\n    size: 123\npath: App-Setup-${v}.exe\nsha512: ${sha}\nreleaseDate: '2026-11-30T00:00:00.000Z'\n`;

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
  assert.deepEqual(parseManifest(yml('1.1.0')), { version: '1.1.0', sha512: [SHA, SHA] });
});

test('release scripts: key pair never goes into a git work tree; sign-update writes .sig that verifies', () => {
  const here = path.resolve(__dirname, '..', '..', '..');
  assert.throws(() => generate(path.join(here, 'keys-should-not-be-here')), /inside a git work tree/);
  fs.rmSync(path.join(here, 'keys-should-not-be-here'), { recursive: true, force: true });
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-key-'));
  const r = generate(keyDir);
  assert.throws(() => generate(keyDir), /overwrite/);
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-dist-'));
  fs.writeFileSync(path.join(dist, 'latest.yml'), yml('1.1.0'));
  fs.writeFileSync(path.join(dist, 'beta-mac.yml'), yml('1.2.0-beta.1'));
  fs.writeFileSync(path.join(dist, 'other.yml'), 'x');
  assert.deepEqual(signDir(dist, r.keyFile).sort(), ['beta-mac.yml', 'latest.yml']);
  assert.equal(verifyManifest(fs.readFileSync(path.join(dist, 'latest.yml')), fs.readFileSync(path.join(dist, 'latest.yml.sig'), 'utf8'), r.publicKey), true);
  assert.ok(!fs.existsSync(path.join(dist, 'other.yml.sig')));
  assert.throws(() => signDir(dist, ''), /HARI_UPDATE_KEY_FILE/);
  fs.rmSync(keyDir, { recursive: true }); fs.rmSync(dist, { recursive: true });
});
