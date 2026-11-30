// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { detectHardware, detectGpu, freeBytes, modelsDir } = require('../src/hardware');
const { buildCatalog, parseTag, loadVerification } = require('../src/catalog');
const { recommendModel } = require('../src/recommend');
const { verifyTags } = require('../tools/verify-tags');

const GB = 1024 ** 3;
const fakeExec = (map) => async (file) => map[file] || '';

test('nvidia-smi gives exact VRAM and the biggest card wins', async () => {
  const g = await detectGpu(fakeExec({ 'nvidia-smi': 'NVIDIA GeForce RTX 3060, 12288\nNVIDIA T400, 4096\n' }), 'win32');
  assert.deepEqual([g.name, g.vramGb, g.vendor], ['NVIDIA GeForce RTX 3060', 12, 'nvidia']);
});

test('WMI fallback names the GPU, VRAM unknown; virtual adapters are ignored', async () => {
  const g = await detectGpu(fakeExec({ 'powershell.exe': 'Microsoft Basic Display Adapter|AMD Radeon RX 6600' }), 'win32');
  assert.deepEqual([g.vendor, g.vramGb, g.source], ['amd', 0, 'wmi']);
  assert.equal(await detectGpu(fakeExec({}), 'win32'), null);
  assert.equal(await detectGpu(fakeExec({}), 'linux'), null);
});

test('detectHardware: RAM, free disk on the OLLAMA_MODELS drive (walks up), battery', async () => {
  const seen = [];
  const statfs = async (d) => { seen.push(d); if (!d.startsWith('G:\\Developer\\LocalAI-Ollama') || d.endsWith('models')) throw new Error('nope'); return { bavail: 50 * GB, bsize: 1 }; };
  const hw = await detectHardware({
    env: { OLLAMA_MODELS: 'G:\\Developer\\LocalAI-Ollama\\models' }, ramBytes: 32 * GB, statfs, platform: 'win32',
    exec: fakeExec({ 'nvidia-smi': 'NVIDIA GeForce RTX 4070, 12282', 'powershell.exe': '1' }),
  });
  assert.equal(hw.modelsDir, 'G:\\Developer\\LocalAI-Ollama\\models');
  assert.equal(hw.ramGb, 32); assert.equal(hw.diskFreeGb, 50); assert.equal(hw.onBattery, true); assert.equal(hw.vramGb, 12);
  assert.ok(seen.length >= 2); // models folder missing, parent answered
  assert.equal(modelsDir({}, 'C:\\Users\\x'), path.join('C:\\Users\\x', '.ollama', 'models'));
  assert.equal(await freeBytes('Z:\\nothing', async () => { throw new Error('x'); }), 0);
});

test('catalog has Standard and Uncensored per tier, unverified unless HEAD-checked', () => {
  const none = buildCatalog({ verification: { tags: {} } });
  assert.equal(none.length, 10);
  assert.ok(none.every((r) => r.verified === false));
  assert.equal(none.filter((r) => r.flavor === 'uncensored').length, 5);
  assert.ok(none.every((r) => r.id && r.name && r.sizeBytes > 0 && r.minRamGb > 0 && r.tier));
  const real = buildCatalog({ verification: loadVerification() });
  assert.ok(real.every((r) => r.verified === true), 'data/verified.json must cover every catalog tag (run npm run verify-tags)');
  assert.deepEqual(parseTag('huihui_ai/qwen3-abliterated:4b'), { ns: 'huihui_ai', name: 'qwen3-abliterated', tag: '4b' });
  assert.deepEqual(parseTag('qwen3:8b'), { ns: 'library', name: 'qwen3', tag: '8b' });
});

test('verifyTags uses HEAD only and marks non-200 as missing', async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push([init.method, url]); return { status: url.includes('/4b') ? 404 : 200 }; };
  const v = await verifyTags({ fetch, ids: ['qwen3:1.7b', 'qwen3:4b'] });
  assert.ok(calls.every(([m]) => m === 'HEAD'));
  assert.equal(v.tags['qwen3:1.7b'].ok, true); assert.equal(v.tags['qwen3:4b'].ok, false);
  const netdown = await verifyTags({ fetch: async () => { throw new Error('offline'); }, ids: ['qwen3:4b'] });
  assert.equal(netdown.tags['qwen3:4b'].ok, false);
});

const hw = (o) => ({ ramGb: 16, vramGb: 0, gpuVendor: 'none', diskFreeBytes: 500e9, onBattery: false, ...o });
test('recommendation: fast defaults to 4B, bigger on demand, battery smaller', () => {
  const rows = buildCatalog({ verification: { tags: {} } });
  const big = hw({ ramGb: 32, vramGb: 12, gpuVendor: 'nvidia' });
  assert.equal(recommendModel(big, { rows }).modelId, 'qwen3:4b');
  assert.equal(recommendModel(big, { rows, profile: 'bigger' }).modelId, 'qwen3:14b');
  assert.equal(recommendModel(big, { rows, profile: 'battery' }).modelId, 'qwen3:1.7b');
  assert.equal(recommendModel(big, { rows, flavor: 'uncensored' }).modelId, 'huihui_ai/qwen3-abliterated:4b');
  assert.equal(recommendModel({ ...big, onBattery: true }, { rows, profile: 'auto' }).profile, 'battery');
  assert.equal(recommendModel(big, { rows, profile: 'auto' }).profile, 'fast');
  assert.equal(recommendModel(big, { rows, profile: 'weird' }).profile, 'fast');
});

test('recommendation: CPU-only and low-RAM PCs stay small; low disk steps down with a warning', () => {
  const rows = buildCatalog({ verification: { tags: {} } });
  assert.equal(recommendModel(hw({ ramGb: 16 }), { rows, profile: 'bigger' }).modelId, 'qwen3:4b'); // CPU cap
  const tiny = recommendModel(hw({ ramGb: 4 }), { rows });
  assert.equal(tiny.modelId, 'qwen3:1.7b');
  const lowDisk = recommendModel(hw({ ramGb: 32, vramGb: 12, gpuVendor: 'nvidia', diskFreeBytes: 3.5e9 }), { rows });
  assert.equal(lowDisk.modelId, 'qwen3:1.7b');
  assert.ok(lowDisk.warnings.some((w) => /disk/i.test(w)));
  const none = recommendModel(hw({ diskFreeBytes: 1e9 }), { rows });
  assert.ok(none.warnings.some((w) => /Not enough free disk/.test(w)));
});

test('manager API matches what ui/wizard.js reads', async () => {
  const { rig } = require('./rig');
  const r = await rig({ ramGb: 16 });
  try {
    const s = await r.mgr.checkSystem();
    assert.ok('ramGb' in s && 'diskFreeGb' in s && s.ollama.found === true && s.gpu === null);
    const cat = await r.mgr.catalog();
    assert.ok(cat.every((x) => ['id', 'name', 'flavor', 'blurb', 'sizeBytes', 'minRamGb'].every((k) => k in x)));
    const rec = await r.mgr.recommend('standard');
    assert.equal(typeof rec.modelId, 'string'); assert.equal(typeof rec.reason, 'string');
    assert.ok(cat.some((x) => x.id === rec.modelId));
  } finally { await r.close(); }
});
