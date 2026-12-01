// Built by Hari - MIT License
'use strict';
// Node 24 rejects bare directories and globs differ per shell, so `npm test` must name EVERY test file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');

test('package.json test script lists every *.test.js explicitly (no globs, no bare directories)', () => {
  const script = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.test;
  const listed = new Set(script.replace(/^node --test\s+/, '').split(/\s+/));
  assert.ok(![...listed].some((x) => /[*?]/.test(x) || !/\.test\.js$/.test(x)), 'only explicit .test.js files');
  const found = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (/\.test\.js$/.test(e.name)) found.push(path.relative(root, p).split(path.sep).join('/'));
    }
  })(root);
  const skip = new Set(['vendor/hari-app-kit/packages/updater/test/signature.test.js']); // needs the kit's scripts/ folder
  const missing = found.filter((f) => !listed.has(f) && !skip.has(f));
  assert.deepEqual(missing, []);
  for (const f of listed) assert.ok(fs.existsSync(path.join(root, f)), `${f} exists`);
});

test('updater dependencies are pinned exactly (no ranges)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const v of [...Object.values(pkg.dependencies || {}), ...Object.values(pkg.devDependencies || {})]) assert.match(v, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.dependencies['electron-updater'], '6.8.11');
});

test('update signing uses the real public key, with owner builtby-hariAI and repo HariAI; no private key material in the tree', () => {
  const cfg = require('../update/config');
  assert.equal(cfg.PUBLIC_KEY, 'Y/rJhgXZYdwZXlD61wkPaMfRUDy1VGqJLb4DP7NfGF4=');
  assert.equal(cfg.OWNER, 'builtby-hariAI'); assert.equal(cfg.REPO, 'HariAI');
  const bad = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(key|pem)$/i.test(e.name) || (/\.(js|json|md|yml|ps1)$/.test(e.name) && /BEGIN (?:ED25519 |EC |RSA )?PRIVATE KEY/.test(fs.readFileSync(p, 'utf8')) && !/test/.test(p))) bad.push(path.relative(root, p));
    }
  })(root);
  assert.deepEqual(bad, []);
});
