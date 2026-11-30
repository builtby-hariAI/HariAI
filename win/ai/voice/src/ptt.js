// Built by Hari - MIT License
'use strict';
// Push-to-talk session: renderer streams 16 kHz PCM16 chunks to main; this collects them and emits level events.
const { EventEmitter } = require('node:events');
const { pcm16Level } = require('./wav');

const SAMPLE_RATE = 16000;

class PushToTalk extends EventEmitter {
  /** @param {{maxSeconds?:number, minMs?:number}} o */
  constructor(o = {}) {
    super();
    this.maxBytes = (o.maxSeconds ?? 60) * SAMPLE_RATE * 2;
    this.minBytes = Math.round((o.minMs ?? 250) * SAMPLE_RATE * 2 / 1000);
    this.chunks = [];
    this.bytes = 0;
    this.recording = false;
  }
  start() {
    if (this.recording) return;
    this.chunks = []; this.bytes = 0; this.recording = true;
    this.emit('start');
  }
  /** Feed a PCM16LE chunk (Buffer / Uint8Array / ArrayBuffer). Ignored when not recording. */
  push(chunk) {
    if (!this.recording) return;
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer ? chunk.buffer : chunk, chunk.byteOffset || 0, chunk.byteLength);
    if (this.bytes + b.length > this.maxBytes) { this.emit('limit'); this.stop(); return; }
    this.chunks.push(b); this.bytes += b.length;
    this.emit('level', pcm16Level(b));
  }
  /** @returns {Buffer|null} the utterance, or null when too short to be speech. */
  stop() {
    if (!this.recording) return null;
    this.recording = false;
    const pcm = Buffer.concat(this.chunks);
    this.chunks = []; this.bytes = 0;
    this.emit('level', 0);
    this.emit('stop');
    return pcm.length >= this.minBytes ? pcm : null;
  }
  cancel() {
    if (!this.recording) return;
    this.recording = false; this.chunks = []; this.bytes = 0;
    this.emit('level', 0);
    this.emit('cancel');
  }
}

module.exports = { PushToTalk, SAMPLE_RATE };
