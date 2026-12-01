// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Shown before the natural voice is downloaded (the UI uses locales/en.json; this is the source of truth for the wording). */
const NATURAL_LICENCE = 'This optional voice uses eSpeak NG, GPL-3. It runs as a separate program on your PC.';

/**
 * Voice setup for the app: builds the VoiceEngine (which starts nothing) and installs the pieces on demand into
 * <appData>/voice: whisper.cpp + a small model (verified downloads) and Kokoro (kokoro-js through npm, only when the
 * user asks). Without Kokoro the engine speaks with the OS voice (SAPI). Everything outside is injected for tests.
 */
function createVoiceService({ appData, VoiceEngine, models, whisperAsset, platformInfo = { platform: process.platform, arch: process.arch },
  runNpm, kokoroWorker, idleMs = 5 * 60 * 1000, whisperModelName } = {}) {
  const voiceDir = path.join(appData, 'voice');
  const kokoroModules = path.join(voiceDir, 'node_modules');
  const kokoroInstalled = () => fs.existsSync(path.join(kokoroModules, 'kokoro-js', 'package.json'));
  const kokoroCfg = () => (kokoroInstalled() ? { args: [kokoroWorker], env: { HARI_VOICE_MODULES: kokoroModules } } : null);

  const engine = new VoiceEngine({ appData, whisperModelName, kokoro: kokoroCfg(), idleMs, defaultVoice: undefined });
  let installing = null;
  let naturalJob = null; let naturalError = '';
  const consentFile = path.join(voiceDir, 'natural-voice-consent.json');
  // A short tap gives an empty clip: unload the voice engine right away instead of keeping it warm for nothing.
  const stopListening = engine.stopListening.bind(engine);
  engine.stopListening = async () => { const text = await stopListening(); if (!text) engine.life.unload('empty clip').catch(() => {}); return text; };

  const status = () => ({ ...engine.status(), kokoroInstalled: kokoroInstalled(), installing: !!installing, naturalInstalling: !!naturalJob, naturalError, dir: voiceDir, licence: NATURAL_LICENCE });

  async function installKokoro(onProgress) {
    if (kokoroInstalled()) return true;
    if (!runNpm) throw Object.assign(new Error('Installing the natural voice needs Node/npm on this PC. The built-in Windows voice still works.'), { code: 'NO_NPM' });
    fs.mkdirSync(voiceDir, { recursive: true });
    const pkg = path.join(voiceDir, 'package.json');
    if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, JSON.stringify({ name: 'hariai-voice-modules', private: true, license: 'MIT' }));
    onProgress && onProgress({ part: 'kokoro', state: 'installing' });
    await runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', voiceDir, 'kokoro-js@1.2.1']);
    engine.o.kokoro = kokoroCfg();
    return kokoroInstalled();
  }

  /**
   * The "Natural voice" button. Installs kokoro-js on this PC only, on request, after the user has seen the licence screen
   * (opts.acceptedLicence must be true). Nothing of it ships in the installer. Kokoro runs as its own child process
   * (kokoro-worker.mjs), never inside the app. On any failure the engine keeps speaking with the Windows voice.
   * Progress events: {part:'natural', state:'preparing'|'downloading'|'checking'|'done'|'failed', step, steps, elapsedMs, fallback?:'windows', message?}.
   */
  function installNatural({ acceptedLicence = false, onProgress = () => {}, now = Date.now, tick = 1000 } = {}) {
    if (naturalJob) return naturalJob;
    if (acceptedLicence !== true) return Promise.reject(Object.assign(new Error('Please read and accept the licence note first.'), { code: 'LICENCE_REQUIRED' }));
    const t0 = now(); const steps = 3; let timer = null; let cur = { state: 'preparing', step: 1 };
    const emit = (p) => { cur = { ...cur, ...p }; onProgress({ part: 'natural', steps, elapsedMs: now() - t0, ...cur }); };
    naturalJob = (async () => {
      naturalError = '';
      try {
        if (kokoroInstalled()) { emit({ state: 'done', step: steps }); return status(); }
        emit({ state: 'preparing', step: 1 });
        fs.mkdirSync(voiceDir, { recursive: true });
        try { fs.writeFileSync(consentFile, JSON.stringify({ licence: 'eSpeak NG GPL-3.0, separate program', acceptedAt: new Date(now()).toISOString() })); } catch { /* not essential */ }
        timer = setInterval(() => emit({}), tick); if (timer.unref) timer.unref();   // npm gives no percentage: keep the elapsed time moving so it never looks stuck
        emit({ state: 'downloading', step: 2 });
        await installKokoro();
        emit({ state: 'checking', step: 3 });
        if (!kokoroInstalled()) throw new Error('The natural voice did not finish installing.');
        emit({ state: 'done', step: steps });
        return status();
      } catch (e) {
        naturalError = String((e && e.message) || e).slice(0, 200);
        emit({ state: 'failed', message: naturalError, code: e && e.code, fallback: 'windows' });   // the Windows voice keeps working
        throw e;
      } finally { if (timer) clearInterval(timer); }
    })().finally(() => { naturalJob = null; });
    return naturalJob;
  }

  /** Download speech recognition (whisper.cpp + model). `withKokoro` adds the natural voice. Progress: {part, received, total, state}. */
  function install({ withKokoro = false, onProgress = () => {}, signal } = {}) {
    if (installing) return installing;
    installing = (async () => {
      const dirs = engine.dirs;
      for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
      const asset = whisperAsset(models.manifest, platformInfo);
      if (!asset) throw new Error('Speech recognition is not available for this system.');
      await models.ensureWhisperBinary(dirs, asset, { signal, onProgress: (p) => onProgress({ part: 'engine', ...p }) });
      await models.ensureWhisperModel(dirs, whisperModelName || models.manifest.whisper.defaultModel, { signal, onProgress: (p) => onProgress({ part: 'model', ...p }) });
      if (withKokoro) await installKokoro(onProgress);
      onProgress({ part: 'all', state: 'done' });
      return status();
    })().finally(() => { installing = null; });
    return installing;
  }

  return { engine, status, install, installKokoro, installNatural };
}

module.exports = { createVoiceService, NATURAL_LICENCE };
