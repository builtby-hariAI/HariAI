// Built by Hari - MIT License
'use strict';
// Mark-of-the-Web for files that came from another device, so Windows SmartScreen / Office Protected View and
// macOS Gatekeeper treat them as downloaded. Windows: NTFS alternate data stream "Zone.Identifier" with ZoneId=3
// (Internet). macOS: com.apple.quarantine extended attribute. Other systems: nothing to do.
const fs = require('node:fs');
const { execFile } = require('node:child_process');

const ZONE = '[ZoneTransfer]\r\nZoneId=3\r\n';
const zoneIdentifierContent = () => ZONE;
// flags 0083 = downloaded + user approved-open-later style value used by browsers; origin app name; unix time in hex.
const quarantineValue = (now = Date.now()) => `0083;${Math.floor(now / 1000).toString(16)};HariApps;`;

/** Mark one saved file. Resolves true if a mark was written. Never throws. Injectable for tests. */
async function markReceived(file, { platform = process.platform, writeFile = fs.promises.writeFile, exec = execFile, now = Date.now() } = {}) {
  try {
    if (platform === 'win32') { await writeFile(`${file}:Zone.Identifier`, ZONE); return true; }
    if (platform === 'darwin') {
      await new Promise((resolve, reject) => exec('/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantineValue(now), file], (e) => (e ? reject(e) : resolve())));
      return true;
    }
  } catch { /* FAT/exFAT drives have no streams; a missing mark must not lose the file */ }
  return false;
}

module.exports = { markReceived, zoneIdentifierContent, quarantineValue };
