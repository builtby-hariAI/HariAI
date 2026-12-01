// Built by Hari - MIT License
'use strict';
// Wires the vendored kit updater into HariAI: check on launch and daily, quiet download, "Update ready" badge (the kit UI badge reads
// getState()), install on the next launch (autoInstallOnAppQuit), paused while Game Mode is on (PC Manager's local API), Beta opt-in
// from settings.channel. If PC Manager is not running, Game Mode reads as off and updates are not paused.
const fs = require('node:fs');
const path = require('node:path');
const { createUpdater, createFileLogger } = require('../../vendor/hari-app-kit/packages/updater/src');
const config = require('./config');
const { effectiveChannel } = require('../settings');
const logs = require('./logs');

/**
 * start(opts) -> controller
 *   link        PcManagerLink-like { refresh(force), isOn() }  Game Mode source
 *   settings    { get() }                                      reads .channel ('stable' | 'beta')
 *   userData    app data folder (log: <userData>/logs/updater.log)
 *   version     app version for the log line
 *   onState     (uiState) => void                              pushed on every change
 *   env, autoUpdater, createUpdater   injectable for tests
 *   pollMs      Game Mode poll interval
 * uiState (kit UI contract): { state: idle|checking|none|downloading|ready|paused|error, version?, paused, channel, lastCheck? }
 */
function start(opts) {
  const env = opts.env || process.env;
  const logDir = path.join(opts.userData, 'logs');
  logs.cleanOldLogs(logDir);
  const logFile = path.join(logDir, 'updater.log');
  const betaOn = () => effectiveChannel(opts.settings.get().channel, opts.version) === 'beta';   // explicit choice wins; none + pre-release version = Beta

  const st = { checking: false, available: null, ready: null, error: null, paused: false, beta: betaOn(), channel: betaOn() ? 'beta' : 'latest', lastCheck: null };
  const view = () => {
    let state = 'idle';
    if (st.ready) state = 'ready';
    else if (st.paused) state = 'paused';
    else if (st.error) state = 'error';
    else if (st.available) state = 'downloading';
    else if (st.checking) state = 'checking';
    else if (st.lastCheck) state = 'none';
    return { state, version: st.ready || (typeof st.available === 'string' ? st.available : undefined), paused: st.paused, channel: st.channel, lastCheck: st.lastCheck };
  };
  const emit = () => { try { if (opts.onState) opts.onState(view()); } catch { /* window gone */ } };

  const feed = config.devFeedUrl(env);
  const publicKey = (opts.publicKey !== undefined ? opts.publicKey : config.PUBLIC_KEY) || config.devPublicKey(env) || '';
  if (!publicKey) { // fail closed: no key, no updates (kit requires signed manifests)
    createFileLogger(logFile).warn('updates are off: no update public key is set (electron/update/config.js)');
    return {
      kit: null, started: Promise.resolve(), disabled: true, state: view, setBeta() {}, checkNow: () => Promise.resolve(false), installNow: () => false, stop() {},
    };
  }
  let au = opts.autoUpdater;
  if (!au && feed) { // local fake-release test only (see config.devFeedUrl)
    au = require('electron-updater').autoUpdater;
    au.setFeedURL({ provider: 'generic', url: feed });
    if (env.HARIAI_DEV_FAKE_INSTALL === '1') { // record what the installer WOULD run instead of running it (loopback feed only)
      au.doInstall = function fakeInstall(o) { fs.writeFileSync(path.join(opts.userData, 'fake-install.json'), JSON.stringify({ installerPath: this.installerPath, version: st.ready, silent: o.isSilent, at: new Date().toISOString() })); return true; };
    }
  }
  createFileLogger(logFile).info('HariAI', opts.version || '?', 'started; channel', st.channel);
  const kit = (opts.createUpdater || createUpdater)({
    owner: config.OWNER, repo: config.REPO, publicKey, currentVersion: opts.version, beta: st.beta, logFile, intervalMs: config.DAILY_MS, autoUpdater: au,
    // loopback fake-release test only: read the signed manifest + .sig from the dev feed instead of github.com
    ...(feed ? { fetchManifest: async (url) => { const r = await fetch(feed + url.split('/').pop()); if (!r.ok) throw new Error('manifest http ' + r.status); return r.text(); } } : {}),
  });

  kit.on('checking', () => { st.checking = true; st.error = null; emit(); });
  kit.on('update-available', (i) => { st.available = (i && i.version) || true; emit(); });
  kit.on('up-to-date', () => { st.checking = false; st.available = null; st.lastCheck = new Date().toISOString(); st.error = null; emit(); });
  kit.on('update-ready', (i) => { st.checking = false; st.ready = i.version; st.lastCheck = new Date().toISOString(); emit(); });
  kit.on('error', (e) => { st.checking = false; st.error = String((e && e.message) || e).slice(0, 200); emit(); });

  const applyPause = (on) => { if (on === st.paused) return; st.paused = on; kit.setPaused(on); emit(); };
  const poll = async () => { try { await opts.link.refresh(true); applyPause(!!opts.link.isOn()); } catch { /* keep last */ } };

  // Ask Game Mode FIRST, then start: a launch during Game Mode must make no update request at all.
  let timer = null;
  const started = (async () => {
    await poll();
    if (!env.HARIAI_NO_UPDATE_CHECK) kit.start(); // HARIAI_NO_UPDATE_CHECK=1: no network at all (RAM gate, offline tests)
    timer = setInterval(poll, opts.pollMs || config.GAME_MODE_POLL_MS);
    if (timer.unref) timer.unref();
  })();

  return {
    kit, started, state: view,
    setBeta(b) { st.beta = !!b; kit.setBeta(!!b); st.channel = kit.getChannel(); emit(); },
    checkNow: () => (env.HARIAI_NO_UPDATE_CHECK ? Promise.resolve(false) : kit.check()),
    installNow: () => kit.installNow(),
    stop() { if (timer) clearInterval(timer); kit.stop(); },
  };
}

module.exports = { start, ...config };
