// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({
  name: '', theme: 'system', showBuiltByHari: true, channel: '', firstRunDone: false, welcomed: false,
  aiModelId: '', aiFlavor: 'standard', voice: false, idleMinutes: 10,
  // The AI brain is optional and off. mode 'cli' = the user's own logged-in `claude -p`; 'key' = their own API key.
  claudeEnabled: false, claudeMode: 'cli', claudeModel: 'default', brain: 'local',
  // Home brain (a paired phone asks this PC), LAN mode, global push-to-talk hotkey, soft sound cues (one mute switch).
  homeBrain: false, lanMode: false, hotkey: 'Control+Space', talkMode: 'hold', soundCues: true,
  // The assistant's name (Hari's own is "Primus"), light roasts (friends: on; Hari's preset: off + no-nonsense) and the tone.
  assistantName: 'HariAI', roast: true, tone: 'friendly',
});
const THEMES = ['light', 'dark', 'system'];
const CHANNELS = ['stable', 'beta'];
const FLAVORS = ['standard', 'uncensored'];
const TONES = ['friendly', 'calm', 'no-nonsense'];
const HOTKEY = /^(?:(?:Control|Ctrl|Alt|Shift|Super|CommandOrControl)\+)*(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Tab|Enter|Up|Down|Left|Right)$/;
const KEYS = new Set(Object.keys(DEFAULTS));

/** Fill missing keys and clamp bad values so a damaged file cannot break the app. Unknown keys are dropped. */
function normalize(s = {}) {
  const o = { ...DEFAULTS };
  for (const k of Object.keys(s || {})) if (KEYS.has(k)) o[k] = s[k];
  if (!THEMES.includes(o.theme)) o.theme = DEFAULTS.theme;
  if (!CHANNELS.includes(o.channel)) o.channel = '';   // '' = no explicit choice yet: a pre-release build follows Beta, a stable build follows Stable (see effectiveChannel)
  if (!FLAVORS.includes(o.aiFlavor)) o.aiFlavor = DEFAULTS.aiFlavor;
  if (!['cli', 'key'].includes(o.claudeMode)) o.claudeMode = 'cli';
  if (!['local', 'claude'].includes(o.brain)) o.brain = 'local';
  o.showBuiltByHari = o.showBuiltByHari !== false;
  o.firstRunDone = o.firstRunDone === true;
  o.welcomed = o.welcomed === true || o.firstRunDone;   // the welcome screen is shown once, and never to someone who already set the app up
  o.voice = o.voice === true;
  o.homeBrain = o.homeBrain === true;
  o.lanMode = o.lanMode === true;
  o.soundCues = o.soundCues !== false;
  o.hotkey = HOTKEY.test(String(o.hotkey)) ? String(o.hotkey) : DEFAULTS.hotkey;
  o.talkMode = o.talkMode === 'tap' ? 'tap' : 'hold';   // hold the key to talk (default) or tap once to start and again to stop
  o.claudeEnabled = o.claudeEnabled === true;
  if (!o.claudeEnabled && o.brain === 'claude') o.brain = 'local'; // AI brain off means local only
  o.name = String(o.name || '').slice(0, 40);
  o.assistantName = String(o.assistantName || '').replace(/[^\p{L}\p{N} '._-]/gu, '').trim().slice(0, 30) || DEFAULTS.assistantName;
  o.roast = o.roast !== false;
  if (!TONES.includes(o.tone)) o.tone = DEFAULTS.tone;
  o.aiModelId = String(o.aiModelId || '').slice(0, 120);
  o.claudeModel = String(o.claudeModel || DEFAULTS.claudeModel).slice(0, 80);
  const idle = Number(o.idleMinutes);
  o.idleMinutes = Number.isFinite(idle) ? Math.min(240, Math.max(1, Math.round(idle))) : DEFAULTS.idleMinutes;
  return o;
}

class SettingsStore {
  constructor(file) {
    this.file = file;
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run or damaged: defaults */ }
    this.data = normalize(raw);
  }
  get() { return { ...this.data }; }
  set(patch) {
    this.data = normalize({ ...this.data, ...(patch || {}) });
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    return this.get();
  }
}

/** AI API key, encrypted with the OS (Electron safeStorage). Never in settings.json, never logged. */
class KeyVault {
  /** @param {string} file @param {{encrypt:(s:string)=>Buffer, decrypt:(b:Buffer)=>string, available:()=>boolean}} crypt */
  constructor(file, crypt) { this.file = file; this.crypt = crypt; }
  has() { return fs.existsSync(this.file); }
  get() {
    if (!this.has() || !this.crypt.available()) return '';
    try { return this.crypt.decrypt(fs.readFileSync(this.file)); } catch { return ''; }
  }
  set(key) {
    const k = String(key || '').trim();
    if (!k) { this.clear(); return false; }
    if (!this.crypt.available()) throw new Error('Secure storage is not available on this PC, so the key was not saved.');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, this.crypt.encrypt(k));
    return true;
  }
  clear() { try { fs.unlinkSync(this.file); } catch { /* none */ } }
}
/** The channel actually followed: an explicit saved choice wins; with none, a pre-release version (has a '-') follows Beta, otherwise Stable. */
function effectiveChannel(channel, version) {
  if (channel === 'stable' || channel === 'beta') return channel;
  return String(version || '').includes('-') ? 'beta' : 'stable';
}

module.exports = { DEFAULTS, normalize, SettingsStore, KeyVault, effectiveChannel };
