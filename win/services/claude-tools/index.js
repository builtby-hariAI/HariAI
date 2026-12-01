// Built by Hari - MIT License
'use strict';
/**
 * S15: HariAI's tools for the Claude brain. See docs/claude-tools.md.
 *   const tools = createClaudeTools({ toolbox, confirm, dir });          // once per engine
 *   const run = await tools.forRequest({ origin: 'local' | 'remote' });  // per chat request -> { args, env?, cleanup }
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createGate } = require('./gate');
const { createBroker } = require('./broker');

const SERVER = 'hariai';
const STDIO = path.join(__dirname, 'stdio.js');

/** Claude's name for one of our tools. */
const claudeToolName = (n) => `mcp__${SERVER}__${n}`;

/**
 * The claude flags for one request. Only flags that exist in `claude --help` on this PC:
 * --strict-mcp-config + --mcp-config <file> (only our server), --allowedTools (only our tools), --tools '' (no built-in tools),
 * --setting-sources '' (no user, project or local settings or hooks), --disable-slash-commands.
 */
function buildToolArgs({ configFile, toolNames }) {
  return ['--strict-mcp-config', '--mcp-config', configFile, '--allowedTools', toolNames.map(claudeToolName).join(','),
    '--tools', '', '--setting-sources', '', '--disable-slash-commands'];
}

function createClaudeTools({ toolbox, confirm, nodePath = process.execPath, dir, confirmMs, maxAsks, stdioPath = STDIO, nodeEnv = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} }) {
  if (!dir) throw new Error('dir (a private folder for the per-request config) is required');
  const gate = createGate({ toolbox, confirm, confirmMs, maxAsks });
  const broker = createBroker({ gate });
  return {
    gate, broker,
    async forRequest({ origin = 'local' } = {}) {
      const port = await broker.start();
      const s = broker.open(origin === 'local' ? 'local' : 'remote');
      fs.mkdirSync(dir, { recursive: true });
      const configFile = path.join(dir, `mcp-${crypto.randomBytes(6).toString('hex')}.json`);
      // The token is only valid for this one request. The file is removed when it ends.
      const cfg = { mcpServers: { [SERVER]: { command: nodePath, args: [stdioPath], env: { ...nodeEnv, HARIAI_TOOLS_PORT: String(port), HARIAI_TOOLS_TOKEN: s.token } } } };
      fs.writeFileSync(configFile, JSON.stringify(cfg), { mode: 0o600 });
      return {
        args: buildToolArgs({ configFile, toolNames: toolbox.names() }),
        configFile,
        cleanup: () => { s.close(); try { fs.rmSync(configFile, { force: true }); } catch { /* gone */ } },
      };
    },
    stop: () => broker.stop(),
  };
}
module.exports = { createClaudeTools, buildToolArgs, claudeToolName, SERVER };
