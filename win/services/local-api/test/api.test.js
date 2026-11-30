// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createLocalApi } = require('..');

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-api-'));
  const notesDir = path.join(dir, 'notes');
  fs.mkdirSync(path.join(notesDir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(notesDir, 'a.md'), 'hello');
  fs.writeFileSync(path.join(notesDir, 'sub', 'b.md'), 'deep');
  fs.writeFileSync(path.join(dir, 'secret.md'), 'outside');
  const memoryPath = path.join(dir, 'memory.md');
  fs.writeFileSync(memoryPath, '# Memory\n- likes tea (source: owner, date: 2026-11-01)\n');
  const api = createLocalApi({ dataDir: path.join(dir, 'data'), memoryPath, notesDir,
    getSystemStats: () => ({ schema: 1, platform: 'win32', cpu: { load: 3 } }),
    getGameMode: () => ({ active: true, since: '2026-11-30T10:00:00Z' }), ...extra });
  return { dir, api, memoryPath };
}

function req(api, p, { method = 'GET', headers = {}, body, auth = true } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (auth) h.Authorization = `Bearer ${api.token}`;
    const r = http.request({ host: '127.0.0.1', port: api.port, path: p, method, headers: h }, (res) => {
      let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: d ? JSON.parse(d) : null }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

test('rejects missing, malformed and wrong tokens', async () => {
  const { api } = setup(); await api.start();
  try {
    assert.equal((await req(api, '/v1/game_mode', { auth: false })).status, 401);
    assert.equal((await req(api, '/v1/game_mode', { auth: false, headers: { Authorization: 'Bearer ' + 'a'.repeat(64) } })).status, 401);
    assert.equal((await req(api, '/v1/game_mode', { auth: false, headers: { Authorization: 'Basic abc' } })).status, 401);
    assert.equal((await req(api, '/v1/game_mode')).status, 200);
  } finally { await api.stop(); }
});

test('binds to loopback only and writes discovery + token files', async () => {
  const { api } = setup(); await api.start();
  try {
    const disc = JSON.parse(fs.readFileSync(api.discoveryPath, 'utf8'));
    assert.equal(disc.host, '127.0.0.1');
    assert.equal(disc.port, api.port);
    assert.equal(fs.readFileSync(disc.tokenPath, 'utf8').trim(), api.token);
    const ext = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
    if (ext) {
      await assert.rejects(new Promise((resolve, reject) => {
        const r = http.get({ host: ext.address, port: api.port, path: '/v1', timeout: 1500 }, resolve);
        r.on('error', reject); r.on('timeout', () => { r.destroy(new Error('timeout')); });
      }));
    }
  } finally { await api.stop(); }
});

test('rejects foreign Host and any Origin (CORS off)', async () => {
  const { api } = setup(); await api.start();
  try {
    assert.equal((await req(api, '/v1', { headers: { Host: 'evil.example' } })).status, 403);
    const o = await req(api, '/v1', { headers: { Origin: 'https://evil.example' } });
    assert.equal(o.status, 403);
    assert.equal(o.headers['access-control-allow-origin'], undefined);
  } finally { await api.stop(); }
});

test('system_stats, memory, notes, game_mode', async () => {
  const { api } = setup(); await api.start();
  try {
    assert.equal((await req(api, '/v1/system_stats')).json.cpu.load, 3);
    const m = (await req(api, '/v1/memory')).json;
    assert.deepEqual(m.entries, [{ fact: 'likes tea', source: 'owner', date: '2026-11-01' }]);
    const list = (await req(api, '/v1/notes')).json.notes.map((n) => n.path);
    assert.deepEqual(list, ['a.md', 'sub/b.md']);
    assert.equal((await req(api, '/v1/notes?path=sub/b.md')).json.content, 'deep');
    assert.equal((await req(api, '/v1/notes?path=..%2Fsecret.md')).status, 404);
    assert.equal((await req(api, '/v1/notes?path=%2Fetc%2Fpasswd')).status, 404);
    assert.deepEqual((await req(api, '/v1/game_mode')).json, { active: true, since: '2026-11-30T10:00:00Z' });
  } finally { await api.stop(); }
});

test('read-only by default; POST /v1/memory only when enabled, validated, size-limited', async () => {
  const ro = setup(); await ro.api.start();
  try {
    const r = await req(ro.api, '/v1/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
    assert.equal((await req(ro.api, '/v1/notes', { method: 'DELETE' })).status, 405);
  } finally { await ro.api.stop(); }
  const rw = setup({ allowWrite: true }); await rw.api.start();
  try {
    const J = { 'Content-Type': 'application/json' };
    const ok = await req(rw.api, '/v1/memory', { method: 'POST', headers: J, body: JSON.stringify({ fact: 'drinks coffee', source: 'claude', date: '2026-11-30' }) });
    assert.equal(ok.status, 201);
    assert.match(fs.readFileSync(rw.memoryPath, 'utf8'), /- drinks coffee \(source: claude, date: 2026-11-30\)\n$/);
    assert.equal((await req(rw.api, '/v1/memory', { method: 'POST', headers: J, body: JSON.stringify({ fact: 'password: hunter2', source: 'claude' }) })).status, 400);
    assert.equal((await req(rw.api, '/v1/memory', { method: 'POST', headers: J, body: JSON.stringify({ fact: 'x', source: 'bob' }) })).status, 400);
    const big = await req(rw.api, '/v1/memory', { method: 'POST', headers: J, body: 'x'.repeat(20000) }).catch((e) => ({ status: e.code }));
    assert.ok(big.status === 413 || big.status === 'ECONNRESET' || big.status === 'EPIPE');
  } finally { await rw.api.stop(); }
});
