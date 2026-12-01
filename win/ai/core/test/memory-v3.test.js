// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Memory } = require('../src/memory');
const { buildSystemPrompt } = require('../src/persona');
const { setup } = require('./helpers/fixtures');
const sync = require('../../../services/sync/memory-merge');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hari-mem3-'));
const day = new Date(2026, 10, 30);

test('500 facts: the prompt holds 20 or fewer', () => {
  const d = tmp(); const f = path.join(d, 'memory.md');
  const lines = [];
  for (let i = 0; i < 500; i++) lines.push(`- Fact number ${i} about topic${i % 37} and thing${i} (source: local, date: 2026-0${1 + (i % 9)}-1${i % 9})`);
  fs.writeFileSync(f, lines.join('\n') + '\n');
  const m = new Memory(f);
  assert.equal(m.list().length, 500);
  assert.ok(m.pick('tell me about topic5').length <= 20);
  assert.equal(m.pick('anything').length, 20);
  assert.equal(m.pick('', { limit: 999 }).length, 20);
  const p = buildSystemPrompt({ name: 'Sam', memoryFacts: m.pick('topic5').map((x) => x.fact) });
  assert.ok(p.split('\n').filter((l) => /^- Fact number/.test(l)).length <= 20);
  fs.rmSync(d, { recursive: true, force: true });
});

test('relevance: keywords beat recency; pinned and recency break ties', () => {
  const d = tmp(); const m = new Memory(path.join(d, 'memory.md'));
  m.add('my dog is Rex', 'local', new Date(2025, 0, 1));
  m.add('likes green tea in the morning', 'local', new Date(2025, 1, 1));
  m.add('works on the Hari project', 'local', new Date(2025, 2, 1));
  for (let i = 0; i < 25; i++) m.add(`filler note ${i} xx`, 'local', new Date(2026, 10, 29));
  assert.equal(m.pick('how is my dog doing')[0].fact, 'my dog is Rex');
  assert.equal(m.pick('which project am I working on')[0].fact, 'works on the Hari project');
  assert.ok(!m.pick('unrelated question').some((x) => x.fact === 'likes green tea in the morning'));
  m.setPinned('likes green tea in the morning', true);
  assert.ok(m.pick('unrelated question').some((x) => x.fact === 'likes green tea in the morning'));
  assert.ok(m.pick('zzz', { now: day })[0].pinned);
  fs.rmSync(d, { recursive: true, force: true });
});

test('groups: sorted automatically; health and sensitive are off by default and never reach the pick', () => {
  const d = tmp(); const m = new Memory(path.join(d, 'memory.md'));
  m.add('my wife is Ana', 'local', day); m.add('lives in Leeds', 'local', day); m.add('likes jazz', 'local', day);
  m.add('working on the Atlas project', 'local', day); m.add('has a peanut allergy', 'local', day); m.add('salary is high', 'local', day);
  const g = Object.fromEntries(m.list().map((e) => [e.fact, e.group]));
  assert.equal(g['my wife is Ana'], 'people'); assert.equal(g['lives in Leeds'], 'places'); assert.equal(g['likes jazz'], 'preferences');
  assert.equal(g['working on the Atlas project'], 'projects'); assert.equal(g['has a peanut allergy'], 'health'); assert.equal(g['salary is high'], 'sensitive');
  assert.ok(!m.pick('allergy').some((x) => x.group === 'health' || x.group === 'sensitive'));
  assert.equal(m.about('allergy', { forPrompt: true }).length, 0);
  assert.equal(m.about('allergy').length, 1, 'owner view sees it');
  m.setGroupEnabled('health', true);
  assert.ok(new Memory(m.file).pick('allergy').some((x) => x.fact === 'has a peanut allergy'), 'switch persists');
  fs.rmSync(d, { recursive: true, force: true });
});

test('what do you know about X', () => {
  const d = tmp(); const m = new Memory(path.join(d, 'memory.md'));
  m.add('my dog is Rex', 'local', day); m.add('Rex hates baths', 'local', day); m.add('likes jazz', 'local', day);
  assert.deepEqual(m.about('Rex').map((e) => e.fact).sort(), ['Rex hates baths', 'my dog is Rex']);
  assert.deepEqual(m.about('nothing'), []);
  fs.rmSync(d, { recursive: true, force: true });
});

test('forget that / forget X, then undo', () => {
  const d = tmp(); const m = new Memory(path.join(d, 'memory.md'));
  m.add('my dog is Rex', 'local', day); m.add('likes jazz', 'local', day);
  const before = fs.readFileSync(m.file, 'utf8');
  const r = m.forget('that'); assert.equal(r.status, 'forgotten'); assert.deepEqual(r.facts, ['likes jazz']);
  assert.deepEqual(m.list().map((e) => e.fact), ['my dog is Rex']);
  m.undoForget(r.undo);
  assert.equal(fs.readFileSync(m.file, 'utf8').trim(), before.trim());
  assert.throws(() => m.undoForget(r.undo), /nothing to bring back/);
  const r2 = m.forget('my dog'); assert.equal(r2.status, 'forgotten'); assert.equal(m.list().length, 1);
  m.undoForget(r2.undo); assert.equal(m.list().length, 2);
  assert.equal(m.forget('unicorns').status, 'missing');
  assert.equal(new Memory(m.file).forget('that').status, 'missing', 'nothing recent in a fresh session');
  fs.rmSync(d, { recursive: true, force: true });
});

test('forget through the toolbox is logged and undoable; saving still asks', async () => {
  const asked = [];
  const t = setup({ confirmMemory: async (f) => { asked.push(f); return true; } });
  const T = (n, a) => t.engine.toolbox.call(n, a);
  try {
    await T('remember', { fact: 'my dog is Rex' });
    assert.deepEqual(asked, ['my dog is Rex']);
    assert.deepEqual((await T('recall', { topic: 'dog' })).result.facts, ['my dog is Rex']);
    const f = await T('forget', { topic: 'dog' });
    assert.equal(f.result.status, 'forgotten'); assert.equal(t.engine.memory.list().length, 0);
    assert.equal((await t.engine.undo(1))[0].result, 'ok'); assert.equal(t.engine.memory.list().length, 1);
  } finally { t.cleanup(); }
});

test('old memory.md loads unchanged and round-trips; migration backs up and is idempotent', () => {
  const d = tmp(); const f = path.join(d, 'memory.md');
  const old = '- my dog is Rex (source: local, date: 2026-01-01)\n- likes jazz (source: owner, date: 2026-02-02)\n';
  fs.writeFileSync(f, old);
  const m = new Memory(f);
  assert.deepEqual(m.list().map((e) => e.fact), ['my dog is Rex', 'likes jazz']);
  assert.equal(fs.readFileSync(f, 'utf8'), old, 'reading changes nothing');
  const r = m.migrate();
  assert.equal(r.migrated, true); assert.equal(r.facts, 2);
  assert.equal(fs.readFileSync(f, 'utf8'), old, 'memory.md untouched by migration');
  assert.equal(fs.readFileSync(f + '.pre-v3.bak', 'utf8'), old);
  assert.equal(m.migrate().migrated, false);
  assert.ok(!fs.readdirSync(d).some((n) => n.endsWith('.tmp')));
  const a = m.add('new thing here', 'local', day); const fg = m.forget('that'); m.undoForget(fg.undo); m.undoAdd(a.undo);
  assert.equal(fs.readFileSync(f, 'utf8').trim(), old.trim());
  const merged = sync.mergeMemoryDetailed(fs.readFileSync(f, 'utf8'), '- extra fact here (source: claude, date: 2026-03-03)\n', {});
  assert.match(merged.text, /my dog is Rex/); assert.match(merged.text, /extra fact here/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('a corrupt sidecar falls back safely', () => {
  const d = tmp(); const f = path.join(d, 'memory.md');
  fs.writeFileSync(f, '- likes jazz (source: owner, date: 2026-02-02)\n'); fs.writeFileSync(f + '.meta.json', '{broken');
  const m = new Memory(f); assert.equal(m.pick('jazz').length, 1);
  fs.rmSync(d, { recursive: true, force: true });
});
