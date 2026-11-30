// Built by Hari - MIT License
'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createFileLogger } = require('./logger');
const sig = require('./signature');

const SIX_HOURS = 6 * 60 * 60 * 1000;

/**
 * @typedef {Object} UpdaterOptions
 * @property {string} [owner]        GitHub owner of the release repo (needed for add-ons / a second instance).
 * @property {string} [repo]         GitHub repo name. Omit to use the app's own electron-builder publish config.
 * @property {boolean} [beta]        Start on the Beta channel (a saved setting overrides it).
 * @property {string} [settingsFile] JSON file used to remember the beta opt-in.
 * @property {string} [logFile]      Rotating log file path. No file logging when omitted.
 * @property {number} [intervalMs]   Re-check interval, default 6 hours.
 * @property {string} publicKey     REQUIRED. Ed25519 public key (PEM, or 32 raw bytes in base64) embedded in the app. An update whose manifest signature fails is refused before anything is downloaded.
 * @property {string} owner          REQUIRED (with publicKey): GitHub owner of the release repo; the signed manifest is fetched from the release.
 * @property {string} repo           REQUIRED (with publicKey): GitHub repo name.
 * @property {string} [currentVersion] Installed version (default: the updater's own). An update that is not newer is refused (no downgrade, no replay).
 * @property {boolean} [insecureAllowUnsigned] Development only: skip signature checks. Never set in a shipped app.
 * @property {Function} [fetchManifest] Inject (url) => Promise<string> (tests).
 * @property {Object} [autoUpdater]  Inject an electron-updater instance (tests).
 * @property {Object} [logger]       Custom logger with info/warn/error.
 */

/** Build the electron-updater instance. A repo gets its own instance (add-ons); otherwise the shared singleton. */
function defaultFactory({ owner, repo }) {
  const eu = require('electron-updater');
  if (!repo) return eu.autoUpdater;
  const options = { provider: 'github', owner, repo };
  if (process.platform === 'win32') return new eu.NsisUpdater(options);
  if (process.platform === 'darwin') return new eu.MacUpdater(options);
  return new eu.AppImageUpdater(options);
}

/**
 * Create an updater. Quiet by design: downloads in the background, announces
 * 'update-ready', installs on the next app launch, never interrupts the user.
 * Events: 'checking', 'update-available', 'up-to-date', 'update-ready' ({version}), 'error' (Error).
 * @param {UpdaterOptions} [options]
 */
function createUpdater(options = {}) {
  const emitter = new EventEmitter();
  const intervalMs = options.intervalMs ?? SIX_HOURS;
  const log = options.logger
    || (options.logFile ? createFileLogger(options.logFile) : { info() {}, warn() {}, error() {} });
  const insecure = options.insecureAllowUnsigned === true;
  if (!insecure) {
    if (!options.publicKey || !options.owner || !options.repo) throw new Error('updater: publicKey, owner and repo are required (updates must be signed)');
    sig.publicKeyObject(options.publicKey); // throws now if the key is malformed
  }
  const au = options.autoUpdater || defaultFactory(options);

  let beta = !!options.beta;
  if (options.settingsFile) {
    try { beta = !!JSON.parse(fs.readFileSync(options.settingsFile, 'utf8')).beta; } catch { /* first run */ }
  }
  let paused = false;
  let checking = false;
  let timer = null;
  let readyVersion = null;
  let deferredCheck = false;

  function applyChannel() {
    au.channel = beta ? 'beta' : 'latest';
    au.allowPrerelease = beta;
  }

  au.logger = log;
  au.autoDownload = insecure; // signed mode: download only after the manifest signature is verified
  au.autoInstallOnAppQuit = true; // installs when the app closes, so the new version is there on next launch
  au.allowDowngrade = false;
  applyChannel();

  au.on('checking-for-update', () => emitter.emit('checking'));
  au.on('update-available', async (i) => {
    if (!insecure) {
      const cur = options.currentVersion || (au.currentVersion && (au.currentVersion.version || String(au.currentVersion))) || null;
      const r = await sig.verifyAnnouncedUpdate({ info: i, publicKey: options.publicKey, currentVersion: cur, owner: options.owner, repo: options.repo, beta, fetch: options.fetchManifest });
      if (!r.ok) {
        const e = Object.assign(new Error('Update refused: ' + r.reason), { code: 'UPDATE_SIGNATURE' });
        log.error('update refused', i && i.version, r.reason);
        emitter.emit('error', e);
        return; // nothing is downloaded or installed
      }
    }
    log.info('update available', i && i.version);
    emitter.emit('update-available', { version: i && i.version });
    if (!insecure && !paused) {
      try { await au.downloadUpdate(); } catch (e) { log.error('download failed', e); emitter.emit('error', e); }
    }
  });
  au.on('update-not-available', () => emitter.emit('up-to-date'));
  au.on('error', (e) => { log.error('updater error', e); emitter.emit('error', e); });
  au.on('update-downloaded', (i) => {
    readyVersion = (i && i.version) || null;
    log.info('update downloaded', readyVersion);
    emitter.emit('update-ready', { version: readyVersion });
  });

  /** Check now (no-op while paused or already checking). Resolves to true if a check ran. */
  async function check() {
    if (paused) { deferredCheck = true; log.info('check skipped: paused'); return false; }
    if (checking) return false;
    checking = true;
    try {
      await au.checkForUpdates();
      return true;
    } catch (e) {
      log.error('check failed', e);
      emitter.emit('error', e);
      return false;
    } finally {
      checking = false;
    }
  }

  /** Check on launch, then every `intervalMs`. */
  function start() {
    if (timer) return;
    check();
    timer = setInterval(check, intervalMs);
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  /** Game Mode hook: while paused there is no new download and no install. */
  function setPaused(value) {
    paused = !!value;
    au.autoInstallOnAppQuit = !paused;
    log.info('paused', paused);
    if (!paused && deferredCheck) { deferredCheck = false; check(); }
  }

  /** Opt in/out of Beta. Persists to settingsFile if given, then re-checks. */
  function setBeta(value) {
    beta = !!value;
    applyChannel();
    if (options.settingsFile) {
      try { fs.writeFileSync(options.settingsFile, JSON.stringify({ beta })); } catch (e) { log.warn('settings not saved', e); }
    }
    log.info('channel', au.channel);
    check();
  }

  /** Optional "Restart to update" button. Refused while paused. The normal path is the next launch. */
  function installNow() {
    if (paused || !readyVersion) return false;
    au.quitAndInstall(false, true);
    return true;
  }

  return {
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    start, stop, check, setPaused, setBeta, installNow,
    isPaused: () => paused,
    getChannel: () => au.channel,
    getReadyVersion: () => readyVersion,
  };
}

module.exports = { createUpdater, createFileLogger, SIX_HOURS, ...sig };
