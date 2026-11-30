// Built by Hari - MIT License
'use strict';
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const GB = 1024 ** 3;
const run = (file, args) => new Promise((res) => execFile(file, args, { windowsHide: true, timeout: 8000 }, (e, out) => res(e ? '' : String(out))));

/** Where Ollama keeps models: OLLAMA_MODELS (on Hari's PC G:\Developer\LocalAI-Ollama\models), else ~/.ollama/models. */
function modelsDir(env = process.env, home = os.homedir()) {
  return env.OLLAMA_MODELS && env.OLLAMA_MODELS.trim() ? env.OLLAMA_MODELS.trim() : path.join(home, '.ollama', 'models');
}

/** Free bytes on the drive holding dir (walks up to the nearest existing parent, since the folder may not exist yet). */
async function freeBytes(dir, statfs = fs.promises.statfs) {
  let d = path.resolve(dir);
  for (let i = 0; i < 64; i++) {
    try { const s = await statfs(d); return Number(s.bavail) * Number(s.bsize); } catch { /* try parent */ }
    const p = path.dirname(d);
    if (p === d) break;
    d = p;
  }
  return 0;
}

/** GPU: nvidia-smi for exact NVIDIA VRAM; otherwise Windows WMI by name (AdapterRAM is capped at 4 GB, so VRAM stays unknown). */
async function detectGpu(exec = run, platform = process.platform) {
  const smi = (await exec('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'])).split(/\r?\n/).filter(Boolean);
  const best = smi.map((l) => l.split(',').map((s) => s.trim())).filter((p) => p.length >= 2 && Number(p[1]) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]))[0];
  if (best) return { name: best[0], vramGb: Math.round((Number(best[1]) / 1024) * 10) / 10, vendor: 'nvidia', source: 'nvidia-smi' };
  if (platform === 'win32') {
    const out = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_VideoController).Name -join "|"']);
    const name = out.trim().split('|').map((s) => s.trim()).find((n) => n && !/basic|microsoft|remote|virtual/i.test(n));
    if (name) {
      const vendor = /amd|radeon/i.test(name) ? 'amd' : /intel/i.test(name) ? 'intel' : /nvidia|geforce|rtx|gtx/i.test(name) ? 'nvidia' : 'none';
      return { name, vramGb: 0, vendor, source: 'wmi' };
    }
  }
  return null;
}

/** true on battery (discharging), false on AC or a desktop, null when unknown. BatteryStatus 1 = discharging. */
async function detectOnBattery(exec = run, platform = process.platform) {
  if (platform !== 'win32') return null;
  const out = (await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_Battery | Select-Object -First 1).BatteryStatus'])).trim();
  if (!out) return false; // no battery: a desktop
  return out === '1';
}

/** Read-only hardware snapshot. Starts nothing. */
async function detectHardware({ exec = run, env = process.env, ramBytes = os.totalmem(), statfs, platform = process.platform, dir, threads = os.cpus().length } = {}) {
  const gpu = await detectGpu(exec, platform);
  const md = dir || modelsDir(env);
  const diskFreeBytes = await freeBytes(md, statfs);
  return {
    gpu, gpuVendor: gpu ? gpu.vendor : 'none', vramGb: gpu ? gpu.vramGb : 0,
    ramGb: Math.round((ramBytes / GB) * 10) / 10, diskFreeBytes, diskFreeGb: Math.round((diskFreeBytes / GB) * 10) / 10,
    modelsDir: md, onBattery: await detectOnBattery(exec, platform), cpuThreads: threads,
  };
}
module.exports = { detectHardware, detectGpu, detectOnBattery, freeBytes, modelsDir, GB };
