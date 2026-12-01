// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sanitizeFileName, uniquePath } = require('../src/safe-name');

test('path traversal and directories are stripped', () => {
  assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFileName('..\\..\\Windows\\system32\\evil.dll'), 'evil.dll');
  assert.equal(sanitizeFileName('/abs/path/a.txt'), 'a.txt');
  assert.equal(sanitizeFileName('photos/2024/img.jpg'), 'img.jpg');
  assert.equal(sanitizeFileName('..'), 'file');
});

test('reserved characters, device names, dots, controls', () => {
  assert.equal(sanitizeFileName('a<b>:c"d|e?f*.txt'), 'a_b__c_d_e_f_.txt');
  assert.equal(sanitizeFileName('CON.txt'), '_CON.txt');
  assert.equal(sanitizeFileName('nul'), '_nul');
  assert.equal(sanitizeFileName('  .hidden. '), 'hidden');
  assert.equal(sanitizeFileName('a\u0000b\nc.txt'), 'a_b_c.txt');
  assert.equal(sanitizeFileName(''), 'file');
  assert.equal(sanitizeFileName(null), 'file');
});

test('long names are bounded and keep the extension', () => {
  const n = sanitizeFileName('x'.repeat(500) + '.pdf');
  assert.ok(n.length <= 180);
  assert.ok(n.endsWith('.pdf'));
});

test('uniquePath never overwrites and stays inside the folder', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-'));
  try {
    fs.writeFileSync(path.join(d, 'a.txt'), '1');
    assert.equal(path.basename(uniquePath(d, 'a.txt')), 'a (2).txt'); // the first call reserved "a (2).txt" atomically
    assert.equal(path.basename(uniquePath(d, 'a.txt')), 'a (3).txt');
    assert.equal(path.dirname(uniquePath(d, '../../x.txt')), path.resolve(d));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('Windows reserved names: by the part before the FIRST dot, trailing spaces/dots ignored', () => {
  for (const [input, want] of [
    ['nul.x.txt', '_nul.x.txt'], ['CON .txt', '_CON.txt'], ['com1.tar.gz', '_com1.tar.gz'], ['aux.log.txt', '_aux.log.txt'],
    ['NUL.', '_NUL'], ['Lpt9 ', '_Lpt9'], ['COM\u00b9.txt', '_COM\u00b9.txt'], ['conin$.txt', '_conin$.txt'],
  ]) assert.equal(sanitizeFileName(input), want, input);
  assert.equal(sanitizeFileName('console.txt'), 'console.txt');
  assert.equal(sanitizeFileName('nulx.txt'), 'nulx.txt');
});

test('truncation leaves no trailing space/dot and never splits a surrogate pair', () => {
  const n = sanitizeFileName('a'.repeat(170) + ' ' + 'b'.repeat(30) + '.txt');
  assert.ok(!/[\s.]$/.test(n.replace(/\.txt$/, '')));
  const emoji = sanitizeFileName('\u{1F600}'.repeat(300) + '.png');
  assert.ok([...emoji].length <= 180);
  assert.doesNotThrow(() => encodeURIComponent(emoji));
});

test('uniquePath is atomic: parallel callers get different names, nothing is overwritten', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nearby-u-'));
  try {
    fs.writeFileSync(path.join(d, 'a.txt'), 'original');
    const got = Array.from({ length: 5 }, () => uniquePath(d, 'a.txt'));
    assert.equal(new Set(got).size, 5);
    assert.equal(fs.readFileSync(path.join(d, 'a.txt'), 'utf8'), 'original');
    assert.deepEqual(got.map((p) => path.basename(p)), ['a (2).txt', 'a (3).txt', 'a (4).txt', 'a (5).txt', 'a (6).txt']);
    for (const p of got) assert.ok(fs.existsSync(p), 'name is reserved on disk');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('bidi and zero-width controls are removed (no right-to-left extension spoofing)', () => {
  const { sanitizeFileName } = require('../src/safe-name');
  const out = sanitizeFileName('invoice\u202Egpj.exe');
  assert.equal(out, 'invoicegpj.exe');
  assert.ok(!/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(sanitizeFileName('a\u200bb\ufeff.txt')));
});
