// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { Lifecycle, GameModeError } = require('./lifecycle');
const { PushToTalk } = require('./ptt');
const { WhisperRunner } = require('./stt');
const { KokoroClient, osSpeak } = require('./tts');
const models = require('./models');
const { whisperAsset, defaultDirs } = require('./platform');

/**
 * VoiceEngine: push to talk in, spoken reply out. Nothing starts until first use, everything unloads after idle,
 * and Game Mode stops it at once. Spoken replies are only allowed after the user spoke (or asked for a voice test).
 *
 * Events: 'level' (0..1, for the orb), 'state' (lifecycle), 'listening' (bool), 'transcript' (text), 'error'.
 *
 * @param {object} o
 * @param {string} [o.appData]        app data dir; models/binaries/tmp live under <appData>/voice
 * @param {object} [o.dirs]           override {models,bin,tmp}
 * @param {string} [o.whisperBinary]  path to whisper-cli (default: found in dirs.bin)
 * @param {string[]} [o.whisperBinaryArgs]
 * @param {string} [o.whisperModelName] manifest name, default base.en
 * @param {string} [o.whisperModelPath] explicit model file (skips the name)
 * @param {object|null} [o.kokoro]    {command?, args, env?} worker launch; null = OS speech only
 * @param {number} [o.idleMs]         unload after this long idle (default 5 min)
 * @param {string} [o.defaultVoice]
 * @param {boolean} [o.osFallback]    default true
 */
class VoiceEngine extends EventEmitter {
  constructor(o = {}) {
    super();
    this.o = o;
    this.timer = o.timer || null; // optional TurnTimer (turn-timing.js): marks only, never audio or text
    this.dirs = o.dirs || defaultDirs(o.appData || require('node:os').tmpdir());
    this.voice = o.defaultVoice || models.manifest.kokoro.defaultVoice;
    this.ptt = new PushToTalk(o.ptt);
    this.ptt.on('level', (l) => this.emit('level', l));
    this.ptt.on('start', () => this.emit('listening', true));
    this.ptt.on('stop', () => this.emit('listening', false));
    this.ptt.on('cancel', () => this.emit('listening', false));
    this.whisper = null;
    this.kokoro = null;
    this.kokoroError = null;
    this.replyArmed = false;
    this.abort = null;
    this.life = new Lifecycle({
      idleMs: o.idleMs,
      setTimer: o.setTimer,
      clearTimer: o.clearTimer,
      load: () => this._load(),
      unload: () => this._unload(),
    });
    this.life.on('state', (s) => this.emit('state', s));
  }

  async _load() {
    const model = this.o.whisperModelPath || models.modelPath(this.dirs, this.o.whisperModelName || models.manifest.whisper.defaultModel);
    const binary = this.o.whisperBinary || this._findBinary();
    this.whisper = binary && fs.existsSync(model) ? new WhisperRunner({
      binary, binaryArgs: this.o.whisperBinaryArgs, model, language: this.o.language || 'en', tmpDir: this.dirs.tmp, timeoutMs: this.o.sttTimeoutMs,
    }) : null;
    this.kokoroError = null;
    if (this.o.kokoro) {
      const k = new KokoroClient({ ...this.o.kokoro, tmpDir: this.dirs.tmp });
      try { await k.start(); this.kokoro = k; } catch (e) { this.kokoroError = e; k.stop(); this.emit('warning', e); }
    }
  }

  async _unload() {
    this.whisper?.killAll();
    this.whisper = null;
    this.kokoro?.stop();
    this.kokoro = null;
  }

  _findBinary() {
    const asset = whisperAsset(models.manifest, { platform: this.o.platform });
    return asset ? models.findFile(this.dirs.bin, asset.exe) : null;
  }

  /** What is installed and which engines would run. Safe to call any time; starts nothing. */
  status() {
    const model = this.o.whisperModelPath || models.modelPath(this.dirs, this.o.whisperModelName || models.manifest.whisper.defaultModel);
    return {
      state: this.life.state,
      gameMode: this.life.gameMode,
      listening: this.ptt.recording,
      voice: this.voice,
      sttInstalled: fs.existsSync(model) && !!(this.o.whisperBinary || this._findBinary()),
      ttsEngine: this.kokoro ? 'kokoro' : (this.o.kokoro && !this.kokoroError ? 'kokoro' : (this.o.osFallback === false ? 'none' : 'os')),
      kokoroError: this.kokoroError ? this.kokoroError.message : null,
    };
  }

  listVoices() { return models.voices.map((v) => ({ id: v.id, language: v.id[0] === 'a' ? 'en-US' : v.id[0] === 'b' ? 'en-GB' : v.id.slice(0, 1), gender: v.id[1] === 'f' ? 'female' : 'male', name: v.id.slice(3) || v.id })); }
  setVoice(id) {
    if (!models.voices.some((v) => v.id === id)) throw new Error('Unknown voice: ' + id);
    this.voice = id;
  }

  // ---- push to talk ----
  async startListening() {
    if (this.life.gameMode) throw new GameModeError();
    this.timer?.begin();
    await this.life.ensureLoaded(); // lazy start on first use
    this.ptt.start();
    this.timer?.mark('mic_open');
  }
  pushAudio(chunk) { this.ptt.push(chunk); }
  cancelListening() { this.timer?.abort(); this.ptt.cancel(); this.abort?.abort(); }

  /** Stop recording and transcribe. Resolves '' for an empty/too-short clip. Arms one spoken reply. */
  async stopListening() {
    this.timer?.mark('speech_end');
    const pcm = this.ptt.stop();
    if (!pcm) { this.timer?.abort(); return ''; }
    const ac = this.abort = new AbortController();
    try {
      const text = await this.life.use(async () => {
        if (!this.whisper) throw Object.assign(new Error('Speech recognition is not installed yet'), { code: 'STT_NOT_INSTALLED' });
        return this.whisper.transcribe(pcm, { signal: ac.signal });
      });
      this.timer?.mark('transcript_ready');
      if (text) { this.replyArmed = true; this.emit('transcript', text); }
      return text;
    } finally { if (this.abort === ac) this.abort = null; }
  }

  // ---- speech ----
  /** Call when the reply to the spoken question has finished, so later typed chats stay silent. */
  finishReply() { this.replyArmed = false; }

  /**
   * Synthesize speech. Refused (code NOT_ARMED) unless the user spoke first, or userInitiated is true
   * (voice test button). @returns {Promise<{wav:Buffer, engine:'kokoro'|'os'}>}
   */
  async speak(text, { voice, speed = 1, userInitiated = false } = {}) {
    if (!this.replyArmed && !userInitiated) throw Object.assign(new Error('Spoken replies only follow spoken questions'), { code: 'NOT_ARMED' });
    const spoken = await this._speak(text, voice, speed);
    this.timer?.mark('first_audio'); // synthesis done in main; the renderer starts playback right after
    return spoken;
  }

  async _speak(text, voice, speed) {
    return this.life.use(async () => {
      if (this.kokoro) {
        try { return { wav: await this.kokoro.speak(text, { voice: voice || this.voice, speed }), engine: 'kokoro' }; } catch (e) {
          if (this.life.gameMode || this.o.osFallback === false) throw e;
        }
      }
      if (this.o.osFallback === false) throw Object.assign(new Error('No text-to-speech available'), { code: 'NO_TTS' });
      return { wav: await osSpeak(text, { platform: this.o.platform, tmpDir: this.dirs.tmp, rate: speed, command: this.o.osSpeechCommand }), engine: 'os' };
    });
  }

  // ---- lifecycle ----
  async setGameMode(on) {
    this.life.gameMode = !!on;
    if (on) { this.ptt.cancel(); this.abort?.abort(); this.replyArmed = false; }
    await this.life.setGameMode(on);
  }
  async shutdown() { this.ptt.cancel(); await this.life.unload('shutdown'); }
}

module.exports = { VoiceEngine, GameModeError, Lifecycle, PushToTalk, WhisperRunner, KokoroClient, models };
