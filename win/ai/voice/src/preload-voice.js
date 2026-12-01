// Built by Hari - MIT License
'use strict';
// Preload script (contextIsolation on): exposes window.hariVoice to the orb. No Node access leaks to the page.
// Mic capture (src/mic-capture.js) runs in the page and calls hariVoice.pushAudio(chunk).
const { contextBridge, ipcRenderer } = require('electron');
const CH = { start: 'voice:start', audio: 'voice:audio', stop: 'voice:stop', cancel: 'voice:cancel', speak: 'voice:speak', finish: 'voice:finish', chunk: 'voice:chunk', speechDone: 'voice:speechdone', played: 'voice:played', stopSpeech: 'voice:stopspeech', status: 'voice:status', level: 'voice:level', state: 'voice:state', game: 'voice:gamemode' };
const sub = (ch) => (fn) => { const h = (_e, v) => fn(v); ipcRenderer.on(ch, h); return () => ipcRenderer.removeListener(ch, h); };

contextBridge.exposeInMainWorld('hariVoice', {
  start: () => ipcRenderer.invoke(CH.start),
  pushAudio: (chunk) => ipcRenderer.send(CH.audio, chunk),
  stop: () => ipcRenderer.invoke(CH.stop),
  cancel: () => ipcRenderer.invoke(CH.cancel),
  speak: (text, opts) => ipcRenderer.invoke(CH.speak, text, opts),
  finishReply: () => ipcRenderer.invoke(CH.finish),
  status: () => ipcRenderer.invoke(CH.status),
  onSpeechChunk: sub(CH.chunk), onSpeechStop: sub(CH.stopSpeech), onSpeechDone: sub(CH.speechDone), speechPlayed: () => ipcRenderer.send(CH.played),
  onLevel: sub(CH.level), onState: sub(CH.state), onGameMode: sub(CH.game),
});
