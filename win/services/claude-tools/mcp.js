// Built by Hari - MIT License
'use strict';
/** A tiny MCP server over stdio (newline-delimited JSON-RPC 2.0). Only tools/list and tools/call. `backend` = {list(): Promise<tool[]>, call(name,args): Promise<{ok,result?,error?}>}. */
const MAX_TEXT = 20000;
const text = (s) => ({ content: [{ type: 'text', text: String(s).slice(0, MAX_TEXT) }] });

function createMcpServer(backend, { name = 'hariai', version = '1.0.0' } = {}) {
  async function handle(msg) {
    const { method, params } = msg;
    switch (method) {
      case 'initialize': return { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: { listChanged: false } }, serverInfo: { name, version } };
      case 'ping': return {};
      case 'tools/list': {
        const tools = await backend.list();
        return { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters, annotations: { readOnlyHint: !!t.readOnly, destructiveHint: !t.readOnly, openWorldHint: false } })) };
      }
      case 'tools/call': {
        const r = await backend.call(String(params && params.name), params && params.arguments);
        if (r && r.ok) return text(JSON.stringify(r.result === undefined ? { ok: true } : r.result));
        return { ...text((r && r.error) || 'refused'), isError: true };
      }
      default:
        throw Object.assign(new Error(`method not found: ${String(method).slice(0, 60)}`), { rpc: -32601 });
    }
  }
  /** Wire to streams. Returns a function that stops reading. */
  function serve(input, output) {
    let buf = '';
    input.setEncoding('utf8');
    const send = (o) => output.write(JSON.stringify(o) + '\n');
    const hasId = (m) => m.id !== undefined && m.id !== null;
    const onLine = async (line) => {
      if (!line.trim()) return;
      let msg; try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); return; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
      try {
        const result = await handle(msg);
        if (hasId(msg)) send({ jsonrpc: '2.0', id: msg.id, result });
      } catch (e) {
        if (hasId(msg)) send({ jsonrpc: '2.0', id: msg.id, error: { code: e.rpc || -32603, message: String(e.message || e).slice(0, 200) } });
      }
    };
    const onData = (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); } };
    input.on('data', onData);
    return () => input.off('data', onData);
  }
  return { handle, serve };
}
module.exports = { createMcpServer };
