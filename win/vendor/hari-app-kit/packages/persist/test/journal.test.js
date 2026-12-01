// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fsNode = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Journal, parseJournal, encodeLine, crc32, crc32Soft } = require('../src');
const { MemFs } = require('./memfs');

const J = path.resolve('/logs/actions.log');
const DAY = 86400000;
const ENTRIES = [{ a: 1, t: 'open file' }, { a: 2, t: 'café ✓ \u{1F600}' }, { a: 3, nested: { x: [1, 2, 3] } }];
const SAMPLE = Buffer.concat(ENTRIES.map(encodeLine));

test('crc32 matches the known check value and the soft fallback', () => {
  assert.equal(crc32('123456789'), 0xcbf43926);
  assert.equal(crc32Soft(Buffer.from('123456789')), 0xcbf43926);
});

test('truncated at EVERY byte offset: result is always a prefix of the entries (torn last line dropped)', () => {
  for (let k = 0; k <= SAMPLE.length; k++) {
    const r = parseJournal(SAMPLE.subarray(0, k));
    assert.deepEqual(r.entries, ENTRIES.slice(0, r.entries.length), `offset ${k}`);
    assert.equal(r.corrupt, 0, `offset ${k}`);
    const complete = ENTRIES.filter((_, i) => Buffer.concat(ENTRIES.slice(0, i + 1).map(encodeLine)).length <= k).length;
    assert.ok(r.entries.length === complete || r.entries.length === complete + 1, `offset ${k}`); // +1: last line complete but missing its LF
  }
});

test('repair at EVERY truncation offset: next append starts on a clean line and nothing earlier is lost', async () => {
  for (let k = 0; k <= SAMPLE.length; k++) {
    const fs = new MemFs();
    fs.set(J, SAMPLE.subarray(0, k));
    const j = new Journal(J, { fs, rotateDaily: false });
    await j.append({ after: k });
    const r = await j.readAll();
    assert.equal(r.corrupt, 0, `offset ${k}`); assert.equal(r.torn, false, `offset ${k}`);
    assert.deepEqual(r.entries[r.entries.length - 1], { after: k });
    assert.deepEqual(r.entries.slice(0, -1), ENTRIES.slice(0, r.entries.length - 1), `offset ${k}`);
  }
});

test('a bad line in the middle is skipped and counted, not trusted', () => {
  const lines = ENTRIES.map(encodeLine); lines[1][12] ^= 0xff;
  const r = parseJournal(Buffer.concat(lines));
  assert.deepEqual(r.entries, [ENTRIES[0], ENTRIES[2]]); assert.equal(r.corrupt, 1);
});

test('rotation by size; segments are readable in order; real fs works too', async () => {
  const fs = new MemFs(); let t = Date.UTC(2026, 10, 1, 12);
  const j = new Journal(J, { fs, maxBytes: 150, rotateDaily: false, now: () => (t += 1000) });
  for (let i = 0; i < 10; i++) await j.append({ i, pad: 'xxxxxxxxxxxxxxxxxxxx' });
  const segs = await j.segments();
  assert.ok(segs.length >= 3);
  for (const s of [...segs, J]) assert.ok(fs.files.get(path.resolve(s)).data.length <= 150);
  assert.deepEqual((await j.readAll()).entries.map((e) => e.i), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual((await j.readAll({ includeRotated: false })).entries.length < 10, true);

  const dir = fsNode.mkdtempSync(path.join(os.tmpdir(), 'persist-j-'));
  const rj = new Journal(path.join(dir, 'x.log'), { maxBytes: 120, rotateDaily: false });
  for (let i = 0; i < 10; i++) await rj.append({ i, pad: 'yyyyyyyyyy' });
  assert.ok((await rj.segments()).length >= 2);
  assert.equal((await rj.readAll()).entries.length, 10);
  fsNode.rmSync(dir, { recursive: true, force: true });
});

test('daily rotation: first append on a new day rotates the old file', async () => {
  const fs = new MemFs(); let now = Date.UTC(2026, 10, 1, 10);
  const j = new Journal(J, { fs, now: () => now, fsync: false });
  fs.clock = () => now;
  await j.append({ d: 1 });
  now += DAY; fs.clock = () => now;
  await j.append({ d: 2 });
  assert.equal((await j.segments()).length, 1);
  assert.deepEqual((await j.readAll({ includeRotated: false })).entries, [{ d: 2 }]);
});

test('30-day retention (default) deletes only old segments; null keeps all; prune() applies on demand', async () => {
  const fs = new MemFs(); const now = Date.UTC(2026, 11, 1);
  const seg = (daysAgo) => `${J}.${require('../src').stampOf(now - daysAgo * DAY)}`;
  for (const d of [45, 31, 29, 2]) fs.set(seg(d), encodeLine({ d }));
  const j = new Journal(J, { fs, now: () => now });
  await j.open(); // prunes on open
  assert.equal((await j.segments()).length, 2);
  assert.deepEqual((await j.readAll()).entries, [{ d: 29 }, { d: 2 }]);

  const fs2 = new MemFs();
  for (const d of [400, 90]) fs2.set(`${J}.${require('../src').stampOf(now - d * DAY)}`, encodeLine({ d }));
  const keep = new Journal(J, { fs: fs2, now: () => now, retentionDays: null });
  await keep.open(); assert.equal((await keep.segments()).length, 2);
  const tight = new Journal(J, { fs: fs2, now: () => now, retentionDays: 100 });
  assert.equal((await tight.prune()).length, 1);
});

test('concurrent appends in one process never interleave or lose lines', async () => {
  const fs = new MemFs();
  const j = new Journal(J, { fs, rotateDaily: false, maxBytes: 1 << 20 });
  await Promise.all(Array.from({ length: 200 }, (_, i) => j.append({ i })));
  const r = await j.readAll();
  assert.equal(r.entries.length, 200); assert.equal(r.corrupt, 0);
  assert.deepEqual(r.entries.map((e) => e.i).sort((a, b) => a - b), Array.from({ length: 200 }, (_, i) => i));
});
