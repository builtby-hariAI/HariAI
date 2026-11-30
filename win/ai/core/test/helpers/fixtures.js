// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEngine } = require('../../src/engine');

/** In-memory fake platform that records calls and "trashes" into a temp folder. */
function fakePlatform(home) {
  const calls = [];
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-bin-'));
  return {
    calls, id: 'fake',
    async openApp(name) { calls.push(['openApp', name]); return { undo: null }; },
    async openFile(p) { calls.push(['openFile', p]); },
    async frontmostApp() { return 'Notepad'; },
    async findFiles({ query }) { return { files: fs.readdirSync(home).filter((f) => f.includes(query)).map((f) => ({ path: path.join(home, f), size: 0, isDir: false })), truncated: false }; },
    trash: {
      async moveToTrash(p) { const h = path.join(bin, `${Date.now()}-${path.basename(p)}`); fs.renameSync(p, h); return { handle: h }; },
      async restore(p, h) { fs.renameSync(h, p); },
    },
  };
}

function setup(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hari-core-'));
  const home = path.join(root, 'home');
  const data = path.join(root, 'data');
  fs.mkdirSync(home);
  const platform = fakePlatform(home);
  let gm = false;
  const gameMode = { isOn: () => gm, set: (v) => { gm = v; } };
  const engine = createEngine({ dataDir: data, roots: [home], platform, gameMode, userName: 'Sam', model: 'mock:1b', ...extra });
  return { root, home, data, platform, gameMode, engine, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

async function collect(gen) { const out = []; for await (const e of gen) out.push(e); return out; }
module.exports = { setup, collect, fakePlatform };
