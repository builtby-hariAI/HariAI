// Built by Hari - MIT License
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const P = require('../src/protocol');
const { createSelfSignedCert, fingerprintOfPem } = require('../src/cert');

test('makeInfo has the v2 announce shape', () => {
  const i = P.makeInfo({ alias: 'Nice Orange', fingerprint: 'abc', port: 53317 });
  assert.deepEqual(Object.keys(i).sort(), ['alias', 'deviceModel', 'deviceType', 'download', 'fingerprint', 'port', 'protocol', 'version']);
  assert.equal(i.version, '2.0');
  assert.equal(i.protocol, 'https');
});

test('parseInfo normalises and rejects junk', () => {
  assert.equal(P.parseInfo({ alias: 'x' }), null);
  assert.equal(P.parseInfo({ alias: 'x', fingerprint: 'f', port: 99999 }), null);
  const i = P.parseInfo({ alias: 'x', fingerprint: 'f', port: 1, deviceType: 'toaster', announce: true });
  assert.equal(i.deviceType, 'desktop');
  assert.equal(i.announce, true);
  assert.equal(i.protocol, 'https');
});

test('parsePrepareUpload validates files', () => {
  const info = { alias: 'a', fingerprint: 'f', port: 1 };
  const ok = P.parsePrepareUpload({ info, files: { a: { id: 'a', fileName: 'x.txt', size: 3, fileType: 'text/plain', sha256: 'A'.repeat(64) } } });
  assert.equal(ok.files[0].sha256, 'a'.repeat(64));
  assert.equal(P.parsePrepareUpload({ info, files: {} }), null);
  assert.equal(P.parsePrepareUpload({ info, files: { a: { id: 'a', fileName: 'x', size: -1 } } }), null);
  assert.equal(P.parsePrepareUpload({ info, files: { a: { id: 'a', fileName: 'x', size: 1.5 } } }), null);
  assert.equal(P.parsePrepareUpload({ files: {} }), null);
  assert.equal(P.parsePrepareUpload({ info, files: { a: { id: 'z', fileName: 'x', size: 1 }, b: { id: 'z', fileName: 'y', size: 1 } } }), null, 'duplicate ids');
});

test('buildPrepareUpload is keyed by file id', () => {
  const b = P.buildPrepareUpload({ alias: 'a' }, [{ id: 'q', fileName: 'n.png', size: 1, fileType: 'image/png', sha256: null }]);
  assert.deepEqual(Object.keys(b), ['info', 'files']);
  assert.equal(b.files.q.fileName, 'n.png');
});

test('self-signed cert parses and fingerprint = sha256(DER)', () => {
  const c = createSelfSignedCert();
  const x = new crypto.X509Certificate(c.cert);
  assert.equal(c.fingerprint, crypto.createHash('sha256').update(x.raw).digest('hex'));
  assert.equal(fingerprintOfPem(c.cert), c.fingerprint);
  assert.ok(x.verify(x.publicKey), 'self-signature verifies');
  assert.match(x.subject, /CN=Nearby [0-9a-f]{8}/);
});
