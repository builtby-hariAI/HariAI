// Built by Hari - MIT License
'use strict';
/**
 * The HariAI main-process controller. Everything the window can ask for goes through here, and every outside
 * dependency (fetch, spawn, clipboard, safeStorage, PC Manager link...) is injected, so tests run it with mocks.
 *
 * Rule: nothing in this file starts the AI process by itself. ensureUp() is reached only from chat.send,
 * wake and the wizard's download / test, which are all user actions.
 */
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine } = require('../ai/core/src/engine');
const { SettingsStore, KeyVault } = require('./settings');
const { OllamaRuntime, findOllama } = require('./runtime');
const { makeBrain } = require('./brains');
const aiSetup = require('./aisetup');
const { PcManagerLink } = require('./pcm');

const REPO = 'builtby-hariAI/HariAI';
const MAX_HISTORY = 40;
const scrub = (s) => String(s || '').split(os.userInfo().username).join('<user>').split(os.homedir()).join('~');

function createShell({ dataDir, fetch = globalThis.fetch, spawn, kill, crypt, pcm, exec, send = () => {}, clipboard, openUrl = () => {},
  appVersion = '0.1.0', getUpdater = () => null, ollamaHost = 'http://127.0.0.1:11434', findExe, findClaude, env = process.env, platform = createPlatformLazy, logLines = [] } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const settings = new SettingsStore(path.join(dataDir, 'settings.json'));
  const vault = new KeyVault(path.join(dataDir, 'claude.key'), crypt || { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' });
  const link = pcm || new PcManagerLink();
  const runtime = new OllamaRuntime({
    host: ollamaHost, fetch, spawn, kill, findExe: findExe || (() => findOllama({ env })),
    idleMs: settings.get().idleMinutes * 60000, onState: (s) => send('ai:state', s),
  });
  const historyFile = path.join(dataDir, 'chat-history.json');
  let history = [];
  try { history = JSON.parse(fs.readFileSync(historyFile, 'utf8')).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'); } catch { /* none yet */ }
  const saveHistory = () => { try { fs.writeFileSync(historyFile, JSON.stringify(history.slice(-MAX_HISTORY))); } catch { /* disk full: keep going */ } };
  const aborts = new Map();
  let engine = null; let engineKey = '';
  let dlAbort = null;

  const log = (m) => { logLines.push(`${new Date().toISOString()} ${scrub(m)}`); if (logLines.length > 200) logLines.shift(); };
  const claudeFound = () => (findClaude ? findClaude() : false);

  function getEngine() {
    const s = settings.get();
    const key = [s.brain, s.claudeMode, s.claudeModel, s.aiModelId, s.name, s.idleMinutes, vault.has()].join('|');
    if (engine && key === engineKey) return engine;
    const brain = makeBrain(s, { ollamaHost, fetch, spawn, key: s.brain === 'claude' && s.claudeMode === 'key' ? vault.get() : '' });
    engine = createEngine({
      dataDir, userName: s.name || undefined, model: s.aiModelId, host: ollamaHost, brain,
      gameMode: link, platform: typeof platform === 'function' ? platform() : platform,
      stats: { get: async () => (await link.stats()) || { note: 'PC Manager is not running; basic info only.', ram_gb: Math.round(os.totalmem() / 1024 ** 3), cpus: os.cpus().length } },
    });
    engineKey = key;
    return engine;
  }

  const api = {
    app: {
      info: async () => ({ version: appVersion, platform: process.platform, arch: process.arch, ramGb: Math.round(os.totalmem() / 1024 ** 3) }),
      openExternal(url) {
        const u = new URL(String(url));
        if (u.protocol !== 'https:' || u.hostname !== 'github.com' || !u.pathname.toLowerCase().startsWith(`/${REPO.toLowerCase()}/`)) throw new Error('Link not allowed');
        openUrl(u.href);
      },
      copyText(text) { if (clipboard) clipboard.writeText(String(text)); },
    },
    settings: {
      get: async () => settings.get(),
      async set(patch) {
        const before = settings.get();
        const next = settings.set(patch);
        if (next.channel !== before.channel) { const u = getUpdater(); if (u) u.setBeta(next.channel === 'beta'); } // Beta opt-in re-checks on the other channel
        if (next.idleMinutes !== before.idleMinutes) runtime.setIdleMs(next.idleMinutes * 60000);
        send('settings:changed', next);
        return next;
      },
    },
    gamemode: { status: async () => link.refresh(true) },
    updates: {
      getState: async () => { const u = getUpdater(); return u ? u.state() : { state: 'idle', paused: false }; },
      check: async () => { const u = getUpdater(); if (u) await u.checkNow(); },
      onChange: () => () => {}, // replaced by the preload bridge in the window
    },
    report: {
      collect: async () => ({ version: appVersion, channel: settings.get().channel, platform: process.platform, arch: process.arch,
        ramGb: Math.round(os.totalmem() / 1024 ** 3), gameMode: link.isOn(), recentLog: logLines.slice(-40).join('\n') }),
    },
    diagnostics: {
      async save(ctx) {
        const file = path.join(dataDir, 'diagnostics.txt');
        const body = [`HariAI diagnostics ${new Date().toISOString()}`, `step: ${ctx.step}`, `error: ${scrub(ctx.error)}`,
          `system: ${JSON.stringify(ctx.system || {})}`, `model: ${ctx.modelId || ''}`, '', ...logLines.slice(-100)].join('\n');
        fs.writeFileSync(file, body);
        return { path: file };
      },
    },

    /** The current AI state for the header: off / starting / awake, which brain, Game Mode. */
    async state() {
      const s = settings.get();
      return { power: runtime.state, brain: s.brain, model: s.brain === 'claude' ? s.claudeModel : s.aiModelId, gameMode: link.status(), claudeEnabled: s.claudeEnabled, hasModel: !!s.aiModelId };
    },
    /** Press "Wake": start Ollama (user action) and load the model. */
    async wake() {
      const s = settings.get();
      if (s.brain === 'claude') return api.state();
      if (!s.aiModelId) { const e = new Error('Choose a model first (Settings > AI or the setup wizard).'); e.code = 'no_model'; throw e; }
      await link.refresh(true);
      if (link.isOn()) { const e = new Error('Game Mode is on, so HariAI is staying asleep.'); e.code = 'game_mode'; throw e; }
      log(`wake ${s.aiModelId}`);
      await runtime.load(s.aiModelId);
      return api.state();
    },
    async sleep() { log('sleep'); await runtime.sleep(); return api.state(); },

    ai: {
      checkSystem: () => aiSetup.checkSystem({ exec, env }),
      async catalog() { const sys = await aiSetup.checkSystem({ exec, env }); return aiSetup.modelCatalog([aiSetup.recommend(sys, 'standard').modelId, aiSetup.recommend(sys, 'uncensored').modelId]); },
      async recommend(flavor) { return aiSetup.recommend(await aiSetup.checkSystem({ exec, env }), flavor === 'uncensored' ? 'uncensored' : 'standard'); },
      async download(modelId) {
        if (dlAbort) throw new Error('A download is already running.');
        const ctrl = dlAbort = new AbortController();
        const emit = (p) => send('ai:progress', p);
        try {
          for (let i = 0; i < 720; i++) { // Game Mode: wait (up to an hour), then go
            await link.refresh(true);
            if (!link.isOn()) break;
            emit({ modelId, state: 'waiting' });
            await new Promise((r) => { const t = setTimeout(r, 5000); ctrl.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
            if (ctrl.signal.aborted) break;
          }
          if (ctrl.signal.aborted) { emit({ modelId, state: 'paused', received: 0, total: 0 }); return; }
          log(`download ${modelId}`);
          await aiSetup.pullModel({ runtime, fetch, modelId, signal: ctrl.signal, onProgress: emit });
          runtime.touch();
        } catch (e) {
          if (ctrl.signal.aborted) emit({ modelId, state: 'paused', received: 0, total: 0 });
          else { log(`download failed: ${e.message}`); emit({ modelId, state: 'error', error: e.message }); }
        } finally { dlAbort = null; }
      },
      cancel: async () => { if (dlAbort) dlAbort.abort(); },
      onProgress: () => () => {}, // replaced by the preload bridge in the window
      async quickTest(modelId) {
        try { return await aiSetup.quickTest({ runtime, fetch, modelId }); } catch (e) { return { ok: false, error: e.message }; }
      },
      voiceTest: async () => ({ ok: false, error: 'Voice is not installed in this build yet.' }),
      /** Models for the chat picker. Never starts the runtime: installed list only when it is already running. */
      async models() {
        const s = settings.get();
        const installed = await runtime.installedIfUp();
        const cat = aiSetup.modelCatalog();
        const ids = new Set([...(installed || []), s.aiModelId].filter(Boolean));
        const local = [...ids].map((id) => ({ id, name: (cat.find((c) => c.id === id) || {}).name || id, installed: installed ? installed.includes(id) : null }));
        return { local, current: s.aiModelId, brain: s.brain, claude: s.claudeEnabled ? { mode: s.claudeMode, model: s.claudeModel } : null };
      },
    },

    claude: {
      status: async () => { const s = settings.get(); return { enabled: s.claudeEnabled, mode: s.claudeMode, model: s.claudeModel, cliFound: !!claudeFound(), keySaved: vault.has(), secureStorage: crypt ? crypt.available() : false }; },
      setKey: async (key) => { const ok = vault.set(key); engine = null; return { saved: ok }; },
      clearKey: async () => { vault.clear(); engine = null; return { saved: false }; },
    },

    chat: {
      history: async () => history.slice(-MAX_HISTORY),
      async clear() { history = []; saveHistory(); },
      async cancel(id) { const c = aborts.get(id); if (c) c.abort(); },
      /** Starts a turn and returns at once; events stream out on 'chat:event' as {id, ev}. */
      async send({ id, text }) {
        const clean = String(text || '').trim().slice(0, 8000);
        if (!clean) return;
        const emit = (ev) => send('chat:event', { id, ev });
        const ctrl = new AbortController();
        aborts.set(id, ctrl);
        let answer = '';
        try {
          const s = settings.get();
          if (s.brain === 'local' && !s.aiModelId) { emit({ type: 'error', code: 'no_model', message: 'No model yet. Open Settings > AI to set one up.' }); return; }
          await link.refresh(true);
          if (link.isOn()) { emit({ type: 'error', code: 'game_mode', message: 'Paused: Game Mode is on. HariAI will answer when you finish gaming.' }); return; }
          if (s.brain === 'local') {
            emit({ type: 'status', status: runtime.state === 'awake' ? 'thinking' : 'waking' });
            await runtime.ensureUp(); runtime.model = s.aiModelId; // the one place a chat can start the AI process: the user just sent a message
            emit({ type: 'status', status: 'thinking' });
          }
          const eng = getEngine();
          for await (const ev of eng.chat(clean, history.slice(-MAX_HISTORY), ctrl.signal)) {
            if (ev.type === 'token') answer += ev.text;
            if (ev.type === 'done' && !answer) answer = ev.text || '';
            emit(ev);
            if (ev.type === 'error') log(`chat error ${ev.code}: ${ev.message}`);
          }
          if (answer.trim()) { history.push({ role: 'user', content: clean }, { role: 'assistant', content: answer }); history = history.slice(-MAX_HISTORY); saveHistory(); }
          if (s.brain === 'local') runtime.touch();
        } catch (e) {
          const code = e.code === 'no_runtime' ? 'no_runtime' : 'brain';
          log(`chat failed: ${e.message}`);
          emit({ type: 'error', code, message: e.name === 'AbortError' ? 'Stopped.' : e.message });
        } finally { aborts.delete(id); }
      },
    },
    undo: async (n) => getEngine().undo(n || 1),
    /** Called on quit: stop what we started. */
    async shutdown() { for (const c of aborts.values()) c.abort(); await runtime.sleep(); },
  };
  return Object.assign(api, { _runtime: runtime, _settings: settings, _vault: vault, _link: link });
}

function createPlatformLazy() { return require('../ai/core/src/platform').createPlatform(); }
module.exports = { createShell, REPO };
