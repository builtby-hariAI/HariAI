// Built by Hari - MIT License
'use strict';
// A fake `claude`: reads --mcp-config like the real CLI, starts ONLY the servers in it, speaks MCP over stdio,
// makes the tool calls listed in the prompt ({"calls":[{"name","args"}]}) and prints each answer as a text token.
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const argv = process.argv.slice(2);
const cfgPath = argv[argv.indexOf('--mcp-config') + 1];
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', async () => {
  const calls = JSON.parse(input).calls || [];
  const [[, def]] = Object.entries(cfg.mcpServers);
  const child = spawn(def.command, def.args, { env: { ...process.env, ...def.env }, stdio: ['pipe', 'pipe', 'inherit'], shell: false });
  let buf = ''; let id = 0; const waiting = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } } });
  const rpc = (method, params) => new Promise((res) => { const i = ++id; waiting.set(i, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
  const say = (o) => process.stdout.write(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: JSON.stringify(o) } } }) + '\n');
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const listed = (await rpc('tools/list')).result.tools;
  say({ listed: listed.map((t) => t.name) });
  for (const c of calls) {
    const r = c.method ? await rpc(c.method, {}) : await rpc('tools/call', { name: c.name, arguments: c.args });
    say({ call: c.name || c.method, error: !!(r.error || (r.result && r.result.isError)), text: r.result && r.result.content ? r.result.content[0].text : r.error && r.error.message });
  }
  child.stdin.end();
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'done' }) + '\n');
});
