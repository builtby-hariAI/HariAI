// Built by Hari - MIT License
'use strict';
// Sentence-by-sentence speech out. Brain tokens go into a SentenceSplitter; each finished sentence is synthesized and
// played in order while the brain is still writing. One sentence is synthesized ahead of the one playing, never more
// than one sound at a time, and cancel() is synchronous: playback is told to stop before it returns.
const { EventEmitter } = require('node:events');

const ABBR = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'eg', 'ie', 'e.g', 'i.e', 'no', 'fig', 'approx',
  'inc', 'ltd', 'co', 'u.s', 'a.m', 'p.m', 'mt', 'gen', 'col', 'lt', 'sgt', 'capt', 'rev', 'hon', 'cf', 'al']);
const CODE_NOTE = 'There is a code block on screen.';

/** Turn one raw sentence of markdown into plain speakable text ('' when there is nothing to say). */
function cleanForSpeech(s) {
  const t = String(s)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*>+\s*/, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/(\*\*|__|\*|~~)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}

/**
 * Incremental splitter. push(text) returns finished sentences (cleaned); flush() returns the rest.
 * Skips fenced code blocks (one short note instead); keeps "Dr. Smith", "3.5", "e.g.", "1." list markers together.
 */
class SentenceSplitter {
  constructor({ maxLen = 280 } = {}) { this.maxLen = maxLen; this.buf = ''; this.inCode = false; this.carry = ''; }

  push(text) {
    const out = [];
    let s = this.carry + String(text); this.carry = '';
    for (;;) {
      const i = s.indexOf('```');
      if (i < 0) break;
      if (!this.inCode) {
        this.buf += s.slice(0, i); this._drain(out, true); out.push(CODE_NOTE);
        this.inCode = true;
      } else this.inCode = false;
      s = s.slice(i + 3);
    }
    const hold = /`{1,2}$/.exec(s); // a fence can be split across tokens
    if (hold) { this.carry = hold[0]; s = s.slice(0, -hold[0].length); }
    if (!this.inCode) { this.buf += s; this._drain(out, false); }
    return out;
  }

  flush() {
    const out = [];
    if (this.carry && !this.inCode) this.buf += this.carry;
    this.carry = '';
    this._drain(out, true);
    this.inCode = false;
    return out;
  }

  _emit(out, raw) { const c = cleanForSpeech(raw); if (c) out.push(c); }

  _drain(out, final) {
    for (;;) {
      const cut = this._boundary();
      if (cut < 0) break;
      this._emit(out, this.buf.slice(0, cut)); this.buf = this.buf.slice(cut);
    }
    if (final) { this._emit(out, this.buf); this.buf = ''; }
  }

  /** Index just after the first complete sentence in buf, or -1 when more text is needed. */
  _boundary() {
    const b = this.buf;
    for (let i = 0; i < b.length; i++) {
      const c = b[i];
      if (c === '\n') { if (b.slice(0, i).trim()) return i + 1; continue; }
      if (c !== '.' && c !== '!' && c !== '?') continue;
      let j = i + 1;
      while (j < b.length && /[.!?"')\]*_]/.test(b[j])) j++;
      if (j >= b.length) return -1; // wait for what follows
      if (!/\s/.test(b[j])) { i = j - 1; continue; } // 3.5, a.b, file.txt
      if (c === '.' || b[j - 1] === '.') {
        const before = b.slice(0, i + 1);
        const m = /([A-Za-z.]+|\d+)\.$/.exec(before);
        const word = m ? m[1].toLowerCase() : '';
        if (word && (ABBR.has(word) || ABBR.has(word.replace(/\.$/, '')))) { i = j - 1; continue; }
        if (/(^|\s)[A-Za-z]\.$/.test(before)) { i = j - 1; continue; } // initials: "J. Smith"
        if (/(^|\n)\s*\d+\.$/.test(before)) { i = j - 1; continue; } // "1. item"
        let k = j; while (k < b.length && /\s/.test(b[k])) k++;
        if (k >= b.length) return -1; // next word is not here yet
        if (/[a-z]/.test(b[k]) && !/\n/.test(b.slice(j, k))) { i = j - 1; continue; } // "etc. and" keeps going
      }
      return j;
    }
    if (b.length > this.maxLen) { // no punctuation for a long time: cut at the last comma or space
      const cut = Math.max(b.lastIndexOf(', ', this.maxLen), b.lastIndexOf(' ', this.maxLen));
      return cut > 40 ? cut + 1 : -1;
    }
    return -1;
  }
}

/**
 * Ordered speech queue.
 * @param {object} o
 * @param {(text:string,o:{signal:AbortSignal})=>Promise<any>} o.synth  text -> audio (whatever the player takes)
 * @param {{play:(audio:any,o:{signal:AbortSignal})=>Promise<void>, stop?:()=>void}} o.player
 * @param {number} [o.maxQueue]  sentences waiting at once; extra text is joined onto the last waiting one
 * @param {number} [o.maxChars]  total spoken per reply; the rest is dropped
 * @param {()=>void} [o.onCancel] e.g. abort the brain request
 * Events: 'first-audio', 'sentence' (text), 'done', 'cancelled', 'error'.
 */
class SpeechStream extends EventEmitter {
  constructor({ synth, player, maxQueue = 6, maxChars = 2500, onCancel, now = () => Date.now() } = {}) {
    super();
    Object.assign(this, { synth, player, maxQueue, maxChars, onCancel, now });
    this.splitter = new SentenceSplitter();
    this.items = [];
    this.ac = new AbortController();
    this.state = 'open'; // open | ended | cancelled | done
    this.spoken = 0; this.chars = 0; this.dropped = 0;
    this.firstAudioAt = null;
    this._running = false;
    this.finished = new Promise((res) => { this._finish = res; });
  }

  get active() { return this.state === 'open' || this.state === 'ended'; }

  /** Feed brain text (any chunk size). */
  feed(text) { if (this.state === 'open') this._add(this.splitter.push(text)); }

  /** The brain finished: speak what is left, then 'done'. */
  end() {
    if (this.state !== 'open') return;
    const rest = this.splitter.flush();
    this.state = 'ended';
    this._add(rest);
    this._run();
  }

  _add(sentences) {
    for (const s of sentences) {
      if (this.chars + s.length > this.maxChars) { this.dropped++; continue; }
      this.chars += s.length;
      const last = this.items[this.items.length - 1];
      if (this.items.length >= this.maxQueue && last && !last.started) last.text += ' ' + s;
      else this.items.push({ text: s, started: false, p: null });
    }
    this._run();
  }

  _start(it) {
    if (it.started) return;
    it.started = true;
    const signal = this.ac.signal;
    it.p = Promise.resolve().then(() => this.synth(it.text, { signal }));
    it.p.catch(() => {});
  }

  async _run() {
    if (this._running || !this.active) return;
    this._running = true;
    const signal = this.ac.signal;
    try {
      while (this.items.length && !signal.aborted) {
        const it = this.items[0];
        this._start(it);
        if (this.items[1]) this._start(this.items[1]); // synthesize one ahead while this one plays
        const audio = await it.p;
        if (signal.aborted) return;
        this.items.shift();
        if (this.firstAudioAt === null) { this.firstAudioAt = this.now(); this.emit('first-audio', this.firstAudioAt); }
        this.emit('sentence', it.text);
        await this.player.play(audio, { signal });
        if (signal.aborted) return;
        this.spoken++;
      }
      if (this.state === 'ended' && !this.items.length) {
        this.state = 'done'; this._finish({ spoken: this.spoken, dropped: this.dropped }); this.emit('done');
      }
    } catch (e) {
      if (!signal.aborted) { this.cancel(); this.emit('error', e); }
    } finally {
      this._running = false;
      if (!signal.aborted && this.active && this.items.length) this._run(); // sentences arrived while the last one finished
    }
  }

  /** Stop now. Synchronous: playback is told to stop before this returns. Safe to call twice. */
  cancel() {
    if (!this.active) return;
    this.state = 'cancelled';
    this.items = [];
    this.ac.abort();
    try { if (this.player.stop) this.player.stop(); } catch { /* already stopped */ }
    try { if (this.onCancel) this.onCancel(); } catch { /* ignore */ }
    this._finish({ spoken: this.spoken, dropped: this.dropped, cancelled: true });
    this.emit('cancelled');
  }
}

/**
 * Speak a brain stream (events {type:'token',text} | {type:'done'} | {type:'error'}) as it arrives.
 * Stops reading as soon as the speech stream is cancelled. Resolves when the text is handed over (not when speech ends).
 */
async function pipeBrain(stream, events) {
  try {
    for await (const ev of events) {
      if (!stream.active) break;
      if (ev.type === 'token') stream.feed(ev.text);
      else if (ev.type === 'error' || ev.type === 'done') break;
    }
  } finally { stream.end(); }
}

module.exports = { SentenceSplitter, SpeechStream, pipeBrain, cleanForSpeech, CODE_NOTE };
