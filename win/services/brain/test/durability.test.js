// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DeviceStore } = require('../devices');
const { ActionLog } = require('../../../ai/core/src/actions');
const { Memory } = require('../../../ai/core/src/memory');
const { writeFileAtomic, appendLine } = require('../../../ai/core/src/atomic');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hari-dur-'));

test('paired devices survive a torn or null devices.json (last good copy), and saves are atomic', () => {
  const dir = tmp();
  const a = new DeviceStore(dir); a.add('phone'); a.add('tablet');
  assert.ok(new DeviceStore(dir).list().length >= 1);
  const file = path.join(dir, 'brain', 'devices.json');
  fs.writeFileSync(file, '{ "devices": {"x": '); // torn write
  assert.ok(new DeviceStore(dir).list().length >= 1, 'the .bak copy (the previous save) is used');
  fs.writeFileSync(file, 'null'); // JSON null must not crash the load
  assert.ok(new DeviceStore(dir).list().length >= 1);
  fs.rmSync(file + '.bak');
  fs.writeFileSync(file, 'null');
  assert.equal(new DeviceStore(dir).list().length, 0, 'no copy at all: empty list, no crash');
  assert.ok(!fs.readdirSync(path.join(dir, 'brain')).some((f) => f.endsWith('.tmp')), 'no temp file left behind');
});

test('a torn last line in actions.log does not swallow the next entry', () => {
  const dir = tmp(); const file = path.join(dir, 'actions.log');
  fs.writeFileSync(file, '{"time":"t","action":"a"}\n{"time":"t2","act'); // power cut mid-line
  const log = new ActionLog(file);
  log.append({ action: 'open_app', target: 'notepad', brain: 'local', dry_run: false, result: 'ok' });
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const good = lines.filter((l) => { try { JSON.parse(l); return true; } catch { return false; } });
  assert.equal(good.length, 2);
  assert.equal(JSON.parse(good[1]).action, 'open_app');
});

test('memory.md is written atomically (temp + rename), never half-written', () => {
  const dir = tmp(); const file = path.join(dir, 'memory.md');
  const m = new Memory(file);
  m.io.write(file, '- a fact (source: owner, date: 2026-11-30)\n');
  assert.match(fs.readFileSync(file, 'utf8'), /a fact/);
  assert.deepEqual(fs.readdirSync(dir), ['memory.md']);
  writeFileAtomic(file, 'new'); assert.equal(fs.readFileSync(file, 'utf8'), 'new');
  appendLine(path.join(dir, 'x.log'), 'one'); assert.equal(fs.readFileSync(path.join(dir, 'x.log'), 'utf8'), 'one\n');
});

test('a null or non-ASCII pair body is a 400, never a 500', async () => {
  const { createBrainServer } = require('..');
  const srv = createBrainServer({ dataDir: tmp(), model: { async *stream() { yield 'x'; } }, host: '127.0.0.1', port: 0, legacyCodePairing: true });
  const { port } = await srv.start();
  try {
    srv.startPairing();
    for (const body of ['null', '[]', JSON.stringify({ code: '١٢٣٤٥٦', name: 'x' }), JSON.stringify({ code: 'é'.repeat(3) })]) {
      const r = await fetch(`http://127.0.0.1:${port}/api/pair`, { method: 'POST', body });
      assert.ok(r.status === 400 || r.status === 403, `status ${r.status} for ${body}`);
    }
  } finally { await srv.stop(); }
});
