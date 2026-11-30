// Built by Hari - MIT License
'use strict';
// OS keychain adapter for pair keys. Interface (all synchronous, secrets are short strings):
//   { name, available(), get(account) -> string|null, set(account, secret), delete(account) }
// Backends: macOS Keychain (`security` CLI), Windows DPAPI (encrypted file, current-user scope;
// via Electron safeStorage when running inside Electron, otherwise a tiny PowerShell call),
// and the plain owner-only file kept by Store as the fallback (it is not an adapter: Store
// uses it whenever the adapter is missing or throws).
// Note: the macOS `security` CLI takes the secret as an argument, so it is briefly visible to
// other processes of the same user on that Mac; the pair key is also protected by the pairing
// code and per-session keys. The PowerShell path sends the secret on stdin, not in arguments.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const SERVICE = 'HariAI device sync';
const fileFor = (dir, account) => path.join(dir, crypto.createHash('sha256').update(account).digest('hex').slice(0, 32) + '.key');

function macKeychain({ exec = execFileSync, platform = process.platform } = {}) {
  const run = (args) => String(exec('security', args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }));
  return {
    name: 'macos-keychain',
    available: () => platform === 'darwin',
    get(account) {
      try { return run(['find-generic-password', '-a', account, '-s', SERVICE, '-w']).replace(/\r?\n$/, ''); } catch { return null; }
    },
    set(account, secret) { run(['add-generic-password', '-a', account, '-s', SERVICE, '-w', secret, '-U']); },
    delete(account) { try { run(['delete-generic-password', '-a', account, '-s', SERVICE]); } catch { /* not there */ } },
  };
}

// Encrypted-at-rest files in `dir`; `protect`/`unprotect` do the OS-bound encryption on Buffers.
function encryptedFiles(name, dir, protect, unprotect, isAvailable) {
  return {
    name,
    available: isAvailable,
    get(account) {
      try { return unprotect(fs.readFileSync(fileFor(dir, account))).toString('utf8'); } catch { return null; }
    },
    set(account, secret) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(fileFor(dir, account), protect(Buffer.from(secret, 'utf8')), { mode: 0o600 });
    },
    delete(account) { try { fs.unlinkSync(fileFor(dir, account)); } catch { /* not there */ } },
  };
}

const PS_PROTECT = "$i=[Console]::In.ReadToEnd().Trim();[void][Reflection.Assembly]::LoadWithPartialName('System.Security');" +
  "$b=[Convert]::FromBase64String($i);$e=[Text.Encoding]::UTF8.GetBytes('hariai-sync');" +
  "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$e,'CurrentUser'))";
const PS_UNPROTECT = PS_PROTECT.replace('::Protect(', '::Unprotect(');

// Windows DPAPI through a short PowerShell call (secret on stdin, never on the command line).
function dpapiKeychain({ dir, exec = execFileSync, platform = process.platform } = {}) {
  const ps = (script, stdinText) => String(exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { input: stdinText, timeout: 20000, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })).trim();
  // Files hold the base64 DPAPI blob; the script takes and returns base64 text.
  const protect = (buf) => Buffer.from(ps(PS_PROTECT, buf.toString('base64')), 'utf8');
  const unprotect = (stored) => Buffer.from(ps(PS_UNPROTECT, stored.toString('utf8')), 'base64');
  return encryptedFiles('windows-dpapi', dir, protect, unprotect, () => platform === 'win32');
}

// Electron: safeStorage uses DPAPI on Windows, Keychain on macOS, and the OS secret store elsewhere.
function electronKeychain({ safeStorage, dir }) {
  return encryptedFiles('electron-safestorage', dir,
    (buf) => safeStorage.encryptString(buf.toString('utf8')),
    (stored) => Buffer.from(safeStorage.decryptString(stored), 'utf8'),
    () => !!safeStorage && safeStorage.isEncryptionAvailable());
}

// Pick the best adapter for this machine, or null (Store then keeps the owner-only file).
function chooseKeychain({ dir, platform = process.platform, safeStorage = null, exec } = {}) {
  const candidates = [];
  if (safeStorage) candidates.push(electronKeychain({ safeStorage, dir }));
  if (platform === 'darwin') candidates.push(macKeychain({ exec, platform }));
  if (platform === 'win32') candidates.push(dpapiKeychain({ dir, exec, platform }));
  return candidates.find((c) => { try { return c.available(); } catch { return false; } }) || null;
}

module.exports = { macKeychain, dpapiKeychain, electronKeychain, chooseKeychain, SERVICE };
