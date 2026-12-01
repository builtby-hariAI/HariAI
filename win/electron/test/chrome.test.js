// Built by Hari - MIT License
'use strict';
// Window chrome (no Windows title bar, the app draws its own), the welcome, the app icon and the friend / hari flavour on screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { EventEmitter } = require('node:events');
const chrome = require('../chrome');
const { buildRoutes, EVENTS } = require('../routes');

const root = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const css = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/** A window that behaves like Electron's for the calls the chrome makes. */
function fakeWindow(over = {}) {
  const w = new EventEmitter();
  Object.assign(w, {
    max: false, min: false, focused: true, closed: false, destroyed: false, bg: null, canMax: true, canMin: true,
    isDestroyed() { return w.destroyed; }, isMaximized() { return w.max; }, isFocused() { return w.focused; }, isFullScreen() { return false; },
    isMaximizable() { return w.canMax; }, isMinimizable() { return w.canMin; },
    maximize() { w.max = true; w.emit('maximize'); }, unmaximize() { w.max = false; w.emit('unmaximize'); },
    minimize() { w.min = true; w.emit('minimize'); }, close() { w.closed = true; }, setBackgroundColor(c) { w.bg = c; },
  }, over);
  return w;
}

test('the window has no Windows title bar or frame, keeps resize and snap, and opens in the page colour', () => {
  const o = chrome.windowOptions({ theme: 'system', systemDark: false, platform: 'win32' });
  assert.equal(o.frame, false, 'no native caption and no native border');
  assert.equal(o.thickFrame, true, 'Windows resize edges, snap and animations stay');
  assert.equal(o.resizable, true); assert.equal(o.maximizable, true); assert.equal(o.minimizable, true);
  assert.equal(o.show, false, 'shown only when painted');
  assert.ok(!('titleBarStyle' in o) && !('titleBarOverlay' in o), 'one way to do the chrome, not two');
  assert.ok(o.minWidth >= 400 && o.minHeight >= 400);
  assert.match(o.icon, /assets[\\/]icon\.ico$/);
  assert.match(chrome.iconPath('darwin'), /assets[\\/]icon\.png$/);
  assert.ok(fs.existsSync(o.icon) && fs.existsSync(chrome.iconPath('darwin')) && fs.existsSync(chrome.trayIconPath()));
});

test('no dark flash: the pre-paint colour is the page colour of the chosen theme and follows theme changes', () => {
  assert.equal(chrome.backgroundFor('light', true), chrome.BG.light, 'a chosen theme beats Windows');
  assert.equal(chrome.backgroundFor('dark', false), chrome.BG.dark);
  assert.equal(chrome.backgroundFor('system', true), chrome.BG.dark);
  assert.equal(chrome.backgroundFor('system', false), chrome.BG.light);
  assert.equal(chrome.backgroundFor(undefined, false), chrome.BG.light);
  assert.equal(chrome.windowOptions({ theme: 'dark', systemDark: false }).backgroundColor, chrome.BG.dark);
  // the two colours are exactly --bg in the theme file
  const theme = read('vendor', 'hari-app-kit', 'ui', 'theme', 'hari-signature.css');
  const bgs = [...theme.matchAll(/--bg:(#[0-9a-f]{6})/g)].map((m) => m[1]);
  assert.equal(bgs[0], chrome.BG.light);
  assert.ok(bgs.length >= 3 && bgs.slice(1).every((c) => c === chrome.BG.dark));
  const w = fakeWindow();
  assert.equal(chrome.syncBackground(w, 'dark', false), chrome.BG.dark); assert.equal(w.bg, chrome.BG.dark);
  chrome.syncBackground(w, 'system', false); assert.equal(w.bg, chrome.BG.light);
  assert.equal(chrome.syncBackground(null, 'dark', false), null);
  assert.equal(chrome.syncBackground(fakeWindow({ destroyed: true }), 'dark', false), null);
});

test('window routes: minimise, maximise / restore, close, state; safe without a window', () => {
  const w = fakeWindow();
  const r = chrome.windowRoutes(() => w);
  assert.deepEqual(r['window:state'](), { maximized: false, focused: true, fullscreen: false });
  assert.equal(r['window:toggleMaximize']().maximized, true); assert.equal(w.max, true);
  assert.equal(r['window:toggleMaximize']().maximized, false); assert.equal(w.max, false, 'the same button restores');
  r['window:minimize'](); assert.equal(w.min, true);
  assert.equal(r['window:close'](), true); assert.equal(w.closed, true);
  // a window that cannot be maximised or minimised is left alone
  const fixed = fakeWindow({ canMax: false, canMin: false });
  const rf = chrome.windowRoutes(() => fixed);
  rf['window:toggleMaximize'](); rf['window:minimize']();
  assert.equal(fixed.max, false); assert.equal(fixed.min, false);
  // no window, or a destroyed one: nothing throws
  for (const get of [() => null, () => fakeWindow({ destroyed: true })]) {
    const rn = chrome.windowRoutes(get);
    assert.deepEqual(rn['window:state'](), { maximized: false, focused: false, fullscreen: false });
    rn['window:minimize'](); rn['window:toggleMaximize'](); assert.equal(rn['window:close'](), true);
  }
});

test('the page is told when the window is maximised, restored, focused or blurred (also by snap or a double-click on the bar)', () => {
  const w = fakeWindow(); const got = [];
  const off = chrome.watchWindow(w, (ch, s) => got.push([ch, s.maximized, s.focused]));
  w.maximize(); w.focused = false; w.emit('blur'); w.unmaximize(); w.focused = true; w.emit('focus');
  assert.deepEqual(got, [['window:changed', true, true], ['window:changed', true, false], ['window:changed', false, false], ['window:changed', false, true]]);
  off(); w.maximize(); assert.equal(got.length, 4, 'unsubscribed');
});

test('wiring: routes, preload, main and the page agree on the window channels', () => {
  const routes = Object.keys(buildRoutes(new Proxy({}, { get: () => new Proxy(() => {}, { get: () => () => {} }) })));
  for (const ch of ['window:state', 'window:minimize', 'window:toggleMaximize', 'window:close']) assert.ok(routes.includes(ch), ch);
  assert.ok(EVENTS.includes('window:changed'));
  // a real shell with the window attached: the route reaches that window
  const w = fakeWindow();
  const r = buildRoutes({ getWindow: () => w, app: {}, settings: {} });
  r['window:toggleMaximize'](); assert.equal(w.max, true);
  const pre = read('electron', 'preload.js');
  for (const needle of ["call('window:state')", "call('window:minimize')", "call('window:toggleMaximize')", "call('window:close')", "listen('window:changed')"]) assert.ok(pre.includes(needle), needle);
  const main = read('electron', 'main.js');
  for (const needle of ['chrome.windowOptions(', 'show: false', "once('ready-to-show'", 'chrome.watchWindow(win, send)', 'hub.getWindow = () => win', 'chrome.syncBackground(', "nativeTheme.on('updated'"]) assert.ok(main.includes(needle), needle);
  assert.ok(!/titleBarStyle|titleBarOverlay|frame: true/.test(main));
  assert.ok(!/alwaysOnTop|setAlwaysOnTop|fullscreen: true|kiosk/.test(main + read('electron', 'chrome.js')), 'never topmost, never full screen');
});

test('top bar: it is the drag region, every control in it is clickable, and the page (not the bar) is the surface', () => {
  const c = css(read('ui', 'chrome.css'));
  const head = c.match(/\.ap-head\s*\{[^}]*\}/)[0];
  assert.match(head, /-webkit-app-region:\s*drag/);
  assert.match(head, /background:\s*transparent/, 'the top of the window is the page itself');
  assert.match(c, /\.ap-head button[^{]*\{\s*-webkit-app-region:\s*no-drag/);
  for (const sel of ['.ap-head .tabs', '.ap-head .ap-slot', '.ap-head .brain-menu']) assert.ok(c.split('{')[0].length && c.includes(sel), sel);
  assert.match(c, /html,\s*body\s*\{[^}]*overflow:\s*hidden/, 'the window itself never scrolls: no scrollbar beside the title bar');
  assert.match(c, /\.ap-main\s*\{[^}]*overflow-y:\s*auto/);
  assert.deepEqual(c.match(/#[0-9a-fA-F]{3,8}\b/g) || [], [], 'tokens only');
  assert.ok(!/rgba?\(/.test(c) && !/font-size:\s*\d+px/.test(c));
  assert.ok(read('ui', 'app.html').includes('href="chrome.css"'));
  const app = read('ui', 'app.js');
  assert.ok(app.includes('mountWindowBar(head, {') && app.includes("class: 'topbar ap-head'"));
});

test('window buttons: three real buttons with names; the middle one becomes Restore when maximised', async () => {
  const { controls } = await import(pathToFileURL(path.join(root, 'ui', 'windowbar.js')).href);
  const { hasIcon } = await import(pathToFileURL(path.join(root, 'ui', 'icons.js')).href);
  const en = JSON.parse(read('locales', 'en.json'));
  const a = controls({ maximized: false }); const b = controls({ maximized: true });
  assert.deepEqual(a.map((x) => x.id), ['min', 'max', 'close']);
  assert.deepEqual(a.map((x) => x.act), ['minimize', 'toggleMaximize', 'close']);
  assert.equal(a[1].label, 'window.maximize'); assert.equal(b[1].label, 'window.restore'); assert.notEqual(a[1].icon, b[1].icon);
  for (const x of [...a, ...b]) { assert.ok(x.label in en, x.label); assert.ok(hasIcon(x.icon), x.icon); }
  assert.ok('window.controls' in en);
  assert.deepEqual(controls(null).map((x) => x.id), ['min', 'max', 'close']);
  const src = read('ui', 'windowbar.js');
  assert.ok(src.includes("h('button'") && src.includes("'aria-label': t(c.label)") && src.includes("role: 'group'"), 'keyboard and screen reader');
  assert.ok(!/innerHTML/.test(src));
});

test('scrollbars: thin, no track, shown on hover or while scrolling, colours from tokens', () => {
  const t = css(read('vendor', 'hari-app-kit', 'ui', 'theme', 'hari-signature.css'));
  assert.match(t, /::-webkit-scrollbar\{width:var\(--sb\)/);
  assert.match(t, /::-webkit-scrollbar-thumb\{background:transparent/);
  assert.match(t, /::-webkit-scrollbar-track[^{]*\{background:transparent\}/);
  assert.match(t, /\.is-scrolling::-webkit-scrollbar-thumb\{background-color:var\(--sb-thumb\)\}/);
  assert.match(t, /::-webkit-scrollbar-button\{display:none/);
  assert.ok(read('ui', 'windowbar.js').includes("classList.add('is-scrolling')"));
});

test('motion: one reduced-motion switch turns every duration and animation off, including the welcome', () => {
  const t = css(read('vendor', 'hari-app-kit', 'ui', 'theme', 'hari-signature.css'));
  assert.match(t, /prefers-reduced-motion:reduce\)\{\s*:root\{--dur-1:0ms;--dur-2:0ms;--dur-3:0ms;--dur-4:0ms\}/);
  assert.match(t, /animation:none!important;transition:none!important/);
  const c = css(read('ui', 'chrome.css'));
  for (const m of c.matchAll(/animation:\s*(?!none)[^;}]+/g)) {
    const before = c.slice(0, m.index); const open = before.lastIndexOf('@media (prefers-reduced-motion: no-preference)');
    assert.ok(open >= 0 && before.lastIndexOf('\n}') < open, 'animations only run when motion is allowed: ' + m[0]);
  }
});

test('the welcome: shown once, before the first-run cards, never to someone already set up', async () => {
  const { startView } = await import(pathToFileURL(path.join(root, 'ui', 'startup.js')).href);
  assert.equal(startView({ welcomed: false, firstRunDone: false, setupNeeded: true }), 'welcome');
  assert.equal(startView({ welcomed: true, firstRunDone: false, setupNeeded: true }), 'firstrun');
  assert.equal(startView({ firstRunDone: false, setupNeeded: true }), 'firstrun', 'an older main process: no welcome');
  assert.equal(startView({ welcomed: false, firstRunDone: true, setupNeeded: true }), 'setup');
  assert.equal(startView({ welcomed: false, firstRunDone: true, setupNeeded: false }), 'chat');
  const { normalize } = require('../settings');
  assert.equal(normalize({}).welcomed, false);
  assert.equal(normalize({ welcomed: true }).welcomed, true);
  assert.equal(normalize({ firstRunDone: true }).welcomed, true, 'an upgrade from an older version never sees it');
  assert.equal(normalize({ welcomed: 'yes' }).welcomed, false);
  const { welcomeLines } = await import(pathToFileURL(path.join(root, 'ui', 'welcome.js')).href).catch(() => ({}));
  if (welcomeLines) {
    assert.deepEqual(welcomeLines(''), { title: { key: 'welcome.title' }, lead: 'welcome.lead' });
    assert.deepEqual(welcomeLines('  Sam  ').title, { key: 'welcome.title.named', name: 'Sam' });
  }
  const en = JSON.parse(read('locales', 'en.json'));
  assert.equal(en['welcome.title'], 'Welcome.'); assert.equal(en['welcome.lead'], 'This was made for you.');
  for (const k of ['welcome.title.named', 'welcome.go', 'welcome.hint']) assert.ok(k in en, k);
  const src = read('ui', 'welcome.js');
  assert.ok(src.includes("welcomed: true") && src.includes("api.settings.set(patch)") && src.includes("e.key === 'Escape'"), 'skippable and remembered');
  assert.ok(!/innerHTML|getUserMedia|hariVoice/.test(src), 'no HTML injection, no microphone');
  const app = read('ui', 'app.js');
  assert.ok(app.includes("import('./welcome.js')") && !/^import .*welcome\.js/m.test(app), 'loaded only when needed');
});

test('friend build: no Hari setup card, no Hari style button, nothing on screen names his devices; the hari build keeps them', async () => {
  const wiz = read('ui', 'setup-wizard', 'wizard.js');
  assert.ok(wiz.includes("const showHari = flavor === 'hari' || v.mode === 'hari';"));
  assert.match(wiz, /showHari \? big\('hari'[^\n]*: null/);
  assert.ok(wiz.includes("let flavor = 'friend';"), 'friend unless the main process says hari');
  const as = read('ui', 'assistant.js');
  assert.match(as, /flavor === 'hari' \? h\('div', \{ class: 'hu-actions' \}[^\n]*assistant\.preset/);
  // strings that carry his name are reachable only through those two gates
  const en = JSON.parse(read('locales', 'en.json'));
  const named = Object.entries(en).filter(([k, v]) => /Hari's|Mac mini/.test(v) && !/^(about\.|app\.builtBy)/.test(k)).map(([k]) => k).sort();
  assert.deepEqual(named, ['assistant.preset', 'assistant.preset.done', 'assistant.preset.hint', 'setup.ui.hari.body', 'setup.ui.hari.title']);
  // the main process reports the flavour: friend by default (the committed build-flavor.json), hari by the saved first-run flavour or the env switch
  const shell = read('electron', 'shell.js');
  assert.ok(shell.includes("flavor: (env.HARIAI_PRESET === 'hari' || profileStore.flavor() === 'hari') ? 'hari' : 'friend'"));
  assert.equal(JSON.parse(read('build-flavor.json')).preset, 'friend');
  // the greeting uses the person's own name, never a built-in one
  const { greeting } = await import(pathToFileURL(path.join(root, 'ui', 'homestate.js')).href);
  assert.deepEqual(greeting({ name: '', hour: 9 }), { key: 'chat.hello.morning', name: '' });
  assert.equal(greeting({ name: 'Sam', hour: 20 }).name, 'Sam');
});

test('app icon: one .ico with every Windows size, see-through corners, wired into the window, the installer and the exe', () => {
  const { decodePng, buildIco, ICO_SIZES } = require('../../scripts/make-icons.js');
  const ico = fs.readFileSync(path.join(root, 'assets', 'icon.ico'));
  assert.equal(ico.readUInt16LE(0), 0); assert.equal(ico.readUInt16LE(2), 1);
  const n = ico.readUInt16LE(4); const sizes = [];
  for (let i = 0; i < n; i++) { const e = 6 + 16 * i; sizes.push(ico[e] || 256); assert.equal(ico.readUInt16LE(e + 6), 32, '32-bit colour'); assert.ok(ico.readUInt32LE(e + 12) + ico.readUInt32LE(e + 8) <= ico.length); }
  assert.deepEqual(sizes, ICO_SIZES);
  for (const s of [16, 24, 32, 48, 256]) assert.ok(sizes.includes(s), `${s}px`);
  const png = decodePng(fs.readFileSync(path.join(root, 'assets', 'icon.png')));
  assert.equal(png.w, 512); assert.equal(png.h, 512);
  assert.equal(png.rgba[3], 0, 'the corner is see-through (rounded square, no box behind it)');
  assert.equal(png.rgba[(256 * 512 + 256) * 4 + 3], 255, 'the middle is solid');
  // the writer round-trips: a 2-image icon has a 2-entry directory
  const tray = fs.readFileSync(path.join(root, 'assets', 'tray.png'));
  const made = buildIco([{ size: 32, png: tray }, { size: 256, png: fs.readFileSync(path.join(root, 'assets', 'icon.png')) }]);
  assert.equal(made.readUInt16LE(4), 2); assert.equal(made[6], 32); assert.equal(made.readUInt32LE(6 + 8), 40 + 32 * 32 * 4 + 4 * 32);
  const svg = read('assets', 'icon.svg');
  assert.ok(svg.includes('id="face"') && svg.includes('id="detail"') && svg.includes('Built by Hari'));
  const yml = read('electron-builder.yml');
  for (const needle of ['icon: assets/icon.ico', 'installerIcon: assets/icon.ico', 'uninstallerIcon: assets/icon.ico', 'afterPack: scripts/after-pack.js', '- assets/icon.ico', '- assets/tray.png']) assert.ok(yml.includes(needle), needle);
  const hook = require('../../scripts/after-pack.js');
  assert.equal(typeof hook, 'function'); assert.equal(typeof hook.setExeIcon, 'function');
  assert.ok(read('electron', 'main.js').includes('chrome.trayIconPath()'));
});

// ---- review fixes: focus rings, held mic, theme before paint, wizard never waits, dialog trap
test('programmatic focus on headings draws no ring; the focus still moves', () => {
  assert.match(read('ui', 'setup-wizard', 'wizard.css'), /\.sw-h:focus, \.sw-h:focus-visible \{ outline: none; \}/);
  assert.match(read('ui', 'app.css'), /\[tabindex="-1"\]:focus-visible \{ outline: none; \}/);
  assert.ok(read('ui', 'setup-wizard', 'wizard.js').includes('hd.focus()'));
  assert.ok(read('ui', 'app.js').includes('hd.focus({ preventScroll: true })'));
});

test('hold-to-talk lets go (and stops the mic) on blur, lost capture, window blur and a hidden window', () => {
  for (const f of ['chat.js', 'orb.js']) {
    const src = read('ui', f);
    assert.ok(src.includes("addEventListener('lostpointercapture'"), f);
    assert.ok(src.includes("window.addEventListener('blur'"), f);
    assert.ok(src.includes("addEventListener('visibilitychange'"), f);
    assert.ok(/\.addEventListener\('blur', letGo\)/.test(src), f);
  }
  assert.ok(read('ui', 'chat.js').includes('orb.cancel()'));
});

test('the saved theme reaches the page before its first paint (nativeTheme follows the setting)', () => {
  assert.equal(chrome.themeSource('dark'), 'dark');
  assert.equal(chrome.themeSource('light'), 'light');
  for (const v of ['system', undefined, 'x', null]) assert.equal(chrome.themeSource(v), 'system');
  const main = read('electron', 'main.js');
  assert.ok(main.indexOf('applyNativeTheme(hub._settings.get().theme)') < main.indexOf('win = new BrowserWindow'));
  assert.ok(main.includes("applyNativeTheme(payload.theme)"));
});

test('the setup wizard never waits for the flavour answer', () => {
  const wiz = read('ui', 'setup-wizard', 'wizard.js');
  assert.ok(!wiz.includes('await flavorReady'));
  assert.ok(wiz.includes("flavor = 'hari'; if (!dead && lastRendered) render(false)"));
});

test('the confirm dialog traps Tab and closes on Escape', () => {
  const d = read('ui', 'dialog.js');
  assert.ok(d.includes("e.key !== 'Tab'") && d.includes("e.key === 'Escape'") && d.includes('before.focus()'));
});
