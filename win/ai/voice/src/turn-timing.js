// Built by Hari - MIT License
'use strict';
// Voice-turn timing marks. Monotonic high-resolution clock; one JSON line per finished turn.
// Privacy: only stage names and millisecond numbers are ever recorded. No audio, no transcript, no reply text.
const fs = require('node:fs');
const { performance } = require('node:perf_hooks');

/** Mark names in turn order. */
const MARKS = ['press', 'mic_open', 'speech_end', 'transcript_ready', 'brain_request', 'first_token', 'brain_done', 'first_audio', 'done'];

/** Stages = gaps between two marks. `release_to_first_audio` is the headline number in SIRI-PLAN Gap A. */
const STAGES = [
  { name: 'press_to_mic', from: 'press', to: 'mic_open' },
  { name: 'release_to_text', from: 'speech_end', to: 'transcript_ready' },
  { name: 'text_to_request', from: 'transcript_ready', to: 'brain_request' },
  { name: 'request_to_first_token', from: 'brain_request', to: 'first_token' },
  { name: 'first_token_to_done', from: 'first_token', to: 'brain_done' },
  { name: 'brain_done_to_audio', from: 'brain_done', to: 'first_audio' },
  { name: 'release_to_first_audio', from: 'speech_end', to: 'first_audio' },
  { name: 'audio_to_done', from: 'first_audio', to: 'done' },
];

/** @param {Record<string,number>} marks ms since press @returns {Record<string,number>} */
function stagesOf(marks) {
  const out = {};
  for (const s of STAGES) if (marks[s.from] !== undefined && marks[s.to] !== undefined) out[s.name] = Math.round((marks[s.to] - marks[s.from]) * 100) / 100;
  return out;
}

class TurnTimer {
  /** @param {{file?:string, now?:()=>number, brain?:string}} o  file = JSONL path (omit for in-memory only) */
  constructor(o = {}) {
    this.file = o.file || null;
    this.now = o.now || (() => performance.now());
    this.brain = o.brain || null;
    this.turns = [];      // finished records, kept in memory (small numbers only)
    this.t0 = null; this.marks = null;
  }
  get active() { return this.marks !== null; }
  /** Start a turn; this is the `press` mark. A turn left open is dropped. */
  begin(meta = {}) { this.t0 = this.now(); this.marks = { press: 0 }; this.meta = meta; return this; }
  /** Record a mark once per turn (first call wins). Ignored when no turn is active or the name is unknown. */
  mark(name) {
    if (!this.marks || !MARKS.includes(name) || this.marks[name] !== undefined) return;
    this.marks[name] = Math.round((this.now() - this.t0) * 100) / 100;
  }
  /** Finish the turn: mark `done`, build the record, append it to the JSONL file. */
  end() {
    if (!this.marks) return null;
    this.mark('done');
    const rec = { v: 1, ts: Date.now(), brain: this.meta.brain || this.brain, marks: this.marks, stages: stagesOf(this.marks) };
    if (this.meta.label) rec.label = this.meta.label;
    this.marks = null;
    this.turns.push(rec);
    if (this.file) { try { fs.appendFileSync(this.file, JSON.stringify(rec) + '\n'); } catch { /* timing must never break a turn */ } }
    return rec;
  }
  /** Drop the open turn without recording it (cancelled by the user). */
  abort() { this.marks = null; }
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p / 100 * sorted.length) - 1));
  return sorted[i];
}

/** @param {{stages:Record<string,number>}[]} recs @returns {Record<string,{n:number,p50:number,p95:number,max:number}>} */
function summarize(recs) {
  const by = {};
  for (const r of recs) for (const [k, v] of Object.entries(r.stages || {})) (by[k] ||= []).push(v);
  const out = {};
  for (const s of STAGES) {
    const a = by[s.name]; if (!a) continue;
    a.sort((x, y) => x - y);
    out[s.name] = { n: a.length, p50: percentile(a, 50), p95: percentile(a, 95), max: a[a.length - 1] };
  }
  return out;
}

module.exports = { TurnTimer, MARKS, STAGES, stagesOf, summarize, percentile };
