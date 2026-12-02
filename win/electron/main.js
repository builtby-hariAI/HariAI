// Built by Hari - MIT License
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { spawn, execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net, safeStorage, clipboard, shell: osShell, session, Menu, dialog, globalShortcut, Tray, nativeImage } = require('electron');
const { SCHEME, HOST, resolveAppPath, contentType, CSP } = require('./protocol');
const { createShell } = require('./shell');
const { buildRoutes } = require('./routes');
const { createVoiceService } = require('./voice');
const { PcManagerLink, kitDiscoveryDir } = require('./pcm');
const { resolveOllamaHost } = require('../ai/core/src/ollama');
const { VoiceEngine, models: voiceModels } = require('../ai/voice/src');
const { whisperAsset } = require('../ai/voice/src/platform');
const { registerVoiceIpc } = require('../ai/voice/src/voice-ipc');
const { createLocalApi } = require('../services/local-api');
const { createSummon, createKeyPoller } = require('./summon');
const updates = require('./update');
const adopt = require('./adopt');
const chrome = require('./chrome');

const ROOT = path.join(__dirname, '..');
const ORIGIN = `${SCHEME}://${HOST}/`;

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// RAM-lean: one renderer, no spare renderer, no background networking, nothing runs at sign-in.
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess,CalculateNativeWinOcclusion,MediaRouter,OptimizationHints');
app.commandLine.appendSwitch('disable-background-networking');
// Measured: software rendering keeps the GPU process tiny (about 65 MB less private memory) and the UI is light enough for it.
if (process.env.HARIAI_GPU !== '1') app.disableHardwareAcceleration();
app.commandLine.appendSwitch('js-flags', '--max-lazy --max-old-space-size=128');
if (process.env.HARIAI_USER_DATA) app.setPath('userData', process.env.HARIAI_USER_DATA);

if (!app.requestSingleInstanceLock()) { app.quit(); } else start();

function findOnPath(names) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    for (const n of names) { const f = path.join(dir, n); try { if (dir && fs.statSync(f).isFile()) return f; } catch { /* next */ } }
  }
  return null;
}

function start() {
  let win = null;
  let hub = null;
  let localApi = null;
  let summon = null;
  let tray = null;
  let updater = null;
  const systemDark = () => require('electron').nativeTheme.shouldUseDarkColors;
  // The saved theme ('light' | 'dark' | 'system') is made known to the page before its first paint: Chromium's prefers-color-scheme follows it.
  const applyNativeTheme = (theme) => { try { require('electron').nativeTheme.themeSource = chrome.themeSource(theme); } catch { /* keep the OS scheme */ } };
  const send = (ch, payload) => {
    if (!win || win.isDestroyed()) return;
    if (ch === 'settings:changed' && payload) { applyNativeTheme(payload.theme); chrome.syncBackground(win, payload.theme, systemDark()); }   // the pre-paint colour follows the theme
    win.webContents.send(ch, payload);
  };

  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    app.setAppUserModelId('com.builtbyhari.hariai');

    protocol.handle(SCHEME, async (req) => {
      const file = resolveAppPath(ROOT, req.url);
      if (!file) return new Response('Not found', { status: 404 });
      try {
        const r = await net.fetch(pathToFileURL(file).href);
        return new Response(r.body, { status: r.status, headers: { 'content-type': contentType(file), 'content-security-policy': CSP, 'cache-control': 'no-store' } });
      } catch { return new Response('Not found', { status: 404 }); }
    });

    const ses = session.defaultSession;
    // Only our own window may use the microphone (push to talk). Everything else stays refused.
    const mine = (wc) => { try { return String(wc.getURL()).startsWith(ORIGIN); } catch { return false; } };
    ses.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'media' && mine(wc)));
    ses.setPermissionCheckHandler((wc, perm) => perm === 'media' && !!wc && mine(wc));
    // The voice bridge (window.hariVoice) is a second preload; both are sandboxed and only use electron.
    ses.registerPreloadScript({ type: 'frame', filePath: path.join(ROOT, 'ai', 'voice', 'src', 'preload-voice.js') });

    const link = new PcManagerLink();
    const voiceSvc = createVoiceService({
      appData: app.getPath('userData'), VoiceEngine, models: voiceModels, whisperAsset,
      kokoroWorker: path.join(ROOT, 'ai', 'voice', 'src', 'kokoro-worker.mjs'), idleMs: 5 * 60 * 1000,
      // Natural voice installs only when the user asks; it needs npm on this PC, otherwise the Windows voice is used.
      runNpm: (args) => new Promise((res, rej) => {
        const npm = findOnPath(process.platform === 'win32' ? ['npm.cmd'] : ['npm']);
        if (!npm) return rej(Object.assign(new Error('npm was not found, so the natural voice cannot be installed. The Windows voice still works.'), { code: 'NO_NPM' }));
        const p = spawn(npm, args, { windowsHide: true, stdio: 'ignore', shell: process.platform === 'win32' });
        p.on('error', rej); p.on('close', (c) => (c === 0 ? res() : rej(new Error('Installing the voice failed (npm exit ' + c + ').'))));
      }),
    });

    hub = createShell({
      dataDir: app.getPath('userData'),
      spawn: (cmd, args, opts) => spawn(cmd, args, opts),
      kill: (child) => new Promise((res) => {
        if (process.platform === 'win32' && child.pid) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => res());
        else { child.kill(); res(); }
      }),
      crypt: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) },
      ollamaHost: resolveOllamaHost(process.env), // HARIAI_OLLAMA_HOST, else Ollama's own OLLAMA_HOST (as PC Manager reads it), else 127.0.0.1:11434; local addresses only
      clipboard, openUrl: (u) => osShell.openExternal(u), appVersion: app.getVersion(), send, timersNotifier: require('../ai/timers').electronNotifier({ Notification: require('electron').Notification, shell: osShell }), getUpdater: () => updater, pcm: link, voice: voiceSvc, applyHotkey: (a) => applyHotkey(a), applyTalkMode: (m) => summon && summon.update({ talkMode: m }),
      confirmImport: (changes) => dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Cancel', 'Apply'], defaultId: 0, cancelId: 0, title: 'Import setup',
        message: 'This setup changes where this device sends data or who it talks to.', detail: (Array.isArray(changes) ? changes : []).join(', ') }) === 1,
      pickPath: async (kind) => {
        const r = await dialog.showOpenDialog(win, { properties: [kind === 'folder' ? 'openDirectory' : 'openFile'] });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      power: require('electron').powerMonitor,
      pickFiles: async () => {
        const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
        if (r.canceled) return [];
        return r.filePaths.map((p) => { try { const st = fs.statSync(p); return st.isFile() ? { path: p, name: path.basename(p), size: st.size } : null; } catch { return null; } }).filter(Boolean);
      },
      findClaude: () => findOnPath(process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']),
    });

    hub.getWindow = () => win;   // the window routes (minimise, maximise, close) act on the one window
    const routes = buildRoutes(hub);
    const fromUs = (e) => !!e.senderFrame && String(e.senderFrame.url).startsWith(ORIGIN);
    for (const [ch, fn] of Object.entries(routes)) {
      ipcMain.handle(ch, async (e, ...args) => {
        if (!fromUs(e)) throw new Error('Refused: unknown sender');
        return fn(...args);
      });
    }
    // Voice IPC (push to talk). Same sender check; Game Mode (PC Manager) stops it through the link's 'change' event.
    const guarded = {
      handle: (ch, fn) => ipcMain.handle(ch, (e, ...a) => { if (!fromUs(e)) throw new Error('Refused: unknown sender'); return fn(e, ...a); }),
      on: (ch, fn) => ipcMain.on(ch, (e, ...a) => { if (fromUs(e)) fn(e, ...a); }),
      removeHandler: (ch) => ipcMain.removeHandler(ch), removeListener: (ch, fn) => ipcMain.removeAllListeners(ch),
    };
    registerVoiceIpc({ ipcMain: guarded, voice: voiceSvc.engine, send, gameMode: link });
    // Summon without listening: the hotkey and the tray only open the mic while pressed. Registered only while voice is on and Game Mode is off.
    const showOrb = () => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
    summon = createSummon({ globalShortcut, poller: createKeyPoller({ spawn }), cancelSpeech: () => voiceSvc.engine.cancelSpeech(), emit: (ch) => send(ch), showWindow: showOrb });
    link.on('change', (on) => summon.update({ gameMode: !!on }));
    try {
      tray = new Tray(nativeImage.createFromPath(chrome.trayIconPath()).resize({ width: 16, height: 16, quality: 'best' }));   // the app icon, small
      tray.setToolTip('HariAI: hold to talk');
      tray.on('mouse-down', () => summon.trayPress());
      tray.on('mouse-up', () => summon.trayRelease());
    } catch { tray = null; }
    // Everything that is not needed for the first paint starts after the window is shown: the old-data adoption, the updater,
    // the loopback API for PC Manager, the shell's housekeeping (hub.init) and the global hotkey (only while voice is on).
    const startBackground = () => {
      // Old Hari's Gift AI data left by PC Manager's migration: adopted once, encrypted with the Windows sign-in (DPAPI). Quiet when there is none.
      adopt.run({ dataDir: app.getPath('userData'), crypt: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) } }).catch(() => {});

      // Quiet updates: check on launch and daily, download in the background, install on the next launch, paused while Game Mode is on.
      if (app.isPackaged || process.env.HARIAI_DEV === '1') {
        updater = updates.start({ link: hub._link, settings: hub._settings, version: app.getVersion(), userData: app.getPath('userData'), onState: (s) => send('updates:changed', s) });
      }

      // PC Manager's "Ask HariAI" and its Game Mode voice switch come in on HariAI's own loopback API (name "hariai" in kit discovery).
      localApi = createLocalApi({
        dataDir: app.getPath('userData'), memoryPath: path.join(app.getPath('userData'), 'memory.md'), appVersion: app.getVersion(),
        discoveryFolder: kitDiscoveryDir(),
        getSystemStats: () => link.stats(), getGameMode: () => link.refresh(true),
        onVoice: async (active) => { await voiceSvc.engine.setGameMode(!!active); send('voice:gamemode', !!active); },
        onAsk: async ({ question }) => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); send('ask:prefill', { question }); },
      });
      localApi.start().catch(() => { localApi = null; });
      hub.init().catch(() => {});
      { const st = hub._settings.get(); summon.update({ gameMode: !!link.isOn(), talkMode: st.talkMode }); if (st.voice) applyHotkey(st.hotkey); }
    };

    // No Windows title bar and no frame: the page draws the top bar (drag region + window buttons). See electron/chrome.js.
    // The window is filled with the page colour of the saved theme and shown only once painted: no dark or white flash.
    applyNativeTheme(hub._settings.get().theme);
    win = new BrowserWindow({
      ...chrome.windowOptions({ theme: hub._settings.get().theme, systemDark: systemDark() }), show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, backgroundThrottling: true, spellcheck: false, devTools: !app.isPackaged || process.env.HARIAI_DEVTOOLS === '1',
      },
    });
    win.once('ready-to-show', () => { win.show(); setImmediate(startBackground); });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) e.preventDefault(); });
    chrome.watchWindow(win, send);
    require('electron').nativeTheme.on('updated', () => { if (hub) chrome.syncBackground(win, hub._settings.get().theme, systemDark()); });
    win.on('closed', () => { win = null; });
    win.loadURL(`${ORIGIN}ui/app.html`);
  });

  /** Global push-to-talk hotkey (default Ctrl+Space): hold to talk, or tap to start and tap to stop (Settings). Empty = off. */
  function applyHotkey(accel) {
    if (!summon) return false;
    return summon.update({ voice: !!accel, hotkey: accel });
  }

  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting || !hub) return;
    e.preventDefault(); quitting = true;
    try { if (summon) summon.dispose(); globalShortcut.unregisterAll(); if (tray) tray.destroy(); } catch { /* none */ }
    if (updater) updater.stop();
    const stopApi = localApi ? localApi.stop().catch(() => {}) : Promise.resolve();
    stopApi.then(() => hub.shutdown()).catch(() => {}).finally(() => app.quit());
  });
  app.on('window-all-closed', () => app.quit());
}
