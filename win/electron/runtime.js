// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { assertLocalHost } = require('../ai/core/src/ollama');

/** Where an installed Ollama usually lives on Windows. */
function findOllama({ env = process.env, exists = fs.existsSync, platform = process.platform } = {}) {
  const exe = platform === 'win32' ? 'ollama.exe' : 'ollama';
  const cands = [];
  if (env.OLLAMA_EXE) cands.push(env.OLLAMA_EXE);
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) if (dir) cands.push(path.join(dir, exe));
  if (platform === 'win32') {
    if (env.LOCALAPPDATA) cands.push(path.join(env.LOCALAPPDATA, 'Programs', 'Ollama', exe));
    if (env.ProgramFiles) cands.push(path.join(env.ProgramFiles, 'Ollama', exe));
  }
  return cands.find((c) => { try { return exists(c); } catch { return false; } }) || null;
}

/**
 * The AI process (Ollama), on demand only. Nothing here runs until ensureUp() is called by a user action
 * (sending a message or pressing Wake). After idleMs with no use it unloads the model and stops the process
 * if HariAI started it. An Ollama the user already had running is left running (only the model is unloaded).
 */
class OllamaRuntime {
  constructor({ host = 'http://127.0.0.1:11434', fetch = globalThis.fetch, spawn, kill, findExe = findOllama,
    idleMs = 10 * 60 * 1000, onState = () => {}, startTimeoutMs = 30000, pollMs = 300, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.origin = assertLocalHost(host);
    this.fetch = fetch; this.spawnFn = spawn; this.killFn = kill; this.findExe = findExe;
    this.idleMs = idleMs; this.onState = onState; this.startTimeoutMs = startTimeoutMs; this.pollMs = pollMs;
    this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.child = null; this.timer = null; this.model = null; this._state = 'off'; this._starting = null;
    this.busy = 0; // model pulls, streamed replies and phone chats in flight: the idle timer never stops the AI while this is above 0
  }
  /** Mark work in flight (a pull, a long reply). Returns release(); call it in finally. Releasing restarts the idle countdown. */
  acquire() {
    this.busy++;
    let done = false;
    return () => { if (done) return; done = true; this.busy = Math.max(0, this.busy - 1); if (this._state !== 'off') this.touch(); };
  }
  get state() { return this._state; }
  _set(s) { if (s !== this._state) { this._state = s; this.onState(s); } }
  setIdleMs(ms) { this.idleMs = ms; if (this.timer) this.touch(); }

  /** Probe without starting anything. */
  async isUp(timeoutMs = 800) {
    try { return (await this.fetch(`${this.origin}/api/version`, { signal: AbortSignal.timeout(timeoutMs) })).ok; } catch { return false; }
  }
  /** Installed model names, only if the runtime is already up (never starts it). Null when it is not running. */
  async installedIfUp() {
    if (!(await this.isUp())) return null;
    try {
      const r = await this.fetch(`${this.origin}/api/tags`, { signal: AbortSignal.timeout(3000) });
      return ((await r.json()).models || []).map((m) => m.name);
    } catch { return null; }
  }

  /** Start the runtime if needed. Rejects with code 'no_runtime' when Ollama is not installed. */
  ensureUp() {
    if (this._starting) return this._starting;
    this._starting = (async () => {
      if (await this.isUp()) { this._set('awake'); this.touch(); return { started: false }; }
      const exe = this.findExe();
      if (!exe) { const e = new Error('Ollama (the AI runtime) is not installed on this PC.'); e.code = 'no_runtime'; throw e; }
      this._set('starting');
      const env = { ...process.env, OLLAMA_HOST: new URL(this.origin).host };
      this.child = this.spawnFn(exe, ['serve'], { windowsHide: true, stdio: 'ignore', env });
      this.child.once?.('exit', () => { this.child = null; if (this._state !== 'off') this._set('off'); });
      const t0 = Date.now();
      while (Date.now() - t0 < this.startTimeoutMs) {
        if (await this.isUp(500)) { this._set('awake'); this.touch(); return { started: true }; }
        await new Promise((r) => setTimeout(r, this.pollMs));
      }
      await this._stopChild();
      this._set('off');
      const e = new Error('The AI runtime did not start in time.'); e.code = 'start_timeout'; throw e;
    })().finally(() => { this._starting = null; });
    return this._starting;
  }

  /** Load a model into memory now (Wake). */
  async load(model) {
    await this.ensureUp();
    const r = await this.fetch(`${this.origin}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt: '', keep_alive: `${Math.max(1, Math.round(this.idleMs / 60000))}m` }),
    });
    if (!r.ok) throw new Error(`Could not load ${model}: ${r.status} ${(await r.text()).slice(0, 160)}`);
    await r.text();
    this.model = model; this.touch();
  }

  /** Call after every use; restarts the idle countdown. */
  touch() {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (this.busy > 0) { this.touch(); return; } // still working: not idle
      this.sleep().catch(() => {});
    }, this.idleMs);
    if (this.timer && this.timer.unref) this.timer.unref();
  }

  /** Unload the model and stop the process if we started it. Safe to call any time. */
  async sleep() {
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
    if (this.model && this._state !== 'off') {
      try {
        await this.fetch(`${this.origin}/api/generate`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: this.model, prompt: '', keep_alive: 0 }), signal: AbortSignal.timeout(3000),
        });
      } catch { /* already gone */ }
    }
    this.model = null;
    await this._stopChild();
    this._set('off');
  }

  async _stopChild() {
    const c = this.child; this.child = null;
    if (!c) return;
    try { if (this.killFn) await this.killFn(c); else c.kill(); } catch { /* gone */ }
  }
}
module.exports = { OllamaRuntime, findOllama };
