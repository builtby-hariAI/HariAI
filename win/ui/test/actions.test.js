// Built by Hari - MIT License
'use strict';
// Every translation key used by the actions panel must exist in actions.locale.json (and be merged into locales/en.json by the host).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ui = path.join(__dirname, '..');
const loc = JSON.parse(fs.readFileSync(path.join(ui, 'actions.locale.json'), 'utf8'));
const src = fs.readFileSync(path.join(ui, 'actions.js'), 'utf8');

test('actions.js uses only keys that exist in actions.locale.json', () => {
  const used = new Set([...src.matchAll(/\btr\(\s*(?:[^'"?]*\?\s*)?'(actions\.[a-zA-Z0-9_.]+)'/g)].map((m) => m[1]));
  for (const m of src.matchAll(/'(actions\.[a-zA-Z0-9_.]+)'/g)) used.add(m[1]);
  const missing = [...used].filter((k) => !(k in loc));
  assert.deepEqual(missing, []);
  const unused = Object.keys(loc).filter((k) => !src.includes(`'${k}'`));
  assert.deepEqual(unused, []);
});

test('actions.js imports only files that ship in win/ui, and has no inline HTML injection', () => {
  for (const m of src.matchAll(/from '(\.[^']+)'/g)) assert.ok(fs.existsSync(path.join(ui, m[1])), m[1]);
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(/.test(src));
});

test('actions.css is layout only: scoped to the panel, shared tokens (no hard-coded colours), no alias layer', () => {
  const css = fs.readFileSync(path.join(ui, 'actions.css'), 'utf8');
  assert.ok(!/--ac-/.test(css), 'no alias layer');
  assert.ok(css.includes('var(--sf)') && css.includes('var(--a-soft)'), 'points at the shared tokens');
  assert.deepEqual(css.replace(/\/\*[\s\S]*?\*\//g, '').match(/#[0-9a-fA-F]{3,6}\b/g) || [], [], 'no hard-coded colours');
  for (const sel of css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.split('{')[0].trim()).filter((s) => s && !s.startsWith('@') && !s.startsWith('--'))) {
    for (const one of sel.split(',')) assert.ok(/\.ac-|:root/.test(one), `unscoped selector: ${one}`);
  }
});
