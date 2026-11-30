// Built by Hari - MIT License
'use strict';
// One shared check for names that may end up as a file name on Windows (notes, synced settings keys, memory text).
// Rejects: Windows device names (CON PRN AUX NUL COM1-9 LPT1-9, with or without an extension), ':' (NTFS alternate
// data streams, drive letters), control characters, trailing dots and spaces, and the characters Windows forbids.
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const FORBIDDEN = /[<>:"|?*\\]/;

// One path segment (a file or folder name).
function isSafeSegment(name) {
  if (typeof name !== 'string' || !name || name.length > 255) return false;
  if (CONTROL.test(name) || FORBIDDEN.test(name)) return false;
  if (/[. ]$/.test(name)) return false;
  const stem = name.split('.')[0].replace(/[ ]+$/, ''); // "CON.txt", "con.tar.gz" and "CON .txt" all open the device
  return !DEVICE.test(stem);
}

// A posix relative path: every segment must be safe ('/' is the only separator).
const isSafePath = (rel) => typeof rel === 'string' && rel.split('/').every(isSafeSegment);

// Free text (memory facts): only the control-character rule applies; tab and CR/LF are ordinary whitespace there.
// eslint-disable-next-line no-control-regex
const isCleanText = (s) => typeof s === 'string' && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);

module.exports = { isSafeSegment, isSafePath, isCleanText };
