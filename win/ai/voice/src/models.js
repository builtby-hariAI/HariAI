// Built by Hari - MIT License
'use strict';
// On-demand downloads into the app data dir with a SHA-256 check. Writes to .part, verifies, then renames.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const manifest = require('../data/manifest.json');
const voices = require('../data/kokoro-voices.json');

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function getStream(url, signal, hops = 0) {
  const lib = url.startsWith('https:') ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    const req = lib.get(url, { signal, headers: { 'user-agent': 'HariAI-voice' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hops > 5) return reject(new Error('Too many redirects'));
        return resolve(getStream(new URL(res.headers.location, url).href, signal, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Download failed: HTTP ' + res.statusCode)); }
      resolve(res);
    });
    req.on('error', reject);
  });
}

/** Download url to dest and verify sha256. Skips when dest already verifies. */
async function downloadVerified({ url, sha256, dest, onProgress, signal }) {
  if (fs.existsSync(dest) && (await sha256File(dest)) === sha256) return dest;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  const res = await getStream(url, signal);
  const total = Number(res.headers['content-length']) || 0;
  const hash = crypto.createHash('sha256');
  let got = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(part);
    res.on('data', (d) => { hash.update(d); got += d.length; if (onProgress) onProgress({ received: got, total }); });
    res.on('error', reject); out.on('error', reject); out.on('finish', resolve);
    res.pipe(out);
  }).catch((e) => { fs.rmSync(part, { force: true }); throw e; });
  if (hash.digest('hex') !== sha256) {
    fs.rmSync(part, { force: true });
    throw Object.assign(new Error('Checksum mismatch for ' + path.basename(dest)), { code: 'BAD_HASH' });
  }
  fs.renameSync(part, dest);
  return dest;
}

function modelPath(dirs, name) { return path.join(dirs.models, 'whisper', 'ggml-' + name + '.bin'); }

async function ensureWhisperModel(dirs, name, opts = {}) {
  const m = (opts.manifest || manifest).whisper.models[name];
  if (!m) throw new Error('Unknown Whisper model: ' + name);
  return downloadVerified({ url: m.url, sha256: m.sha256, dest: modelPath(dirs, name), onProgress: opts.onProgress, signal: opts.signal });
}

/** Extract a zip with the OS tar (bsdtar reads zip on Windows 10+ and macOS). */
function extractZip(zip, dir) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(dir, { recursive: true });
    const p = spawn('tar', ['-xf', zip, '-C', dir], { windowsHide: true });
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error('Could not unpack ' + path.basename(zip)))));
  });
}

function findFile(dir, name) {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findFile(p, name); if (r) return r; } else if (e.name === name) return p;
  }
  return null;
}

/** Windows: download and unpack the official whisper.cpp release. Mac: bundled, so this only looks. */
async function ensureWhisperBinary(dirs, asset, opts = {}) {
  const have = findFile(dirs.bin, asset.exe);
  if (have) return have;
  if (asset.bundled || !asset.url) throw Object.assign(new Error('whisper.cpp binary is not bundled for this platform'), { code: 'NO_BINARY' });
  const zip = path.join(dirs.tmp, path.basename(new URL(asset.url).pathname));
  await downloadVerified({ url: asset.url, sha256: asset.sha256, dest: zip, onProgress: opts.onProgress, signal: opts.signal });
  await extractZip(zip, dirs.bin);
  fs.rmSync(zip, { force: true });
  const found = findFile(dirs.bin, asset.exe);
  if (!found) throw new Error(asset.exe + ' not found in the downloaded archive');
  return found;
}

module.exports = { manifest, voices, sha256File, downloadVerified, ensureWhisperModel, ensureWhisperBinary, modelPath, findFile };
