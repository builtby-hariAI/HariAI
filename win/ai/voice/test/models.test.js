// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { downloadVerified, ensureWhisperModel, manifest, voices } = require('../src/models');
const { whisperAsset } = require('../src/platform');

const body = Buffer.from('synthetic model bytes');
const sha = crypto.createHash('sha256').update(body).digest('hex');
let server;
let base;
let hits = 0;
test.before(async () => {
  server = http.createServer((req, res) => {
    hits++;
    if (req.url === '/redir') { res.writeHead(302, { location: '/file' }); return res.end(); }
    if (req.url === '/missing') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-length': body.length });
    res.end(req.url === '/bad' ? Buffer.alloc(body.length, 1) : body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => server.close());
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hv-dl-'));

test('downloads (following redirects), verifies, reports progress, skips when already valid', async () => {
  const dest = path.join(tmp(), 'm.bin');
  let prog = 0;
  await downloadVerified({ url: base + '/redir', sha256: sha, dest, onProgress: () => prog++ });
  assert.deepEqual(fs.readFileSync(dest), body);
  assert.ok(prog > 0);
  const before = hits;
  await downloadVerified({ url: base + '/redir', sha256: sha, dest });
  assert.equal(hits, before);
});

test('hash mismatch throws BAD_HASH and leaves nothing behind', async () => {
  const d = tmp();
  await assert.rejects(downloadVerified({ url: base + '/bad', sha256: sha, dest: path.join(d, 'm.bin') }), { code: 'BAD_HASH' });
  assert.deepEqual(fs.readdirSync(d), []);
});

test('HTTP errors reject', async () => {
  await assert.rejects(downloadVerified({ url: base + '/missing', sha256: sha, dest: path.join(tmp(), 'x') }), /HTTP 404/);
});

test('ensureWhisperModel uses the manifest entry', async () => {
  const m = JSON.parse(JSON.stringify(manifest));
  m.whisper.models.t = { url: base + '/file', sha256: sha };
  const dirs = { models: tmp() };
  const p = await ensureWhisperModel(dirs, 't', { manifest: m });
  assert.ok(p.endsWith('ggml-t.bin') && fs.existsSync(p));
  await assert.rejects(ensureWhisperModel(dirs, 'nope'), /Unknown/);
});

test('manifest is well formed: https URLs, 64-hex hashes, default model and voice exist', () => {
  const all = [...Object.values(manifest.whisper.models), manifest.kokoro.model, ...Object.values(manifest.whisper.binaries).filter((b) => b.url)];
  for (const e of all) {
    assert.match(e.url, /^https:\/\//);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
  }
  assert.ok(manifest.whisper.models[manifest.whisper.defaultModel]);
  assert.ok(voices.some((v) => v.id === manifest.kokoro.defaultVoice));
  for (const v of voices) assert.match(v.sha256, /^[0-9a-f]{64}$/);
});

test('platform picks the right whisper build', () => {
  assert.equal(whisperAsset(manifest, { platform: 'win32', arch: 'x64' }).key, 'win-x64');
  assert.equal(whisperAsset(manifest, { platform: 'win32', arch: 'x64', cuda: true }).key, 'win-x64-cuda');
  assert.equal(whisperAsset(manifest, { platform: 'darwin', arch: 'arm64' }).bundled, true);
  assert.equal(whisperAsset(manifest, { platform: 'linux' }), null);
});
