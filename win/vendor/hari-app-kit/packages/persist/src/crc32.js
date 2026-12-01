// Built by Hari - MIT License
'use strict';
// CRC-32 (IEEE 802.3, same as zlib/PNG). Node built-ins only; zlib.crc32 is used when present (Node 22+).
const zlib = require('node:zlib');
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32Soft(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function crc32(buf) {
  if (typeof buf === 'string') buf = Buffer.from(buf, 'utf8');
  return typeof zlib.crc32 === 'function' ? zlib.crc32(buf) >>> 0 : crc32Soft(buf);
}
const crc32Hex = (buf) => crc32(buf).toString(16).padStart(8, '0');
module.exports = { crc32, crc32Soft, crc32Hex };
