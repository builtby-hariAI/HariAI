// Built by Hari - MIT License
'use strict';
// (from PC Manager scripts, adapted for HariAI)
// Local fake "GitHub Releases" for the update test. Serves ONE folder on 127.0.0.1 only (never another interface), exact file names only,
// with Range support. Every request is appended to a log file so the test can prove what the app did (and did not) ask for.
//   node scripts/fake-release-server.js <folder> <port> <logfile>
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const [dir, port, logFile] = process.argv.slice(2);
if (!dir || !port || !logFile) { console.error('usage: fake-release-server.js <folder> <port> <logfile>'); process.exit(2); }
const OK = /^(latest|beta)\.yml(\.sig)?$|^HariAI-Setup-[\w.-]+\.exe(\.blockmap)?$/;
const log = (m) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`);

http.createServer((req, res) => {
  const name = decodeURIComponent((req.url || '/').split('?')[0].replace(/^\//, ''));
  const file = path.join(dir, name);
  if (!OK.test(name) || !fs.existsSync(file)) { log(`${req.method} /${name} 404`); res.writeHead(404); return res.end(); }
  const size = fs.statSync(file).size;
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : size - 1;
    log(`${req.method} /${name} 206 ${a}-${b}`);
    res.writeHead(206, { 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1, 'accept-ranges': 'bytes' });
    return fs.createReadStream(file, { start: a, end: b }).pipe(res);
  }
  log(`${req.method} /${name} 200`);
  res.writeHead(200, { 'content-length': size, 'accept-ranges': 'bytes' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}).listen(Number(port), '127.0.0.1', () => log(`listening 127.0.0.1:${port} serving ${dir}`));
