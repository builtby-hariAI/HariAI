// Built by Hari - MIT License
'use strict';
// Handoff: one conversation thread shared between paired devices (docs/proposals/handoff.md).
// Opt-in per device (off by default), size capped, wipeable. Text only on the wire: a device speaks a reply only when
// the person pressed to talk ON THAT DEVICE, and never in Game Mode; devices that receive a message only show it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_TEXT = 8000;          // characters per message
const MAX_PUSH_MSGS = 20;       // messages per push
const MAX_PUSH_BYTES = 128 * 1024;
const MAX_THREAD_MSGS = 100;    // kept per thread (oldest dropped)
const MAX_THREADS = 20;
const MAX_DRIFT_MS = 24 * 3600 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const THREAD_RE = /^[A-Za-z0-9_-]{1,40}$/;
const ROLES = ['user', 'assistant'];

const newId = () => crypto.randomBytes(12).toString('base64url');

// A wire message: {id, role, text, ts, from (device id), pressed? (device id of the device the person pressed)}.
function validMsg(m, now) {
  if (!m || typeof m !== 'object' || !ID_RE.test(String(m.id)) || !ROLES.includes(m.role)) return null;
  if (typeof m.text !== 'string' || !m.text.length || m.text.length > MAX_TEXT) return null;
  if (!Number.isFinite(m.ts) || m.ts < 0 || m.ts > now + MAX_DRIFT_MS) return null;
  if (typeof m.from !== 'string' || m.from.length > 64) return null;
  const out = { id: m.id, role: m.role, text: m.text, ts: m.ts, from: m.from };
  if (typeof m.pressed === 'string' && m.pressed.length <= 64) out.pressed = m.pressed;
  return out;
}
const byTime = (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

class Conversations {
  constructor(dir, selfId, now = Date.now) {
    this.file = path.join(dir, 'handoff.json'); this.selfId = selfId; this.now = now;
    this.s = { optIn: false, threads: {}, own: [] };
    try { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (j && typeof j === 'object') this.s = { optIn: j.optIn === true, threads: j.threads && typeof j.threads === 'object' ? j.threads : {}, own: Array.isArray(j.own) ? j.own : [] }; } catch { /* fresh */ }
  }
  save() { const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(this.s), 'utf8'); fs.renameSync(tmp, this.file); }
  get optIn() { return this.s.optIn; }
  setOptIn(on) { this.s.optIn = !!on; this.save(); }
  _trim() {
    for (const t of Object.values(this.s.threads)) if (t.msgs.length > MAX_THREAD_MSGS) t.msgs = t.msgs.slice(-MAX_THREAD_MSGS);
    const ids = Object.keys(this.s.threads).sort((a, b) => this.s.threads[b].updated - this.s.threads[a].updated);
    for (const id of ids.slice(MAX_THREADS)) delete this.s.threads[id];
    const live = new Set(Object.values(this.s.threads).flatMap((t) => t.msgs.map((m) => m.id)));
    this.s.own = this.s.own.filter((id) => live.has(id)).slice(-500);
  }
  // A message written on THIS device. pressed = the person pressed to talk here (this device may speak the reply).
  append(threadId, { role, text, pressed = false }) {
    if (!THREAD_RE.test(String(threadId))) throw new Error('bad_thread');
    const m = validMsg({ id: newId(), role, text: String(text || ''), ts: this.now(), from: this.selfId, ...(pressed ? { pressed: this.selfId } : {}) }, this.now());
    if (!m) throw new Error('bad_message');
    const t = this.s.threads[threadId] || (this.s.threads[threadId] = { id: threadId, updated: 0, msgs: [] });
    t.msgs.push(m); t.msgs.sort(byTime); t.updated = Math.max(t.updated, m.ts);
    this.s.own.push(m.id); this._trim(); this.save();
    return m;
  }
  // Messages from a peer: validated, deduped by id, capped. Returns the new ones.
  merge(threadId, msgs) {
    if (!THREAD_RE.test(String(threadId)) || !Array.isArray(msgs)) return [];
    const now = this.now(); const fresh = [];
    const t = this.s.threads[threadId] || { id: threadId, updated: 0, msgs: [] };
    const have = new Set(t.msgs.map((m) => m.id));
    for (const raw of msgs.slice(0, MAX_PUSH_MSGS)) {
      const m = validMsg(raw, now);
      if (!m || have.has(m.id)) continue;
      have.add(m.id); t.msgs.push(m); fresh.push(m); t.updated = Math.max(t.updated, m.ts);
    }
    if (fresh.length) { t.msgs.sort(byTime); this.s.threads[threadId] = t; this._trim(); this.save(); }
    return fresh;
  }
  thread(id) { const t = this.s.threads[id]; return t ? { id: t.id, updated: t.updated, msgs: t.msgs.map((m) => ({ ...m })) } : null; }
  // Threads whose latest message came from another device: the "Continue from <device>" list.
  continueList(nameOf = (id) => id) {
    return Object.values(this.s.threads).map((t) => ({ t, last: t.msgs[t.msgs.length - 1] }))
      .filter((x) => x.last && x.last.from !== this.selfId)
      .sort((a, b) => b.t.updated - a.t.updated)
      .map(({ t, last }) => ({ threadId: t.id, deviceId: last.from, deviceName: nameOf(last.from), updated: t.updated, preview: last.text.slice(0, 120) }));
  }
  // Only a message written here, where the person pressed to talk here, is read aloud; never in Game Mode.
  shouldSpeak(msgId, gameMode) {
    if (gameMode) return false;
    if (!this.s.own.includes(msgId)) return false;
    for (const t of Object.values(this.s.threads)) { const m = t.msgs.find((x) => x.id === msgId); if (m) return m.pressed === this.selfId && m.role === 'assistant' ? true : false; }
    return false;
  }
  wipe() { this.s.threads = {}; this.s.own = []; this.save(); }
}

// Wire: {t:'convo-push', thread, msgs} -> {t:'convo-ok', n} | {t:'convo-no', code}; {t:'convo-wipe'} -> {t:'convo-ok'}.
const bytesOk = (o) => Buffer.byteLength(JSON.stringify(o)) <= MAX_PUSH_BYTES;

module.exports = { Conversations, validMsg, bytesOk, MAX_TEXT, MAX_PUSH_MSGS, MAX_PUSH_BYTES, MAX_THREAD_MSGS, MAX_THREADS };
