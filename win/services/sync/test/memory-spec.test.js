// Built by Hari - MIT License
'use strict';
// The kit spec's memory-merge golden cases (copied from spec/fixtures), run against the real merge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mergeMemory } = require('../memory-merge');

const f = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'memory-merge.json'), 'utf8'));
for (const c of f.cases) {
  test(`spec memory-merge: ${c.name}`, () => {
    assert.equal(mergeMemory(c.local, c.remote), c.merged);
    assert.equal(mergeMemory(c.remote, c.local), c.merged, 'swapped');
  });
}
