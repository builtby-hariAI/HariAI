// Built by Hari - MIT License
// HariAI phone page: pair by code once, then chat with the home PC (streamed) by text or push-to-talk.
// Only talks to its own origin. Chat history is kept in memory only (nothing sensitive stored on the phone).
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };
  const MSG = {
    game_mode: 'Your PC is in Game Mode right now, so HariAI is resting. Try again after the game.',
    app_closed: 'HariAI is closed on your PC. Open it there and try again.',
    rate_limited: 'Slow down a little, then try again.',
    busy: 'HariAI is answering someone else. Try again in a moment.',
    model_error: 'The model on your PC had a problem. Try again.',
    bad_code: 'That code did not work. Check the code on your PC and try again.',
    offline: 'Cannot reach your PC. Check that Tailscale is on and HariAI is open.',
  };
  const history = [];
  const announcer = HariPtt.createAnnouncer($('sr'));
  let replySeq = 0;
  let token = store.get('hariai.token');
  let busy = false;
  let speakOn = store.get('hariai.speak') === '1';

  // ----- theme -----
  const root = document.documentElement;
  if (store.get('hariai.theme')) root.dataset.theme = store.get('hariai.theme');
  $('theme').addEventListener('click', () => {
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme:dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    store.set('hariai.theme', root.dataset.theme);
  });

  // ----- views -----
  function show() {
    $('pair').classList.toggle('hidden', !!token);
    $('chat').classList.toggle('hidden', !token);
    $('state').textContent = token ? 'Home brain, paired' : 'Not paired yet';
    if (token) setPill(true);
  }
  function setPill(ok, text) {
    const p = $('pill');
    p.classList.toggle('off', !ok);
    p.textContent = text || (ok ? 'Connected' : 'Away');
  }
  function add(cls, text) {
    const d = document.createElement('div');
    d.className = 'msg ' + cls;
    d.textContent = text;
    $('log').appendChild(d);
    $('log').scrollTop = $('log').scrollHeight;
    return d;
  }
  const say = (key) => MSG[key] || MSG.offline;

  // ----- pairing -----
  $('pairBtn').addEventListener('click', async () => {
    $('perr').textContent = '';
    const code = $('code').value.replace(/\D/g, '');
    if (code.length !== 6) { $('perr').textContent = 'Enter the 6-digit code.'; return; }
    $('pairBtn').disabled = true;
    try {
      const r = await fetch('api/pair', { method: 'POST', body: JSON.stringify({ code, name: $('dname').value }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.token) { $('perr').textContent = say(j.error); return; }
      token = j.token; store.set('hariai.token', token); $('code').value = ''; show();
      add('s', 'Paired. Ask me anything.');
    } catch { $('perr').textContent = say('offline'); }
    $('pairBtn').disabled = false;
  });
  $('unpair').addEventListener('click', () => {
    token = null; store.del('hariai.token'); history.length = 0; $('log').textContent = ''; show();
  });

  // ----- chat -----
  async function ask(text) {
    if (busy || !text.trim()) return;
    busy = true; $('send').disabled = true; $('cerr').textContent = '';
    history.push({ role: 'user', content: text });
    add('u', text);
    const bubble = add('a', '');
    let answer = '';
    try {
      const r = await fetch('api/chat', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ messages: history.slice(-20) }) });
      if (r.status === 401) { token = null; store.del('hariai.token'); show(); bubble.remove(); history.pop(); $('perr').textContent = 'Please pair again.'; return; }
      if (!r.ok || !r.body) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'offline'); }
      setPill(true);
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.token) { answer += ev.token; bubble.textContent = answer; $('log').scrollTop = $('log').scrollHeight; }
          if (ev.error) throw new Error(ev.error);
        }
      }
      history.push({ role: 'assistant', content: answer });
      announcer.reply(++replySeq, answer);   // once, when the reply is finished (not while it streams)
      if (speakOn && answer && 'speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(answer));
    } catch (e) {
      if (!answer) { bubble.remove(); history.pop(); } else history.push({ role: 'assistant', content: answer });
      $('cerr').textContent = say(e.message);
      setPill(false, e.message === 'game_mode' ? 'Game Mode' : 'Away');
    } finally { busy = false; $('send').disabled = false; }
  }
  $('send').addEventListener('click', () => { const t = $('text').value; $('text').value = ''; ask(t); });
  $('text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('send').click(); } });

  // ----- voice replies toggle -----
  const syncSpeak = () => { $('speak').textContent = 'Voice replies: ' + (speakOn ? 'on' : 'off'); $('speak').setAttribute('aria-pressed', String(speakOn)); };
  $('speak').addEventListener('click', () => { speakOn = !speakOn; store.set('hariai.speak', speakOn ? '1' : '0'); syncSpeak(); });
  syncSpeak();

  // ----- push to talk (the phone browser's own speech recognition; needs HTTPS = tailscale serve) -----
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { $('ptt').disabled = true; $('mnote').textContent = 'This browser has no speech recognition. Type your message instead (on iPhone, use Safari 14.5 or newer).'; }
  else {
    let rec = null; let heard = '';
    const startRec = () => {
      if (rec || busy) return;
      rec = new SR(); rec.interimResults = true; rec.continuous = false; rec.lang = navigator.language || 'en-US'; heard = '';
      rec.onresult = (ev) => { heard = Array.from(ev.results).map((r) => r[0].transcript).join(' '); $('text').value = heard; };
      rec.onerror = (ev) => { $('cerr').textContent = ev.error === 'not-allowed' ? 'Microphone is blocked. Allow it in the browser settings.' : 'Could not hear that. Try again.'; };
      rec.onend = () => { $('ptt').classList.remove('live'); $('ptt').setAttribute('aria-pressed', 'false'); rec = null; if (heard.trim()) { const t = heard; heard = ''; $('text').value = ''; ask(t); } };
      $('ptt').classList.add('live'); $('cerr').textContent = '';
      try { rec.start(); } catch { rec = null; $('ptt').classList.remove('live'); }
    };
    const stopRec = () => { if (rec) { try { rec.stop(); } catch { /* ignore */ } } };
    // Pointer hold, keyboard hold (Space / Enter) and screen-reader tap-to-start / tap-to-stop all go through one controller (ptt.js).
    HariPtt.createPtt({ button: $('ptt'), start: startRec, stop: stopRec, isLive: () => !!rec, announce: (m) => announcer.say(m) });
  }

  // ----- offline-cached shell -----
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* needs HTTPS or localhost */ });
  show();
})();
