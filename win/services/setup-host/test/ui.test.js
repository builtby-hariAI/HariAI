// Built by Hari - MIT License
'use strict';
// The wizard screens: static checks (locale keys, no HTML injection, scoped CSS) and a run of the real wizard.js against a tiny fake DOM
// and the real host + mock hub, clicking through the simple path and the connected path.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createSetupHost } = require('../host');
const { mockHub, mockModels, mockCreds, CAPS } = require('./mocks');

const dir = path.join(__dirname, '..', '..', '..', 'ui', 'setup-wizard');
const loc = JSON.parse(fs.readFileSync(path.join(dir, 'wizard.locale.json'), 'utf8'));
const src = fs.readFileSync(path.join(dir, 'wizard.js'), 'utf8');
const hostSrc = fs.readFileSync(path.join(__dirname, '..', 'host.js'), 'utf8');

test('every locale key the screens and the host use exists, and none are unused', () => {
  const used = new Set();
  for (const m of src.matchAll(/\btr\(\s*(?:[^'"?]*\?\s*)?'(setup\.[a-zA-Z0-9_.-]+)'/g)) used.add(m[1]);
  for (const m of src.matchAll(/'(setup\.[a-zA-Z0-9_.-]+)'/g)) used.add(m[1]);
  for (const m of hostSrc.matchAll(/(?:err|msg)\(\s*'([a-z_]+)'/g)) used.add('setup.err.' + m[1]);
  for (const m of hostSrc.matchAll(/msg\('(setup\.[a-zA-Z0-9_.]+)'/g)) used.add(m[1]);
  // keys built from a list: add them by hand so a typo in the list is still caught by the missing check
  const dynamic = [
    'setup.err.pair_failed', 'setup.err.pair_mismatch', 'setup.err.address_bad', 'setup.err.address_not_hub', 'setup.ui.brain.claude-cli.hint',
    ...['memory', 'notes', 'settings', 'chatHistory', 'personality'].map((k) => 'setup.sync.' + k),
    ...['memory', 'notes', 'settings', 'chatHistory'].map((k) => 'setup.ui.sync.' + k + '.hint'),
    ...['home', 'claude-cli', 'own-key', 'local', 'none'].map((k) => 'setup.brain.' + k),
    ...['home', 'own-key', 'local', 'none'].map((k) => 'setup.ui.brain.' + k + '.hint'),
    ...['pause', 'light', 'ignore'].flatMap((g) => ['setup.game.' + g, 'setup.ui.game.' + g + '.hint']),
    ...['stable', 'beta'].map((c) => 'setup.channel.' + c),
    ...['two_hubs', 'hub_unknown', 'hub_not_hub', 'hub_offline', 'hub_disagreement', 'transport_mismatch', 'no_route'].map((c) => 'setup.conflict.' + c),
    ...['make_this_connected', 'pick_hub', 'wait_for_hub', 'use_local_fallback', 'enable_tailscale', 'enable_lan'].map((f) => 'setup.fix.' + f),
    ...['add_model', 'add_tailscale', 'paused_game_mode', 'hub_offline', 'claude_login', 'add_key', 'low_hardware', 'pick_model', 'fix_setup_conflict'].map((c) => 'setup.card.' + c),
    ...['role_hub', 'role_connected', 'role_standalone'].map((r) => 'setup.sum.' + r),
    ...['v_hub_required', 'v_no_transport', 'v_encryption', 'v_key', 'v_local', 'v_other', 'sum.sync_none', 'sum.privacy_on', 'sum.privacy_off'].map((k) => 'setup.' + k),
  ];
  for (const k of [...used]) if (k.endsWith('.')) used.delete(k); // a prefix of a built key, covered by the list above
  for (const k of dynamic) used.add(k);
  assert.deepEqual([...used].filter((k) => !(k in loc)), [], 'missing from wizard.locale.json');
  assert.deepEqual(Object.keys(loc).filter((k) => !used.has(k)), [], 'unused in wizard.locale.json');
});

test('plain words: no jargon in the strings people read', () => {
  for (const [k, v] of Object.entries(loc)) {
    assert.ok(!/\b(hub|HMAC|SAS|profile|transport|fallback|enum|JSON|API)\b/i.test(v.replace(/[{][a-z]+[}]/g, '')), `${k}: ${v}`);
  }
});

test('wizard.js imports only shipped files, never injects HTML, and has no logic imports', () => {
  for (const m of src.matchAll(/from '(\.[^']+)'/g)) assert.ok(fs.existsSync(path.join(dir, m[1])), m[1]);
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|document\.write/.test(src));
  assert.ok(!/require\(|from '[^']*(vendor\/setup|setup-host)/.test(src), 'screens talk to api.setup only');
});

test('wizard.css is layout only: scoped to .sw-, theme tokens only, no own haze or grid (the body draws them), no alias layer', () => {
  const css = fs.readFileSync(path.join(dir, 'wizard.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/26px|radial-gradient|linear-gradient/.test(css), 'background grid and haze come from the shared theme');
  assert.ok(!/--sw-/.test(css), 'no alias layer');
  assert.ok(css.includes('var(--tx)') && css.includes('var(--mu)'));
  assert.deepEqual(css.match(/#[0-9a-fA-F]{3,6}\b/g) || [], [], 'no hard-coded colours');
  for (const sel of css.split('}').map((r) => r.split('{')[0].trim()).filter((s) => s && !s.startsWith('@') && !s.startsWith('--'))) {
    for (const one of sel.split(',')) assert.ok(/\.sw-/.test(one), `unscoped selector: ${one}`);
  }
});

// ---- a tiny DOM, enough for the kit's h() and this wizard ----
class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.className = ''; this.value = ''; this.nodeType = 1; this.parent = null; this.hidden = false; this.style = {}; this._text = ''; }
  get textContent() { return this._text + this.children.map((c) => (c.nodeType === 3 ? c.text : c.textContent)).join(''); }
  set textContent(v) { this.children = []; this._text = String(v); }
  append(...kids) { for (const k of kids) { if (k == null) continue; const n = k.nodeType ? k : new Text(String(k)); n.parent = this; this.children.push(n); } }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  async fire(ev) { for (const fn of this.listeners[ev] || []) await fn({ target: this }); }
  focus() {}
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  all(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c.nodeType === 1) c.all(pred, out); return out; }
  querySelector(sel) { const cls = sel.replace(/^\./, ''); return this.all((e) => e.className.split(' ').includes(cls))[0] || null; }
  get firstChild() { return this.children[0]; }
}
class Text { constructor(t) { this.nodeType = 3; this.text = t; } }

async function loadWizard() {
  global.document = { createElement: (t) => new El(t), createTextNode: (t) => new Text(t), documentElement: new El('html') };
  global.window = { confirm: () => true };
  global.fetch = async (u) => ({ json: async () => JSON.parse(fs.readFileSync(new URL(u), 'utf8')) });
  return import(pathToFileURL(path.join(dir, 'wizard.js')).href);
}
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const text = (el) => el.textContent.replace(/\s+/g, ' ');
const button = (root, label) => root.all((e) => e.tag === 'button' && e.textContent === label)[0];
const click = async (root, label) => { const b = button(root, label); assert.ok(b, 'no button: ' + label + ' in: ' + text(root).slice(0, 400)); await b.fire('click'); await settle(); };
const radio = (root, value) => root.all((e) => e.tag === 'input' && e.attrs.type === 'radio' && e.value === value)[0];

function mkApp(peers) {
  const host = createSetupHost({ hubClient: mockHub(peers), models: mockModels(), credentials: mockCreds(), detect: async () => CAPS, device: { id: 'this-pc', name: 'PC' } });
  return { host, api: { setup: host } };
}

test('screens: simple setup, click through to done, then export text', async () => {
  const { mount } = await loadWizard();
  const el = new El('div');
  const { host, api } = mkApp([]);
  let done = null;
  const w = mount(el, { api, onDone: (r) => { done = r; }, onSkip: () => {} });
  await settle();
  assert.match(text(el), /Let's set up HariAI/);
  assert.match(text(el), /Step 1 of [0-9]/);
  assert.ok(radio(el, 'simple') && !radio(el, 'hari'), 'the public (friend) build: one big option card, no ready-made setup of Hari\'s');
  assert.ok(!/Hari's setup|Mac mini/.test(text(el)), 'nothing on the page names his devices');
  {
    // his own build (the main process reports flavor: 'hari') keeps the second card
    const el2 = new El('div'); const app2 = mkApp([]);
    const w2 = mount(el2, { api: { ...app2.api, app: { info: async () => ({ flavor: 'hari' }) } }, onDone: () => {}, onSkip: () => {} });
    await settle();
    assert.ok(radio(el2, 'hari') && radio(el2, 'simple'), 'hari build: two big option cards');
    assert.match(text(el2), /Hari's setup/);
    w2.destroy();
  }
  assert.ok(!button(el, 'Use the simple setup'), 'no separate button: picking a card and Next is enough');
  assert.ok(button(el, 'Skip for now'), 'the first page can be skipped');
  await radio(el, 'simple').fire('change'); await settle();
  assert.equal(host.view().screen, 'role', 'picking a card only selects it');
  await click(el, 'Next');
  assert.match(text(el), /Check your setup/);
  assert.match(text(el), /Main device/);
  await click(el, 'Finish setup');
  assert.equal(done.ok, true);
  assert.equal(done.result.profile.role, 'hub');
  assert.match(text(el), /You are set up/);
  await click(el, 'Create setup text');
  const area = el.all((e) => e.tag === 'textarea' && e.hidden === false && e.value)[0];
  assert.ok(area && JSON.parse(area.value).format === 'hari-setup');
  assert.equal(host.view().done, true);
  w.destroy();
});

test('screens: connected path with pairing digits, errors shown, conflict card with a fix button', async () => {
  const { mount } = await loadWizard();
  const el = new El('div');
  const hub = mockHub();
  const host = createSetupHost({ hubClient: hub, models: mockModels(), credentials: mockCreds(), detect: async () => CAPS, device: { id: 'this-pc', name: 'PC' } });
  const w = mount(el, { api: { setup: host } });
  await settle();
  // another main device exists: choosing "my main device" shows the conflict with a fix button, and Next is refused in words
  await radio(el, 'hub').fire('change'); await settle();
  assert.match(text(el), /Needs fixing: Two devices think they are the main device/);
  await click(el, 'Next');
  assert.match(text(el), /Hari's Mac mini is already a main device/);
  await click(el, 'Connect to the other main device instead');
  assert.equal(host.view().drafts.role.role, 'connected');
  await click(el, 'Next');
  assert.match(text(el), /Find your main device/);
  assert.match(text(el), /Hari's Mac mini/);
  await click(el, 'Next');
  assert.match(text(el), /Pair with the main device first/);
  await click(el, 'Pair with this device');
  assert.match(text(el), /This PC shows: 482916/);
  const input = el.all((e) => e.tag === 'input' && e.attrs.inputmode === 'numeric')[0];
  input.value = '123';
  await click(el, 'Confirm digits');
  assert.match(text(el), /Type all 6 digits/);
  const input2 = el.all((e) => e.tag === 'input' && e.attrs.inputmode === 'numeric')[0]; // the screen was redrawn
  input2.value = '482916';
  await click(el, 'Confirm digits');
  await settle();
  assert.match(text(el), /Paired\. This PC and the main device trust each other/);
  await click(el, 'Next');
  assert.match(text(el), /What should be shared\?/);
  assert.match(text(el), /Share the personality too/);
  const sw = el.all((e) => e.tag === 'button' && e.attrs.role === 'switch');
  assert.ok(sw.length >= 5);
  await click(el, 'Back');
  assert.match(text(el), /Find your main device/);
  await click(el, 'Next');
  await click(el, 'Next');                   // brain
  assert.match(text(el), /Which AI should answer\?/);
  assert.match(text(el), /Main device/);
  await click(el, 'Next'); await click(el, 'Next'); await click(el, 'Next');
  assert.match(text(el), /Check your setup/);
  assert.match(text(el), /Connected to Hari's Mac mini/);
  await click(el, 'Finish setup');
  assert.match(text(el), /You are set up/);
  assert.equal(host.view().result.profile.hub.id, 'mac-mini');
  w.destroy();
});
