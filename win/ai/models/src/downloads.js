// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { findEntry } = require('./catalog');

const DISK_RESERVE = 1e9; // always leave 1 GB free on the models drive
const DISK_SLACK = 1.05; // blobs + manifests overhead

const err = (code, message, extra) => Object.assign(new Error(message), { code }, extra);
const fmtGb = (b) => (b / 1e9).toFixed(1) + ' GB';

/**
 * Model downloads over Ollama's /api/pull. One download at a time. Everything here runs only because the user pressed a button:
 *  - start() needs {userAction:true}; Ollama is started (if it is not already running) only inside start().
 *  - never while Game Mode is on: a download that meets Game Mode stops and shows state 'waiting', and carries on by itself when
 *    Game Mode ends (the user already asked for it). A restart never resumes anything: restore() turns unfinished jobs into 'paused'
 *    and the user presses Resume (= start again; Ollama keeps the partial layers, so only the rest is fetched).
 * Progress events: {modelId, state:'downloading'|'paused'|'waiting'|'done'|'error', received, total, percent, status, error, code}.
 */
class DownloadManager {
  /**
   * @param {object} o
   * @param {object} o.lifecycle createLifecycle(runtime)
   * @param {Function} [o.fetch]
   * @param {()=>Promise<{diskFreeBytes:number}>} o.hardware fresh free-disk reading on the models drive
   * @param {()=>object[]} o.catalog rows (id, sizeBytes)
   * @param {{isOn:()=>boolean}} [o.gameMode]
   * @param {string} [o.journalPath] JSON file that survives restarts
   * @param {{max?:number,baseMs?:number,capMs?:number}} [o.retry] max consecutive failures without progress
   * @param {number} [o.stallMs] no bytes for this long counts as a dropped connection (default 60 s)
   * @param {number} [o.gameModePollMs]
   * @param {Record<string,string>} [o.expectedDigests] optional model id -> sha256 (hex, with or without "sha256:") to enforce
   * @param {()=>string|null} [o.activeModel] the model chat currently uses (uninstall refuses it)
   */
  constructor(o) {
    this.lifecycle = o.lifecycle; this.fetch = o.fetch || globalThis.fetch; this.hardware = o.hardware;
    this.catalog = o.catalog; this.gameMode = o.gameMode || { isOn: () => false };
    this.journalPath = o.journalPath || null;
    this.retry = { max: 5, baseMs: 2000, capMs: 60000, ...(o.retry || {}) };
    this.stallMs = o.stallMs || 60000; this.gameModePollMs = o.gameModePollMs || 2000;
    this.expectedDigests = o.expectedDigests || {}; this.activeModel = o.activeModel || (() => null);
    this.now = o.now || Date.now;
    this.listeners = new Set(); this.jobs = new Map(); this.running = null; this._lastSave = 0;
    this._loadJournal();
  }

  get origin() { return this.lifecycle.origin; }
  onProgress(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb); }

  /** Snapshot of known jobs (for the Settings model list and "resume" cards after a restart). */
  list() { return [...this.jobs.values()].map((j) => this._view(j)); }

  _view(j) {
    return {
      modelId: j.modelId, state: j.state, received: j.received, total: j.total,
      percent: j.total ? Math.min(100, Math.floor((j.received / j.total) * 100)) : 0,
      status: j.status || '', error: j.error || '', code: j.code || '', digest: j.digest || '',
    };
  }
  // The journal is written on state changes, and at most once a second while progress lines stream in.
  _emit(j, force = true) { this._save(force); const v = this._view(j); for (const cb of [...this.listeners]) { try { cb(v); } catch { /* listener bug */ } } }
  _set(j, state, extra = {}) { j.state = state; Object.assign(j, extra); this._emit(j); }

  // ---- journal -------------------------------------------------------------------------------------------------------------
  _loadJournal() {
    if (!this.journalPath) return;
    let data;
    try { data = JSON.parse(fs.readFileSync(this.journalPath, 'utf8')); } catch { return; }
    for (const [id, j] of Object.entries((data && data.jobs) || {})) {
      if (!j || typeof j !== 'object') continue;
      if (j.state === 'done') continue; // finished jobs are not kept
      // Never resume by ourselves: anything unfinished is paused until the user presses Resume.
      this.jobs.set(id, { modelId: id, state: 'paused', received: +j.received || 0, total: +j.total || 0, layers: new Map(), fails: 0,
        status: 'paused by restart', error: j.state === 'error' ? j.error || '' : '', code: j.state === 'error' ? j.code || '' : '' });
    }
  }
  _save(force) {
    if (!this.journalPath) return;
    const t = this.now();
    if (!force && t - this._lastSave < 1000) return;
    this._lastSave = t;
    const jobs = {};
    for (const j of this.jobs.values()) if (j.state !== 'done') jobs[j.modelId] = { state: j.state, received: j.received, total: j.total, error: j.error, code: j.code, at: t };
    try {
      fs.mkdirSync(path.dirname(this.journalPath), { recursive: true });
      const tmp = this.journalPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, jobs }));
      fs.renameSync(tmp, this.journalPath);
    } catch { /* journal is best effort; Ollama keeps the partial layers anyway */ }
  }

  // ---- control -------------------------------------------------------------------------------------------------------------
  /** Start or resume a download. Resolves when done (or paused by cancel), rejects on a final error. */
  start(modelId, { userAction, allowUnverified } = {}) {
    if (userAction !== true) return Promise.reject(err('not_user_action', 'Downloads only start when you ask.'));
    const row = findEntry(this.catalog(), modelId);
    if (!row) return Promise.reject(err('unknown_model', `Unknown model: ${modelId}`));
    if (this.running && this.running.modelId === modelId) return this.running.promise;
    // M3: a model with no pinned digest is only fetched after the user explicitly confirms "unverified model" (off by default).
    if (!this._pinned(row) && allowUnverified !== true) {
      const e = err('unverified_confirm_required', 'This model has no verified checksum, so its contents cannot be checked. Confirm "unverified model" to download it anyway.', { retryable: false });
      this._emit({ modelId, state: 'error', received: 0, total: 0, status: '', error: e.message, code: e.code }, false);
      return Promise.reject(e);
    }
    if (this.running) return Promise.reject(err('busy', 'Another download is already running.'));
    let job = this.jobs.get(modelId);
    if (!job) { job = { modelId, received: 0, total: 0, layers: new Map(), fails: 0 }; this.jobs.set(modelId, job); }
    Object.assign(job, { cancelled: false, error: '', code: '', fails: 0, sizeHint: row.sizeBytes, wake: null, ac: null, abortReason: null });
    this.running = job;
    job.promise = this._run(job).finally(() => { this.running = null; });
    return job.promise;
  }

  /** Stop the running download and keep what is already on disk (Resume continues). discard also forgets the job. */
  async cancel(modelId, { discard = false } = {}) {
    const j = this.running && (!modelId || this.running.modelId === modelId) ? this.running : this.jobs.get(modelId);
    if (!j) return { ok: true, state: 'none' };
    if (this.running === j) {
      j.cancelled = true; j.abortReason = 'cancel';
      if (j.ac) j.ac.abort();
      if (j.wake) j.wake();
      await j.promise.catch(() => {});
    }
    if (discard) { this.jobs.delete(j.modelId); this._save(true); return { ok: true, state: 'discarded' }; }
    return { ok: true, state: j.state };
  }

  _sleep(job, ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { job.wake = null; resolve(); }, ms);
      if (t.unref) t.unref();
      job.wake = () => { clearTimeout(t); job.wake = null; resolve(); };
    });
  }
  _backoff(n) { return Math.min(this.retry.capMs, this.retry.baseMs * 2 ** Math.max(0, n - 1)); }

  async _diskCheck(job) {
    const hw = await this.hardware();
    if (!hw || !(hw.diskFreeBytes > 0)) return; // unknown: let Ollama decide
    const total = job.total || job.sizeHint || 0;
    const need = Math.max(0, total - job.received) * DISK_SLACK + DISK_RESERVE;
    if (hw.diskFreeBytes < need) {
      throw err('disk_space', `Not enough free disk space: need about ${fmtGb(need)}, only ${fmtGb(hw.diskFreeBytes)} free on the models drive. Free some space or uninstall a model.`, { retryable: false });
    }
  }

  async _run(job) {
    const release = this.lifecycle.acquire();
    try {
      for (;;) {
        if (job.cancelled) return this._paused(job);
        if (this.gameMode.isOn()) {
          this._set(job, 'waiting', { status: 'waiting for Game Mode to end' });
          while (this.gameMode.isOn() && !job.cancelled) await this._sleep(job, this.gameModePollMs);
          continue;
        }
        job.abortReason = null; job.progressedLastAttempt = false; // per attempt: a stale reason from the last attempt must not decide this one
        try {
          await this._diskCheck(job);
          await this.lifecycle.ensureUp({ userAction: true }); // consent was given by start()
          if (job.cancelled) return this._paused(job);
          if (this.gameMode.isOn()) continue; // Game Mode came on while Ollama was starting: do not pull
          this._set(job, 'downloading', { status: 'starting' });
          const progressed = await this._pullOnce(job);
          if (progressed) job.fails = 0;
          await this._verify(job);
          this._set(job, 'done', { status: 'success', received: job.total || job.received });
          this.jobs.delete(job.modelId); this._save(true);
          return this._view(job);
        } catch (e) {
          const why = job.abortReason;
          if (why === 'cancel' || job.cancelled) return this._paused(job);
          if (why === 'game_mode') continue; // loop top shows 'waiting'
          if (why === 'stall') e = err('stalled', 'The connection stalled.', { retryable: true });
          const retryable = e.retryable !== undefined ? e.retryable : true; // unknown errors are network drops
          if (!retryable) throw e;
          if (job.progressedLastAttempt) job.fails = 0;
          job.fails += 1;
          if (job.fails > this.retry.max) throw err(e.code || 'network', `Download failed after ${this.retry.max} retries: ${e.message}`, { retryable: false });
          const wait = this._backoff(job.fails);
          this._set(job, 'downloading', { status: `retrying in ${Math.ceil(wait / 1000)}s (${e.message})` });
          await this._sleep(job, wait);
        }
      }
    } catch (e) {
      this._set(job, 'error', { error: e.message, code: e.code || 'error', status: '' });
      throw e;
    } finally { release(); }
  }

  _paused(job) { this._set(job, 'paused', { status: 'paused' }); return this._view(job); }

  /** One /api/pull attempt. Returns true if any new bytes arrived. Throws on failure; sets job.abortReason on our own aborts. */
  async _pullOnce(job) {
    const ac = new AbortController();
    job.ac = ac; job.abortReason = null; job.progressedLastAttempt = false;
    const before = job.received;
    let stallT = null;
    const arm = () => { clearTimeout(stallT); stallT = setTimeout(() => { job.abortReason = 'stall'; ac.abort(); }, this.stallMs); if (stallT.unref) stallT.unref(); };
    const gm = setInterval(() => { if (this.gameMode.isOn() && !job.abortReason) { job.abortReason = 'game_mode'; ac.abort(); } }, this.gameModePollMs);
    if (gm.unref) gm.unref();
    arm();
    try {
      const res = await this.fetch(`${this.origin}/api/pull`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: job.modelId, stream: true }), signal: ac.signal,
      });
      if (!res.ok) {
        const text = (await res.text().catch(() => '')).slice(0, 200);
        throw err(res.status === 404 ? 'not_found' : 'http', `Ollama refused the download (${res.status}): ${text}`, { retryable: res.status >= 500 || res.status === 429 || res.status === 408 });
      }
      const dec = new TextDecoder();
      let buf = ''; let success = false;
      const line = (l) => {
        if (!l.trim()) return;
        let j;
        try { j = JSON.parse(l); } catch { throw err('bad_stream', 'Unreadable progress from Ollama.', { retryable: true }); }
        if (j.error) throw this._classify(String(j.error));
        if (j.status === 'success') success = true;
        if (j.digest && j.total) job.layers.set(j.digest, { total: j.total, completed: j.completed || 0 });
        let rec = 0; let tot = 0;
        for (const l2 of job.layers.values()) { rec += l2.completed; tot += l2.total; }
        if (tot) { job.total = Math.max(job.total, tot); job.received = Math.max(job.received, rec); }
        if (job.received > before) job.progressedLastAttempt = true;
        if (this.gameMode.isOn() && !job.abortReason) { job.abortReason = 'game_mode'; ac.abort(); throw err('game_mode', 'Game Mode is on.'); }
        job.state = 'downloading'; job.status = j.status || ''; this._emit(job, false);
      };
      for await (const chunk of res.body) {
        arm();
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
      }
      line(buf);
      if (!success) throw err('stream_ended', 'The download stream ended early.', { retryable: true });
      return job.received > before;
    } finally { clearTimeout(stallT); clearInterval(gm); }
  }

  _classify(msg) {
    if (/no space|disk full|not enough (disk )?space|insufficient/i.test(msg)) return err('disk_full', `The disk is full: ${msg}`, { retryable: false });
    if (/file does not exist|not found|pull model manifest/i.test(msg) && /exist|not found/i.test(msg)) return err('not_found', `That model is not available: ${msg}`, { retryable: false });
    if (/unauthorized|forbidden|denied/i.test(msg)) return err('denied', msg, { retryable: false });
    return err('ollama', msg, { retryable: true }); // EOF, connection reset, timeouts
  }

  _pinned(row) { return String((row && row.digest) || (row && this.expectedDigests[row.id]) || this.expectedDigests[row && row.id] || ''); }

  /** After the pull: /api/show must answer, /api/tags must list it, and a pinned digest (if any) must match. */
  async _verify(job) {
    const post = (p, body) => this.fetch(`${this.origin}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const show = await post('/api/show', { model: job.modelId });
    if (!show.ok) throw err('verify_failed', `The model was downloaded but Ollama cannot open it (${show.status}).`, { retryable: show.status >= 500 });
    const info = await show.json().catch(() => ({}));
    if (!info || !(info.details || info.modelfile || info.model_info)) throw err('verify_failed', 'Ollama returned no details for the new model.', { retryable: true });
    const tags = await this.fetch(`${this.origin}/api/tags`, { signal: AbortSignal.timeout(15000) });
    const list = tags.ok ? ((await tags.json().catch(() => ({}))).models || []) : [];
    const m = list.find((x) => x.name === job.modelId || x.model === job.modelId);
    if (!m) throw err('verify_failed', 'The model is not in Ollama\'s list after the download.', { retryable: true });
    job.digest = m.digest || '';
    const want = String(this.expectedDigests[job.modelId] || this._pinned(findEntry(this.catalog(), job.modelId)) || '').toLowerCase().replace(/^sha256:/, '');
    if (want) {
      // Fail closed: a pinned model with no reported digest, or one that differs anywhere (full sha256; a short pin is a prefix, 12+ hex), is removed.
      const have = String(job.digest || '').toLowerCase().replace(/^sha256:/, '');
      const ok = /^[0-9a-f]+$/.test(want) && want.length >= 12 && /^[0-9a-f]{64}$/.test(have) && (want.length === 64 ? have === want : have.startsWith(want));
      if (!ok) {
        await this.fetch(`${this.origin}/api/delete`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: job.modelId }) }).catch(() => {});
        throw err('digest_mismatch', 'The downloaded model does not match its expected checksum, so it was removed.', { retryable: false });
      }
    }
    return job.digest;
  }

  // ---- installed models ----------------------------------------------------------------------------------------------------
  /** Installed models, only if Ollama is already running (never starts it). null = Ollama is not running. */
  async installed() {
    if (!(await this.lifecycle.isUp())) return null;
    const r = await this.fetch(`${this.origin}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw err('http', `Ollama /api/tags failed: ${r.status}`);
    return ((await r.json()).models || []).map((m) => ({ id: m.name, sizeBytes: m.size || 0, digest: m.digest || '' }));
  }

  /** Delete a model to free space. The caller must have asked the user: confirm:true is required. */
  async uninstall(modelId, { confirm, userAction } = {}) {
    if (confirm !== true) throw err('confirm_required', 'Deleting a model needs your confirmation.');
    if (userAction !== true) throw err('not_user_action', 'Models are only deleted when you ask.');
    if (this.running && this.running.modelId === modelId) throw err('busy', 'That model is downloading right now.');
    if (this.activeModel() === modelId) throw err('in_use', 'That is the model HariAI is using. Pick another model first.');
    await this.lifecycle.ensureUp({ userAction: true });
    const before = (await this.installed() || []).find((m) => m.id === modelId);
    if (!before) throw err('not_installed', 'That model is not installed.');
    const r = await this.fetch(`${this.origin}/api/delete`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: modelId }) });
    if (!r.ok) throw err(r.status === 404 ? 'not_installed' : 'http', `Could not delete the model (${r.status}).`);
    await r.text().catch(() => '');
    this.jobs.delete(modelId); this._save(true);
    const hw = await this.hardware();
    return { ok: true, freedBytes: before.sizeBytes, diskFreeBytes: hw ? hw.diskFreeBytes : 0 };
  }
}
module.exports = { DownloadManager, DISK_RESERVE };
