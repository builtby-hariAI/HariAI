// Built by Hari - MIT License
'use strict';
// Encryption hooks: INTERFACE ONLY. The app supplies the implementation (Electron safeStorage, Windows DPAPI,
// a passphrase-derived key...). persist never stores keys and never imports electron.
//
//   interface Sealer { seal(plain: Buffer): Buffer; open(sealed: Buffer): Buffer }
//
// seal/open may be sync or async. open() must throw if the bytes are invalid (wrong key, tampered, truncated).
// Sealing happens BEFORE the bytes reach the temp file, so what is fsynced and renamed is already ciphertext.
const { SealError } = require('./errors');

function assertSealer(s) {
  if (!s || typeof s.seal !== 'function' || typeof s.open !== 'function') throw new SealError('sealer must implement seal(Buffer) and open(Buffer)');
  return s;
}
// Identity sealer: the default, and handy in tests.
const plainSealer = { seal: (b) => b, open: (b) => b };

// Example wiring in Electron main (documentation only):
//   const { safeStorage } = require('electron');
//   const sealer = { seal: (b) => safeStorage.encryptString(b.toString('utf8')), open: (b) => Buffer.from(safeStorage.decryptString(b), 'utf8') };
module.exports = { assertSealer, plainSealer };
