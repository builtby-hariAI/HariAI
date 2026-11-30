// Built by Hari - MIT License
'use strict';
// Child process for lock.test.js: N locked read-modify-write cycles on counter.json.
const path = require('node:path');
const { withLock, readJson, writeJson } = require('../src');
(async () => {
  const [dir, n] = process.argv.slice(2);
  for (let i = 0; i < +n; i++) {
    await withLock(path.join(dir, '.lock'), async () => {
      const { data } = await readJson(path.join(dir, 'counter.json'), { platform: 'win32' });
      await writeJson(path.join(dir, 'counter.json'), { n: data.n + 1 });
    }, { waitMs: 30000, pollMs: 5 });
  }
})().catch((e) => { console.error(e); process.exit(1); });
