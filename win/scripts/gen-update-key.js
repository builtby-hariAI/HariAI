// Built by Hari - MIT License
// Vendored from hari-app-kit scripts/ (kit commit 2b0ba77418ead943e78d679b83f02b044ddf68bf), set up for HariAI (win/).
'use strict';
// One-time: make the Ed25519 key pair that signs app updates.
//   node scripts/gen-update-key.js <folder-outside-any-repo>
// Writes update-signing.key (PRIVATE, keep secret) and update-signing.pub there, prints the public key to
// embed in the app (publicKey option of createUpdater). The private key is never written inside a git
// work tree, so it cannot be committed by accident. Back it up (see docs/UPDATE-SIGNING.md): losing it
// means no more updates can ever be accepted by installed apps.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function insideGit(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() === 'true';
}

function generate(folder) {
  if (!folder) throw new Error('usage: node scripts/gen-update-key.js <folder outside any git repo>');
  const dir = path.resolve(folder);
  fs.mkdirSync(dir, { recursive: true });
  if (insideGit(dir)) throw new Error('refusing: that folder is inside a git work tree. Pick a private folder outside every repo.');
  const keyFile = path.join(dir, 'update-signing.key');
  if (fs.existsSync(keyFile)) throw new Error('refusing to overwrite an existing key: ' + keyFile);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  fs.writeFileSync(path.join(dir, 'update-signing.pub'), raw + '\n');
  return { keyFile, publicKey: raw };
}

module.exports = { generate, insideGit };

if (require.main === module) {
  try {
    const r = generate(process.argv[2]);
    console.log('Private key written to: ' + r.keyFile + '\nBack it up now (two places, offline). Never commit it.\n');
    console.log('Public key to embed in the app:\n' + r.publicKey);
  } catch (e) { console.error(e.message); process.exit(1); }
}
