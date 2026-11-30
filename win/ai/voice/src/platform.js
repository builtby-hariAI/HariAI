// Built by Hari - MIT License
'use strict';
const path = require('node:path');

/** Which whisper.cpp build to use on this machine. */
function whisperAsset(manifest, { platform = process.platform, arch = process.arch, cuda = false } = {}) {
  const key = platform === 'win32' ? (arch === 'arm64' ? 'win-arm64' : (cuda ? 'win-x64-cuda' : 'win-x64'))
    : platform === 'darwin' ? 'mac-universal' : null;
  return key ? { key, ...manifest.whisper.binaries[key] } : null;
}

function defaultDirs(appData) {
  return { models: path.join(appData, 'voice', 'models'), bin: path.join(appData, 'voice', 'bin'), tmp: path.join(appData, 'voice', 'tmp') };
}

module.exports = { whisperAsset, defaultDirs };
