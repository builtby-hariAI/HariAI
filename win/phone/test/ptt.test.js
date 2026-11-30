// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPtt, createAnnouncer } = require('../ptt');

function fakeButton() {
  const l = {}; const attrs = {};
  return {
    attrs, addEventListener: (e, f) => { (l[e] = l[e] || []).push(f); }, removeEventListener: (e, f) => { l[e] = (l[e] || []).filter((x) => x !== f); },
    setAttribute: (k, v) => { attrs[k] = v; },
    fire(e, ev = {}) { const o = { preventDefault() { this.prevented = true; }, ...ev }; for (const f of l[e] || []) f(o); return o; },
    count: (e) => (l[e] || []).length,
  };
}
function rig() {
  const b = fakeButton(); let live = false; const log = []; const said = [];
  const c = createPtt({ button: b, start: () => { live = true; log.push('start'); }, stop: () => { live = false; log.push('stop'); }, isLive: () => live, announce: (m) => said.push(m) });
  return { b, log, said, c, isLive: () => live };
}

test('keyboard: hold Space starts, release stops; Enter works the same; repeats are ignored; no synthetic click', () => {
  for (const key of [' ', 'Enter']) {
    const { b, log, said } = rig();
    const d1 = b.fire('keydown', { key }); b.fire('keydown', { key, repeat: true }); b.fire('keydown', { key, repeat: true });
    assert.deepEqual(log, ['start']); assert.equal(b.attrs['aria-pressed'], 'true'); assert.equal(d1.prevented, true);
    const u = b.fire('keyup', { key }); assert.deepEqual(log, ['start', 'stop']); assert.equal(b.attrs['aria-pressed'], 'false'); assert.equal(u.prevented, true);
    b.fire('click', { detail: 0 });                      // the browser's click after the key gesture must not toggle again
    assert.deepEqual(log, ['start', 'stop']); assert.deepEqual(said, ['Listening']);
  }
});

test('other keys do nothing (Tab and letters keep working)', () => {
  const { b, log } = rig();
  const e = b.fire('keydown', { key: 'Tab' }); b.fire('keyup', { key: 'a' });
  assert.deepEqual(log, []); assert.notEqual(e.prevented, true);
});

test('pointer: hold and release; cancel and leave also release, so the mic never stays open', () => {
  for (const end of ['pointerup', 'pointercancel', 'pointerleave']) {
    const { b, log, isLive } = rig();
    b.fire('pointerdown'); assert.equal(isLive(), true);
    b.fire(end); assert.deepEqual(log, ['start', 'stop']);
    b.fire('click', { detail: 1 }); assert.deepEqual(log, ['start', 'stop'], 'click after a pointer gesture is swallowed');
  }
});

test('screen reader / switch access: a bare click toggles (start, then stop)', () => {
  const { b, log, said } = rig();
  b.fire('click', { detail: 0 }); assert.equal(b.attrs['aria-pressed'], 'true');
  b.fire('click', { detail: 0 }); assert.equal(b.attrs['aria-pressed'], 'false');
  assert.deepEqual(log, ['start', 'stop']); assert.deepEqual(said, ['Listening']);
});

test('losing focus during a key hold stops listening; a toggle session is not cut by blur', () => {
  let r = rig(); r.b.fire('keydown', { key: ' ' }); r.b.fire('blur'); assert.deepEqual(r.log, ['start', 'stop']);
  r = rig(); r.b.fire('click', { detail: 0 }); r.b.fire('blur'); assert.deepEqual(r.log, ['start']);
});

test('destroy removes every listener', () => {
  const { b, c } = rig(); c.destroy();
  for (const e of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'click', 'blur']) assert.equal(b.count(e), 0, e);
});

test('announcer: each finished reply is read once; a repeated id, an empty reply and streamed pieces are not', () => {
  const el = { textContent: '' }; const seen = [];
  const a = createAnnouncer(el, { defer: (fn) => { fn(); seen.push(el.textContent); } });
  assert.equal(a.reply(1, 'It is sunny.'), true);
  assert.equal(a.reply(1, 'It is sunny.'), false);
  assert.equal(a.reply(2, ''), false);
  assert.equal(a.reply(3, 'It is sunny.'), true, 'a new reply with the same words is a new announcement');
  assert.deepEqual(seen.filter(Boolean), ['It is sunny.', 'It is sunny.']);
});

test('page wiring: the log is not a live region (no per-token announcements), one polite status region, named mic button with a hint', () => {
  const dir = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8'); const app = fs.readFileSync(path.join(dir, 'app.js'), 'utf8'); const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
  assert.match(html, /id="log"[^>]*aria-live="off"/);
  assert.equal((html.match(/aria-live="polite"/g) || []).length, 1);
  assert.match(html, /id="ptt"[^>]*aria-label="Talk to HariAI"[^>]*aria-describedby="pttHint"[^>]*aria-pressed="false"/);
  assert.match(html, /id="pttHint"/);
  assert.ok(html.indexOf('ptt.js') < html.indexOf('app.js') && sw.includes("'ptt.js'"));
  assert.match(app, /HariPtt\.createPtt\(/); assert.match(app, /announcer\.reply\(/);
  assert.ok(!/pointerdown/.test(app), 'pointer handling lives in ptt.js only');
});
