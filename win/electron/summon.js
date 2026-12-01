// Built by Hari - MIT License
'use strict';
// Summon without listening: a global hotkey and the tray icon open the mic ONLY while the user presses.
// Nothing here listens for a word or a sound. The hotkey is registered only while voice is on and Game Mode is off.
//  - hold mode (default): press opens the mic, releasing the key closes it (checked every pollMs, so well inside 100 ms)
//  - tap mode (Settings): press once to start, press again to stop
// Windows gives a global shortcut press but no release, so release is read by asking a tiny helper whether the key is
// still down (GetAsyncKeyState) only while a hold is in progress. No helper = the hotkey falls back to tap.

const VK = { CONTROL: 0x11, CTRL: 0x11, COMMANDORCONTROL: 0x11, ALT: 0x12, SHIFT: 0x10, SUPER: 0x5B, SPACE: 0x20, TAB: 0x09, ENTER: 0x0D, UP: 0x26, DOWN: 0x28, LEFT: 0x25, RIGHT: 0x27 };

/** 'Control+Space' -> [0x11, 0x20]; null when a part is unknown. */
function accelToVks(accel) {
  const out = [];
  for (const raw of String(accel || '').split('+')) {
    const p = raw.trim().toUpperCase();
    if (!p) return null;
    if (VK[p] !== undefined) out.push(VK[p]);
    else if (/^[A-Z0-9]$/.test(p)) out.push(p.charCodeAt(0));
    else if (/^F([1-9]|1\d|2[0-4])$/.test(p)) out.push(0x6F + Number(p.slice(1)));
    else return null;
  }
  return out.length ? out : null;
}

const PS_SCRIPT = "Add-Type -Namespace H -Name K -MemberDefinition '[DllImport(\"user32.dll\")] public static extern short GetAsyncKeyState(int v);';"
  + "while(($l=[Console]::In.ReadLine()) -ne $null){$d=1;foreach($v in $l.Split(',')){if(([H.K]::GetAsyncKeyState([int]$v) -band 0x8000) -eq 0){$d=0}};[Console]::Out.WriteLine($d);[Console]::Out.Flush()}";

/** Key-state helper: one idle PowerShell that answers "is this key combo down?". Started on first use, stopped with stop(). Windows only. */
function createKeyPoller({ spawn, platform = process.platform } = {}) {
  let child = null; let waiting = []; let buf = ''; let dead = false;
  const available = () => platform === 'win32' && !!spawn && !dead;
  function ensure() {
    if (child || !available()) return !!child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); const w = waiting.shift(); if (w) w(line === '1'); } });
      const gone = () => { child = null; dead = true; const w = waiting; waiting = []; w.forEach((f) => f(false)); };
      child.on('error', gone); child.on('exit', gone);
    } catch { child = null; dead = true; }
    return !!child;
  }
  return {
    available,
    /** Resolves true while every key of the combo is down. Resolves false when the helper is gone (treated as released). */
    isDown(accel) {
      const vks = accelToVks(accel);
      if (!vks || !ensure()) return Promise.resolve(false);
      return new Promise((res) => { waiting.push(res); try { child.stdin.write(vks.join(',') + '\n'); } catch { res(false); } });
    },
    stop() { if (child) { try { child.kill(); } catch { /* gone */ } child = null; } waiting.forEach((f) => f(false)); waiting = []; },
  };
}

/**
 * @param {{globalShortcut:{register:Function,unregister:Function}, poller?:{available:()=>boolean, isDown:(a:string)=>Promise<boolean>, stop?:Function},
 *          cancelSpeech?:()=>void, emit:(channel:string)=>void, showWindow?:()=>void, pollMs?:number}} o
 */
function createSummon({ globalShortcut, poller = null, cancelSpeech = () => {}, emit, showWindow = () => {}, pollMs = 15 } = {}) {
  let voiceOn = false; let gameMode = false; let accel = ''; let talkMode = 'hold';
  let registered = ''; let active = null; let timer = null; let polling = false;

  const canHold = () => talkMode === 'hold' && !!poller && poller.available();
  const wanted = () => (voiceOn && !gameMode && accel ? accel : '');

  function stopPolling() { if (timer) { clearInterval(timer); timer = null; } polling = false; }
  function begin(source) {
    cancelSpeech();                 // barge-in: sound stops first, synchronously
    active = source; emit('hotkey:down');
  }
  function end() {
    stopPolling();
    if (!active) return;
    active = null; emit('hotkey:up');   // the mic closes here
  }
  function watchRelease() {
    stopPolling();
    timer = setInterval(async () => {
      if (polling) return; polling = true;
      let down = false;
      try { down = await poller.isDown(registered || accel); } catch { down = false; }
      polling = false;
      if (active === 'key' && !down) end();
    }, pollMs);
    if (timer.unref) timer.unref();
  }

  function onKey() {
    if (!wanted()) return;
    if (!canHold()) { if (active) end(); else begin('key'); return; }   // tap to talk
    if (active) return;             // key auto-repeat while held
    begin('key'); watchRelease();
  }

  function reconcile() {
    const want = wanted();
    if (registered && registered !== want) { try { globalShortcut.unregister(registered); } catch { /* none */ } registered = ''; }
    if (!want) { end(); if (poller && poller.stop) poller.stop(); return true; }
    if (registered === want) return true;
    try { if (globalShortcut.register(want, onKey)) { registered = want; return true; } } catch { /* taken by another app */ }
    return false;
  }

  return {
    /** Apply any of {voice, gameMode, hotkey, talkMode}. Returns false only when the key could not be registered. */
    update(p = {}) {
      if (p.voice !== undefined) voiceOn = !!p.voice;
      if (p.gameMode !== undefined) gameMode = !!p.gameMode;
      if (p.hotkey !== undefined) accel = String(p.hotkey || '');
      if (p.talkMode !== undefined) { talkMode = p.talkMode === 'tap' ? 'tap' : 'hold'; if (active) end(); }
      return reconcile();
    },
    /** Tray icon mouse-down: always shows the orb; listens only if voice is on, Game Mode is off, and only while pressed (hold) or until the next press (tap). */
    trayPress() {
      showWindow();
      if (!voiceOn || gameMode) return;
      if (talkMode === 'tap') { if (active) end(); else begin('tray'); return; }
      if (!active) begin('tray');
    },
    trayRelease() { if (active === 'tray' && talkMode === 'hold') end(); },
    isListening: () => !!active,
    registered: () => registered,
    dispose() { end(); if (registered) { try { globalShortcut.unregister(registered); } catch { /* none */ } registered = ''; } if (poller && poller.stop) poller.stop(); },
  };
}

module.exports = { createSummon, createKeyPoller, accelToVks };
