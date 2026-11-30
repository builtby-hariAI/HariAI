// Built by Hari - MIT License
'use strict';
// Every translation key used by the setup wizard (and the shared UI helpers it imports) must exist in locales/en.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ui = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(ui, '..', 'locales', 'en.json'), 'utf8'));

function keysIn(file) {
  const src = fs.readFileSync(path.join(ui, file), 'utf8');
  const out = new Set();
  for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) out.add(m[1]);
  return out;
}

test('wizard and core use only keys that exist in en.json', () => {
  const missing = [];
  for (const f of ['wizard.js', 'core.js']) {
    for (const k of keysIn(f)) if (!k.endsWith('.') && !(k in en)) missing.push(`${f}: ${k}`);
  }
  // runtime-built keys ('wizard.step.' + id) end in a dot above and are checked explicitly here
  for (const id of ['checks', 'pick', 'download', 'test', 'voice']) if (!(`wizard.step.${id}` in en)) missing.push(`wizard.step.${id}`);
  assert.deepEqual(missing, []);
});

test('wizard.js imports only files that ship in win/ui', () => {
  const src = fs.readFileSync(path.join(ui, 'wizard.js'), 'utf8');
  for (const m of src.matchAll(/from '(\.\/[^']+)'/g)) assert.ok(fs.existsSync(path.join(ui, m[1])), m[1]);
});
