// Built by Hari - MIT License
// Vendored from hari-app-kit scripts/ (kit commit 2b0ba77418ead943e78d679b83f02b044ddf68bf), set up for HariAI (win/).
'use strict';
// Release time: sign every update manifest (latest*.yml, beta*.yml) in a dist folder.
//   HARI_UPDATE_KEY_FILE=<path to update-signing.key> node scripts/sign-update.js <dist-folder>
// Writes <manifest>.sig next to each manifest; upload manifest AND .sig to the release.
// The key path comes from the environment only: it is never a repo file.
const fs = require('node:fs');
const path = require('node:path');
const { signManifest, verifyManifest } = require('../vendor/hari-app-kit/packages/updater/src/signature');
const crypto = require('node:crypto');

function signDir(dist, keyFile) {
  if (!keyFile) throw new Error('set HARI_UPDATE_KEY_FILE to the private key file (kept outside the repo)');
  const pem = fs.readFileSync(keyFile, 'utf8');
  const pub = crypto.createPublicKey(crypto.createPrivateKey(pem));
  const names = fs.readdirSync(dist).filter((n) => /^(latest|beta)(-mac|-linux)?\.yml$/.test(n));
  if (!names.length) throw new Error('no latest*.yml / beta*.yml in ' + dist);
  for (const n of names) {
    const body = fs.readFileSync(path.join(dist, n));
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
