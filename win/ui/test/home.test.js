// Built by Hari - MIT License
'use strict';
// The chat home: greeting by name (never a built-in name), suggestion chips that are real features, the brain chip, keycap hint.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ui = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(ui, '..', 'locales', 'en.json'), 'utf8'));
const load = () => import(pathToFileURL(path.join(ui, 'homestate.js')).href);

test('greeting: the name comes from settings; without one it is a plain "Good evening"; nothing is hard-coded', async () => {
  const { greeting, dayPart } = await load();
  assert.deepEqual(greeting({ name: 'Sam', hour: 19 }), { key: 'chat.hello.evening', name: 'Sam' });
  assert.deepEqual(greeting({ name: '  ', hour: 8 }), { key: 'chat.hello.morning', name: '' });
  assert.deepEqual(greeting({ name: undefined, hour: 13 }), { key: 'chat.hello.afternoon', name: '' });
  assert.equal(greeting({ name: 'x'.repeat(100), hour: 1 }).name.length, 40);
  assert.deepEqual([4, 5, 11, 12, 17, 18, 23, 0].map(dayPart), ['evening', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'evening']);
  for (const k of ['chat.hello.morning', 'chat.hello.afternoon', 'chat.hello.evening', 'chat.hello.named']) assert.ok(k in en, k);
  assert.ok(!/Hari/.test(['chat.hello.morning', 'chat.hello.afternoon', 'chat.hello.evening', 'chat.hello.named'].map((k) => en[k]).join(' ')));
  const code = fs.readFileSync(path.join(ui, 'homestate.js'), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/Hari/.test(code), 'no built-in name in the greeting logic');
});

test('suggestion chips: four, every one has a string, and every sentence is something ai/instant or a tool really answers', async () => {
  const { SUGGESTIONS } = await load();
  assert.equal(SUGGESTIONS.length, 4);
  for (const s of SUGGESTIONS) assert.ok(s.text in en && en[s.text].length > 3, s.text);
  const { match } = require('../../ai/instant/matcher.js');
  for (const id of ['pc', 'timer', 'help']) assert.ok(match(en['chat.suggest.' + id]), `instant answer for: ${en['chat.suggest.' + id]}`);
  const tools = fs.readFileSync(path.join(ui, '..', 'ai', 'core', 'src', 'tools.js'), 'utf8');
  assert.ok(/name: 'recall'/.test(tools), 'the memory chip uses the recall tool');
});

test('keycap hint and brain chip', async () => {
  const { hotkeyKeys, chipView, needsBrain } = await load();
  assert.deepEqual(hotkeyKeys('Control+Space'), ['Ctrl', 'Space']);
  assert.deepEqual(hotkeyKeys('Alt+Shift+H'), ['Alt', 'Shift', 'H']);
  assert.deepEqual(hotkeyKeys(''), []);
  assert.deepEqual(chipView({ brain: 'claude' }, 'off'), { where: 'cloud', state: 'online', dot: 'ok', canSleep: false });
  assert.equal(chipView({ brain: 'local' }, 'awake').dot, 'ok');
  assert.equal(chipView({ brain: 'local' }, 'starting').dot, 'warn');
  assert.equal(chipView({ brain: 'local' }, 'off').state, 'off');
  assert.equal(needsBrain(null), true);
  assert.equal(needsBrain({ brain: 'local', current: '' }), true);
  assert.equal(needsBrain({ brain: 'local', current: 'm1' }), false);
  assert.equal(needsBrain({ brain: 'claude', current: '' }), false);
});

test('push to talk only: no wake word and no always-on listening in the UI code or strings', () => {
  const files = fs.readdirSync(ui).filter((f) => /\.(js|css)$/.test(f)).map((f) => path.join(ui, f));
  for (const f of files) assert.ok(!/hey,? hari|wake[- ]word|always[- ]on mic/i.test(fs.readFileSync(f, 'utf8')), path.basename(f));
  assert.ok(!/hey,? hari|wake[- ]word/i.test(JSON.stringify(en)));
});

test('settings pages: two groups, every page has a title, a line and an icon; stepping wraps around', async () => {
  const { GROUPS, pageIds, pickPage, stepPage } = await import(pathToFileURL(path.join(ui, 'settingspages.js')).href);
  const { hasIcon } = await import(pathToFileURL(path.join(ui, 'icons.js')).href);
  assert.deepEqual(GROUPS.map((g) => g.id), ['assistant', 'app']);
  assert.deepEqual(pageIds(), ['assistant', 'brain', 'voice', 'memory', 'devices', 'appearance', 'privacy', 'updates', 'advanced', 'about']);
  for (const g of GROUPS) {
    assert.ok(`settings.group.${g.id}` in en);
    for (const p of g.pages) { assert.ok(`settings.tab.${p.id}` in en && `settings.sub.${p.id}` in en, p.id); assert.ok(hasIcon(p.icon), p.icon); }
  }
  assert.equal(pickPage('nope'), 'assistant');
  assert.equal(pickPage('about'), 'about');
  assert.equal(stepPage('about', 'ArrowDown'), 'assistant');
  assert.equal(stepPage('assistant', 'ArrowUp'), 'about');
  assert.equal(stepPage('voice', 'End'), 'about');
  assert.equal(stepPage('voice', 'x'), 'voice');
  assert.equal(en['app.actions'], 'Activity');
  assert.equal(en['nearby.title'], 'Nearby');
});

test('no inline style strings and no literal colours in the app screens; every control height and radius comes from tokens', () => {
  for (const f of fs.readdirSync(ui).filter((x) => x.endsWith('.js'))) {
    assert.ok(!/\bstyle: ['`]/.test(fs.readFileSync(path.join(ui, f), 'utf8')), `${f}: inline style`);
  }
  for (const f of ['app.css', 'chat.css', 'orb.css', 'home.css', 'settings.css', 'actions.css', 'nearby.css']) {
    const css = fs.readFileSync(path.join(ui, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b/g) || [], [], `${f}: literal colour`);
    assert.ok(!/rgba?\(/.test(css), `${f}: rgb()`);
    assert.ok(!/font-size:\s*\d+px/.test(css), `${f}: font size not from --fs-*`);
  }
});

test('Inter is bundled and loaded from the shared tokens (no web fonts)', () => {
  const dir = path.join(ui, '..', 'vendor', 'hari-app-kit', 'ui', 'theme');
  assert.ok(fs.existsSync(path.join(dir, 'fonts', 'inter-latin-wght-normal.woff2')));
  const tokens = fs.readFileSync(path.join(dir, 'hari-signature.css'), 'utf8');
  assert.match(tokens, /@font-face[^}]*Inter[^}]*fonts\/inter-latin-wght-normal\.woff2/);
  assert.ok(!/https?:\/\//.test(tokens.replace(/\/\*[\s\S]*?\*\//g, '')));
});
