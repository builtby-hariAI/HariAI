// Built by Hari - MIT License
'use strict';
// Screenshots of the real app with NO visible window: the app's own main process runs with a throw-away data folder, the window is
// never shown or focused, no tray icon and no global hotkey are registered, and the pages are captured off screen.
//   npx electron scripts/shots/apple-shots.js <out folder>
// Writes hariai-<screen>-<light|dark>.png for: welcome, setup, chat-empty, chat, settings.
// The chat conversation is sample text put on the page for the picture; nothing is sent to a model.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const electron = require('electron');
const { app, BrowserWindow, globalShortcut, nativeImage } = electron;

const out = path.resolve(process.argv.slice(2).filter((a) => !a.startsWith('--'))[0] || 'shots');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-shots-'));
process.env.HARIAI_USER_DATA = path.join(tmp, 'data');      // own data folder = own single-instance lock: a running HariAI is not touched
process.env.HARI_APPS_DIR = path.join(tmp, 'apps');         // discovery files go here, not next to the real apps
process.env.HARIAI_OLLAMA_HOST = 'http://127.0.0.1:9';      // no model is contacted
delete process.env.HARIAI_PRESET;

// Never on screen: showing, focusing and maximising do nothing here; no hotkey; no tray icon.
for (const m of ['show', 'showInactive', 'focus', 'maximize', 'restore', 'moveTop']) BrowserWindow.prototype[m] = function () {};
globalShortcut.register = () => false;
nativeImage.createFromPath = () => { throw new Error('no tray in screenshots'); };
app.commandLine.appendSwitch('force-device-scale-factor', '1');

require('../../electron/main.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 15000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(100); } }

app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const win = await waitFor(() => BrowserWindow.getAllWindows()[0]);
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  win.setContentSize(1040, 760);
  const js = (code) => wc.executeJavaScript(`(async () => { ${code} })()`, true);
  const has = (sel) => waitFor(() => js(`return !!document.querySelector(${JSON.stringify(sel)})`));
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const shot = async (name, theme) => {
    await js(`document.body.classList.remove('win-blur')`);   // the hidden window is never focused; draw the bar as the person sees it
    await sleep(1200); wc.invalidate(); await sleep(200);
    const img = await wc.capturePage();
    fs.writeFileSync(path.join(out, `hariai-${name}-${theme}.png`), img.toPNG());
    console.log(`  ${name} ${theme} ${img.getSize().width}x${img.getSize().height}`);
  };
  const reload = async () => { wc.reload(); await sleep(400); await has('.ap-head .wc-btn'); await sleep(300); };

  await has('.ap-head .wc-btn');
  for (const theme of ['light', 'dark']) {
    // 1. the welcome (a brand-new person)
    await js(`await window.hari.settings.set({ theme: '${theme}', welcomed: false, firstRunDone: false, name: '' })`);
    await reload(); await has('.wl-root'); await sleep(2600);
    await shot('welcome', theme);
    // 2. setup: welcome and first-run cards done, name given
    await js(`await window.hari.settings.set({ welcomed: true, firstRunDone: true, name: 'Sam' })`);
    await reload(); await has('.sw-root .sw-hero'); await sleep(800);
    await shot('setup', theme);
    // 3. chat, empty
    await click('.ap-head .tab[data-v="chat"]'); await has('.ch-home hari-face'); await sleep(1500);
    await shot('chat-empty', theme);
    // 4. chat with a conversation (sample text drawn with the app's own message classes)
    await js(`
      const root = document.querySelector('.ch-root'); const log = root.querySelector('.ch-log');
      root.classList.add('ch-started'); root.querySelector('.ch-orb-sm').append(root.querySelector('.ch-orb'));
      const add = (cls, text, tool) => { const m = document.createElement('div'); m.className = 'msg ' + cls;
        if (tool) { const tl = document.createElement('div'); tl.className = 'tool'; tl.textContent = tool; m.append(tl); }
        const b = document.createElement('div'); b.className = 'ch-text'; b.textContent = text; m.append(b); log.append(m); };
      add('user', 'How is my PC doing?');
      add('bot', 'All good. The processor is at 12% and 41\\u00b0C, memory is at 38%, and the main drive has 412 GB free. Nothing needs your attention.', 'Checked this PC');
      add('user', 'Set a timer for 10 minutes.');
      add('bot', 'Done. Your 10 minute timer is running. I will let you know when it ends.', 'Timer started');
      add('user', 'Thanks. What can you remember about me?');
      add('bot', 'Only what you ask me to keep. Right now that is your name, Sam, and that you like short answers. You can see and edit all of it in Settings, under Memory.');
    `);
    await shot('chat', theme);
    // 5. settings
    await click('.ap-head .tab[data-v="settings"]'); await has('.set .nav'); await sleep(600);
    await shot('settings', theme);
  }
  console.log('shots written to ' + out);
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
setTimeout(() => { console.error('gave up after 120 s'); app.exit(1); }, 120000);
