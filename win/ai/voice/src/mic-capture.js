// Built by Hari - MIT License
// Renderer-side mic capture (plain browser JS, loaded by the preload/renderer, not by Node).
// getUserMedia -> AudioWorklet -> 16 kHz mono PCM16 chunks handed to `onChunk(ArrayBuffer)`.
// The mic is opened only between start() and stop(): nothing listens while idle.
// Usage: const cap = createMicCapture(chunk => window.hariVoice.pushAudio(chunk));
//        await cap.start();  ...  cap.stop();

(function (root) {
  const WORKLET = `
    class Pcm16 extends AudioWorkletProcessor {
      constructor() { super(); this.buf = []; this.n = 0; }
      process(inputs) {
        const ch = inputs[0] && inputs[0][0];
        if (ch) { this.buf.push(new Float32Array(ch)); this.n += ch.length; }
        if (this.n >= 1600) { // ~100 ms at 16 kHz
          const out = new Int16Array(this.n); let o = 0;
          for (const b of this.buf) for (let i = 0; i < b.length; i++) out[o++] = Math.max(-1, Math.min(1, b[i])) * 32767;
          this.port.postMessage(out.buffer, [out.buffer]); this.buf = []; this.n = 0;
        }
        return true;
      }
    }
    registerProcessor('hari-pcm16', Pcm16);`;

  /** @param {(chunk:ArrayBuffer)=>void} onChunk @param {{workletUrl?:string}} [opts] workletUrl: a same-origin file (needed when the page's CSP has no blob: scripts) */
  function createMicCapture(onChunk, opts = {}) {
    let stream = null, ctx = null, node = null;
    return {
      async start() {
        if (stream) return;
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
        ctx = new AudioContext({ sampleRate: 16000 }); // the browser resamples the mic for us
        if (opts.workletUrl) await ctx.audioWorklet.addModule(opts.workletUrl);
        else {
          const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
        }
        node = new AudioWorkletNode(ctx, 'hari-pcm16');
        node.port.onmessage = (e) => onChunk(e.data);
        ctx.createMediaStreamSource(stream).connect(node);
      },
      stop() {
        if (node) { node.disconnect(); node = null; }
        if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
        if (ctx) { ctx.close(); ctx = null; }
      },
    };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { createMicCapture };
  else root.createMicCapture = createMicCapture;
})(typeof window !== 'undefined' ? window : globalThis);
