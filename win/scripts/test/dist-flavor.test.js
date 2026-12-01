// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });

// Runs a copy of dist-flavor.js in a throwaway tree whose notices step is fake, so no real build happens.
function sandbox(noticesBody) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-dist-')); made.push(root);
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(path.join(__dirname, '..', 'dist-flavor.js'), path.join(root, 'scripts', 'dist-flavor.js'));
  fs.writeFileSync(path.join(root, 'scripts', 'third-party-notices.js'), noticesBody);
  fs.writeFileSync(path.join(root, 'build-flavor.json'), '{ "preset": "friend" }\n');
  return root;
}
const flavorOf = (root) => JSON.parse(fs.readFileSync(path.join(root, 'build-flavor.json'), 'utf8')).preset;

test('a failing notices step fails the build (non-zero exit) and friend is put back', () => {
  const root = sandbox("const fs=require('fs');const p=require('path').join(__dirname,'..','build-flavor.json');if(!fs.readFileSync(p,'utf8').includes('hari'))process.exit(9);process.exit(3);");
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'dist-flavor.js'), 'hari'], { encoding: 'utf8' });
  assert.equal(r.status, 3);
  assert.equal(flavorOf(root), 'friend');
});

test('a killed step (no exit status) counts as failure, not success', () => {
  const root = sandbox("process.kill(process.pid, 'SIGKILL');");
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'dist-flavor.js'), 'hari'], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.equal(flavorOf(root), 'friend');
});

test('the source never calls process.exit inside the try, and restores on signals and exit', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'dist-flavor.js'), 'utf8');
  const tryBlock = src.slice(src.indexOf('try {\n  write(flavor)'), src.indexOf('finally'));
  assert.ok(!tryBlock.includes('process.exit'));
  assert.ok(src.includes("process.on('exit', restore)") && src.includes("'SIGINT', 'SIGTERM'"));
  assert.ok(src.includes('r.status ?? 1') && src.includes('r.error'));
});
