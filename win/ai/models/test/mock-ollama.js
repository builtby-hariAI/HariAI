// Built by Hari - MIT License
'use strict';
const http = require('node:http');

/**
 * Mock of Ollama's HTTP API for the model manager: /api/version, /api/tags, /api/show, /api/delete, and a streaming /api/pull
 * with Ollama-like resume (partial layer bytes survive between pulls). Real Ollama is never started in tests.
 *
 * opts.layers: [{digest, total}] layers of the model being pulled (default two layers, 1000 + 3000 bytes).
 * opts.plan(callIndex) -> {status?, dropAfter?, stallAfter?, error?, errorAt?, chunkBytes?, delayMs?, noSuccess?} per /api/pull call.
 */
async function startMock(opts = {}) {
  const layers = opts.layers || [{ digest: 'sha256:aaaa1111', total: 1000 }, { digest: 'sha256:bbbb2222', total: 3000 }];
  const partial = new Map(); // digest -> bytes already on "disk"
  const models = new Map(Object.entries(opts.models || {})); // name -> {size, digest}
  const log = []; // {method, url, body}
  let pulls = 0;
  const sockets = new Set();

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      let json = {};
      try { json = JSON.parse(body || '{}'); } catch { /* none */ }
      log.push({ method: req.method, url: req.url, body: json });
      const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/version') return send(200, { version: '0.0.0-mock' });
      if (req.url === '/api/tags') return send(200, { models: [...models].map(([name, m]) => ({ name, model: name, size: m.size, digest: m.digest })) });
      if (req.url === '/api/show') {
        if (opts.showFails) return send(opts.showFails, { error: 'boom' });
        return models.has(json.model) ? send(200, { details: { family: 'mock' }, modelfile: 'FROM mock' }) : send(404, { error: 'model not found' });
      }
      if (req.url === '/api/delete') {
        if (!models.has(json.model)) return send(404, { error: 'model not found' });
        models.delete(json.model); res.writeHead(200); return res.end();
      }
      if (req.url === '/api/pull') return pull(req, res, json);
      return send(404, { error: 'no route' });
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  async function pull(req, res, json) {
    const plan = (opts.plan && opts.plan(pulls)) || {};
    pulls++;
    if (plan.status) { res.writeHead(plan.status, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'refused' })); }
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    let closed = false; res.on('close', () => { closed = true; });
    let lines = 0;
    const out = (o) => new Promise((r) => {
      if (closed || res.destroyed) return r(false);
      lines++;
      res.write(JSON.stringify(o) + '\n', () => r(true));
    });
    const gate = async () => {
      if (plan.delayMs) await new Promise((r) => setTimeout(r, plan.delayMs));
      if (plan.dropAfter && lines >= plan.dropAfter) { res.destroy(); return false; }
      if (plan.stallAfter && lines >= plan.stallAfter) { await new Promise((r) => { const t = setInterval(() => { if (closed) { clearInterval(t); r(); } }, 20); }); return false; }
      if (plan.error && lines >= (plan.errorAt || 0)) { await out({ error: plan.error }); res.end(); return false; }
      return !closed;
    };
    await out({ status: 'pulling manifest' });
    const step = plan.chunkBytes || 500;
    for (const l of layers) {
      let done = partial.get(l.digest) || 0;
      await out({ status: `pulling ${l.digest.slice(7, 19)}`, digest: l.digest, total: l.total, completed: done });
      while (done < l.total) {
        if (!(await gate())) return;
        done = Math.min(l.total, done + step);
        partial.set(l.digest, done);
        await out({ status: `pulling ${l.digest.slice(7, 19)}`, digest: l.digest, total: l.total, completed: done });
      }
    }
    if (!(await gate())) return;
    await out({ status: 'verifying sha256 digest' });
    await out({ status: 'writing manifest' });
    models.set(json.model, { size: layers.reduce((a, l) => a + l.total, 0), digest: opts.digest !== undefined ? opts.digest : 'sha256:' + 'c'.repeat(64) });
    if (!plan.noSuccess) await out({ status: 'success' });
    res.end();
  }

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`, log, models, partial, get pulls() { return pulls; },
    count: (url) => log.filter((l) => l.url === url).length,
    close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(r); }),
  };
}
module.exports = { startMock };
