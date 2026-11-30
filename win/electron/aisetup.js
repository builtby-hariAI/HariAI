// Built by Hari - MIT License
'use strict';
const os = require('node:os');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { pickModel, catalog } = require('../ai/core/src/picker');
const { OllamaBrain } = require('../ai/core/src/ollama');
const { findOllama } = require('./runtime');

const GB = 1024 ** 3;
const run = (file, args) => new Promise((res) => execFile(file, args, { windowsHide: true, timeout: 8000 }, (e, out) => res(e ? '' : String(out))));

/** GPU: NVIDIA via nvidia-smi (exact VRAM), anything else by name from Windows (VRAM unknown, so it counts as CPU). */
async function detectGpu(exec = run) {
  const smi = (await exec('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'])).split(/\r?\n/)[0];
  if (smi && smi.includes(',')) {
    const [name, mb] = smi.split(',').map((s) => s.trim());
    const vramGb = Math.round(Number(mb) / 1024);
    if (name && vramGb > 0) return { name, vramGb, vendor: 'nvidia' };
  }
  if (process.platform === 'win32') {
    const out = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_VideoController).Name -join "|"']);
    const name = out.trim().split('|').find((n) => n && !/basic|microsoft|remote/i.test(n));
    if (name) return { name, vramGb: 0, vendor: /amd|radeon/i.test(name) ? 'amd' : /intel/i.test(name) ? 'intel' : 'none' };
  }
  return null;
}

/** What the wizard's first step shows. Reads only; starts nothing. */
async function checkSystem({ dir = os.homedir(), exec, env = process.env, ramBytes = os.totalmem(), exists } = {}) {
  const gpu = await detectGpu(exec);
  let diskFreeGb = 0;
  try { const s = await fs.promises.statfs(dir); diskFreeGb = Math.round((s.bavail * s.bsize) / GB); } catch { /* unknown */ }
  const p = findOllama({ env, exists });
  return {
    gpu: gpu && gpu.vramGb > 0 ? { name: gpu.name, vramGb: gpu.vramGb } : null,
    gpuVendor: gpu ? gpu.vendor : 'none', gpuName: gpu ? gpu.name : '',
    ramGb: Math.round(ramBytes / GB), diskFreeGb,
    ollama: { found: !!p, path: p || '' },
  };
}

/** Catalogue rows for the wizard and the model picker (both flavors). Sizes are rough (memory need x 0.6). */
function modelCatalog(recommendedIds = []) {
  const rows = [];
  for (const t of catalog.tiers) {
    for (const flavor of ['standard', 'uncensored']) {
      const m = t[flavor];
      rows.push({
        id: m.tag, name: `${t.params} ${t.label.replace(/\s*\(.*\)$/, '')}`, flavor, tier: t.id,
        blurb: t.label, sizeBytes: Math.round(t.memGB * 0.6 * 1e9), minRamGb: t.memGB,
        verified: !!m.verified, recommended: recommendedIds.includes(m.tag),
      });
    }
  }
  return rows;
}

function recommend(sys, flavor) {
  const r = pickModel({ ramGB: sys.ramGb, vramGB: sys.gpu ? sys.gpu.vramGb : 0, gpuVendor: sys.gpuVendor || 'none', os: 'win', variant: flavor });
  const where = r.runsOn === 'gpu' ? 'your graphics card' : 'your processor and memory';
  return { modelId: r.model, reason: `a ${r.tier} model fits ${where} with room to spare.${r.warnings.length ? ' ' + r.warnings[0] : ''}` };
}

/** Pull a model through Ollama (it resumes partial layers by itself). Calls onProgress({modelId,state,received,total,error}). */
async function pullModel({ runtime, fetch = globalThis.fetch, modelId, signal, onProgress }) {
  await runtime.ensureUp();
  const res = await fetch(`${runtime.origin}/api/pull`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: modelId, stream: true }), signal,
  });
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${(await res.text()).slice(0, 160)}`);
  const dec = new TextDecoder();
  let buf = '';
  let received = 0;
  let total = 0;
  const line = (l) => {
    if (!l.trim()) return;
    const j = JSON.parse(l);
    if (j.error) throw new Error(j.error);
    if (j.total) { total = j.total; received = j.completed || 0; }
    onProgress({ modelId, state: 'downloading', received, total, status: j.status });
  };
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
  }
  line(buf);
  onProgress({ modelId, state: 'done', received: total, total });
}

/** One short question to prove the model answers. */
async function quickTest({ runtime, fetch, modelId }) {
  await runtime.ensureUp();
  const brain = new OllamaBrain({ host: runtime.origin, model: modelId, keepAlive: '2m', fetch });
  const t0 = Date.now();
  let reply = '';
  for await (const ev of brain.chat({ messages: [{ role: 'user', content: 'Reply with one short friendly sentence.' }] })) if (ev.type === 'token') reply += ev.text;
  runtime.model = modelId; runtime.touch();
  if (!reply.trim()) throw new Error('The model returned an empty answer.');
  return { ok: true, ms: Date.now() - t0, reply: reply.trim().slice(0, 200) };
}
module.exports = { checkSystem, detectGpu, modelCatalog, recommend, pullModel, quickTest };
