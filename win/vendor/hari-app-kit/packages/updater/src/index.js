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
 * @property {string} [appId]       Identity the signed manifest must name (hariAppId). Default `owner/repo`. Must match HARI_UPDATE_APP_ID at signing time.
 * @property {boolean} [insecureAllowUnsigned] Development only: skip signature checks. Never set in a shipped app.
 * @property {string} [keysFile]     JSON file remembering NEXT keys announced by a validly signed manifest (key rotation). Optional; without it a rotation only lasts until restart.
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
 * 'error' always has a default listener (log + state 'error'), so it can never throw unhandled.
 * State vocabulary (same as the UI): idle|checking|none|downloading|ready|paused|error. Channel: stable|beta.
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

  // Trusted keys: the embedded one, plus any NEXT key a validly signed manifest announced earlier (hariNextKey).
  const trustedKeys = insecure ? [] : [options.publicKey];
  if (options.keysFile) {
    try { for (const k of JSON.parse(fs.readFileSync(options.keysFile, 'utf8')).keys || []) { sig.publicKeyObject(k); trustedKeys.push(k); } } catch { /* none yet */ }
  }
  function rememberKey(k) {
    if (!k || trustedKeys.includes(k)) return;
    trustedKeys.push(k);
    log.info('update key rotation announced; new key now trusted');
    if (options.keysFile) { try { fs.writeFileSync(options.keysFile, JSON.stringify({ keys: trustedKeys.slice(1) })); } catch (e) { log.warn('keys not saved', e); } }
    emitter.emit('key-rotation', { publicKey: k });
  }

  let beta = !!options.beta;
  if (options.settingsFile) {
    try { beta = !!JSON.parse(fs.readFileSync(options.settingsFile, 'utf8')).beta; } catch { /* first run */ }
  }
  let paused = false;
  let checking = false;
  let timer = null;
  let readyVersion = null;
  let deferredCheck = false;
  let recheck = false;         // a channel switch arrived while a check was running
  let pendingAnnounced = null; // signed update announced while paused: download on resume
  let verified = null;         // the ONE update info that passed the signature check: {version, shas}. Only this is downloaded.
  let busy = false;            // an update is being verified or downloaded: further announcements are ignored
  const shaSet = (info) => [...new Set([...(info && Array.isArray(info.files) ? info.files.map((f) => f && f.sha512) : []), info && info.sha512].filter((h) => typeof h === 'string' && h))].sort();
  const sameAsVerified = (info) => !!verified && !!info && info.version === verified.version && JSON.stringify(shaSet(info)) === JSON.stringify(verified.shas);
  let state = 'idle';          // shared with the UI: idle|checking|none|downloading|ready|paused|error
  let stateVersion = null;
  const changeFns = new Set();

  function setState(next, version) {
    state = next;
    if (version !== undefined) stateVersion = version;
    const snap = getState();
    for (const fn of [...changeFns]) { try { fn(snap); } catch (e) { log.warn('onChange listener threw', e); } }
  }
  /** UI-shaped snapshot: {state, version?, paused}. Shows 'paused' during Game Mode unless an update is ready. */
  function getState() {
    const shown = paused && state !== 'ready' ? 'paused' : state;
    const o = { state: shown, paused };
    if (stateVersion) o.version = stateVersion;
    return o;
  }

  // Default 'error' listener: an 'error' event with no listener makes EventEmitter throw
  // ERR_UNHANDLED_ERROR inside the host app. This one logs and moves the state to 'error'.
  emitter.on('error', (e) => { log.error('updater error', e); setState('error'); });

  function applyChannel() {
    au.channel = beta ? 'beta' : 'latest';
    au.allowPrerelease = beta;
  }

  au.logger = log;
  au.autoDownload = insecure; // signed mode: download only after the manifest signature is verified
  au.autoInstallOnAppQuit = insecure; // signed mode: switched on only once the downloaded file is confirmed to be the verified one
  au.allowDowngrade = false;
  applyChannel();

  au.on('checking-for-update', () => { setState('checking'); emitter.emit('checking'); });
  au.on('update-available', async (i) => {
    if (!insecure) {
      if (busy) { log.warn('update announcement ignored: another update is already being verified or downloaded'); return; }
      busy = true; verified = null;
      const cur = options.currentVersion || (au.currentVersion && (au.currentVersion.version || String(au.currentVersion))) || null;
      const r = await sig.verifyAnnouncedUpdate({ info: i, publicKey: trustedKeys, currentVersion: cur, owner: options.owner, repo: options.repo, appId: options.appId, beta, fetch: options.fetchManifest });
      if (r.ok) rememberKey(r.nextKey);
      if (!r.ok) {
        const e = Object.assign(new Error('Update refused: ' + r.reason), { code: 'UPDATE_SIGNATURE' });
        log.error('update refused', i && i.version, r.reason);
        emitter.emit('error', e);
        busy = false;
        return; // nothing is downloaded or installed
      }
      verified = { version: i.version, shas: shaSet(i) };
    }
    log.info('update available', i && i.version);
    setState('downloading', i && i.version);
    emitter.emit('update-available', { version: i && i.version });
    if (!insecure) {
      if (paused) pendingAnnounced = i; else await downloadVerified();
    }
  });
  au.on('update-not-available', () => { setState('none'); emitter.emit('up-to-date'); });
  au.on('error', (e) => emitter.emit('error', e));
  au.on('update-downloaded', (i) => {
    if (!insecure) {
      // What arrived must be exactly what was verified (version and checksum list), else it is refused and never installed.
      if (!sameAsVerified(i)) {
        au.autoInstallOnAppQuit = false; busy = false; verified = null;
        const e = Object.assign(new Error('Update refused: the downloaded update is not the one that was verified'), { code: 'UPDATE_MISMATCH' });
        log.error('downloaded update differs from the verified one', i && i.version);
        setState('error'); emitter.emit('error', e);
        return;
      }
      au.autoInstallOnAppQuit = true; busy = false;
    }
    readyVersion = (i && i.version) || null;
    setState('ready', readyVersion);
    log.info('update downloaded', readyVersion);
    emitter.emit('update-ready', { version: readyVersion });
  });

  async function downloadVerified() {
    pendingAnnounced = null;
    try {
      // electron-updater downloads whatever its LAST check cached. If a later check replaced it, that is not what we verified.
      const cached = au.updateInfoAndProvider && au.updateInfoAndProvider.info;
      if (verified && cached && !sameAsVerified(cached)) {
        busy = false; verified = null;
        throw Object.assign(new Error('Update refused: the pending update changed after it was verified'), { code: 'UPDATE_MISMATCH' });
      }
      await au.downloadUpdate();
    } catch (e) { busy = false; log.error('download failed', e); emitter.emit('error', e); }
  }

  /** Check now (no-op while paused or already checking). Resolves to true if a check ran. */
  async function check() {
    if (paused) { deferredCheck = true; log.info('check skipped: paused'); return false; }
    if (checking) return false;
    checking = true;
    setState('checking');
    try {
      await au.checkForUpdates();
      return true;
    } catch (e) {
      log.error('check failed', e);
      emitter.emit('error', e);
      return false;
    } finally {
      checking = false;
      if (recheck) { recheck = false; check(); }
    }
  }

  /** Check on launch, then every `intervalMs`. */
  function start() {
    if (timer) return;
    check().catch(() => {}); // check() never rejects; belt and braces
    timer = setInterval(() => { check().catch(() => {}); }, intervalMs);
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
    if (!paused && pendingAnnounced) downloadVerified();
    if (!paused && deferredCheck) { deferredCheck = false; check(); }
    setState(state); // re-announce so the UI leaves 'paused'
  }

  /** Opt in/out of Beta. Persists to settingsFile if given, then re-checks. */
  function setBeta(value) {
    beta = !!value;
    applyChannel();
    if (options.settingsFile) {
      try { fs.writeFileSync(options.settingsFile, JSON.stringify({ beta })); } catch (e) { log.warn('settings not saved', e); }
    }
    log.info('channel', au.channel);
    if (checking) recheck = true; else check();
  }

  /** UI vocabulary: 'stable' | 'beta'. Same as setBeta(value === 'beta'). */
  function setChannel(value) { setBeta(value === 'beta'); }
  /** UI vocabulary: 'stable' | 'beta' (electron-updater's own 'latest' stays internal). */
  function getChannel() { return beta ? 'beta' : 'stable'; }
  /** Subscribe to state changes; returns an unsubscribe function. */
  function onChange(fn) { changeFns.add(fn); return () => changeFns.delete(fn); }

  /** Optional "Restart to update" button. Refused while paused. The normal path is the next launch. */
  function installNow() {
    if (paused || !readyVersion) return false;
    au.quitAndInstall(false, true);
    return true;
  }

  return {
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    start, stop, check, setPaused, setBeta, setChannel, installNow, getState, onChange,
    isPaused: () => paused,
    getChannel,
    getReadyVersion: () => readyVersion,
  };
}

/**
 * Adapter: the `api.updates` shape the UI package expects (packages/ui/API.md), plus channel.
 *   const updates = createUpdatesApi(updater); // getState(), check(), onChange(cb), getChannel(), setChannel('beta')
 */
function createUpdatesApi(updater) {
  return {
    getState: async () => updater.getState(),
    check: async () => { await updater.check(); },
    onChange: (cb) => updater.onChange(cb),
    getChannel: () => updater.getChannel(),
    setChannel: (c) => updater.setChannel(c),
  };
}

module.exports = { createUpdatesApi,  createUpdater, createFileLogger, SIX_HOURS, ...sig };
