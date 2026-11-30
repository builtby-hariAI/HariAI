// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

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
  // A short tap gives an empty clip: unload the voice engine right away instead of keeping it warm for nothing.
  const stopListening = engine.stopListening.bind(engine);
  engine.stopListening = async () => { const text = await stopListening(); if (!text) engine.life.unload('empty clip').catch(() => {}); return text; };

  const status = () => ({ ...engine.status(), kokoroInstalled: kokoroInstalled(), installing: !!installing, dir: voiceDir });

  async function installKokoro(onProgress) {
    if (kokoroInstalled()) return true;
    if (!runNpm) throw Object.assign(new Error('Installing the natural voice needs Node/npm on this PC. The built-in Windows voice still works.'), { code: 'NO_NPM' });
    fs.mkdirSync(voiceDir, { recursive: true });
    const pkg = path.join(voiceDir, 'package.json');
    if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, JSON.stringify({ name: 'hariai-voice-modules', private: true, license: 'MIT' }));
    onProgress && onProgress({ part: 'kokoro', state: 'installing' });
    await runNpm(['install', '--no-audit', '--no-fund', '--prefix', voiceDir, 'kokoro-js@1.2.1']);
    engine.o.kokoro = kokoroCfg();
    return kokoroInstalled();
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

  return { engine, status, install, installKokoro };
}

module.exports = { createVoiceService };
