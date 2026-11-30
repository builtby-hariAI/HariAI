// Built by Hari - MIT License
'use strict';
// TTS: Kokoro in a worker child process (killed on unload, so RAM returns to zero), with OS speech as fallback.
// Worker protocol, JSON lines. Client -> worker: {id,type:"speak",text,voice,speed,out}. Worker -> client:
// {type:"ready"} once, then {id,type:"done"} or {id,type:"error",message}. The worker writes a WAV to "out".
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

class KokoroClient {
  /** @param {{command?:string, args:string[], env?:object, tmpDir?:string, readyTimeoutMs?:number, speakTimeoutMs?:number}} o */
  constructor(o) {
    Object.assign(this, { command: process.execPath, env: {}, tmpDir: os.tmpdir(), readyTimeoutMs: 120000, speakTimeoutMs: 60000 }, o);
    this.child = null;
    this.pending = new Map();
    this.seq = 0;
  }

  start() {
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, this.args, { env: { ...process.env, ...this.env }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      this.child = child;
      let ready = false;
      const timer = setTimeout(() => { child.kill(); reject(Object.assign(new Error('Kokoro did not start in time'), { code: 'TTS_START' })); }, this.readyTimeoutMs);
      readline.createInterface({ input: child.stdout }).on('line', (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.type === 'ready') { ready = true; clearTimeout(timer); resolve(); return; }
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.type === 'done') p.resolve(); else p.reject(Object.assign(new Error(m.message || 'Kokoro failed'), { code: 'TTS_FAILED' }));
      });
      const gone = (e) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        const err = e || Object.assign(new Error('Kokoro stopped'), { code: 'TTS_FAILED' });
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        if (!ready) reject(err);
      };
      child.on('error', gone);
      child.on('close', () => gone());
      child.stdin.on('error', () => {});
    });
  }

  /** @returns {Promise<Buffer>} WAV bytes */
  async speak(text, { voice, speed = 1 } = {}) {
    if (!this.child) throw Object.assign(new Error('Kokoro is not running'), { code: 'TTS_FAILED' });
    fs.mkdirSync(this.tmpDir, { recursive: true });
    const id = ++this.seq;
    const out = path.join(this.tmpDir, 'tts-' + process.pid + '-' + id + '-' + Date.now() + '.wav');
    try {
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => { this.pending.delete(id); reject(Object.assign(new Error('Speech timed out'), { code: 'TIMEOUT' })); }, this.speakTimeoutMs);
        this.pending.set(id, { resolve: () => { clearTimeout(t); resolve(); }, reject: (e) => { clearTimeout(t); reject(e); } });
        this.child.stdin.write(JSON.stringify({ id, type: 'speak', text, voice, speed, out }) + '\n');
      });
      return fs.readFileSync(out);
    } finally { fs.rmSync(out, { force: true }); }
  }

  stop() {
    const c = this.child;
    this.child = null;
    if (c) c.kill();
  }
}

/** OS speech fallback: SAPI on Windows, `say` on macOS. Text goes through env/argv, never into a shell string. */
function osSpeechCommand(platform, text, outFile, { rate = 1 } = {}) {
  if (platform === 'win32') {
    const script = "Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;" +
      "$s.Rate=[int]$env:HARI_RATE;$s.SetOutputToWaveFile($env:HARI_OUT);$s.Speak($env:HARI_TEXT);$s.Dispose()";
    return { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script],
      env: { HARI_TEXT: text, HARI_OUT: outFile, HARI_RATE: String(Math.max(-10, Math.min(10, Math.round((rate - 1) * 10)))) } };
  }
  if (platform === 'darwin') {
    return { command: 'say', args: ['-r', String(Math.round(175 * rate)), '-o', outFile, '--data-format=LEI16@22050', '--', text], env: {} };
  }
  return null;
}

async function osSpeak(text, { platform = process.platform, tmpDir = os.tmpdir(), rate = 1, command } = {}) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const out = path.join(tmpDir, 'os-tts-' + process.pid + '-' + Date.now() + '.wav');
  const c = command ? command(text, out) : osSpeechCommand(platform, text, out, { rate });
  if (!c) throw Object.assign(new Error('No OS speech on this platform'), { code: 'NO_TTS' });
  try {
    await new Promise((resolve, reject) => {
      const p = spawn(c.command, c.args, { env: { ...process.env, ...c.env }, windowsHide: true, stdio: 'ignore' });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve() : reject(Object.assign(new Error('OS speech failed (' + code + ')'), { code: 'TTS_FAILED' }))));
    });
    return fs.readFileSync(out);
  } finally { fs.rmSync(out, { force: true }); }
}

module.exports = { KokoroClient, osSpeak, osSpeechCommand };
