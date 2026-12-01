// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProfileStore, bakedFlavor, persistedFlavor } = require('../setupprofile');

const made = []; test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-flavor-')); made.push(d); return d; }
function flavor(dir, v) { const f = path.join(dir, 'build-flavor.json'); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); return f; }

test('the shipped build-flavor.json is the public (friend) default', () => {
  assert.equal(bakedFlavor(), 'friend');
});

test('baked flavour sets the first-run preset; wizard still shows (needsSetup)', () => {
  const d = tmp();
  const s = createProfileStore({ dataDir: d, env: {}, flavorFile: flavor(d, { preset: 'hari' }) });
  assert.equal(s.source(), 'preset:hari');
  assert.equal(s.get().brain.primary, 'claude-cli');
  assert.equal(s.needsSetup(), true);
  assert.equal(fs.existsSync(s.file), false);
});

test('HARIAI_PRESET beats the baked flavour; a saved profile beats both', () => {
  const d = tmp();
  const s = createProfileStore({ dataDir: d, env: { HARIAI_PRESET: 'friend' }, flavorFile: flavor(d, { preset: 'hari' }) });
  assert.equal(s.source(), 'preset:friend');
  const again = createProfileStore({ dataDir: d, env: {}, flavorFile: flavor(d, { preset: 'hari' }) });
  assert.equal(again.source(), 'file');
  assert.equal(again.get().brain.primary, s.get().brain.primary);
});

test('missing, broken or unknown flavour falls back to friend', () => {
  for (const v of [null, '{nope', { preset: 'admin' }, {}]) {
    const d = tmp();
    const f = v === null ? path.join(d, 'none.json') : flavor(d, v);
    assert.equal(bakedFlavor(f), null);
    assert.equal(createProfileStore({ dataDir: d, env: {}, flavorFile: f }).source(), 'preset:friend');
  }
});

test('the wizard can change the preset after a flavoured first run', () => {
  const d = tmp();
  const s = createProfileStore({ dataDir: d, env: {}, flavorFile: flavor(d, { preset: 'friend' }) });
  s.apply('hari');
  assert.equal(s.source(), 'preset:hari');
  assert.equal(s.needsSetup(), false);
});

test('flavour is saved on first run and survives the shipped file changing (updates)', () => {
  // fresh install, public build
  let d = tmp();
  assert.equal(createProfileStore({ dataDir: d, env: {}, flavorFile: flavor(d, { preset: 'friend' }) }).flavor(), 'friend');
  // fresh install, Hari's build
  d = tmp();
  assert.equal(createProfileStore({ dataDir: d, env: {}, flavorFile: flavor(d, { preset: 'hari' }) }).flavor(), 'hari');
  // Hari's build auto-updates to the public installer: still hari, same first-run preset logic
  const upd = flavor(d, { preset: 'friend' });
  const again = createProfileStore({ dataDir: d, env: {}, flavorFile: upd });
  assert.equal(again.flavor(), 'hari');
  assert.equal(persistedFlavor(d, upd), 'hari');
  // a broken shipped file is not saved
  d = tmp();
  assert.equal(persistedFlavor(d, path.join(d, 'none.json')), 'friend');
  assert.equal(fs.existsSync(path.join(d, 'flavor.json')), false);
});
