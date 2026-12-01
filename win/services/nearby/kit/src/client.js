// Built by Hari - MIT License
'use strict';
// Sender side of LocalSend v2: register/probe, prepare-upload, upload, cancel.
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const P = require('./protocol');
const { fingerprintOfDer, normFp } = require('./cert');

// Low-level JSON request. For https the peer's certificate fingerprint is checked against
// `peer.fingerprint` when we know it (self-signed certs: the fingerprint IS the identity).
function request(peer, method, pathAndQuery, { body, stream, headers = {}, signal, timeout = 15000, identity } = {}) {
  return new Promise((resolve, reject) => {
    // HTTPS only. A peer record claiming protocol 'http' (e.g. from an announce) is never followed.
    if (peer.protocol === 'http') return reject(Object.assign(new Error('plain_http_refused'), { code: 'plain_http_refused' }));
    const lib = https;
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const h = { ...headers };
    if (data) { h['content-type'] = 'application/json'; h['content-length'] = data.length; }
    const req = lib.request({
      host: peer.address, port: peer.port, method, path: pathAndQuery, headers: h, rejectUnauthorized: false, signal,
      timeout: timeout || undefined,
      // Current LocalSend apps require the client to present its own (self-signed) certificate too.
      agent: false, ...(identity ? { cert: identity.cert, key: identity.key } : {}),
    }, (res) => {
      if (peer.fingerprint && peer.verifyFingerprint !== false) {
        const cert = res.socket.getPeerCertificate && res.socket.getPeerCertificate(true);
        const got = cert && cert.raw ? fingerprintOfDer(cert.raw) : null;
        if (got && normFp(got) !== normFp(peer.fingerprint)) {
          res.destroy(); return reject(Object.assign(new Error('fingerprint_mismatch'), { code: 'fingerprint_mismatch' }));
        }
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
        resolve({ status: res.statusCode, json, text });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (stream && typeof stream.pause === 'function') stream.pause(); // callers may already listen for 'data': hold the bytes until the identity is confirmed
    const start = () => { if (stream) { stream.on('error', (e) => req.destroy(e)); stream.pipe(req); } else req.end(data); };
    if (!peer.fingerprint || peer.verifyFingerprint === false) return start();
    // Identity first: nothing (PIN, file names, body) is written until the certificate the peer presented in the TLS
    // handshake matches the fingerprint we expect. The request headers are only flushed by the first write below.
    req.once('socket', (sock) => {
      const go = () => {
        const cert = sock.getPeerCertificate && sock.getPeerCertificate(true);
        const got = cert && cert.raw ? fingerprintOfDer(cert.raw) : null;
        if (!got || normFp(got) !== normFp(peer.fingerprint)) return req.destroy(Object.assign(new Error('fingerprint_mismatch'), { code: 'fingerprint_mismatch' }));
        start();
      };
      if (sock.connecting === false && sock.encrypted && !sock.secureConnecting && sock.getPeerCertificate && sock.getPeerCertificate().raw) go();
      else sock.once('secureConnect', go);
    });
  });
}

// POST /register: two-way discovery. Returns the peer's info (normalised) or null.
async function register(peer, myInfo, opts = {}) {
  const r = await request({ ...peer, verifyFingerprint: false }, 'POST', `${P.API}/register`, { body: myInfo, timeout: 3000, ...opts });
  if (r.status !== 200) return null;
  const info = P.parseInfo(r.json);
  return info ? { ...info, address: peer.address, port: peer.port, protocol: 'https' } : null;
}

// Resolve a "send" item to { name, size, open(), sha256() }.
async function describe(item) {
  if (typeof item === 'string') {
    const st = await fs.promises.stat(item);
    if (!st.isFile()) throw new Error(`not_a_file: ${path.basename(item)}`);
    return { name: path.basename(item), size: st.size, open: () => fs.createReadStream(item), modified: st.mtime };
  }
  if (item && Buffer.isBuffer(item.data)) {
    return { name: item.name, size: item.data.length, open: () => require('node:stream').Readable.from([item.data]) };
  }
  if (item && typeof item.stream === 'function' && Number.isInteger(item.size)) return { name: item.name, size: item.size, open: item.stream };
  throw new Error('bad_file_item');
}

async function hashOf(d) {
  const h = crypto.createHash('sha256');
  for await (const c of d.open()) h.update(c);
  return h.digest('hex');
}

// send(files, peer, { myInfo, pin, signal, onProgress }) -> { sessionId, sent: [names], skipped: [names] }
async function sendFiles(files, peer, { myInfo, pin, signal, onProgress = () => {}, alias, identity } = {}) {
  const items = await Promise.all(files.map(describe));
  if (items.length === 0) throw new Error('no_files');
  const meta = [];
  for (const d of items) {
    meta.push({ d, id: P.randomId(8), fileName: d.name, size: d.size, fileType: P.mimeFor(d.name), sha256: await hashOf(d) });
  }
  const q = pin ? `?pin=${encodeURIComponent(pin)}` : '';
  // The receiver may hold this request open while its user decides: no timeout here (abort with `signal`).
  const prep = await request(peer, 'POST', `${P.API}/prepare-upload${q}`, { body: P.buildPrepareUpload(myInfo, meta), signal, timeout: 0, identity });
  if (prep.status === 204) return { sessionId: null, sent: [], skipped: [], nothingToDo: true };
  if (prep.status !== 200 || !prep.json || !prep.json.sessionId) {
    const reasons = { 401: 'pin_required_or_invalid', 403: 'rejected', 409: 'busy', 429: 'too_many_requests', 400: 'invalid_body' };
    throw Object.assign(new Error(reasons[prep.status] || `http_${prep.status}`), { status: prep.status, code: reasons[prep.status] || 'failed' });
  }
  const { sessionId, files: tokens } = prep.json;
  const sent = []; const skipped = [];
  const cancel = () => request(peer, 'POST', `${P.API}/cancel?sessionId=${encodeURIComponent(sessionId)}`, { timeout: 3000, identity }).catch(() => {});
  try {
    for (const m of meta) {
      const token = tokens && tokens[m.id];
      if (!token) { skipped.push(m.fileName); continue; }
      let sentBytes = 0;
      const rs = m.d.open();
      rs.on('data', (c) => { sentBytes += c.length; onProgress({ direction: 'send', sessionId, fileId: m.id, fileName: m.fileName, bytes: sentBytes, total: m.size, peer: peer.alias || alias }); });
      const url = `${P.API}/upload?sessionId=${encodeURIComponent(sessionId)}&fileId=${encodeURIComponent(m.id)}&token=${encodeURIComponent(token)}`;
      const r = await request(peer, 'POST', url, { stream: rs, headers: { 'content-length': m.size, 'content-type': 'application/octet-stream' }, signal, timeout: 0, identity });
      if (r.status !== 200) throw Object.assign(new Error(r.status === 422 ? 'checksum_mismatch' : `upload_failed_${r.status}`), { status: r.status });
      sent.push(m.fileName);
    }
  } catch (e) {
    await cancel(); // tell the receiver so it removes partial files
    throw e;
  }
  return { sessionId, sent, skipped };
}

module.exports = { request, register, sendFiles };
