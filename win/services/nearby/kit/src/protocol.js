// Built by Hari - MIT License
'use strict';
// LocalSend protocol v2 wire shapes (written from the public protocol description).
const crypto = require('node:crypto');

const API = '/api/localsend/v2';
const VERSION = '2.0';
const DEFAULT_PORT = 53317;
const MULTICAST_ADDRESS = '224.0.0.167';
const DEVICE_TYPES = ['mobile', 'desktop', 'web', 'headless', 'server'];

const randomId = (bytes = 16) => crypto.randomBytes(bytes).toString('hex');
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);

// Our device info as sent in announce / register / prepare-upload.
function makeInfo({ alias, fingerprint, port, protocol = 'https', deviceModel = null, deviceType = 'desktop', download = false }) {
  return { alias, version: VERSION, deviceModel, deviceType, fingerprint, port, protocol, download };
}

// Validate and normalise a peer's info object. Returns null when unusable.
function parseInfo(o) {
  if (!o || typeof o !== 'object') return null;
  const alias = str(o.alias, 64);
  const fingerprint = str(o.fingerprint, 128);
  if (!alias || !fingerprint) return null;
  const port = o.port == null ? null : o.port;
  if (port != null && !(typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536)) return null; // a real integer only: no booleans, arrays or numeric strings
  return {
    alias, fingerprint, port,
    version: str(o.version, 16) || '2.0',
    deviceModel: str(o.deviceModel, 64),
    deviceType: DEVICE_TYPES.includes(o.deviceType) ? o.deviceType : 'desktop', // unknown -> desktop
    protocol: 'https', // never trust an announced http: peers are only ever contacted over HTTPS
    download: o.download === true,
    announce: o.announce === true,
  };
}

// Validate a prepare-upload request body. Returns { info, files: [meta] } or null.
function parsePrepareUpload(body, { maxFiles = 1000 } = {}) {
  if (!body || typeof body !== 'object') return null;
  const info = parseInfo(body.info);
  if (!info || !body.files || typeof body.files !== 'object') return null;
  const ids = Object.keys(body.files);
  if (ids.length === 0 || ids.length > maxFiles) return null;
  const files = [];
  for (const key of ids) {
    const f = body.files[key];
    if (!f || typeof f !== 'object') return null;
    const id = str(f.id, 128) || key;
    const size = f.size;
    if (!Number.isInteger(size) || size < 0) return null;
    const fileName = str(f.fileName, 1024);
    if (!fileName) return null;
    const sha256 = typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(f.sha256) ? f.sha256.toLowerCase() : null;
    files.push({ id, fileName, size, fileType: str(f.fileType, 128) || 'application/octet-stream', sha256 });
  }
  if (new Set(files.map((f) => f.id)).size !== files.length) return null;
  return { info, files };
}

function buildPrepareUpload(info, files) {
  const out = {};
  for (const f of files) {
    out[f.id] = { id: f.id, fileName: f.fileName, size: f.size, fileType: f.fileType, sha256: f.sha256 || null };
  }
  return { info, files: out };
}

const MIME = {
  txt: 'text/plain', md: 'text/markdown', json: 'application/json', pdf: 'application/pdf', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', mp4: 'video/mp4',
  mov: 'video/quicktime', mp3: 'audio/mpeg', zip: 'application/zip', html: 'text/html', csv: 'text/csv',
};
const mimeFor = (name) => MIME[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream';

module.exports = { API, VERSION, DEFAULT_PORT, MULTICAST_ADDRESS, DEVICE_TYPES, randomId, makeInfo, parseInfo, parsePrepareUpload, buildPrepareUpload, mimeFor };
