// Built by Hari - MIT License
'use strict';
// Entry point claude launches ("node stdio.js"). Needs HARIAI_TOOLS_PORT and HARIAI_TOOLS_TOKEN from the app. No shell, no files: it only forwards to the app.
const { createMcpServer } = require('./mcp');
const { connectBridge } = require('./broker');

const port = Number(process.env.HARIAI_TOOLS_PORT); const token = process.env.HARIAI_TOOLS_TOKEN;
if (!port || !token) { process.stderr.write('HariAI tools: missing bridge settings\n'); process.exit(2); }
const bridge = connectBridge({ port, token });
createMcpServer(bridge).serve(process.stdin, process.stdout);
process.stdin.on('end', () => { bridge.close(); process.exit(0); });
