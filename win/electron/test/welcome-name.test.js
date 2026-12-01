// Built by Hari - MIT License
'use strict';
// The welcome's "What should I call you?": where the starting value comes from, and what Continue saves.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { suggestName, readWelcomeFile, personFromAccount } = require('../welcomename');
const { normalize } = require('../settings');

const root = path.join(__dirname, '..', '..');
const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } } });
/** A fake %LOCALAPPDATA% holding HariApps\welcome.json with the given text (or no file when text is null). */
function localAppData(text) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-welcome-')); made.push(d);
  if (text !== null) { fs.mkdirSync(path.join(d, 'HariApps')); fs.writeFileSync(path.join(d, 'HariApps', 'welcome.json'), text); }
  return d;
}
const withFile = (text, account = '') => suggestName({ env: {}, localAppData: localAppData(text), account });
const welcomeUi = () => import(pathToFileURL(path.join(root, 'ui', 'welcome.js')).href);

test('prefill: the installer file wins over the Windows account', () => {
  assert.equal(withFile('{"name":"Maya"}', 'jordan'), 'Maya');
  assert.equal(withFile('\uFEFF{"name":"  Maya   Lee "}', 'jordan'), 'Maya Lee', 'BOM and spaces tolerated');
  assert.equal(withFile('{"name":"Ma\\u0000y\\u0007a\\n"}'), 'Maya', 'control characters stripped');
  assert.equal(withFile('{"name":"Zo\\u00eb"}'), 'Zo\u00eb');
  assert.equal(withFile('{"name":"A\\u202eB"}'), 'AB', 'bidi override stripped');
});

test('bad or oversized welcome.json is ignored (falls back to the account name, else empty)', () => {
  const bad = ['not json', '', '[]', 'null', '"Maya"', '{}', '{"name":42}', '{"name":null}', '{"name":["Maya"]}', '{"name":{"x":1}}', '{"name":"   "}', `{"name":"${'x'.repeat(41)}"}`, '{"name":"\\u0000\\u0001"}'];
  for (const text of bad) { assert.equal(withFile(text), '', text); assert.equal(withFile(text, 'jordan'), 'Jordan', text); }
  assert.equal(withFile(`{"name":"${'x'.repeat(40)}"}`), 'x'.repeat(40), '40 is allowed');
  assert.equal(withFile(`{"name":"Maya","pad":"${'x'.repeat(5000)}"}`, ''), '', 'a huge file is not read');
  assert.equal(readWelcomeFile(path.join(localAppData(null), 'HariApps', 'welcome.json')), '', 'missing file');
  const asDir = localAppData(null); fs.mkdirSync(path.join(asDir, 'HariApps', 'welcome.json'), { recursive: true });
  assert.equal(readWelcomeFile(path.join(asDir, 'HariApps', 'welcome.json')), '', 'a folder with that name');
});

test('generic Windows account names are skipped; person-like ones are used', () => {
  for (const g of ['user', 'User', 'admin', 'Administrator', 'owner', 'Owner', 'guest', 'DefaultUser0', 'pc', 'DESKTOP-AB12CD', 'user1', 'a', '', '1234', 'my pc', 'john.admin', 'x_y!z', 'sri@home', undefined, null, 42]) assert.equal(personFromAccount(g), '', String(g));
  assert.equal(personFromAccount('sam'), 'Sam');
  assert.equal(personFromAccount('jordan.lee'), 'Jordan Lee');
  assert.equal(personFromAccount("Siobh\u00e1n O'Neil"), "Siobh\u00e1n O'Neil");
  assert.equal(personFromAccount('McKay'), 'McKay', 'mixed case kept');
  assert.equal(suggestName({ env: {}, localAppData: localAppData(null), account: 'admin' }), '');
  assert.equal(suggestName({ env: {}, localAppData: localAppData(null), account: 'priya' }), 'Priya');
});

test('no file and no usable account: empty. The real machine path never throws', () => {
  assert.equal(suggestName({ env: {}, localAppData: localAppData(null), account: '' }), '');
  assert.equal(typeof suggestName({ env: { LOCALAPPDATA: localAppData(null) } }), 'string');
});

test('the shell serves the suggestion from the main process, and the window can ask for it', async () => {
  const { buildRoutes } = require('../routes');
  const lad = localAppData('{"name":"Maya"}');
  const { suggestName: viaShell } = require('../welcomename');
  const shellSrc = fs.readFileSync(path.join(root, 'electron', 'shell.js'), 'utf8');
  assert.ok(shellSrc.includes('suggestName: async () => suggestName({ env })'));
  const routes = buildRoutes({ app: { suggestName: async () => viaShell({ env: { LOCALAPPDATA: lad } }) } });
  assert.equal(await routes['app:suggestName'](), 'Maya');
  assert.ok(fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8').includes("suggestName: call('app:suggestName')"));
});

test('saving: Continue stores the tidied name next to welcomed; empty is allowed; the settings keep it', async () => {
  const { welcomeSave, welcomePrefill } = await welcomeUi();
  assert.deepEqual(welcomeSave('  Maya  '), { welcomed: true, name: 'Maya' });
  assert.deepEqual(welcomeSave(''), { welcomed: true, name: '' }, 'empty is allowed');
  assert.deepEqual(welcomeSave('   '), { welcomed: true, name: '' });
  assert.deepEqual(welcomeSave(null), { welcomed: true, name: '' });
  assert.equal(welcomeSave('x'.repeat(60)).name, 'x'.repeat(40));
  assert.equal(welcomeSave('Ma\u0000ya').name, 'Maya');
  assert.equal(normalize(welcomeSave('Maya')).name, 'Maya', 'the same `name` the chat greeting reads');
  assert.equal(normalize(welcomeSave('Maya')).welcomed, true);
  assert.equal(normalize(welcomeSave('')).name, '');
  assert.equal(welcomePrefill('Sam', 'Maya'), 'Sam', 'a saved name is kept');
  assert.equal(welcomePrefill('', 'Maya'), 'Maya');
  assert.equal(welcomePrefill('', ''), '');
});

test('the welcome screen: one field, Enter = Continue, tokens only, no ring on the heading, upgrades unchanged', () => {
  const src = fs.readFileSync(path.join(root, 'ui', 'welcome.js'), 'utf8');
  assert.ok(src.includes("e.key === 'Enter'") && src.includes('welcomeSave(field.value)'));
  assert.ok(src.includes('api.app.suggestName'));
  assert.ok(!/innerHTML|getUserMedia/.test(src));
  const css = fs.readFileSync(path.join(root, 'ui', 'chrome.css'), 'utf8');
  const ask = css.slice(css.indexOf('"What should I call you?"'));
  assert.ok(ask.includes('.wl-name') && !/#[0-9a-f]{3,8}\b|rgba?\(/i.test(ask), 'tokens only');
  assert.match(fs.readFileSync(path.join(root, 'ui', 'app.css'), 'utf8'), /\[tabindex="-1"\]:focus-visible \{ outline: none; \}/);
  const en = JSON.parse(fs.readFileSync(path.join(root, 'locales', 'en.json'), 'utf8'));
  assert.equal(en['welcome.name.label'], 'What should I call you?');
  assert.equal(normalize({ firstRunDone: true }).welcomed, true, 'an upgrade never sees the welcome');
});
