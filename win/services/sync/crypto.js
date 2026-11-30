// Built by Hari - MIT License
'use strict';
// Crypto + framing for device sync. Node built-ins only:
// X25519 key agreement, HKDF-SHA256, ChaCha20-Poly1305 with a counter nonce per direction.
const crypto = require('node:crypto');

const PROTO = 'hariai-sync/1';
const MAX_FRAME = 4 * 1024 * 1024;
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

function newEphemeral() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return { privateKey, pub: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32) };
}

function dh(privateKey, rawPub) {
  if (!Buffer.isBuffer(rawPub) || rawPub.length !== 32) throw new Error('bad public key');
  const publicKey = crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, rawPub]), format: 'der', type: 'spki' });
  const secret = crypto.diffieHellman({ privateKey, publicKey });
  if (secret.every((b) => b === 0)) throw new Error('degenerate shared secret');
  return secret;
}

function hkdf(ikm, salt, info, len = 32) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
}

const hmac = (key, ...parts) => {
  const h = crypto.createHmac('sha256', key);
  for (const p of parts) h.update(p);
  return h.digest();
};
const sha256 = (...parts) => {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};
const safeEqual = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

// 6-digit short authentication string, bound to the whole handshake transcript.
function sasFromTranscript(transcript, version = 1) {
  const n = sha256(Buffer.from(version >= 2 ? 'hariai-sas/2' : 'hariai-sas'), transcript).readUInt32BE(0) % 1000000;
  return String(n).padStart(6, '0');
}

// Encrypted, ordered, authenticated message channel. Any tampering, replay or
// reordering fails the AEAD tag (the nonce is an implicit per-direction counter).
class SecureChannel {
  constructor(conn, sendKey, recvKey) {
    this.conn = conn; this.sendKey = sendKey; this.recvKey = recvKey;
    this.sendCtr = 0n; this.recvCtr = 0n;
  }
  static nonce(ctr) { const n = Buffer.alloc(12); n.writeBigUInt64BE(ctr, 4); return n; }
  seal(obj) {
    const c = crypto.createCipheriv('chacha20-poly1305', this.sendKey, SecureChannel.nonce(this.sendCtr++), { authTagLength: 16 });
    c.setAAD(Buffer.from(PROTO));
    const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj))), c.final()]);
    return Buffer.concat([ct, c.getAuthTag()]);
  }
  open(frame) {
    if (frame.length < 17) throw new Error('short frame');
    const d = crypto.createDecipheriv('chacha20-poly1305', this.recvKey, SecureChannel.nonce(this.recvCtr), { authTagLength: 16 });
    d.setAAD(Buffer.from(PROTO));
    d.setAuthTag(frame.subarray(frame.length - 16));
    const pt = Buffer.concat([d.update(frame.subarray(0, frame.length - 16)), d.final()]);
    this.recvCtr++;
    return JSON.parse(pt.toString('utf8'));
  }
  send(obj) { return this.conn.send(this.seal(obj)); }
  async recv(timeoutMs) {
    try { return this.open(await this.conn.recv(timeoutMs)); } catch (e) { this.conn.close(); throw e; }
  }
}

// Length-prefixed frames over a net.Socket with a promise-based recv().
class Conn {
  constructor(sock) {
    this.sock = sock; this.buf = Buffer.alloc(0); this.queue = []; this.waiters = []; this.closed = null;
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      while (this.buf.length >= 4) {
        const len = this.buf.readUInt32BE(0);
        if (len > MAX_FRAME) return this._fail(new Error('frame too large'));
        if (this.buf.length < 4 + len) break;
        this._push(this.buf.subarray(4, 4 + len));
        this.buf = this.buf.subarray(4 + len);
      }
    });
    sock.on('error', (e) => this._fail(e));
    sock.on('close', () => this._fail(new Error('connection closed')));
  }
  _push(f) { const w = this.waiters.shift(); if (w) { clearTimeout(w.t); w.resolve(f); } else this.queue.push(f); }
  _fail(e) {
    if (!this.closed) this.closed = e;
    for (const w of this.waiters.splice(0)) { clearTimeout(w.t); w.reject(this.closed); }
    this.sock.destroy();
  }
  send(buf) {
    if (buf.length > MAX_FRAME) throw new Error('frame too large');
    const h = Buffer.alloc(4); h.writeUInt32BE(buf.length);
    return new Promise((res, rej) => this.sock.write(Buffer.concat([h, buf]), (e) => (e ? rej(e) : res())));
  }
  sendJSON(o) { return this.send(Buffer.from(JSON.stringify(o))); }
  recv(timeoutMs = 15000) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      const w = { resolve, reject, t: setTimeout(() => { this.waiters = this.waiters.filter((x) => x !== w); reject(new Error('timeout')); this.sock.destroy(); }, timeoutMs) };
      this.waiters.push(w);
    });
  }
  async recvJSON(timeoutMs) { return JSON.parse((await this.recv(timeoutMs)).toString('utf8')); }
  close() { this.sock.destroy(); }
}

// Key schedule: 64 bytes -> [initiator->responder key, responder->initiator key].
function sessionKeys(secret, salt, info) {
  const k = hkdf(secret, salt, info, 64);
  return { i2r: k.subarray(0, 32), r2i: k.subarray(32) };
}

module.exports = { PROTO, MAX_FRAME, newEphemeral, dh, hkdf, hmac, sha256, safeEqual, sasFromTranscript, SecureChannel, Conn, sessionKeys };
