// Built by Hari - MIT License
// Kokoro worker (runs as a child process of the voice engine). Needs the optional package `kokoro-js`
// (Apache-2.0; pulls onnxruntime-node + @huggingface/transformers), installed into the app data dir on demand:
//   node kokoro-worker.mjs   env: HARI_VOICE_MODULES (dir holding node_modules/kokoro-js), HARI_KOKORO_CACHE, HARI_KOKORO_DTYPE
// Protocol: see tts.js. Nothing is logged except errors; spoken text is never written anywhere but the temp WAV.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';

const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');

try {
  const base = process.env.HARI_VOICE_MODULES || process.cwd();
  const req = createRequire(path.join(base, 'noop.js'));
  const { KokoroTTS } = await import(pathToFileURL(req.resolve('kokoro-js')).href);
  if (process.env.HARI_KOKORO_CACHE) {
    const tf = await import(pathToFileURL(req.resolve('@huggingface/transformers')).href);
    const env = tf.env || (tf.default && tf.default.env);
    env.cacheDir = process.env.HARI_KOKORO_CACHE; // keep downloads out of node_modules
  }
  const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
    dtype: process.env.HARI_KOKORO_DTYPE || 'q8',
    device: 'cpu',
  });
  send({ type: 'ready' });
  readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.type !== 'speak') return;
    try {
      const audio = await tts.generate(m.text, { voice: m.voice || 'af_heart', speed: m.speed || 1 });
      fs.writeFileSync(m.out, Buffer.from(audio.toWav()));
      send({ id: m.id, type: 'done' });
    } catch (e) { send({ id: m.id, type: 'error', message: String(e && e.message || e) }); }
  }).on('close', () => process.exit(0));
} catch (e) {
  process.stderr.write(String(e && e.stack || e) + '\n');
  process.exit(1);
}
