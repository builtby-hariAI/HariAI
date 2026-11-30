// Built by Hari - MIT License
'use strict';
const path = require('node:path');

const SCHEME = 'hari';
const HOST = 'app';
const ALLOWED_TOP = new Set(['ui', 'vendor', 'locales']);
// hari://app/voice/<file> serves these browser-side voice scripts from ai/voice/src, and nothing else in that folder.
const VOICE_FILES = new Set(['orb-machine.js', 'mic-capture.js', 'pcm-worklet.js']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };

/** Map hari://app/<path> to a file under root, or null. Only ui/, vendor/ and locales/ are served, never anything outside root. */
function resolveAppPath(root, url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== `${SCHEME}:` || u.hostname !== HOST) return null;
  let rel;
  try { rel = decodeURIComponent(u.pathname).replace(/^\/+/, ''); } catch { return null; }
  if (!rel || rel.includes('\0') || rel.includes('\\')) return null;
  const norm = path.posix.normalize(rel);
  if (norm.startsWith('..') || path.posix.isAbsolute(norm)) return null;
  const parts = norm.split('/');
  if (parts[0] === 'voice') return parts.length === 2 && VOICE_FILES.has(parts[1]) ? path.resolve(root, 'ai', 'voice', 'src', parts[1]) : null;
  if (!ALLOWED_TOP.has(parts[0])) return null;
  const full = path.resolve(root, ...norm.split('/'));
  if (!full.startsWith(path.resolve(root) + path.sep)) return null;
  return full;
}
const contentType = (file) => TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

/** Content-Security-Policy for the one window: own files only, and nothing but this machine over the network. */
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; media-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
module.exports = { SCHEME, HOST, resolveAppPath, contentType, CSP };
