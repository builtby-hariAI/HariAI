// Built by Hari - MIT License
'use strict';
// Our own update signature (Ed25519). The release script signs the update manifest (latest*.yml / beta*.yml,
// which carries the sha512 of the installer) with a private key that lives OUTSIDE the repo. The app embeds only
// the public key and refuses an update whose manifest signature fails, BEFORE electron-updater downloads it.
const crypto = require('node:crypto');
const https = require('node:https');

const MAX_MANIFEST = 256 * 1024;

function publicKeyObject(key) {
  if (key && typeof key === 'object' && key.type === 'public') return key;
  const s = String(key || '').trim();
  if (!s) throw new Error('no update public key');
  if (s.includes('BEGIN PUBLIC KEY')) return crypto.createPublicKey(s);
  // raw 32-byte key as base64 (what gen-update-key.js prints)
  const raw = Buffer.from(s, 'base64');
  if (raw.length !== 32) throw new Error('update public key must be PEM or 32 raw bytes in base64');
  return crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
}

/** Sign manifest bytes. privateKeyPem: PKCS8 PEM. Returns base64. Used by scripts/sign-update.js (release time only). */
function signManifest(manifest, privateKeyPem) {
  return crypto.sign(null, Buffer.from(manifest), crypto.createPrivateKey(privateKeyPem)).toString('base64');
}

/** True only for a valid Ed25519 signature over exactly these bytes, by ANY of the given keys (one key or an array). Never throws. */
function verifyManifest(manifest, signatureB64, publicKey) {
  const keys = Array.isArray(publicKey) ? publicKey : [publicKey];
  const sig = Buffer.from(String(signatureB64).trim(), 'base64');
  if (sig.length !== 64) return false;
  for (const k of keys) {
    try { if (crypto.verify(null, Buffer.from(manifest), publicKeyObject(k), sig)) return true; } catch { /* try the next key */ }
  }
  return false;
}

/**
 * Version, every sha512, and our two signed extras from an electron-builder manifest (no YAML library needed).
 *   hariExpires: ISO time after which the manifest must not be accepted (stops replay of an old signed manifest
 *                and "freeze" attacks that keep serving a stale one).
 *   hariAppId / hariChannel: which app and channel this signature is for ('stable' | 'beta'). Signed, so a manifest
 *                signed for one app or channel cannot be replayed on another.
 *   hariNextKey: base64 of the NEXT Ed25519 public key (32 bytes). Announced under the current key so a key rotation
 *                needs no new installer: the app then also trusts that key.
 */
function parseManifest(text) {
  const out = { version: null, sha512: [], expires: null, appId: null, channel: null, nextKey: null };
  if (typeof text !== 'string' || text.length > MAX_MANIFEST) return out; // a bigger manifest is never valid; also bounds the work
  const scalarRe = (key) => new RegExp('^' + key + ':[ \\t]*[\'"]?([^\\s\'"]+)[\'"]?[ \\t\\r]*$');
  const reV = scalarRe('version'); const reE = scalarRe('hariExpires'); const reA = scalarRe('hariAppId'); const reC = scalarRe('hariChannel');
  const shaRe = /^[ \t]*-?[ \t]*sha512:[ \t]*['"]?([A-Za-z0-9+/=]+)['"]?[ \t\r]*$/;
  const keyRe = /^hariNextKey:[ \t]*['"]?([A-Za-z0-9+/=]+)['"]?[ \t\r]*$/;
  // One linear pass over the lines (no regex can span lines): the first match of each scalar wins.
  for (const line of text.split('\n')) {
    if (line.length > 4096) continue;
    const sm = shaRe.exec(line);
    if (sm) { out.sha512.push(sm[1]); continue; }
    let m;
    if (out.version === null && (m = reV.exec(line))) { out.version = m[1]; continue; }
    if (out.expires === null && (m = reE.exec(line))) { out.expires = m[1]; continue; }
    if (out.appId === null && (m = reA.exec(line))) { out.appId = m[1]; continue; }
    if (out.channel === null && (m = reC.exec(line))) { out.channel = m[1]; continue; }
    if (out.nextKey === null && (m = keyRe.exec(line)) && Buffer.from(m[1], 'base64').length === 32) out.nextKey = m[1];
  }
  return out;
}

const MAX_VERSION = 128;
// Strict semver as we publish it: no leading zeros, bounded, no empty pre-release identifiers.
const STRICT_SEMVER = /^(0|[1-9][0-9]{0,15})\.(0|[1-9][0-9]{0,15})\.(0|[1-9][0-9]{0,15})(?:-[0-9A-Za-z-]{1,32}(?:\.[0-9A-Za-z-]{1,32}){0,8})?$/;

/** Semver compare with pre-release (1.2.3-beta.4). Returns -1, 0, 1. Numbers compare exactly (BigInt); input length is capped. */
function compareVersions(a, b) {
  const p = (x) => {
    const str = String(x);
    if (str.length > MAX_VERSION) throw new Error('bad version (too long)');
    const m = /^v?(\d{1,40})\.(\d{1,40})\.(\d{1,40})(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(str);
    if (!m) throw new Error('bad version ' + str.slice(0, 40));
    return { n: [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])], pre: m[4] ? m[4].split('.') : [] };
  };
  const A = p(a); const B = p(b);
  for (let i = 0; i < 3; i++) if (A.n[i] !== B.n[i]) return A.n[i] < B.n[i] ? -1 : 1;
  if (!A.pre.length || !B.pre.length) return A.pre.length === B.pre.length ? 0 : A.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(A.pre.length, B.pre.length); i++) {
    const x = A.pre[i]; const y = B.pre[i];
    if (x === undefined) return -1; if (y === undefined) return 1;
    const xn = /^\d+$/.test(x); const yn = /^\d+$/.test(y);
    if (xn && yn) { const X = BigInt(x); const Y = BigInt(y); if (X !== Y) return X < Y ? -1 : 1; } else if (xn !== yn) return xn ? -1 : 1; else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Download a small text file over https from github.com (or its release CDN) only; follows <= 3 redirects. */
function fetchText(url, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !/(^|\.)(github\.com|githubusercontent\.com)$/.test(u.hostname)) return reject(new Error('manifest host not allowed'));
    https.get(u, { headers: { 'User-Agent': 'hari-updater' }, timeout: 15000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 3) { res.resume(); return resolve(fetchText(new URL(res.headers.location, u).href, hops + 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('manifest http ' + res.statusCode)); }
      let size = 0; const chunks = [];
      res.on('data', (c) => { size += c.length; if (size > MAX_MANIFEST) { res.destroy(new Error('manifest too large')); } else chunks.push(c); });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    }).on('error', reject).on('timeout', function onTimeout() { this.destroy(new Error('timeout')); });
  });
}

/** Manifest file name for this platform and channel. */
function manifestName({ beta, platform = process.platform }) {
  const base = beta ? 'beta' : 'latest';
  return platform === 'darwin' ? `${base}-mac.yml` : platform === 'linux' ? `${base}-linux.yml` : `${base}.yml`;
}

/**
 * Check one announced update against the signed manifest.
 * info = electron-updater's update info ({version, files:[{sha512}], ...}).
 * Returns {ok:true} or {ok:false, reason}. Checks: signature, same version, no downgrade, every announced
 * sha512 is in the signed manifest (so the file electron-updater downloads is the signed one), not expired.
 * No rollback is explicit: a signed version that is not strictly newer than the installed one is always refused.
 */
async function verifyAnnouncedUpdate({ info, publicKey, currentVersion, owner, repo, appId = `${owner}/${repo}`, beta, fetch = fetchText, platform, now = Date.now() }) {
  try {
    if (!info || typeof info.version !== 'string' || !info.version) return { ok: false, reason: 'no version in update info' };
    if (!STRICT_SEMVER.test(info.version)) return { ok: false, reason: 'announced version is not a valid version' };
    // Fail closed: without a known installed version a downgrade or replay cannot be ruled out.
    if (typeof currentVersion !== 'string' || !currentVersion) return { ok: false, reason: 'installed version unknown' };
    const name = manifestName({ beta, platform });
    const base = `https://github.com/${owner}/${repo}/releases/download/v${encodeURIComponent(info.version)}/${name}`;
    const [manifest, sig] = await Promise.all([fetch(base), fetch(base + '.sig')]);
    if (!verifyManifest(manifest, sig, publicKey)) return { ok: false, reason: 'bad signature' };
    const m = parseManifest(manifest);
    // Expiry is mandatory: a signed manifest with no (or a past, or unparseable) hariExpires is refused.
    const exp = m.expires ? Date.parse(m.expires) : NaN;
    if (!Number.isFinite(exp)) return { ok: false, reason: 'manifest has no valid expiry' };
    if (now > exp) return { ok: false, reason: 'signed manifest has expired' };
    // Binding: the signature must be FOR this app and this channel (both are inside the signed bytes).
    if (m.appId !== appId) return { ok: false, reason: 'signed manifest is for a different app' };
    if (m.channel !== (beta ? 'beta' : 'stable')) return { ok: false, reason: 'signed manifest is for a different channel' };
    if (m.version !== info.version) return { ok: false, reason: 'signed version differs from announced version' };
    if (compareVersions(m.version, currentVersion) <= 0) return { ok: false, reason: 'not newer than the installed version' };
    const announced = (info.files || []).map((f) => f.sha512).filter(Boolean);
    if (info.sha512) announced.push(info.sha512);
    if (!announced.length) return { ok: false, reason: 'no checksums announced' };
    if (!announced.every((h) => m.sha512.includes(h))) return { ok: false, reason: 'checksum not in signed manifest' };
    return { ok: true, version: m.version, nextKey: m.nextKey };
  } catch (e) { return { ok: false, reason: 'could not verify: ' + (e && e.message) }; }
}

module.exports = { signManifest, verifyManifest, parseManifest, compareVersions, manifestName, verifyAnnouncedUpdate, fetchText, publicKeyObject };
