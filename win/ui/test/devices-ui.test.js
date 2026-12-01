// Built by Hari - MIT License
'use strict';
// Settings > Devices on a tiny fake DOM with the real page code, plus the first-run rules (startup.js) and the plain-words / style checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ui = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(ui, '..', 'locales', 'en.json'), 'utf8'));
const imp = (f) => import(pathToFileURL(path.join(ui, f)).href);

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.className = ''; this.value = ''; this.nodeType = 1; this.parent = null; this.hidden = false; this.style = {}; this._text = ''; }
  get textContent() { return this._text + this.children.map((c) => (c.nodeType === 3 ? c.text : c.textContent)).join(''); }
  set textContent(v) { this.children = []; this._text = String(v); }
  append(...kids) { for (const k of kids) { if (k == null) continue; const n = k.nodeType ? k : new Text(String(k)); n.parent = this; this.children.push(n); } }
  replaceChildren(...kids) { this.children = []; this._text = ''; this.append(...kids); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  async fire(ev) { for (const fn of this.listeners[ev] || []) await fn({ target: this, key: 'x', preventDefault() {} }); }
  focus() { global.document.activeElement = this; }
  contains() { return false; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  all(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c.nodeType === 1) c.all(pred, out); return out; }
  querySelector(sel) { const cls = sel.replace(/^\./, ''); return this.all((e) => e.className.split(' ').includes(cls))[0] || null; }
}
class Text { constructor(t) { this.nodeType = 3; this.text = t; } }
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const text = (el) => el.textContent.replace(/\s+/g, ' ');
const btn = (root, label) => root.all((e) => e.tag === 'button' && (e.textContent === label || e.attrs['aria-label'] === label))[0];
const click = async (root, label) => { const b = btn(root, label); assert.ok(b, 'no button: ' + label + ' in: ' + text(root).slice(0, 600)); await b.fire('click'); await settle(); };

async function load() {
  global.document = { createElement: (t) => new El(t), createTextNode: (t) => new Text(t), documentElement: new El('html'), activeElement: null };
  global.window = { confirm: () => true };
  const tmod = await imp('t.js');
  tmod.setStrings(en);
  return imp('devices.js');
}

const NOW = Date.now();
function fakeApi({ homeBrain = true } = {}) {
  const calls = []; let onState = null; const devices = [
    { id: 'h1', source: 'sync', name: 'Mac mini', kind: 'hub', pairedAt: NOW - 9e8, lastSeen: new Date(NOW - 5 * 60000).toISOString(), statsFeed: 'sending' },
    { id: 'p1', source: 'sync', name: 'Laptop', kind: 'pc', pairedAt: NOW - 8e8, lastSeen: null, statsFeed: 'ready' },
    { id: 'i1', source: 'control', name: 'Hari iPhone', kind: 'phone', pairedAt: NOW - 7e8, lastSeen: NOW - 3 * 3600000, statsFeed: null },
    { id: 'i2', source: 'control', name: 'Kitchen iPad', kind: 'ipad', pairedAt: NOW - 6e8, lastSeen: null, statsFeed: null },
  ];
  let handoffOn = false;
  const api = {
    calls, emit: (s) => onState && onState(s),
    devices: {
      status: async () => ({ homeBrain, lanMode: false, running: homeBrain, error: '', hosts: ['100.64.0.1'], devices: devices.map((d) => ({ ...d })) }),
      setHomeBrain: async (v) => { calls.push(['home', v]); return { running: v }; }, setLan: async () => ({}),
      unpair: async (id, source) => { calls.push(['unpair', id, source]); devices.splice(devices.findIndex((d) => d.id === id), 1); },
    },
    handoff: { enabled: async () => handoffOn, setEnabled: async (v) => { calls.push(['handoff', v]); handoffOn = v; return v; } },
    pairing: {
      state: async () => ({ stage: 'idle' }), onState: (fn) => { onState = fn; return () => { onState = null; }; },
      host: async (k) => { calls.push(['host', k]); }, join: async (a, k) => { calls.push(['join', a, k]); }, confirm: async (d) => { calls.push(['confirm', d]); return { ok: true }; }, cancel: async () => { calls.push(['cancel']); },
    },
  };
  return api;
}

test('one Devices page: every paired device with kind, last seen and stats feed; one Add a device card; links to Nearby share and Run setup again', async () => {
  const { mountDevices } = await load();
  const pane = new El('div'); const api = fakeApi(); const hits = [];
  const off = mountDevices(pane, { api, openNearby: () => hits.push('nearby'), openSetup: () => hits.push('setup') });
  await settle();
  const t0 = text(pane);
  for (const name of ['Mac mini', 'Laptop', 'Hari iPhone', 'Kitchen iPad']) assert.ok(t0.includes(name), name);
  for (const kind of ['Hub', 'PC', 'Phone', 'iPad']) assert.ok(pane.all((e) => e.className === 'dv-pill' && e.textContent === kind).length, kind);
  assert.match(t0, /Mac mini HubLast seen: 5 minutes ago · Stats feed: sending live stats/);
  assert.match(t0, /Laptop PCLast seen: not yet · Stats feed: ready/);
  assert.match(t0, /Hari iPhone PhoneLast seen: 3 hours ago/);
  assert.ok(!/Hari iPhone PhoneLast seen: 3 hours ago · Stats/.test(t0), 'phones have no stats feed to show');
  assert.equal((t0.match(/Add a device/g) || []).length, 1, 'one pairing screen, not two');
  assert.ok(!/type this code|Pairing code|Code works for/.test(t0), 'the old code-typing screen is gone');
  await click(pane, 'Share files with nearby devices'); await click(pane, 'Run setup again');
  assert.deepEqual(hits, ['nearby', 'setup']);
  off();
});

test('Unpair asks first: Keep paired changes nothing, only the explicit yes unpairs, and it names the store', async () => {
  const { mountDevices } = await load();
  const pane = new El('div'); const api = fakeApi();
  mountDevices(pane, { api, openNearby() {}, openSetup() {} });
  await settle();
  await click(pane, 'Unpair Kitchen iPad');
  assert.match(text(pane), /Unpair Kitchen iPad\? It will stop syncing and cannot use this PC until you pair it again\./);
  assert.deepEqual(api.calls, [], 'asking is not unpairing');
  assert.equal(pane.all((e) => e.tag === 'button' && e.textContent === 'Keep paired').length, 1);
  await click(pane, 'Keep paired');
  assert.deepEqual(api.calls, []); assert.ok(!/It will stop syncing/.test(text(pane)));
  await click(pane, 'Unpair Kitchen iPad');
  await click(pane, 'Yes, unpair Kitchen iPad');
  assert.deepEqual(api.calls, [['unpair', 'i2', 'control']]);
  assert.ok(!text(pane).includes('Kitchen iPad'), 'gone from the list');
  await click(pane, 'Unpair Mac mini'); await click(pane, 'Yes, unpair Mac mini');
  assert.deepEqual(api.calls.at(-1), ['unpair', 'h1', 'sync'], 'a PC or Mac goes to the sync store');
});

test('pairing card: the same flow for every kind; digits shown on both screens; typing is sent as typed; phone digits can be typed early; wrong length is explained', async () => {
  const { mountDevices } = await load();
  const pane = new El('div'); const api = fakeApi();
  mountDevices(pane, { api, openNearby() {}, openSetup() {} });
  await settle();
  await click(pane, 'Pair a phone or iPad');
  await click(pane, 'Show my code');
  assert.deepEqual(api.calls, [['host', 'phone'], ['host', 'pc']]);
  pane.all((e) => e.attrs.id === 'dv-hubaddr')[0].value = '100.64.0.9';
  await click(pane, 'Connect to hub');
  assert.deepEqual(api.calls.at(-1), ['join', '100.64.0.9', 'hub']);

  api.emit({ stage: 'waiting', role: 'host', kind: 'phone', address: '100.64.0.1:47822' });
  assert.match(text(pane), /Waiting for your phone or iPad\..*100\.64\.0\.1:47822/);
  assert.ok(btn(pane, 'Cancel') && !btn(pane, 'Pair a phone or iPad'), 'one attempt at a time');
  api.emit({ stage: 'show', role: 'host', kind: 'phone', code: '482916', address: 'x', ask: true });
  assert.match(text(pane), /482 916/);
  assert.match(text(pane), /Type the digits the phone shows into the box below/);
  const input = pane.all((e) => e.tag === 'input' && e.attrs.id === 'pr-digits')[0];
  assert.ok(input, 'the box for the phone\'s digits is there at once (the phone only calls after its person typed ours)');
  input.value = '123 456';
  await click(pane, 'Confirm');
  assert.deepEqual(api.calls.at(-1), ['confirm', '123 456']);
  api.emit({ stage: 'confirm', role: 'host', kind: 'pc', code: '482916', peerName: 'Laptop', ask: true });
  assert.match(text(pane), /Laptop wants to pair\. Type the 6 digits shown on that device\./);
  api.emit({ stage: 'failed', message: 'The codes did not match, so nothing was paired.' });
  assert.match(text(pane), /Pairing stopped\. The codes did not match/);
  assert.ok(btn(pane, 'Pair a phone or iPad'), 'offered again after a failure');
  api.emit({ stage: 'done', name: 'Hari iPad', kind: 'phone' });
  assert.match(text(pane), /Paired with Hari iPad\./);
});

test('phone pairing is offered only while Home brain is on, and says why', async () => {
  const { mountDevices } = await load();
  const pane = new El('div');
  mountDevices(pane, { api: fakeApi({ homeBrain: false }), openNearby() {}, openSetup() {} });
  await settle();
  const b = pane.all((e) => e.tag === 'button' && e.textContent === 'Pair a phone or iPad')[0];
  assert.equal(b.attrs.disabled, 'disabled');
  assert.match(text(pane), /Turn on Home brain above first/);
});

test('first run: first-run cards, then the setup wizard while no setup profile exists, then chat; Settings can run it again', async () => {
  const { startView, afterFirstRun, afterSetup } = await imp('startup.js');
  assert.equal(startView({ firstRunDone: false, setupNeeded: true }), 'firstrun');
  assert.equal(startView({ firstRunDone: false, setupNeeded: false }), 'firstrun');
  assert.equal(startView({ firstRunDone: true, setupNeeded: true }), 'setup', 'upgrading with no saved setup: the wizard, not chat');
  assert.equal(startView({ firstRunDone: true, setupNeeded: false }), 'chat');
  assert.equal(afterFirstRun({ setupNeeded: true, openAi: true }), 'setup');
  assert.equal(afterFirstRun({ setupNeeded: true, openAi: false }), 'setup');
  assert.equal(afterFirstRun({ setupNeeded: false, openAi: true }), 'wizard');
  assert.equal(afterFirstRun({ setupNeeded: false, openAi: false }), 'chat');
  assert.equal(afterSetup({ openAi: true }), 'wizard', 'the AI wizard the person asked for comes after the setup');
  assert.equal(afterSetup({ openAi: false }), 'chat');
});

test('plain words and style: no jargon on the page, no innerHTML, tokens and Inter only, every string exists', () => {
  const src = fs.readFileSync(path.join(ui, 'devices.js'), 'utf8') + fs.readFileSync(path.join(ui, 'devicestate.js'), 'utf8');
  assert.ok(!/innerHTML/.test(src));
  const keys = new Set();
  for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) keys.add(m[1]);
  for (const m of src.matchAll(/key: '([a-z.]+)'/g)) keys.add(m[1]);
  for (const k of ['hub', 'pc', 'phone', 'ipad']) keys.add('devices.kind.' + k);
  for (const k of ['sending', 'ready', 'off']) keys.add('devices.stats.' + k);
  assert.deepEqual([...keys].filter((k) => !(k in en)), []);
  const words = [...keys].filter((k) => k.startsWith('devices.') || k.startsWith('pair.')).map((k) => en[k]).join(' ');
  for (const jargon of [/\bSAS\b/, /commit/i, /reveal/i, /\bHKDF\b/, /\bhandshake\b/i, /\bpeer\b/i, /\bnode\b/i, /\btoken\b/i, /\bendpoint\b/i]) assert.ok(!jargon.test(words), String(jargon));
  const css = fs.readFileSync(path.join(ui, 'home.css'), 'utf8').split('/* Settings > Devices')[1];
  assert.deepEqual(css.match(/#[0-9a-fA-F]{3,6}\b/g) || [], [], 'only the shared tokens, no hard-coded colours');
  assert.ok(/var\(--sf\)/.test(css) && /var\(--hair\)/.test(css) && /var\(--a-soft\)/.test(css));
  const sig = fs.readFileSync(path.join(ui, '..', 'vendor', 'hari-app-kit', 'ui', 'theme', 'hari-signature.css'), 'utf8');
  assert.ok(/"Inter"/.test(sig) && /--grid-size:26px/.test(sig), 'Inter and the soft 26px grid come from the Hari Signature theme (tokens.css)');
  const html = fs.readFileSync(path.join(ui, 'app.html'), 'utf8');
  assert.ok(html.indexOf('hari-signature.css') > 0 && html.includes('setup-wizard/wizard.css'));
});

test('Continue on another device: off by default, turning it on is one click, turning it off asks first and then clears this PC', async () => {
  const { mountDevices } = await load();
  const pane = new El('div'); const api = fakeApi();
  mountDevices(pane, { api, openNearby() {}, openSetup() {} });
  await settle();
  const sw = () => pane.all((e) => e.tag === 'button' && e.attrs.role === 'switch' && /Continue on another device/.test(text(e.parent.children[0] || e.parent)))[0];
  assert.ok(sw(), 'the switch is on the page');
  assert.equal(sw().attrs['aria-checked'], 'false', 'off by default');
  assert.deepEqual(api.calls, []);
  await sw().fire('click'); await settle();
  assert.deepEqual(api.calls, [['handoff', true]]);
  assert.equal(sw().attrs['aria-checked'], 'true');
  await sw().fire('click'); await settle();
  assert.match(text(pane), /cleared from this PC/);
  assert.deepEqual(api.calls, [['handoff', true]], 'asking is not turning it off');
  await click(pane, 'Keep it on');
  assert.equal(sw().attrs['aria-checked'], 'true');
  assert.deepEqual(api.calls, [['handoff', true]]);
  await sw().fire('click'); await settle();
  await click(pane, 'Yes, turn off and clear');
  assert.deepEqual(api.calls, [['handoff', true], ['handoff', false]]);
  assert.equal(sw().attrs['aria-checked'], 'false');
});
