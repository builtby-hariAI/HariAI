// Built by Hari - MIT License
'use strict';
// whisper.cpp driven as a child process: one short-lived process per utterance, so idle RAM is zero.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { pcm16ToWav } = require('./wav');

/** Strip timestamps and markers whisper may print, collapse whitespace. */
function cleanTranscript(out) {
  return out.replace(/\[[0-9:.\s>-]+\]/g, '').replace(/\[(BLANK_AUDIO|MUSIC|NOISE)\]|\((?:silence|music)\)/gi, '')
    .replace(/\s+/g, ' ').trim();
}

class WhisperRunner {
  /** @param {{binary:string, binaryArgs?:string[], model:string, threads?:number, language?:string, tmpDir?:string, timeoutMs?:number}} o */
  constructor(o) {
    const given = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    Object.assign(this, { binaryArgs: [], threads: Math.max(2, Math.min(8, os.cpus().length >> 1)), language: 'en', timeoutMs: 60000, tmpDir: os.tmpdir() }, given);
    this.children = new Set();
  }

  /** @param {Buffer} pcm16 16 kHz mono PCM16LE */
  async transcribe(pcm16, { signal } = {}) {
    fs.mkdirSync(this.tmpDir, { recursive: true });
    const wav = path.join(this.tmpDir, 'utt-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.wav');
    fs.writeFileSync(wav, pcm16ToWav(pcm16));
    const args = [...this.binaryArgs, '-m', this.model, '-f', wav, '-nt', '-np', '-t', String(this.threads), '-l', this.language];
    try {
      return await new Promise((resolve, reject) => {
        const child = spawn(this.binary, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        this.children.add(child);
        let out = '';
        let err = '';
        let done = false;
        let timer = null;
        const onAbort = () => { child.kill(); finish(reject, Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })); };
        function finish(fn, v) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          fn(v);
        }
        timer = setTimeout(() => { child.kill(); finish(reject, Object.assign(new Error('Transcription timed out'), { code: 'TIMEOUT' })); }, this.timeoutMs);
        signal?.addEventListener('abort', onAbort);
        if (signal?.aborted) return onAbort();
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
        child.on('error', (e) => finish(reject, e));
        child.on('close', (code) => {
          this.children.delete(child);
          if (code === 0) finish(resolve, cleanTranscript(out));
          else finish(reject, Object.assign(new Error('whisper exited with code ' + code + ': ' + err.trim().slice(-300)), { code: this.killed ? 'CANCELLED' : 'STT_FAILED' }));
        });
      });
    } finally { fs.rmSync(wav, { force: true }); }
  }

  killAll() { this.killed = true; for (const c of this.children) c.kill(); this.children.clear(); this.killed = false; }
}

module.exports = { WhisperRunner, cleanTranscript };
