// Built by Hari - MIT License
'use strict';
// TODO(kit): the generic loopback-server base (token, auth, routing) will move to hari-app-kit packages/local-api-base;
// this copy stays here until then. Notes and memory routes stay in HariAI.
// HariAI local API v1: read-only-by-default HTTP on 127.0.0.1 with a per-install bearer token.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const mem = require('./memory');
const notes = require('./notes');

const API_VERSION = 1;
const MAX_BODY = 16 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function restrictToOwner(file, isDir) {
  try {
    if (process.platform === 'win32') {
      execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:${isDir ? '(OI)(CI)F' : 'F'}`], { stdio: 'ignore' });
    } else fs.chmodSync(file, isDir ? 0o700 : 0o600);
  } catch { /* best effort; the token is still random and loopback-only */ }
}

function ensureToken(dataDir, { rotate = false } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'local-api.token');
  if (!rotate) {
    try {
      const t = fs.readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(t)) return { token: t, tokenPath: file };
    } catch { /* create below */ }
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, token + '\n', { mode: 0o600 });
  restrictToOwner(file, false);
  return { token, tokenPath: file };
}

function createLocalApi(opts) {
  const { dataDir, memoryPath, notesDir, getSystemStats, getGameMode,
    port = 0, allowWrite = false, appVersion = '0.0.0' } = opts;
  if (!dataDir) throw new Error('dataDir is required');
  const { token, tokenPath } = ensureToken(dataDir);
  const tokenHash = crypto.createHash('sha256').update(token).digest();
  const discoveryPath = path.join(dataDir, 'local-api.json');
  let server = null;
  let boundPort = null;

  const send = (res, code, body, type = 'application/json; charset=utf-8') => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(code, {
      'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Length': Buffer.byteLength(data),
    });
    res.end(data);
  };
  const err = (res, code, error, extra) => send(res, code, { error, ...extra });

  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

  const authorized = (req) => {
    const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '');
    if (!m) return false;
    return crypto.timingSafeEqual(crypto.createHash('sha256').update(m[1]).digest(), tokenHash);
  };

  async function handle(req, res) {
    if (!LOOPBACK.has(req.socket.remoteAddress)) return err(res, 403, 'loopback_only');
    // DNS-rebinding guard: only accept our own literal host names.
    const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return err(res, 403, 'bad_host');
    // CORS is off: browsers send Origin on cross-site requests, so refuse any.
    if (req.headers.origin) return err(res, 403, 'cors_not_allowed');
    if (!authorized(req)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return err(res, 401, 'unauthorized');
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = url.pathname;

    if (route === '/v1' || route === '/v1/') {
      return send(res, 200, { api: 'hariai-local', apiVersion: API_VERSION, appVersion, readOnly: !allowWrite,
        endpoints: ['/v1/system_stats', '/v1/memory', '/v1/notes', '/v1/game_mode'] });
    }
    if (route === '/v1/memory' && req.method === 'POST') {
      if (!allowWrite) return err(res, 403, 'read_only');
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return err(res, 415, 'json_required');
      let entry;
      try { entry = JSON.parse(await readBody(req)); } catch (e) {
        return err(res, e.code === 413 ? 413 : 400, e.code === 413 ? 'body_too_large' : 'bad_json');
      }
      entry = { fact: entry && entry.fact, source: entry && entry.source, date: (entry && entry.date) || new Date().toISOString().slice(0, 10) };
      const problem = mem.validateEntry(entry);
      if (problem) return err(res, 400, 'invalid_entry', { detail: problem });
      mem.appendMemory(memoryPath, entry);
      return send(res, 201, { ok: true, entry });
    }
    if (req.method !== 'GET') return err(res, 405, 'method_not_allowed');

    switch (route) {
      case '/v1/system_stats': {
        if (!getSystemStats) return err(res, 503, 'unavailable');
        const s = await getSystemStats();
        return s ? send(res, 200, s) : err(res, 503, 'unavailable');
      }
      case '/v1/memory': {
        if (!memoryPath) return err(res, 503, 'unavailable');
        const { entries } = mem.parseMemory(mem.readMemoryFile(memoryPath));
        return send(res, 200, { count: entries.length, entries });
      }
      case '/v1/notes': {
        if (!notesDir) return err(res, 503, 'unavailable');
        const p = url.searchParams.get('path');
        if (p === null) {
          return send(res, 200, { notes: notes.listNotes(notesDir).map((n) => ({ path: n.path, size: n.size, modified: new Date(n.mtimeMs).toISOString() })) });
        }
        const text = notes.readNote(notesDir, p);
        return text === null ? err(res, 404, 'not_found') : send(res, 200, { path: p, content: text });
      }
      case '/v1/game_mode': {
        if (!getGameMode) return err(res, 503, 'unavailable');
        const g = await getGameMode();
        const active = typeof g === 'object' && g !== null ? Boolean(g.active) : Boolean(g);
        return send(res, 200, { active, since: (g && g.since) || null });
      }
      default: return err(res, 404, 'not_found');
    }
  }

  return {
    tokenPath, discoveryPath,
    get port() { return boundPort; },
    get token() { return token; },
    start() {
      return new Promise((resolve, reject) => {
        server = http.createServer({ maxHeaderSize: 8192 }, (req, res) => {
          handle(req, res).catch(() => { if (!res.headersSent) err(res, 500, 'internal_error'); else res.destroy(); });
        });
        server.headersTimeout = 10000; server.requestTimeout = 10000; server.keepAliveTimeout = 2000;
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          boundPort = server.address().port;
          const disc = { apiVersion: API_VERSION, host: '127.0.0.1', port: boundPort, tokenPath, pid: process.pid };
          fs.writeFileSync(discoveryPath, JSON.stringify(disc, null, 2) + '\n');
          restrictToOwner(discoveryPath, false);
          resolve(boundPort);
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        try { fs.unlinkSync(discoveryPath); } catch { /* already gone */ }
        if (!server) return resolve();
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}

module.exports = { createLocalApi, ensureToken, API_VERSION };
