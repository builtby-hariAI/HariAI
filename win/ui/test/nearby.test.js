// Built by Hari - MIT License
'use strict';
// Static checks for the Nearby panel: strings, imports, no HTML injection, scoped theme-token CSS with the soft grid.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ui = path.join(__dirname, '..');
const loc = JSON.parse(fs.readFileSync(path.join(ui, 'nearby.locale.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(ui, '..', 'locales', 'en.json'), 'utf8'));
const src = fs.readFileSync(path.join(ui, 'nearby.js'), 'utf8');
const css = fs.readFileSync(path.join(ui, 'nearby.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('nearby.js uses only keys that exist in nearby.locale.json, and every key is used', () => {
  const used = new Set([...src.matchAll(/'(nearby\.[a-zA-Z0-9_.]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...used].filter((k) => !(k in loc)), []);
  assert.deepEqual(Object.keys(loc).filter((k) => !used.has(k)), []);
  for (const k of Object.keys(loc)) assert.match(k, /^nearby\./);
});

test('nearby keys do not clash with different text already in locales/en.json (so the merge is safe)', () => {
  for (const k of Object.keys(loc)) if (k in en) assert.equal(en[k], loc[k], k);
});

test('nearby.js imports only files that ship in win/ui, and never injects HTML', () => {
  for (const m of src.matchAll(/from '(\.[^']+)'/g)) assert.ok(fs.existsSync(path.join(ui, m[1])), m[1]);
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|document\.write/.test(src));
});

test('nearby.css is scoped to .nb-, uses theme tokens only, has the soft 26px grid and a reduced-motion rule', () => {
  assert.ok(/prefers-reduced-motion/.test(css));
  assert.ok(/26px 26px/.test(css) && /linear-gradient\(90deg/.test(css), 'soft grid');
  assert.ok(css.includes('var(--bg)') && css.includes('var(--a)'));
  assert.deepEqual(css.match(/#[0-9a-fA-F]{3,6}\b/g) || [], [], 'no hard-coded colours');
  for (const sel of css.split('}').map((r) => r.split('{')[0].trim()).filter((s) => s && !s.startsWith('@') && !s.startsWith('--'))) {
    for (const one of sel.split(',')) assert.ok(/\.nb-/.test(one), `unscoped selector: ${one}`);
  }
  for (const m of css.matchAll(/min-height:\s*(\d+)px/g)) assert.ok(Number(m[1]) >= 44 || /nb-msg/.test(m[0]), 'touch target');
});

test('the questions are shown and answered through the api, with a loud warning for unknown devices', () => {
  assert.ok(/N\.answer\(a\.id/.test(src));
  assert.ok(/nearby\.incoming\.unknown'/.test(src) && /!a\.from\.trusted/.test(src));
  assert.ok(/role: 'alertdialog'/.test(src));
  assert.ok(/nearby\.confirm\.no'/.test(src), 'the agent send card has a no button');
});
