// Built by Hari - MIT License
'use strict';
// Fake PC Manager local API for the update test. LOCAL ONLY: listens on 127.0.0.1, answers GET /v1/game_mode with {active, since}
// and nothing else. "Game Mode on" = the flag file exists. It writes api.json + api.token into the discovery folder exactly like PC Manager,
// so HariAI's real PcManagerLink (electron/pcm.js) finds it: no test-only code path inside the app.
//   node scripts/fake-pcm-api.js <discoveryDir> <flagFile> <port> <logfile>
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const [dir, flag, port, logFile] = process.argv.slice(2);
if (!dir || !flag || !port || !logFile) { console.error('usage: fake-pcm-api.js <discoveryDir> <flagFile> <port> <logfile>'); process.exit(2); }
const token = crypto.randomBytes(16).toString('hex');
const log = (m) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`);

http.createServer((req, res) => {
  const ok = req.headers.authorization === `Bearer ${token}`;
  if (!ok || req.method !== 'GET' || (req.url || '').split('?')[0] !== '/v1/game_mode') { log(`${req.method} ${req.url} ${ok ? 404 : 401}`); res.writeHead(ok ? 404 : 401); return res.end(); }
  const active = fs.existsSync(flag);
  log(`GET /v1/game_mode 200 active=${active}`);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ active, since: active ? fs.readFileSync(flag, 'utf8').trim() : null }));
}).listen(Number(port), '127.0.0.1', () => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'api.token'), token);
  fs.writeFileSync(path.join(dir, 'api.json'), JSON.stringify({ host: '127.0.0.1', port: Number(port), pid: process.pid, tokenPath: path.join(dir, 'api.token') }));
  log(`listening 127.0.0.1:${port}`);
});
