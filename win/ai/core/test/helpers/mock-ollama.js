// Built by Hari - MIT License
'use strict';
const http = require('node:http');

/**
 * Mock Ollama server. `script` is a list of replies, one per /api/chat call:
 *   {text:'hi'}  or  {tool:{name, arguments}}  (arrays allowed for several calls)
 * After the script runs out it keeps replying with the last entry.
 */
async function startMock(script) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/api/tags') { res.end(JSON.stringify({ models: [{ name: 'mock:1b' }] })); return; }
      const json = JSON.parse(body || '{}');
      requests.push(json);
      const r = script[Math.min(n++, script.length - 1)];
      res.setHeader('content-type', 'application/x-ndjson');
      const send = (o) => res.write(JSON.stringify(o) + '\n');
      if (r.text) for (const w of r.text.match(/\S+\s*/g)) send({ message: { role: 'assistant', content: w }, done: false });
      const calls = r.tool ? [].concat(r.tool) : [];
      if (calls.length) send({ message: { role: 'assistant', content: '', tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) }, done: false });
      send({ message: { role: 'assistant', content: '' }, done: true });
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
module.exports = { startMock };
