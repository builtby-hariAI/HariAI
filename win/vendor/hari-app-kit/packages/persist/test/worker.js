// Built by Hari - MIT License
'use strict';
// Child process for lock.test.js: N locked read-modify-write cycles on counter.json.
// argv: dir, cycles, goFile. It waits (bounded) for the go file so all workers start contending together.
const fs = require('node:fs');
const path = require('node:path');
const { withLock, readJson, writeJson } = require('../src');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const [dir, n, go] = process.argv.slice(2);
  if (go) { const t0 = Date.now(); while (!fs.existsSync(go)) { if (Date.now() - t0 > 60000) throw new Error('go file never appeared'); await sleep(5); } }
  for (let i = 0; i < +n; i++) {
    await withLock(path.join(dir, '.lock'), async () => {
      const { data } = await readJson(path.join(dir, 'counter.json'), { platform: 'win32' });
      await writeJson(path.join(dir, 'counter.json'), { n: data.n + 1 });
    }, { waitMs: 180000, pollMs: 5 });
  }
})().catch((e) => { console.error(e); process.exit(1); });
