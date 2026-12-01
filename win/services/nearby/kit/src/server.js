// Built by Hari - MIT License
'use strict';
// Receiver: HTTPS (self-signed) server speaking LocalSend v2 prepare-upload / upload / cancel / register / info.
// Security defaults: mutual TLS (the sender must present a certificate, and the alias/fingerprint it claims must be the
// certificate it presents), no plain-HTTP fallback, PIN required for devices that are not trusted, one session per peer
// with an idle timeout, Mark-of-the-Web on every saved file. Nothing is saved until the onIncoming hook accepts.
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const P = require('./protocol');
const { uniquePath, sanitizeFileName } = require('./safe-name');
const { fingerprintOfDer, normFp } = require('./cert');
const { markReceived } = require('./motw');
const client = require('./client');

const MB = 1024 * 1024;
const normIp = (a) => String(a || '').replace(/^::ffff:/, '');
const safeEq = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

function createReceiver(opts) {
  const {
    getInfo, identity, downloadsDir, pin = null,
    maxFileSize = 4096 * MB, maxTotalSize = 16384 * MB, maxFiles = 500,
    bodyTimeoutMs = 30000, promptTimeoutMs = 60000, sessionIdleMs = 5 * 60000,
    onIncoming, onProgress = () => {}, onReceived = () => {}, onPeerSeen = () => {}, onEvent = () => {},
    isTrusted = () => false, // (fingerprint) => true for the owner's own paired devices: they may skip the PIN
    maxSessions = 4, markFile = markReceived,
    rotatePin = null, // () => void: called when too many wrong PINs were typed (the owner's app picks a new PIN)
    notifyCancel = null, // (target) => Promise; default POSTs LocalSend v2 /cancel to the sender (best effort)
    useHttp = false, allowInsecureHttp = false, // plain HTTP exists for tests only and must be opted into twice
  } = opts;
  if (useHttp && allowInsecureHttp !== true) throw new Error('plain_http_refused');
  const servers = [];
  let running = false; // true only while every listener is up; after close() the receiver answers 503 and never prompts
  const sockets = new Set(); // every open connection, so close() can cut them all
  const sessions = new Map(); // sessionId -> session; at most one per peer
  const pinFails = new Map(); // ip -> { n, until }
  // PIN guessing is limited across ALL sources, not only per address (an attacker can rotate addresses): after
  // PIN_FAIL_LIMIT wrong PINs in total the PIN is rotated and pairing is locked for PIN_LOCK_MS.
  const PIN_FAIL_LIMIT = 5; const PIN_LOCK_MS = 60000;
  let globalFails = 0; let lockedUntil = 0;
  let ownPin = typeof pin === 'string' ? pin : null; // a fixed PIN given as a string is held (and rotated) here
  const currentPin = () => (typeof pin === 'function' ? pin() : ownPin);
  function pinFailed() {
    globalFails += 1;
    if (globalFails >= PIN_FAIL_LIMIT) {
      globalFails = 0; lockedUntil = Date.now() + PIN_LOCK_MS; pinFails.clear();
      if (typeof rotatePin === 'function') { try { rotatePin(); } catch { /* the lock still holds */ } } else if (ownPin !== null) ownPin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      onEvent({ type: 'pin-locked', seconds: PIN_LOCK_MS / 1000 });
    }
  }

  const resolveDir = () => path.resolve(typeof downloadsDir === 'function' ? downloadsDir() : downloadsDir);

  function reply(res, code, body) {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    res.writeHead(code, data ? { 'content-type': 'application/json', 'content-length': data.length } : { 'content-length': 0 });
    res.end(data);
  }

  // Send the answer first, then close. The rest of an over-long body is read and thrown away for a short time
  // (bounded in bytes and seconds): destroying a socket that still has unread data makes the peer see a reset and
  // lose the answer. After the cap the socket is cut.
  function replyAndClose(res, req, code, body) {
    res.setHeader('connection', 'close');
    let drained = 0;
    const cut = setTimeout(() => { try { req.socket.destroy(); } catch { /* gone */ } }, 3000);
    cut.unref();
    req.on('data', (c) => { drained += c.length; if (drained > 8 * MB) { try { req.socket.destroy(); } catch { /* gone */ } } });
    req.on('close', () => clearTimeout(cut));
    req.resume();
    return reply(res, code, body);
  }

  function readJson(req, limit = 4 * MB) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      const idle = setTimeout(() => { reject(new Error('body_timeout')); req.destroy(); }, bodyTimeoutMs); // a slow-loris body cannot hold a slot forever
      idle.unref();
      req.on('close', () => clearTimeout(idle));
      // At the limit the body is no longer stored; the caller answers 413 and then closes the connection (so the reply is delivered).
      req.on('data', (c) => { n += c.length; if (n > limit) { chunks.length = 0; reject(Object.assign(new Error('too_big'), { tooBig: true })); } else if (n <= limit) chunks.push(c); });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
      req.on('error', reject);
    });
  }

  function dropSession(s, reason) {
    if (!s || s.closed) return;
    s.closed = true;
    clearTimeout(s.timer);
    for (const f of s.files.values()) {
      if (f.out) { try { f.out.destroy(); } catch { /* gone */ } }
      if (f.part && f.status !== 'done') { try { fs.unlinkSync(f.part); } catch { /* not created */ } }
    }
    sessions.delete(s.id);
    if (reason) onEvent({ type: reason, sessionId: s.id });
  }

  function touch(s) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => dropSession(s, 'session-timeout'), sessionIdleMs);
    s.timer.unref();
  }

  // Fingerprint of the certificate the peer presented in the TLS handshake (null if none, or plain HTTP).
  function peerFingerprint(req) {
    const sock = req.socket;
    if (!sock || typeof sock.getPeerCertificate !== 'function') return null;
    const c = sock.getPeerCertificate();
    return c && c.raw ? fingerprintOfDer(c.raw) : null;
  }
  // Mutual TLS gate. Returns the peer fingerprint, or undefined after answering 403. In insecure (test) HTTP mode: null.
  function requirePeer(req, res) {
    if (useHttp) return null;
    const fp = peerFingerprint(req);
    if (!fp) { reply(res, 403, { message: 'Client certificate required' }); return undefined; }
    return fp;
  }

  async function handlePrepare(req, res, url, ip) {
    const peerFp = requirePeer(req, res);
    if (peerFp === undefined) return;
    const trusted = !!(peerFp && isTrusted(peerFp));
    const curPin = currentPin();
    if (curPin && !trusted) {
      if (Date.now() < lockedUntil) return reply(res, 429, { message: 'Pairing is locked, try again later' });
      const fail = pinFails.get(ip);
      if (fail && fail.n >= 5 && Date.now() < fail.until) return reply(res, 429, { message: 'Too many requests' });
      const given = url.searchParams.get('pin');
      if (given == null || !safeEq(given, curPin)) {
        const f = pinFails.get(ip) && Date.now() < pinFails.get(ip).until ? pinFails.get(ip) : { n: 0 };
        f.n += 1; f.until = Date.now() + 60000;
        if (pinFails.size >= 1000 && !pinFails.has(ip)) { const now = Date.now(); for (const [k, v] of pinFails) if (v.until <= now) pinFails.delete(k); if (pinFails.size >= 1000) pinFails.delete(pinFails.keys().next().value); }
        pinFails.set(ip, f);
        if (given != null) pinFailed();
        return reply(res, 401, { message: given == null ? 'PIN required' : 'Invalid PIN' });
      }
      pinFails.delete(ip);
    }
    let body;
    try { body = await readJson(req); } catch (e) { return e && e.tooBig ? replyAndClose(res, req, 413, { message: 'Body too large' }) : reply(res, 400, { message: 'Invalid body' }); }
    const parsed = P.parsePrepareUpload(body, { maxFiles });
    if (!parsed) return reply(res, 400, { message: 'Invalid body' });
    // the claimed identity must be the presented certificate (no alias or fingerprint spoofing)
    if (peerFp && normFp(parsed.info.fingerprint) !== normFp(peerFp)) return reply(res, 403, { message: 'Fingerprint does not match certificate' });
    const peerKey = peerFp || ip;
    if ([...sessions.values()].some((x) => x.peerKey === peerKey)) return reply(res, 409, { message: 'Blocked by another session' });
    if (sessions.size >= maxSessions) return reply(res, 429, { message: 'Too many requests' });
    const total = parsed.files.reduce((a, f) => a + f.size, 0);
    if (parsed.files.some((f) => f.size > maxFileSize) || total > maxTotalSize) return reply(res, 403, { message: 'Rejected: too large' });

    const s = { id: P.randomId(), ip, peerKey, fp: peerFp, trusted, sender: parsed.info, files: new Map(), closed: false, pending: true, aborted: false };
    sessions.set(s.id, s); touch(s);
    for (const f of parsed.files) s.files.set(f.id, { ...f, token: P.randomId(), status: 'offered', received: 0 });
    onPeerSeen({ ...parsed.info, address: ip });
    res.on('close', () => { if (s.pending && !res.writableFinished) { s.aborted = true; dropSession(s, 'offer-abandoned'); } });

    let verdict = false;
    if (!running) { dropSession(s); return reply(res, 503, { message: 'Receiver is not running' }); }
    if (typeof onIncoming === 'function') {
      const offer = {
        sessionId: s.id,
        from: { alias: parsed.info.alias, deviceModel: parsed.info.deviceModel, deviceType: parsed.info.deviceType, fingerprint: parsed.info.fingerprint, address: ip, trusted },
        files: parsed.files.map((f) => ({ id: f.id, name: sanitizeFileName(f.fileName), size: f.size, type: f.fileType })),
        totalSize: total,
      };
      try {
        verdict = await Promise.race([
          Promise.resolve(onIncoming(offer)),
          new Promise((r) => { const t = setTimeout(() => r(false), promptTimeoutMs); t.unref(); }),
        ]);
      } catch { verdict = false; }
    }
    s.pending = false;
    if (s.aborted || s.closed) return;
    if (!running) { dropSession(s); return reply(res, 503, { message: 'Receiver is not running' }); }
    let accepted = verdict === true ? [...s.files.keys()] : Array.isArray(verdict) ? verdict.filter((id) => s.files.has(id)) : [];
    if (accepted.length === 0) { dropSession(s, 'declined'); return reply(res, 403, { message: 'Rejected' }); }
    const tokens = {};
    for (const id of s.files.keys()) {
      const f = s.files.get(id);
      if (accepted.includes(id)) { f.status = 'accepted'; tokens[id] = f.token; } else s.files.delete(id);
    }
    touch(s);
    onEvent({ type: 'accepted', sessionId: s.id, files: accepted.length });
    reply(res, 200, { sessionId: s.id, files: tokens });
  }

  async function handleUpload(req, res, url, ip) {
    const q = (k) => url.searchParams.get(k);
    const sessionId = q('sessionId'), fileId = q('fileId'), token = q('token');
    if (!sessionId || !fileId || !token) return reply(res, 400, { message: 'Missing parameters' });
    const peerFp = requirePeer(req, res);
    if (peerFp === undefined) return;
    const s = sessions.get(sessionId);
    const f = s && !s.pending ? s.files.get(fileId) : null;
    if (!s || !f || !safeEq(token, f.token) || s.ip !== ip || (s.fp && s.fp !== peerFp)) return reply(res, 403, { message: 'Invalid token or IP address' });
    if (f.status !== 'accepted') return reply(res, 409, { message: 'Blocked by another session' });
    f.status = 'receiving'; touch(s);

    const dir = resolveDir();
    fs.mkdirSync(dir, { recursive: true });
    f.part = path.join(dir, `.nearby-${s.id.slice(0, 8)}-${crypto.randomBytes(4).toString('hex')}.part`);
    const hash = crypto.createHash('sha256');
    let received = 0; let tooBig = false;
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        if (received > f.size) { tooBig = true; return cb(new Error('size_exceeded')); }
        hash.update(chunk); f.received = received; touch(s);
        onProgress({ direction: 'receive', sessionId: s.id, fileId: f.id, fileName: sanitizeFileName(f.fileName), bytes: received, total: f.size, peer: s.sender.alias });
        cb(null, chunk);
      },
    });
    f.req = req;
    f.out = fs.createWriteStream(f.part, { flags: 'wx', mode: 0o600 });
    try {
      await pipeline(req, meter, f.out);
    } catch (e) {
      f.status = 'accepted';
      try { fs.unlinkSync(f.part); } catch { /* none */ }
      if (res.destroyed || res.writableEnded) return;
      return reply(res, s.closed ? 409 : tooBig ? 413 : 500, { message: tooBig ? 'Size exceeded' : 'Unknown error by receiver' });
    }
    if (s.closed) { try { fs.unlinkSync(f.part); } catch { /* none */ } return reply(res, 409, { message: 'Blocked by another session' }); }
    if (received !== f.size) { f.status = 'accepted'; fs.unlinkSync(f.part); return reply(res, 400, { message: 'Size mismatch' }); }
    if (f.sha256 && hash.digest('hex') !== f.sha256) { f.status = 'accepted'; fs.unlinkSync(f.part); return reply(res, 422, { message: 'Checksum mismatch' }); }
    const finalPath = uniquePath(dir, f.fileName); // atomically reserved (wx), never overwrites
    try { fs.renameSync(f.part, finalPath); } catch (e) { try { fs.unlinkSync(finalPath); } catch { /* none */ } throw e; }
    try { await markFile(finalPath); } catch { /* best effort: the file is already saved */ }
    f.status = 'done'; f.finalPath = finalPath; f.out = null;
    reply(res, 200);
    onProgress({ direction: 'receive', sessionId: s.id, fileId: f.id, fileName: path.basename(finalPath), bytes: f.size, total: f.size, peer: s.sender.alias, done: true });
    if ([...s.files.values()].every((x) => x.status === 'done')) {
      const saved = [...s.files.values()].map((x) => x.finalPath);
      const from = s.sender.alias;
      dropSession(s);
      onEvent({ type: 'received', sessionId: s.id, files: saved.length });
      onReceived({ sessionId: s.id, from, files: saved });
    }
  }

  // Content-Length must be a single header made of digits only, within the cap for the endpoint (else 400).
  // A request with no Content-Length (chunked) is allowed: the body readers and the size meter enforce their own caps.
  function badContentLength(req, p) {
    const raw = req.rawHeaders;
    let count = 0; let value = null;
    for (let i = 0; i < raw.length; i += 2) if (raw[i].toLowerCase() === 'content-length') { count++; value = raw[i + 1]; }
    if (count === 0) return false;
    if (count > 1 || !/^[0-9]{1,15}$/.test(value)) return true;
    const cap = p === `${P.API}/upload` ? maxFileSize : 4 * MB;
    return Number(value) > cap;
  }

  async function route(req, res) {
    if (!running) return reply(res, 503, { message: 'Receiver is not running' });
    const ip = normIp(req.socket.remoteAddress);
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (badContentLength(req, p)) { res.setHeader('connection', 'close'); return reply(res, 400, { message: 'Invalid Content-Length' }); }
    try {
      if (req.method === 'GET' && p === `${P.API}/info`) { const { port, protocol, announce, ...i } = getInfo(); return reply(res, 200, i); }
      if (req.method === 'POST' && p === `${P.API}/register`) {
        let rawInfo;
        try { rawInfo = await readJson(req, MB); } catch (e) { return e && e.tooBig ? replyAndClose(res, req, 413, { message: 'Body too large' }) : reply(res, 400, { message: 'Invalid body' }); }
        const info = P.parseInfo(rawInfo);
        if (!info) return reply(res, 400, { message: 'Invalid body' });
        const rfp = useHttp ? null : peerFingerprint(req);
        // only list a peer that proves the fingerprint it claims (certificate presented and equal)
        if (info.fingerprint !== getInfo().fingerprint && (useHttp || (rfp && normFp(rfp) === normFp(info.fingerprint)))) onPeerSeen({ ...info, address: ip });
        onEvent({ type: 'peer-registered', alias: info.alias, address: ip });
        return reply(res, 200, getInfo());
      }
      if (req.method === 'POST' && p === `${P.API}/prepare-upload`) return await handlePrepare(req, res, url, ip);
      if (req.method === 'POST' && p === `${P.API}/upload`) return await handleUpload(req, res, url, ip);
      if (req.method === 'POST' && p === `${P.API}/cancel`) {
        const cfp = requirePeer(req, res);
        if (cfp === undefined) return;
        const s = sessions.get(url.searchParams.get('sessionId'));
        if (!s || s.ip !== ip || (s.fp && s.fp !== cfp)) return reply(res, 403, { message: 'Invalid session' });
        dropSession(s, 'cancelled');
        return reply(res, 200);
      }
      reply(res, 404, { message: 'Not found' });
    } catch (e) {
      if (!res.headersSent) reply(res, 500, { message: 'Unknown error by receiver' });
    }
  }

  // Listen on each given address (never a wildcard). Resolves with the bound port.
  async function listen(addresses, port) {
    if (!addresses.length) throw new Error('no_bind_address');
    if (addresses.some((a) => a === '0.0.0.0' || a === '::')) throw new Error('wildcard_bind_refused');
    let bound = port;
    try {
    for (const addr of addresses) {
      const srv = useHttp ? http.createServer(route) : https.createServer({ key: identity.key, cert: identity.cert, minVersion: 'TLSv1.2', requestCert: true, rejectUnauthorized: false }, route);
      srv.requestTimeout = 0; srv.headersTimeout = 30000;
      await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(bound, addr, resolve); });
      if (bound === 0) bound = srv.address().port; // reuse the same port on the other addresses
      if (!srv.listening) throw new Error('not_listening');
      srv.on('connection', (sock) => { sockets.add(sock); sock.once('close', () => sockets.delete(sock)); });
      servers.push(srv);
    }
    } catch (e) { close(); throw e; } // a clash on any address: nothing stays half-listening
    running = true; // only now: every address is confirmed listening
    return bound;
  }

  function close() {
    running = false;
    for (const s of [...sessions.values()]) dropSession(s, 'closed');
    for (const s of servers.splice(0)) { s.closeAllConnections && s.closeAllConnections(); s.close(); }
    for (const k of [...sockets]) { try { k.destroy(); } catch { /* gone */ } }
    sockets.clear();
  }

  // Receiver-side cancel of a running incoming transfer: aborts the upload (the sender's request is answered 409 or cut),
  // deletes every partial file, drops the session and tells the sender (LocalSend v2 POST /cancel). Returns true if it existed.
  function cancel(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) return false;
    const target = { address: s.ip, port: s.sender && s.sender.port, protocol: 'https', fingerprint: s.fp || (s.sender && s.sender.fingerprint), sessionId };
    for (const f of s.files.values()) { if (f.req) { try { f.req.destroy(); } catch { /* gone */ } } }
    dropSession(s, 'cancelled-by-receiver'); // destroys write streams, removes .part files, forgets the session
    if (target.port) {
      const send = notifyCancel || ((t) => client.request({ address: t.address, port: t.port, protocol: 'https', fingerprint: t.fingerprint }, 'POST', `${P.API}/cancel?sessionId=${encodeURIComponent(t.sessionId)}`, { timeout: 3000, identity }));
      try { Promise.resolve(send(target)).catch(() => {}); } catch { /* best effort */ }
    }
    return true;
  }

  return { listen, close, cancel, get session() { return [...sessions.values()].pop() || null; }, get running() { return running; }, get sessionCount() { return sessions.size; } };
}

module.exports = { createReceiver };
