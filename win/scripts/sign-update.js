// Built by Hari - MIT License
// Same as PC Manager's scripts/sign-update.js (kit 338d21b format: hariAppId, hariChannel, hariExpires), set up for HariAI (win/).
'use strict';
// Release time: sign every update manifest (latest*.yml, beta*.yml) in a dist folder.
//   HARI_UPDATE_KEY_FILE=<path to update-signing.key> node scripts/sign-update.js <dist-folder>
// Writes <manifest>.sig next to each manifest; upload manifest AND .sig to the release.
// The key path comes from the environment only: it is never a repo file.
const fs = require('node:fs');
const path = require('node:path');
const { signManifest, verifyManifest } = require('../vendor/hari-app-kit/packages/updater/src/signature');
const crypto = require('node:crypto');

// Adds the two signed extras the app requires/uses (see packages/updater/src/signature.js):
//   hariExpires  now + HARI_UPDATE_EXPIRY_DAYS (default 90) in UTC. Re-release or re-sign before it passes.
//   hariAppId    HARI_UPDATE_APP_ID (REQUIRED, normally owner/repo) and hariChannel (stable for latest*.yml, beta for beta*.yml):
//                the app refuses a signature made for another app or channel.
//   hariNextKey  optional: HARI_UPDATE_NEXT_KEY = base64 public key to trust next (key rotation).
function withExtras(text, { expiryDays, nextKey, now, appId, channel }) {
  let s = text.replace(/\r?\n(hariExpires|hariNextKey|hariAppId|hariChannel):[^\n]*/g, '').replace(/\s+$/, '');
  s += "\nhariAppId: '" + appId + "'\nhariChannel: '" + channel + "'";
  s += "\nhariExpires: '" + new Date(now + expiryDays * 86400000).toISOString() + "'";
  if (nextKey) s += "\nhariNextKey: '" + nextKey + "'";
  return s + '\n';
}

function signDir(dist, keyFile, opts = {}) {
  const expiryDays = Number(opts.expiryDays || process.env.HARI_UPDATE_EXPIRY_DAYS || 90);
  const nextKey = opts.nextKey || process.env.HARI_UPDATE_NEXT_KEY || '';
  const now = opts.now || Date.now();
  const appId = opts.appId || process.env.HARI_UPDATE_APP_ID || '';
  if (!/^[A-Za-z0-9._/-]+$/.test(appId)) throw new Error('set HARI_UPDATE_APP_ID (e.g. owner/repo): the signature is bound to the app');
  if (!keyFile) throw new Error('set HARI_UPDATE_KEY_FILE to the private key file (kept outside the repo)');
  const pem = fs.readFileSync(keyFile, 'utf8');
  const pub = crypto.createPublicKey(crypto.createPrivateKey(pem));
  const names = fs.readdirSync(dist).filter((n) => /^(latest|beta)(-mac|-linux)?\.yml$/.test(n));
  if (!names.length) throw new Error('no latest*.yml / beta*.yml in ' + dist);
  for (const n of names) {
    const body = Buffer.from(withExtras(fs.readFileSync(path.join(dist, n), 'utf8'), { expiryDays, nextKey, now, appId, channel: n.startsWith('beta') ? 'beta' : 'stable' }));
    fs.writeFileSync(path.join(dist, n), body); // the signature covers exactly these bytes
    const sig = signManifest(body, pem);
    if (!verifyManifest(body, sig, pub)) throw new Error('self-check failed for ' + n);
    fs.writeFileSync(path.join(dist, n + '.sig'), sig + '\n');
  }
  return names;
}
module.exports = { signDir };

if (require.main === module) {
  try { console.log('signed: ' + signDir(path.resolve(process.argv[2] || 'dist'), process.env.HARI_UPDATE_KEY_FILE).join(', ')); }
  catch (e) { console.error(e.message); process.exit(1); }
}
