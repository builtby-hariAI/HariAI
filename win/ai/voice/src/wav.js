// Built by Hari - MIT License
'use strict';
// Minimal WAV helpers: 16 kHz mono PCM16 in/out, plus level (RMS) for the orb meter.

function pcm16ToWav(pcm, sampleRate = 16000, channels = 1) {
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** RMS level 0..1 of a PCM16LE buffer. */
function pcm16Level(buf) {
  const n = buf.length >> 1;
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) { const s = buf.readInt16LE(i * 2) / 32768; sum += s * s; }
  return Math.min(1, Math.sqrt(sum / n) * 2.5);
}

/** Synthetic sine tone as PCM16 (tests and mic check only, never real voice data). */
function sinePcm16(ms, hz = 440, sampleRate = 16000) {
  const n = Math.floor(sampleRate * ms / 1000);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * hz * i / sampleRate) * 12000), i * 2);
  return b;
}

module.exports = { pcm16ToWav, pcm16Level, sinePcm16 };
