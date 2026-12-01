// Built by Hari - MIT License
'use strict';
// Main-process glue: connects a VoiceEngine to Electron IPC. Lazy (nothing is started here), unloads via the
// engine's idle timer, and stops everything when Game Mode turns on. `ipcMain` and `gameMode` are injected.
const CH = {
  start: 'voice:start', audio: 'voice:audio', stop: 'voice:stop', cancel: 'voice:cancel', speak: 'voice:speak',
  finish: 'voice:finish', chunk: 'voice:chunk', speechDone: 'voice:speechdone', played: 'voice:played', stopSpeech: 'voice:stopspeech', status: 'voice:status', level: 'voice:level', state: 'voice:state', game: 'voice:gamemode',
};

/**
 * @param {{ipcMain:object, voice:object, send:(channel:string, payload:any)=>void,
 *          gameMode?:{on:Function,off?:Function,isOn?:()=>boolean}}} o
 * @returns {{dispose:()=>void}}
 */
function registerVoiceIpc({ ipcMain, voice, send, gameMode }) {
  const safe = (fn) => async (...a) => {
    try { return { ok: true, value: await fn(...a) }; } catch (e) { return { ok: false, code: e.code || 'ERROR', message: e.message }; }
  };
  const onAudio = (_e, chunk) => voice.pushAudio(Buffer.from(chunk));

  ipcMain.handle(CH.start, safe(() => voice.startListening()));
  ipcMain.on(CH.audio, onAudio);
  ipcMain.handle(CH.stop, safe(() => voice.stopListening()));
  ipcMain.handle(CH.cancel, safe(() => voice.cancelListening()));
  ipcMain.handle(CH.speak, safe(async (_e, text, opts) => {
    const r = await voice.speak(String(text), { voice: opts && opts.voice, speed: opts && opts.speed, userInitiated: !!(opts && opts.userInitiated) });
    return { engine: r.engine, wav: new Uint8Array(r.wav) };
  }));
  ipcMain.handle(CH.finish, safe(() => voice.finishReply()));
  ipcMain.handle(CH.status, safe(() => voice.status()));

  // streamed speech: the engine hands each sentence's audio to the page and waits for 'played'; barge-in sends 'stopspeech'
  const onChunk = ({ wav }) => send(CH.chunk, new Uint8Array(wav));
  const onStopSpeech = () => send(CH.stopSpeech, null);
  const onPlayed = () => voice.speechPlayed && voice.speechPlayed();
  const onSpeechDone = () => send(CH.speechDone, null);
  voice.on('speech-chunk', onChunk); voice.on('speech-stop', onStopSpeech); voice.on('speech-done', onSpeechDone);
  ipcMain.on(CH.played, onPlayed);

  const onLevel = (l) => send(CH.level, l);
  const onState = (s) => send(CH.state, s);
  voice.on('level', onLevel);
  voice.on('state', onState);

  const onGame = (on) => { voice.setGameMode(!!on); send(CH.game, !!on); };
  if (gameMode) {
    gameMode.on('change', onGame);
    if (gameMode.isOn && gameMode.isOn()) onGame(true);
  }

  return {
    dispose() {
      for (const c of [CH.start, CH.stop, CH.cancel, CH.speak, CH.finish, CH.status]) ipcMain.removeHandler && ipcMain.removeHandler(c);
      ipcMain.removeListener && ipcMain.removeListener(CH.audio, onAudio);
      voice.off('speech-chunk', onChunk); voice.off('speech-stop', onStopSpeech); voice.off('speech-done', onSpeechDone);
      ipcMain.removeListener && ipcMain.removeListener(CH.played, onPlayed);
      voice.off('level', onLevel); voice.off('state', onState);
      if (gameMode && gameMode.off) gameMode.off('change', onGame);
    },
  };
}

module.exports = { registerVoiceIpc, CHANNELS: CH };
