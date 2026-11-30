// Built by Hari - MIT License
'use strict';
// Self-signed certificate generation with Node built-ins only (crypto + a tiny DER writer).
// Node has no X.509 *creation* API, so we hand-encode a minimal v3 certificate (RSA-2048,
// sha256WithRSAEncryption) instead of adding a library or shelling out to openssl.
// The LocalSend fingerprint in HTTPS mode is the SHA-256 of the DER certificate.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const len = (n) => {
  if (n < 128) return Buffer.from([n]);
  const b = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) b.unshift(x & 255);
  return Buffer.from([0x80 | b.length, ...b]);
};
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
const oid = (s) => {
  const n = s.split('.').map(Number);
  const out = [n[0] * 40 + n[1]];
  for (const v of n.slice(2)) {
    const t = [v & 127];
    for (let x = Math.floor(v / 128); x > 0; x = Math.floor(x / 128)) t.unshift((x & 127) | 128);
    out.push(...t);
  }
  return tlv(0x06, Buffer.from(out));
};
const utcTime = (d) => {
  const p = (x) => String(x).padStart(2, '0');
  return tlv(0x17, Buffer.from(`${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`));
};
const SHA256_RSA = seq(oid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));

function createSelfSignedCert({ commonName, days = 3650, now = new Date() } = {}) {
  const cn = commonName || `Nearby ${crypto.randomBytes(4).toString('hex')}`; // random, no personal data
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f; serial[0] |= 0x01; // positive, non-zero first byte
  const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))));
  const notBefore = new Date(now.getTime() - 86400000);
  const notAfter = new Date(now.getTime() + days * 86400000);
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), // v3
    tlv(0x02, serial), SHA256_RSA, name,
    seq(utcTime(notBefore), utcTime(notAfter)),
    name, publicKey.export({ type: 'spki', format: 'der' }),
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, SHA256_RSA, tlv(0x03, Buffer.from([0]), sig));
  const b64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    fingerprint: fingerprintOfDer(der),
  };
}

const fingerprintOfDer = (der) => crypto.createHash('sha256').update(der).digest('hex');
const fingerprintOfPem = (pem) => fingerprintOfDer(new crypto.X509Certificate(pem).raw);
const normFp = (s) => String(s || '').replace(/[^0-9a-f]/gi, '').toLowerCase();

// Load or create an identity. With `dir` the cert+key persist (key file owner-only) so the
// fingerprint stays stable between runs; without it the identity lives only in memory.
function loadOrCreateIdentity(dir) {
  if (dir) {
    try {
      const cert = fs.readFileSync(path.join(dir, 'nearby-cert.pem'), 'utf8');
      const key = fs.readFileSync(path.join(dir, 'nearby-key.pem'), 'utf8');
      return { cert, key, fingerprint: fingerprintOfPem(cert) };
    } catch { /* create below */ }
  }
  const id = createSelfSignedCert();
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'nearby-cert.pem'), id.cert);
    fs.writeFileSync(path.join(dir, 'nearby-key.pem'), id.key, { mode: 0o600 });
  }
  return id;
}

module.exports = { createSelfSignedCert, loadOrCreateIdentity, fingerprintOfPem, fingerprintOfDer, normFp };
