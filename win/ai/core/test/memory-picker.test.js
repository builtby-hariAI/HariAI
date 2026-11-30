// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Memory, LINE } = require('../src/memory');
const { pickModel, catalog } = require('../src/picker');
const { buildSystemPrompt } = require('../src/persona');
const { walkFind } = require('../src/platform/common');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hari-mem-'));

test('memory.md lines match the convention and are deduped', () => {
  const d = tmp(); const m = new Memory(path.join(d, 'memory.md'));
  const day = new Date(2026, 10, 30);
  assert.equal(m.add('Favourite colour is green', 'local', day).status, 'added');
  assert.equal(m.add('favourite colour is GREEN!', 'local', day).status, 'duplicate');
  assert.equal(m.add('Uses a Mac mini', 'owner', day).status, 'added');
  const lines = fs.readFileSync(m.file, 'utf8').trim().split('\n');
  assert.equal(lines[0], '- Uses a Mac mini (source: owner, date: 2026-11-30)');
  for (const l of lines) assert.match(l, LINE);
  fs.rmSync(d, { recursive: true, force: true });
});

test('conflicting fact keeps both, newest first', () => {
  const d = tmp(); const m = new Memory(path.join(d, 'memory.md'));
  m.add('my dog is Rex', 'local', new Date(2026, 0, 1));
  const r = m.add('my dog is Max', 'claude', new Date(2026, 5, 1));
  assert.deepEqual(r.conflictsWith, ['my dog is Rex']);
  const l = m.list();
  assert.deepEqual(l.map((x) => x.fact), ['my dog is Max', 'my dog is Rex']);
  assert.equal(l[0].source, 'claude');
  fs.rmSync(d, { recursive: true, force: true });
});

test('memory refuses secrets', () => {
  const d = tmp(); const m = new Memory(path.join(d, 'memory.md'));
  for (const f of ['my password is hunter2', 'card 4111 1111 1111 1111', 'api key sk-abcdefghijklmnop']) {
    assert.equal(m.add(f).status, 'rejected');
  }
  assert.equal(m.list().length, 0);
  fs.rmSync(d, { recursive: true, force: true });
});

test('picker: tiers by hardware and variant', () => {
  const p = (hw) => pickModel(hw);
  assert.equal(p({ ramGB: 32, vramGB: 24, gpuVendor: 'nvidia', os: 'win' }).model, 'qwen3:32b');
  assert.equal(p({ ramGB: 32, vramGB: 24, gpuVendor: 'nvidia', variant: 'uncensored' }).model, 'huihui_ai/qwen3-abliterated:32b');
  assert.equal(p({ ramGB: 16, vramGB: 8, gpuVendor: 'nvidia' }).tier, 'medium');
  assert.equal(p({ ramGB: 16, vramGB: 12, gpuVendor: 'nvidia' }).tier, 'large');
  assert.equal(p({ ramGB: 16, gpuVendor: 'apple', os: 'mac' }).tier, 'medium');
  assert.equal(p({ ramGB: 16, gpuVendor: 'apple', os: 'mac' }).runsOn, 'unified');
  const cpu = p({ ramGB: 64, gpuVendor: 'intel', os: 'win' });
  assert.equal(cpu.runsOn, 'cpu'); assert.equal(cpu.tier, 'small'); assert.ok(cpu.warnings.length);
  assert.equal(p({ ramGB: 4, gpuVendor: 'none' }).tier, 'tiny');
  assert.ok(p({ ramGB: 8 }).catalog.length === catalog.tiers.length);
});

test('catalog: every entry has a tag and a verified flag; uncensored uses huihui_ai', () => {
  for (const t of catalog.tiers) for (const v of ['standard', 'uncensored']) {
    assert.ok(t[v].tag.includes(':'));
    assert.equal(typeof t[v].verified, 'boolean');
  }
  assert.ok(catalog.tiers.every((t) => t.uncensored.tag.startsWith('huihui_ai/')));
});

test('persona: name from config, friendly, includes memory', () => {
  const s = buildSystemPrompt({ name: 'Sam<script>', memoryFacts: ['likes tea'] });
  assert.match(s, /Sam/); assert.ok(!s.includes('<script>')); assert.match(s, /never be mean/i); assert.match(s, /likes tea/);
  assert.ok(!s.includes('{{name}}'));
});

test('walkFind respects limits and skips node_modules', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'node_modules')); fs.writeFileSync(path.join(d, 'node_modules', 'hit.txt'), '');
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(d, `hit${i}.txt`), '');
  const r = walkFind({ roots: [d], query: 'hit', maxResults: 3 });
  assert.equal(r.files.length, 3); assert.ok(r.truncated);
  assert.ok(!walkFind({ roots: [d], query: 'hit', maxResults: 50 }).files.some((f) => f.path.includes('node_modules')));
  fs.rmSync(d, { recursive: true, force: true });
});
