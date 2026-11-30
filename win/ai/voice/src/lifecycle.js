// Built by Hari - MIT License
'use strict';
// Lazy-load / idle-unload / Game Mode state machine. Pure logic: timers are injectable for tests.
const { EventEmitter } = require('node:events');

class GameModeError extends Error {
  constructor() { super('Voice is paused while Game Mode is on'); this.code = 'GAME_MODE'; }
}

class Lifecycle extends EventEmitter {
  /** @param {{load:()=>Promise<void>, unload:()=>Promise<void>|void, idleMs?:number, setTimer?:Function, clearTimer?:Function}} o */
  constructor(o) {
    super();
    this.loadFn = o.load;
    this.unloadFn = o.unload;
    this.idleMs = o.idleMs ?? 5 * 60 * 1000;
    this.setTimer = o.setTimer || ((f, ms) => { const t = setTimeout(f, ms); t.unref?.(); return t; });
    this.clearTimer = o.clearTimer || clearTimeout;
    this.state = 'unloaded'; // unloaded | loading | ready | unloading
    this.gameMode = false;
    this.active = 0;
    this._timer = null;
    this._loading = null;
  }
  _set(s) { if (s !== this.state) { this.state = s; this.emit('state', s); } }
  _clear() { if (this._timer) { this.clearTimer(this._timer); this._timer = null; } }
  _arm() {
    this._clear();
    if (this.state === 'ready' && this.active === 0 && this.idleMs > 0) {
      this._timer = this.setTimer(() => { this._timer = null; if (this.active === 0) this.unload('idle'); }, this.idleMs);
    }
  }
  async ensureLoaded() {
    if (this.gameMode) throw new GameModeError();
    if (this.state === 'ready') return;
    if (!this._loading) {
      this._set('loading');
      this._loading = Promise.resolve().then(() => this.loadFn()).then(
        () => { this._loading = null; this._set(this.gameMode ? 'unloaded' : 'ready'); },
        (e) => { this._loading = null; this._set('unloaded'); throw e; });
    }
    await this._loading;
    if (this.gameMode) throw new GameModeError();
  }
  /** Run fn with the engine loaded; keeps the idle timer from firing mid-call. */
  async use(fn) {
    await this.ensureLoaded();
    this.active++; this._clear();
    try { return await fn(); }
    finally { this.active--; this._arm(); }
  }
  async unload(reason = 'manual') {
    this._clear();
    if (this.state === 'unloaded' || this.state === 'unloading') return;
    if (this._loading) { try { await this._loading; } catch { return; } }
    this._set('unloading');
    try { await this.unloadFn(reason); } finally { this._set('unloaded'); this.emit('unloaded', reason); }
  }
  /** Game Mode on: stop immediately and refuse new work. Off: allowed again (still lazy, nothing starts by itself). */
  async setGameMode(on) {
    this.gameMode = !!on;
    if (on) await this.unload('game-mode');
  }
}

module.exports = { Lifecycle, GameModeError };
