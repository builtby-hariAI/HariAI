// Built by Hari - MIT License
'use strict';
const http = require('node:http');
const { EventEmitter } = require('node:events');

/**
 * Mock Ollama on a random 127.0.0.1 port. `reply` is the chat text. Records every request path.
 * Failure modes for /api/chat (friend local-AI tests): chatStatus + chatBody = an HTTP error reply; streamError = an {"error"} line after
 * the first word; dropMidChat = the connection is cut after the first word; hangMs = no reply bytes for that long (the default: none).
 * delayMs = a slow first model load (silence, then the reply). A chat for a model not in `models` gets Ollama's 404 when strictModels is true.
 */
const pinned = (() => { try { const { buildCatalog, loadVerification } = require('../../../ai/models/src/catalog'); return Object.fromEntries(buildCatalog({ verification: loadVerification() }).map((r) => [r.id, r.digest])); } catch { return {}; } })();
async function startOllamaMock({ reply = 'Hello from the mock', models = ['mock:1b'], chatStatus = 0, chatBody = '', streamError = '', dropMidChat = false, hangMs = 0, strictModels = false, delayMs = 0 } = {}) {
  const seen = [];
  const bodies = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push(req.url);
      const json = body ? JSON.parse(body) : {};
      bodies.push(json);
      res.setHeader('content-type', 'application/x-ndjson');
      if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.0.0-mock' }));
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: models.map((name) => ({ name, digest: pinned[name] || '' })) }));
      if (req.url === '/api/generate') return res.end(JSON.stringify({ done: true }));
      if (req.url === '/api/show') return models.includes(json.model || json.name) ? res.end(JSON.stringify({ details: { family: 'mock' } })) : (res.statusCode = 404, res.end('{}'));
      if (req.url === '/api/pull') {
        if (json.model && !models.includes(json.model)) models.push(json.model); // the manager confirms the model through /api/show + /api/tags
        for (const c of [25, 50, 100]) res.write(JSON.stringify({ status: 'pulling', total: 100, completed: c }) + '\n');
        return res.end(JSON.stringify({ status: 'success' }) + '\n');
      }
      if (req.url === '/api/chat' && json.stream === false) return res.end(JSON.stringify({ message: { role: 'assistant', content: reply }, done: true }));
      if (req.url === '/api/chat') {
        (json.__t = json.messages);
        if (strictModels && !models.includes(json.model)) { res.statusCode = 404; return res.end(JSON.stringify({ error: `model "${json.model}" not found, try pulling it first` })); }
        if (chatStatus) { res.statusCode = chatStatus; return res.end(chatBody || JSON.stringify({ error: 'mock failure' })); }
        if (hangMs) { const t = setTimeout(() => { try { res.end(); } catch { /* closed */ } }, hangMs); req.on('close', () => clearTimeout(t)); res.on('close', () => clearTimeout(t)); return undefined; }
        const words = reply.match(/\S+\s*/g);
        if (streamError || dropMidChat) {
          res.write(JSON.stringify({ message: { role: 'assistant', content: words[0] }, done: false }) + '\n');
          if (streamError) { res.write(JSON.stringify({ error: streamError }) + '\n'); return res.end(); }
          return setTimeout(() => res.socket && res.socket.destroy(), 20);
        }
        const stream = () => {
          for (const w of words) res.write(JSON.stringify({ message: { role: 'assistant', content: w }, done: false }) + '\n');
          res.write(JSON.stringify({ message: { role: 'assistant', content: '' }, done: true }) + '\n');
          res.end();
        };
        if (delayMs) return setTimeout(stream, delayMs);   // a slow first model load: silence, then the reply
        return stream();
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`, seen, bodies,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}

/** A fake child process; `onKill` runs when it is killed. */
function fakeChild(onKill = () => {}) {
  const c = new EventEmitter();
  c.pid = 4242; c.killed = false;
  c.kill = () => { c.killed = true; onKill(); c.emit('exit', 0); };
  return c;
}
module.exports = { startOllamaMock, fakeChild };
