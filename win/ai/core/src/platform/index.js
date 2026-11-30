// Built by Hari - MIT License
'use strict';
const { createWinPlatform } = require('./win');
const { createMacPlatform } = require('./mac');

/**
 * Platform adapter interface:
 *  id, openApp(name)->{undo}, openFile(path), frontmostApp()->string,
 *  findFiles({roots,query,maxResults})->{files,truncated},
 *  trash.moveToTrash(path)->{handle}, trash.restore(path, handle)
 */
function createPlatform(id = process.platform, overrides = {}) {
  if (id === 'win32' || id === 'win') return createWinPlatform(overrides);
  if (id === 'darwin' || id === 'mac') return createMacPlatform(overrides);
  throw new Error(`Unsupported platform: ${id}`);
}
module.exports = { createPlatform };
