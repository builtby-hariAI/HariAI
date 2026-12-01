// Built by Hari - MIT License
'use strict';
// Window chrome: the app draws its own top bar, so there is no Windows title bar and no dark frame around the page.
//   frame: false         -> no native caption, no native border. The page reaches every edge of the window.
//   thickFrame (default) -> Windows still resizes from the edges, snaps (Win+arrows, drag to an edge) and animates minimise / maximise.
//   -webkit-app-region   -> the top bar is the drag region (ui/chrome.css); Windows treats it as the caption, so double-click
//                           maximises / restores and a right-click opens the system menu. Alt+Space and Alt+F4 keep working.
// The three window buttons are ordinary <button>s in the page (keyboard + screen reader), wired to the routes below.
// No Electron import here: everything takes the window as an argument, so it is unit-tested with a fake window.
const path = require('node:path');

/** nativeTheme.themeSource for a saved theme: only 'light' | 'dark' are forced, anything else follows Windows. */
function themeSource(theme) { return theme === 'light' || theme === 'dark' ? theme : 'system'; }

/** Page background per theme. MUST equal --bg in vendor/hari-app-kit/ui/theme/hari-signature.css (a test checks it). */
const BG = Object.freeze({ light: '#eef1fb', dark: '#181c3c' });

/** 'light' | 'dark' from the saved theme ('light' | 'dark' | 'system') and what Windows uses. */
function resolveTheme(theme, systemDark) {
  if (theme === 'light' || theme === 'dark') return theme;
  return systemDark ? 'dark' : 'light';
}

/** The colour the window is filled with before the page paints: the page colour, so opening never flashes dark or white. */
function backgroundFor(theme, systemDark) { return BG[resolveTheme(theme, systemDark)]; }

/** The app icon file (window + taskbar). .ico on Windows, .png elsewhere. */
function iconPath(platform = process.platform) {
  return path.join(__dirname, '..', 'assets', platform === 'win32' ? 'icon.ico' : 'icon.png');
}

/** The small icon for the notification area. */
function trayIconPath() { return path.join(__dirname, '..', 'assets', 'tray.png'); }

/** BrowserWindow options that make the window frameless and flash-free. The caller adds webPreferences. */
function windowOptions({ theme = 'system', systemDark = false, platform = process.platform } = {}) {
  return {
    width: 1040, height: 760, minWidth: 420, minHeight: 480,
    show: false,                       // shown on ready-to-show, already painted
    frame: false,                      // no native title bar, no native border
    thickFrame: true,                  // keep Windows resize edges, snap and the window animations
    resizable: true, maximizable: true, minimizable: true, fullscreenable: false,
    hasShadow: true,
    title: 'HariAI', autoHideMenuBar: true,
    backgroundColor: backgroundFor(theme, systemDark),
    icon: iconPath(platform),
  };
}

/** What the top bar needs to draw itself. */
function windowState(win) {
  if (!win || win.isDestroyed()) return { maximized: false, focused: false, fullscreen: false };
  return { maximized: !!win.isMaximized(), focused: !!win.isFocused(), fullscreen: !!win.isFullScreen() };
}

/** The window routes (channel -> handler). getWin() returns the window or null; every handler is a no-op without one. */
function windowRoutes(getWin) {
  const live = () => { const w = getWin(); return w && !w.isDestroyed() ? w : null; };
  return {
    'window:state': () => windowState(live()),
    'window:minimize': () => { const w = live(); if (w && w.isMinimizable()) w.minimize(); return windowState(w); },
    'window:toggleMaximize': () => {
      const w = live();
      if (w) { if (w.isMaximized()) w.unmaximize(); else if (w.isMaximizable()) w.maximize(); }
      return windowState(w);
    },
    'window:close': () => { const w = live(); if (w) w.close(); return true; },
  };
}
const WINDOW_EVENT = 'window:changed';
const STATE_EVENTS = ['maximize', 'unmaximize', 'focus', 'blur', 'enter-full-screen', 'leave-full-screen', 'restore'];

/** Tell the page when the window is maximised, restored, focused or blurred, so the bar can swap its icon and dim. Returns an unsubscribe. */
function watchWindow(win, send) {
  const push = () => send(WINDOW_EVENT, windowState(win));
  for (const ev of STATE_EVENTS) win.on(ev, push);
  return () => { for (const ev of STATE_EVENTS) win.removeListener(ev, push); };
}

/** Keep the pre-paint colour in step with the theme (a theme change in Settings, or Windows switching light / dark). */
function syncBackground(win, theme, systemDark) {
  if (!win || win.isDestroyed()) return null;
  const c = backgroundFor(theme, systemDark);
  win.setBackgroundColor(c);
  return c;
}

module.exports = { BG, themeSource, resolveTheme, backgroundFor, iconPath, trayIconPath, windowOptions, windowState, windowRoutes, watchWindow, syncBackground, WINDOW_EVENT };
