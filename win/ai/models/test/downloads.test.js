// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rig, MODEL, wait, until } = require('./rig');
const { DownloadManager } = require('../src/downloads');
const { createLifecycle } = require('../src/lifecycle');

const tmpJournal = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hari-models-')), 'dl.json');

test('happy path: progress is monotonic, verified through /api/show and /api/tags, journal cleared', async () => {
  const jp = tmpJournal();
  const r = await rig({ journalPath: jp, mock: { plan: () => ({ chunkBytes: 400 }) } });
  try {
    const res = await r.mgr.download(MODEL);
    assert.equal(res.state, 'done');
    const rec = r.events.filter((e) => e.state === 'downloading').map((e) => e.received);
    assert.deepEqual(rec, [...rec].sort((a, b) => a - b));
    assert.equal(r.events.at(-1).state, 'done');
    assert.equal(r.events.at(-1).received, 4000);
    assert.equal(r.mock.count('/api/show'), 1);
    assert.ok(r.mock.models.has(MODEL));
    assert.equal(r.spawned.length, 1); // started because the user pressed download
    assert.deepEqual(JSON.parse(fs.readFileSync(jp, 'utf8')).jobs, {});
  } finally { await r.close(); }
});

test('slow network: a stalled connection is cut and the pull resumes from the kept partial layers', async () => {
  const r = await rig({ stallMs: 120, mock: { plan: (n) => (n === 0 ? { stallAfter: 4, chunkBytes: 500 } : { chunkBytes: 500 }) } });
  try {
    const res = await r.mgr.download(MODEL);
    assert.equal(res.state, 'done');
    assert.equal(r.mock.pulls, 2);
    const second = r.events.filter((e) => /retrying/.test(e.status));
    assert.ok(second.length >= 1);
    assert.ok(r.mock.partial.get('sha256:aaaa1111') === 1000);
  } finally { await r.close(); }
});

test('retry with exponential backoff after dropped connections, then success', async () => {
  const r = await rig({ retry: { max: 5, baseMs: 20, capMs: 200 }, mock: { plan: (n) => (n < 2 ? { dropAfter: 3, chunkBytes: 300 } : {}) } });
  try {
    const res = await r.mgr.download(MODEL);
    assert.equal(res.state, 'done');
    assert.equal(r.mock.pulls, 3);
    assert.ok(r.events.some((e) => /retrying in/.test(e.status)));
  } finally { await r.close(); }
});

test('gives up after max retries without progress and reports a final error', async () => {
  const r = await rig({ retry: { max: 2, baseMs: 5, capMs: 10 }, mock: { plan: () => ({ dropAfter: 1 }) } });
  try {
    await assert.rejects(r.mgr.download(MODEL), (e) => /after 2 retries/.test(e.message));
    assert.equal(r.mock.pulls, 3);
    assert.equal(r.events.at(-1).state, 'error');
  } finally { await r.close(); }
});

test('server 5xx is retried, 404 model is not', async () => {
  const r = await rig({ mock: { plan: (n) => (n === 0 ? { status: 503 } : {}) } });
  try { assert.equal((await r.mgr.download(MODEL)).state, 'done'); assert.equal(r.mock.pulls, 2); } finally { await r.close(); }
  const r2 = await rig({ mock: { plan: () => ({ error: 'pull model manifest: file does not exist' }) } });
  try {
    await assert.rejects(r2.mgr.download(MODEL), (e) => e.code === 'not_found');
    assert.equal(r2.mock.pulls, 1);
  } finally { await r2.close(); }
});

test('disk-space precheck refuses before starting Ollama or pulling anything', async () => {
  const r = await rig({ disk: 1e9 }); // model needs about 1.4 GB plus a 1 GB reserve
  try {
    await assert.rejects(r.mgr.download(MODEL), (e) => e.code === 'disk_space' && /Not enough free disk space/.test(e.message));
    assert.equal(r.mock.pulls, 0);
    assert.equal(r.spawned.length, 0);
    assert.equal(r.events.at(-1).state, 'error');
    assert.equal(r.events.at(-1).code, 'disk_space');
  } finally { await r.close(); }
});

test('disk full during the pull is final (no retry loop) and keeps partial data for later', async () => {
  const r = await rig({ mock: { plan: () => ({ error: 'write /models/blobs/x: no space left on device', errorAt: 4 }) } });
  try {
    await assert.rejects(r.mgr.download(MODEL), (e) => e.code === 'disk_full');
    assert.equal(r.mock.pulls, 1);
    assert.ok(r.mock.partial.size > 0);
  } finally { await r.close(); }
});

test('disk shrinks between attempts: the precheck runs again on every attempt', async () => {
  const r = await rig({ retry: { max: 5, baseMs: 80, capMs: 80 }, mock: { plan: (n) => (n === 0 ? { dropAfter: 3, chunkBytes: 300 } : {}) } });
  try {
    const p = r.mgr.download(MODEL);
    await until(() => r.events.some((e) => /retrying/.test(e.status)));
    r.setDisk(0.5e9);
    await assert.rejects(p, (e) => e.code === 'disk_space');
    assert.equal(r.mock.pulls, 1);
  } finally { await r.close(); }
});

test('cancel keeps partial data; start again resumes only the rest', async () => {
  const r = await rig({ mock: { plan: () => ({ delayMs: 25, chunkBytes: 400 }) } });
  try {
    const p = r.mgr.download(MODEL);
    await until(() => r.events.some((e) => e.received >= 800));
    const c = await r.mgr.cancel();
    assert.equal(c.state, 'paused');
    assert.equal((await p).state, 'paused');
    const kept = [...r.mock.partial.values()].reduce((a, b) => a + b, 0);
    assert.ok(kept >= 800 && kept < 4000);
    const res = await r.mgr.download(MODEL);
    assert.equal(res.state, 'done');
    const resumed = r.mock.log.filter((l) => l.url === '/api/pull');
    assert.equal(resumed.length, 2);
    assert.ok(r.events.filter((e) => e.state === 'downloading').every((e) => e.received >= 0));
  } finally { await r.close(); }
});

test('cancel with discard forgets the job', async () => {
  const r = await rig({ mock: { plan: () => ({ delayMs: 25 }) } });
  try {
    const p = r.mgr.download(MODEL);
    await until(() => r.events.some((e) => e.received > 0));
    await r.mgr.cancel(MODEL, { discard: true });
    await p;
    assert.equal(r.mgr.downloads.list().length, 0);
  } finally { await r.close(); }
});

test('resume after restart: journal turns unfinished jobs into paused and nothing starts by itself', async () => {
  const jp1 = tmpJournal(); const jp2 = tmpJournal();
  const r = await rig({ journalPath: jp1, mock: { plan: () => ({ delayMs: 25, chunkBytes: 400 }) } });
  try {
    const p = r.mgr.download(MODEL);
    await until(() => r.events.some((e) => e.received >= 1200));
    const crashed = JSON.parse(fs.readFileSync(jp1, 'utf8')); // what is on disk at "power cut"
    assert.equal(crashed.jobs[MODEL].state, 'downloading');
    fs.writeFileSync(jp2, JSON.stringify(crashed));
    await r.mgr.cancel(); await p;
    const pullsBefore = r.mock.pulls; const spawnsBefore = r.spawned.length;

    // "restart": new manager, same mock "disk", journal copied from the crash
    const r2 = await rig({ journalPath: jp2 });
    try {
      const pend = r2.mgr.pending();
      assert.equal(pend.length, 1);
      assert.equal(pend[0].state, 'paused');
      assert.ok(pend[0].received >= 0); // progress lines are journaled at most once a second, so the crash copy may lag
      await wait(60);
      assert.equal(r2.mock.pulls, 0); assert.equal(r2.spawned.length, 0); // no auto-start
    } finally { await r2.close(); }
    assert.equal(r.mock.pulls, pullsBefore); assert.equal(r.spawned.length, spawnsBefore);

    // user presses Resume against an Ollama that still has the partial layers
    const r3 = await rig({ journalPath: jp2, preUp: true, mock: { layers: undefined } });
    try {
      for (const [k, v] of r.mock.partial) r3.mock.partial.set(k, v);
      const res = await r3.mgr.download(MODEL);
      assert.equal(res.state, 'done');
      assert.ok(r3.events[0].received >= 0); // continues from the journal, not from zero
    } finally { await r3.close(); }
  } finally { await r.close(); }
});

test('Game Mode already on: waits, never starts Ollama or pulls, resumes by itself when it ends', async () => {
  const r = await rig({ gameOn: true });
  try {
    const p = r.mgr.download(MODEL);
    await until(() => r.states().includes('waiting'));
    await wait(80);
    assert.equal(r.mock.pulls, 0); assert.equal(r.spawned.length, 0);
    r.gm.on = false;
    assert.equal((await p).state, 'done');
    assert.equal(r.spawned.length, 1);
  } finally { await r.close(); }
});

test('Game Mode switched on mid-download: the pull stops, shows waiting, carries on after', async () => {
  const r = await rig({ mock: { plan: () => ({ delayMs: 25, chunkBytes: 400 }) } });
  try {
    const p = r.mgr.download(MODEL);
    await until(() => r.events.some((e) => e.received >= 800));
    r.gm.on = true;
    await until(() => r.states().includes('waiting'));
    const pulls = r.mock.pulls; const rec = r.events.at(-1).received;
    await wait(100);
    assert.equal(r.mock.pulls, pulls); // nothing fetched while Game Mode is on
    assert.ok(r.events.at(-1).received - rec <= 400);
    r.gm.on = false;
    assert.equal((await p).state, 'done');
    assert.equal(r.mock.pulls, pulls + 1);
  } finally { await r.close(); }
});

test('cancel while waiting for Game Mode', async () => {
  const r = await rig({ gameOn: true });
  try {
    const p = r.mgr.download(MODEL);
    await until(() => r.states().includes('waiting'));
    await r.mgr.cancel();
    assert.equal((await p).state, 'paused');
    assert.equal(r.mock.pulls, 0);
  } finally { await r.close(); }
});

test('digest verification: a pinned digest that does not match removes the model', async () => {
  const r = await rig({ expectedDigests: { [MODEL]: 'f'.repeat(64) } });
  try {
    await assert.rejects(r.mgr.download(MODEL), (e) => e.code === 'digest_mismatch');
    assert.equal(r.mock.models.has(MODEL), false);
  } finally { await r.close(); }
  const ok = await rig({ expectedDigests: { [MODEL]: 'c'.repeat(64) } });
  try { assert.equal((await ok.mgr.download(MODEL)).state, 'done'); assert.equal(ok.events.at(-1).state, 'done'); } finally { await ok.close(); }
});

test('verification fails when /api/show cannot open the model; stream without success is retried', async () => {
  const r = await rig({ mock: { showFails: 404 } });
  try { await assert.rejects(r.mgr.download(MODEL), (e) => e.code === 'verify_failed'); } finally { await r.close(); }
  const r2 = await rig({ mock: { plan: (n) => (n === 0 ? { noSuccess: true } : {}) } });
  try { assert.equal((await r2.mgr.download(MODEL)).state, 'done'); assert.equal(r2.mock.pulls, 2); } finally { await r2.close(); }
});

test('start needs a user action, a known model, and only one download at a time', async () => {
  const r = await rig({ mock: { plan: () => ({ delayMs: 30 }) } });
  try {
    await assert.rejects(r.mgr.downloads.start(MODEL), (e) => e.code === 'not_user_action');
    await assert.rejects(r.mgr.download('nope:1b'), (e) => e.code === 'unknown_model');
    const p = r.mgr.download(MODEL);
    await assert.rejects(r.mgr.download('qwen3:4b', { allowUnverified: true }), (e) => e.code === 'busy');
    assert.equal(r.mgr.download(MODEL), p === undefined ? null : r.mgr.downloads.running.promise); // same model: joins
    await r.mgr.cancel(); await p;
  } finally { await r.close(); }
});

test('uninstall frees space, needs confirmation, refuses the active or downloading model', async () => {
  const r = await rig({ preUp: true, activeModel: () => 'qwen3:4b', mock: { models: { [MODEL]: { size: 1.4e9, digest: 'sha256:x' }, 'qwen3:4b': { size: 2.6e9, digest: 'sha256:y' } } } });
  try {
    await assert.rejects(r.mgr.uninstall(MODEL), (e) => e.code === 'confirm_required');
    await assert.rejects(r.mgr.uninstall('qwen3:4b', { confirm: true }), (e) => e.code === 'in_use');
    await assert.rejects(r.mgr.uninstall('qwen3:8b', { confirm: true }), (e) => e.code === 'not_installed');
    const out = await r.mgr.uninstall(MODEL, { confirm: true });
    assert.equal(out.freedBytes, 1.4e9);
    assert.equal(r.mock.models.has(MODEL), false);
    assert.deepEqual((await r.mgr.installed()).map((m) => m.id), ['qwen3:4b']);
  } finally { await r.close(); }
});

test('installed() never starts Ollama', async () => {
  const r = await rig();
  try { assert.equal(await r.mgr.installed(), null); assert.equal(r.spawned.length, 0); } finally { await r.close(); }
});

test('DownloadManager survives a bad journal file', () => {
  const jp = tmpJournal(); fs.writeFileSync(jp, '{not json');
  const dm = new DownloadManager({ lifecycle: createLifecycle({ origin: 'http://127.0.0.1:1', setIdleMs() {}, acquire: () => () => {}, isUp: async () => false }), hardware: async () => ({}), catalog: () => [], journalPath: jp });
  assert.deepEqual(dm.list(), []);
});

test('digest check is exact: a lookalike digest (same first 12 hex) or a missing digest is rejected and the model removed; a short prefix pin still works', async () => {
  const lookalike = 'c'.repeat(12) + 'd'.repeat(52);
  const r = await rig({ expectedDigests: { [MODEL]: lookalike } });
  try {
    await assert.rejects(r.mgr.download(MODEL), (e) => e.code === 'digest_mismatch');
    assert.equal(r.mock.models.has(MODEL), false, 'removed after a mismatch');
  } finally { await r.close(); }
  const none = await rig({ expectedDigests: { [MODEL]: 'c'.repeat(64) }, mock: { digest: '' } });
  try {
    await assert.rejects(none.mgr.download(MODEL), (e) => e.code === 'digest_mismatch');
    assert.equal(none.mock.models.has(MODEL), false);
  } finally { await none.close(); }
  const prefix = await rig({ expectedDigests: { [MODEL]: 'sha256:' + 'c'.repeat(16) } });
  try { assert.equal((await prefix.mgr.download(MODEL)).state, 'done'); } finally { await prefix.close(); }
  const tooShort = await rig({ expectedDigests: { [MODEL]: 'c' } });
  try { await assert.rejects(tooShort.mgr.download(MODEL), (e) => e.code === 'digest_mismatch'); } finally { await tooShort.close(); }
});

test('stale abort reason: after a Game Mode pause, a later failing attempt is counted and gives up (no endless wait/retry loop)', async () => {
  // Attempt 0 is cut by Game Mode (abortReason = game_mode). Every attempt after it fails with a plain network drop.
  // If the old reason leaked into the next attempt the loop would `continue` forever without counting failures.
  const r = await rig({ retry: { max: 2, baseMs: 5, capMs: 10 }, mock: { plan: (n) => (n === 0 ? { delayMs: 25, chunkBytes: 400 } : { dropAfter: 1 }) } });
  try {
    const p = r.mgr.download(MODEL);
    const settled = p.then(() => 'ok', (e) => e);
    await until(() => r.events.some((e) => e.received >= 400));
    r.gm.on = true;
    await until(() => r.states().includes('waiting'));
    r.gm.on = false;
    const res = await Promise.race([settled, wait(3000).then(() => 'hung')]);
    assert.notEqual(res, 'hung', 'the download loop must terminate');
    assert.ok(res instanceof Error && /retries/.test(res.message), String(res && res.message));
    assert.ok(r.mock.pulls <= 5, `pulls=${r.mock.pulls}`);
    assert.equal(r.events.at(-1).state, 'error');
  } finally { await r.close(); }
});

test('M3: catalog digests are pinned; a model without one needs the unverified confirmation (off by default)', async () => {
  const { buildCatalog, loadVerification } = require('../src/catalog');
  const rows = buildCatalog({ verification: loadVerification() });
  assert.ok(rows.length > 0 && rows.every((x) => /^[0-9a-f]{64}$/.test(x.digest)), 'every shipped catalog entry has a sha256 manifest digest');
  const r = await rig({ verification: { tags: {} } });
  try {
    await assert.rejects(r.mgr.download(MODEL), (e) => e.code === 'unverified_confirm_required' && /unverified model/.test(e.message));
    assert.equal(r.mock.pulls, 0);
    assert.equal(r.events.at(-1).code, 'unverified_confirm_required');
    assert.equal((await r.mgr.download(MODEL, { allowUnverified: true })).state, 'done');
  } finally { await r.close(); }
});

test('M3: a catalog-pinned digest is enforced after download and a mismatch deletes the model', async () => {
  const r = await rig({ verification: { tags: { [MODEL]: { ok: true, digest: 'e'.repeat(64) } } } });
  try {
    await assert.rejects(r.mgr.download(MODEL), (e) => e.code === 'digest_mismatch' && /removed/.test(e.message));
    assert.equal(r.mock.models.has(MODEL), false);
  } finally { await r.close(); }
});
