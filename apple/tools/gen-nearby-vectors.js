// Built by Hari - MIT License
'use strict';
// Generates apple/Packages/HariAICore/Tests/HariAICoreTests/NearbyVectors.swift from the Node reference package
// (hari-app-kit packages/nearby), so the Swift port is checked against the real implementation's output.
// Usage: node apple/tools/gen-nearby-vectors.js [path-to-hari-app-kit]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');

const kit = path.resolve(process.argv[2] || process.env.HARI_APP_KIT || 'C:/Developer/Projects/hari-app-kit');
const src = path.join(kit, 'packages', 'nearby', 'src');
const P = require(path.join(src, 'protocol.js'));
const { sanitizeFileName } = require(path.join(src, 'safe-name.js'));
const { quarantineValue, zoneIdentifierContent } = require(path.join(src, 'motw.js'));
const { fingerprintOfDer } = require(path.join(src, 'cert.js'));

// cert.js does not export its DER helpers: load them from its own source.
const certSrc = fs.readFileSync(path.join(src, 'cert.js'), 'utf8') + '\nmodule.exports.__h = { tlv, seq, set, oid, utcTime, SHA256_RSA };';
const m = new Module(path.join(src, 'cert.js')); m.filename = path.join(src, 'cert.js'); m.paths = Module._nodeModulePaths(src);
m._compile(certSrc, m.filename);
const { tlv, seq, set, oid, utcTime, SHA256_RSA } = m.exports.__h;

const j = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
const FP = 'a'.repeat(64);

// ---- info ----
const ownInfo = P.makeInfo({ alias: 'Hari Test', fingerprint: FP, port: 53317, deviceModel: 'Test Model', deviceType: 'mobile' });
const infoInputs = [
  { alias: 'Phone', fingerprint: FP, port: 53317, version: '2.1', deviceModel: 'Pixel', deviceType: 'mobile', protocol: 'https', download: false, announce: true },
  { alias: 'Min', fingerprint: 'ff' },
  { fingerprint: FP },
  { alias: 'NoFp' },
  { alias: 'x'.repeat(100), fingerprint: FP },
  { alias: 'P', fingerprint: FP, port: '8080' },
  { alias: 'P', fingerprint: FP, port: 0 },
  { alias: 'P', fingerprint: FP, port: 70000 },
  { alias: 'P', fingerprint: FP, port: 1.5 },
  { alias: 'P', fingerprint: FP, port: null },
  { alias: 'P', fingerprint: FP, port: true },
  { alias: 'P', fingerprint: FP, deviceType: 'toaster' },
  { alias: 'P', fingerprint: FP, deviceType: 'headless', protocol: 'http' },
  { alias: 'P', fingerprint: FP, download: 'yes', announce: 1 },
  { alias: 'P', fingerprint: FP, version: '' },
  { alias: 'P', fingerprint: FP, version: '1'.repeat(20) },
  { alias: 'P', fingerprint: FP, deviceModel: '' },
  { alias: 42, fingerprint: FP },
  { alias: 'P', fingerprint: 'F'.repeat(130) },
  'text', null, [],
];
const infoCases = infoInputs.map((input) => ({ input: j(input), expected: j(P.parseInfo(input)) }));

// ---- prepare-upload ----
const info = { alias: 'Sender', fingerprint: FP, port: 53317 };
const sha = 'AB'.repeat(32);
const file = (o = {}) => ({ id: 'f1', fileName: 'a.txt', size: 5, fileType: 'text/plain', ...o });
const prepInputs = [
  { body: { info, files: { f1: file(), f2: file({ id: 'f2', fileName: 'b.png', size: 0, fileType: undefined, sha256: sha }) } } },
  { body: { info, files: {} } },
  { body: { info } },
  { body: { files: { f1: file() } } },
  { body: { info, files: { f1: file({ size: -1 }) } } },
  { body: { info, files: { f1: file({ size: 1.5 }) } } },
  { body: { info, files: { f1: file({ size: '5' }) } } },
  { body: { info, files: { f1: file({ fileName: undefined }) } } },
  { body: { info, files: { f1: file({ fileName: '' }) } } },
  { body: { info, files: { a: file({ id: 'x' }), b: file({ id: 'x' }) } } },
  { body: { info, files: { k1: file({ id: undefined }) } } },
  { body: { info, files: { f1: file({ sha256: 'abc' }) } } },
  { body: { info, files: { f1: file({ sha256: sha }) } } },
  { body: { info, files: { f1: 'nope' } } },
  { body: { info, files: { a: file({ id: 'a' }), b: file({ id: 'b' }), c: file({ id: 'c' }) } }, maxFiles: 2 },
  { body: 'nope' },
];
const prepCases = prepInputs.map(({ body, maxFiles }) => ({
  body: j(body), maxFiles: maxFiles || 1000, expected: j(P.parsePrepareUpload(body, maxFiles ? { maxFiles } : undefined)),
}));
const buildCase = {
  info: j(ownInfo),
  files: [{ id: 'f1', fileName: 'a.txt', size: 5, fileType: 'text/plain', sha256: sha.toLowerCase() }, { id: 'f2', fileName: 'b.bin', size: 9, fileType: 'application/octet-stream', sha256: null }],
};
buildCase.expected = j(P.buildPrepareUpload(buildCase.info, buildCase.files));

// ---- file names ----
const names = [
  'report.pdf', '../../etc/passwd', 'C:\\Windows\\system32\\evil.exe', 'a/b\\c.txt', 'con.txt', 'NUL', 'aux', 'com1.log', 'lpt9', 'COM0', 'comx.txt',
  'name with <>:"|?* chars.txt', '  .hidden', 'trailing. . ', '...', '', null, '\u0000\u001f.txt', 'x'.repeat(300) + '.txt',
  'a'.repeat(200) + '.' + 'b'.repeat(20), 'e\u0301.pdf', '日本語.txt', '.bashrc', 'a.b.c.tar.gz', '.', '..', '/', 'tab\tname.txt', ' lead.txt',
  '\u00a0nbsp.txt', 'nul.tar.gz', 'Prn.TXT', 'con.', 'folder/', 'dir\\sub\\file.docx', 'a'.repeat(179) + '.txt', 'A.very-long-extension.abcdefghijklmnopqrstuvwxyz',
  'x.\u0000', '😀.png', 'bell\u0007.txt',
];
const nameCases = names.map((n) => ({ input: n, expected: sanitizeFileName(n) }));

const mimes = ['a.txt', 'b.PNG', 'c.jpeg', 'noext', 'x.tar.gz', 'm.MOV', '.md', 'a.unknown'].map((n) => ({ input: n, expected: P.mimeFor(n) }));

// ---- discovery ----
const disc = { announce: JSON.parse(Buffer.from(JSON.stringify({ ...ownInfo, announce: true })).toString()), reply: JSON.parse(JSON.stringify({ ...ownInfo, announce: false })) };

// ---- mark of the web ----
const NOW = 1764460800000; // 2025-11-30T00:00:00Z
const motw = { now: NOW, quarantine: quarantineValue(NOW), zone: zoneIdentifierContent() };

// ---- certificate DER (fixed inputs, real RSA signature) ----
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const serial = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
const serialFixed = Buffer.from(serial); serialFixed[0] &= 0x7f; serialFixed[0] |= 0x01;
const cn = 'Nearby 0a1b2c3d';
const notBefore = new Date(NOW - 86400000), notAfter = new Date(NOW + 3650 * 86400000);
const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))));
const spki = publicKey.export({ type: 'spki', format: 'der' });
const pkcs1 = publicKey.export({ type: 'pkcs1', format: 'der' });
const tbs = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serialFixed), SHA256_RSA, name, seq(utcTime(notBefore), utcTime(notAfter)), name, spki);
const sig = crypto.sign('sha256', tbs, privateKey);
const der = seq(tbs, SHA256_RSA, tlv(0x03, Buffer.from([0]), sig));
const x509 = new crypto.X509Certificate(der);
if (x509.subject !== `CN=${cn}` || !x509.verify(publicKey)) throw new Error('generated certificate does not verify');
const cert = {
  commonName: cn, serialHex: serial.toString('hex'), notBeforeMs: notBefore.getTime(), notAfterMs: notAfter.getTime(),
  pkcs1Hex: pkcs1.toString('hex'), spkiHex: spki.toString('hex'), tbsHex: tbs.toString('hex'), signatureHex: sig.toString('hex'),
  derHex: der.toString('hex'), fingerprint: fingerprintOfDer(der),
};

const all = { own: j(ownInfo), info: infoCases, prepare: prepCases, build: buildCase, names: nameCases, mimes, discovery: disc, motw, cert };
const out = `// Built by Hari - MIT License
// GENERATED by apple/tools/gen-nearby-vectors.js from hari-app-kit packages/nearby (Node). Do not edit by hand.
enum NearbyVectors {
    static let json = #"""
${JSON.stringify(all, null, 1)}
"""#
}
`;
const dest = path.resolve(__dirname, '..', 'Packages', 'HariAICore', 'Tests', 'HariAICoreTests', 'NearbyVectors.swift');
fs.writeFileSync(dest, out);
console.log('wrote', dest, `${infoCases.length} info, ${prepCases.length} prepare, ${nameCases.length} names`);
