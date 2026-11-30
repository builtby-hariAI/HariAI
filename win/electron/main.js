// Built by Hari - MIT License
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { spawn, execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net, safeStorage, clipboard, shell: osShell, session, Menu } = require('electron');
const { SCHEME, HOST, resolveAppPath, contentType, CSP } = require('./protocol');
const { createShell } = require('./shell');
const { buildRoutes } = require('./routes');
const updates = require('./update');
const adopt = require('./adopt');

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
  let updater = null;
  const send = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };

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
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);

    hub = createShell({
      dataDir: app.getPath('userData'),
      spawn: (cmd, args, opts) => spawn(cmd, args, opts),
      kill: (child) => new Promise((res) => {
        if (process.platform === 'win32' && child.pid) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => res());
        else { child.kill(); res(); }
      }),
      crypt: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) },
      ollamaHost: process.env.HARIAI_OLLAMA_HOST || undefined, // local addresses only (checked by the brain)
      clipboard, openUrl: (u) => osShell.openExternal(u), appVersion: app.getVersion(), send, getUpdater: () => updater,
      findClaude: () => findOnPath(process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']),
    });

    // Old Hari's Gift AI data left by PC Manager's migration: adopted once, encrypted with the Windows sign-in (DPAPI). Quiet when there is none.
    adopt.run({ dataDir: app.getPath('userData'), crypt: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) } }).catch(() => {});

    // Quiet updates: check on launch and daily, download in the background, install on the next launch, paused while Game Mode is on.
    if (app.isPackaged || process.env.HARIAI_DEV === '1') {
      updater = updates.start({ link: hub._link, settings: hub._settings, version: app.getVersion(), userData: app.getPath('userData'), onState: (s) => send('updates:changed', s) });
    }

    const routes = buildRoutes(hub);
    for (const [ch, fn] of Object.entries(routes)) {
      ipcMain.handle(ch, async (e, ...args) => {
        if (!e.senderFrame || !String(e.senderFrame.url).startsWith(ORIGIN)) throw new Error('Refused: unknown sender');
        return fn(...args);
      });
    }

    const lightBg = '#eef1fb'; const darkBg = '#181c3c';
    win = new BrowserWindow({
      width: 960, height: 720, minWidth: 420, minHeight: 480, show: false, title: 'HariAI', autoHideMenuBar: true,
      backgroundColor: require('electron').nativeTheme.shouldUseDarkColors ? darkBg : lightBg,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, backgroundThrottling: true, spellcheck: false, devTools: !app.isPackaged || process.env.HARIAI_DEVTOOLS === '1',
      },
    });
    win.once('ready-to-show', () => win.show());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) e.preventDefault(); });
    win.on('closed', () => { win = null; });
    win.loadURL(`${ORIGIN}ui/app.html`);
  });

  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting || !hub) return;
    e.preventDefault(); quitting = true;
    if (updater) updater.stop();
    hub.shutdown().catch(() => {}).finally(() => app.quit());
  });
  app.on('window-all-closed', () => app.quit());
}
