// Built by Hari - MIT License
'use strict';
/**
 * The bridge between the MCP child process (started by claude) and the app. The app listens on 127.0.0.1 only.
 * Every chat request opens a session with its own random token; the token fixes the origin (this PC or another device),
 * so the child cannot claim a different one. Messages are one JSON object per line: {op:'hello',token} first, then {id,op:'list'|'call',...}.
 */
const net = require('node:net');
const crypto = require('node:crypto');

function createBroker({ gate }) {
  const sessions = new Map(); // token -> gate session
  let server = null; let port = 0;

  function onConn(sock) {
    let session = null; let buf = '';
    sock.setEncoding('utf8');
    const reply = (o) => { try { sock.write(JSON.stringify(o) + '\n'); } catch { /* gone */ } };
    const timer = setTimeout(() => { if (!session) sock.destroy(); }, 5000); if (timer.unref) timer.unref();
    sock.on('error', () => {});
    sock.on('data', (c) => {
      buf += c;
      if (buf.length > 100000) { sock.destroy(); return; }
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { sock.destroy(); return; }
        if (!m || typeof m !== 'object') { sock.destroy(); return; }
        if (!session) {
          const s = m.op === 'hello' && typeof m.token === 'string' ? sessions.get(m.token) : null;
          if (!s) { sock.destroy(); return; }
          session = s; clearTimeout(timer); reply({ op: 'hello', ok: true });
        } else if (m.op === 'list') reply({ id: m.id, tools: gate.list() });
        else if (m.op === 'call') session.call(String(m.name), m.args).then((r) => reply({ id: m.id, r }), (e) => reply({ id: m.id, r: { ok: false, error: String(e.message || e) } }));
        else reply({ id: m.id, r: { ok: false, error: 'bad request' } });
      }
    });
  }
  return {
    async start() {
      if (server) return port;
      server = net.createServer(onConn);
      await new Promise((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', res); });
      server.unref(); // never keeps the app (or a test run) alive
      port = server.address().port;
      return port;
    },
    /** @returns {{token:string, port:number, close:()=>void}} */
    open(origin) {
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, gate.session(origin));
      return { token, port, close: () => sessions.delete(token) };
    },
    async stop() { sessions.clear(); if (server) await new Promise((r) => server.close(r)); server = null; },
  };
}

/** Child side: the same {list, call} shape as the gate, over the bridge. */
function connectBridge({ port, token }) {
  const sock = net.connect(port, '127.0.0.1');
  let buf = ''; let seq = 0; const waiting = new Map();
  const ready = new Promise((res, rej) => { waiting.set('hello', { res, rej }); sock.once('error', rej); });
  ready.catch(() => {});
  sock.setEncoding('utf8');
  sock.write(JSON.stringify({ op: 'hello', token }) + '\n');
  sock.on('data', (c) => {
    buf += c; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      let m; try { m = JSON.parse(buf.slice(0, i)); } catch { m = null; } buf = buf.slice(i + 1);
      if (!m) continue;
      const key = m.op === 'hello' ? 'hello' : m.id; const w = waiting.get(key);
      if (w) { waiting.delete(key); w.res(m); }
    }
  });
  sock.on('close', () => { for (const w of waiting.values()) w.rej(new Error('HariAI closed the connection')); waiting.clear(); });
  const rpc = async (o) => { await ready; const id = ++seq; return new Promise((res, rej) => { waiting.set(id, { res, rej }); sock.write(JSON.stringify({ ...o, id }) + '\n'); }); };
  return {
    list: async () => (await rpc({ op: 'list' })).tools,
    call: async (name, args) => (await rpc({ op: 'call', name, args })).r,
    close: () => sock.destroy(),
  };
}
module.exports = { createBroker, connectBridge };
