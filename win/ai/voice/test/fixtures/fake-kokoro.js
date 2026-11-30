// Built by Hari - MIT License
// Fake Kokoro worker speaking the JSON-lines protocol. FAKE_MODE=noready exits at start, =fail errors every speak.
const fs = require('node:fs');
const readline = require('node:readline');
const { pcm16ToWav, sinePcm16 } = require('../../src/wav');
if (process.env.FAKE_MODE === 'noready') process.exit(1);
console.log(JSON.stringify({ type: 'ready' }));
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (process.env.FAKE_MODE === 'fail') return console.log(JSON.stringify({ id: m.id, type: 'error', message: 'nope' }));
  fs.writeFileSync(m.out, Buffer.concat([pcm16ToWav(sinePcm16(100)), Buffer.from('voice=' + m.voice)]));
  console.log(JSON.stringify({ id: m.id, type: 'done' }));
}).on('close', () => process.exit(0));
