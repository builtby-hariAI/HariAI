// Built by Hari - MIT License
'use strict';
// Synthetic WAV fixtures (silence and tones only, never real voice) for the latency harness.
const fs = require('node:fs');
const path = require('node:path');
const { pcm16ToWav, sinePcm16 } = require('../../ai/voice/src/wav');

const CLIPS = {
  'silence-1s': () => Buffer.alloc(16000 * 2),
  'tone-2s': () => sinePcm16(2000, 440),
  'tone-5s': () => Buffer.concat([sinePcm16(2500, 330), Buffer.alloc(16000), sinePcm16(1500, 550)]),
};

/** Write every fixture clip into dir; returns {name: wavPath}. */
function writeFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const [name, make] of Object.entries(CLIPS)) {
    out[name] = path.join(dir, name + '.wav');
    fs.writeFileSync(out[name], pcm16ToWav(make()));
  }
  return out;
}

/** WAV file -> raw PCM16 (drops the 44-byte header the helper writes). */
const readPcm = (wavPath) => fs.readFileSync(wavPath).subarray(44);

module.exports = { writeFixtures, readPcm, CLIPS };
