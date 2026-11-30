// Built by Hari - MIT License
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const MAGIC = 'HARIENC1:';

/**
 * Encrypt-at-rest for memory, chats and the personality profile (Hari's privacy answer).
 * `crypt` is Electron safeStorage ({available, encrypt, decrypt}); on Windows that is DPAPI, tied to the OS login.
 * Files start with "HARIENC1:" then base64. Plain files from older versions are still read and are sealed on the next write.
 * Without OS encryption the data is kept as plain text (never a home-made cipher) and `active` is false so Settings can say so.
 */
class Sealer {
  constructor(crypt) { this.crypt = crypt || null; }
  get active() { try { return !!(this.crypt && this.crypt.available()); } catch { return false; } }
  /** Text of a file, decrypting if sealed. null when missing; '' when sealed but unreadable (e.g. another Windows user). */
  read(file) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
    if (!raw.startsWith(MAGIC)) return raw;
    if (!this.active) return '';
    try { return this.crypt.decrypt(Buffer.from(raw.slice(MAGIC.length), 'base64')); } catch { return ''; }
  }
  /** Atomic write; sealed when OS encryption is available. */
  write(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const body = this.active ? MAGIC + Buffer.from(this.crypt.encrypt(String(text))).toString('base64') : String(text);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  isSealed(file) { try { return fs.readFileSync(file, 'utf8').startsWith(MAGIC); } catch { return false; } }
  /** Re-write a plain file as sealed (no-op when already sealed or encryption is unavailable). */
  seal(file) { if (!this.active || this.isSealed(file)) return false; const t = this.read(file); if (t === null) return false; this.write(file, t); return true; }
  /** Adapter for ai/core Memory({io}). */
  io() { return { read: (f) => this.read(f), write: (f, t) => this.write(f, t) }; }
}

module.exports = { Sealer, MAGIC };
