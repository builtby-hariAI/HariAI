// Built by Hari - MIT License
// Fake whisper-cli: checks args, prints canned output like the real tool with -nt.
const fs = require('node:fs');
const a = process.argv.slice(2);
const get = (f) => a[a.indexOf(f) + 1];
const mode = process.env.FAKE_MODE || '';
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'fail') { console.error('boom: bad model'); process.exit(3); }
else {
  const wav = get('-f');
  if (!fs.existsSync(get('-m')) || !wav || fs.readFileSync(wav).subarray(0, 4).toString() !== 'RIFF') { console.error('bad args'); process.exit(2); }
  console.log('[00:00:00.000 --> 00:00:02.000]   Hello   from the fake whisper. [BLANK_AUDIO]');
}
