// Built by Hari - MIT License
/* HariAI: Life section for PC Manager (Today, Habits, Health, Money, Car, Career, Imports, Weekly).
   Talks only to the local helper (/api/life/*, contract in PC-Maintenance/life-os-spec.md). Fully offline.
   Snappy + live: every tab paints instantly from the last cached answer, then refreshes; while a Life view
   or the Home "Log today" card is on screen, GET /api/life/version is polled every 3 s and tabs re-fetch only
   when it changes (edits from the AI chat, the phone or the importers show up by themselves).
   Check-in taps are optimistic: the UI changes first, and rolls back with a toast if the save fails.
   Shared data layer: window.HGLife (also used by lifelog.js).
   Test helpers (never touch the real notes):  ?lifemock=1  sample data in memory   ?lifemock=empty  day-one state
                                              ?lifedate=YYYY-MM-DD  Today tab writes to that date instead of today
   Settings read: life.enabled, life.habits, life.track.{health,money,car,career}, life.imports.enabled,
     ai.weekly.enabled, ai.weekly.time, life.money.currency, life.car.nextService {mileage,date}
   Class prefix: hg-life- */
(function () {
  'use strict';
  var V = window.HGViews = window.HGViews || {};

  /* ---------------- helpers ---------------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(v) { return v !== null && v !== undefined && v !== '' && isFinite(+v) ? +v : null; }
  function asArr(x) { if (Array.isArray(x)) return x; if (x == null || x === '') return []; if (typeof x === 'object' && Array.isArray(x.value)) return x.value; return [x]; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dayKey(d) { d = d instanceof Date ? d : new Date(d); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fromKey(k) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(k || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null; }
  function addDays(k, n) { var t = new Date(fromKey(k)); t.setDate(t.getDate() + n); return dayKey(t); }
  function fmtLong(k) { var t = fromKey(k); return t == null ? '' : new Date(t).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }); }
  function fmtShort(k) { var t = fromKey(k); return t == null ? '' : new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); }
  function fmtMD(k) { var t = fromKey(k); return t == null ? '' : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  function fmtN(v, d) { return v == null ? 'n/a' : (+v).toLocaleString(undefined, { maximumFractionDigits: d == null ? 1 : d }); }
  function hm(min) { min = Math.round(+min || 0); var h = Math.floor(min / 60), m = min % 60; return h ? h + ' h' + (m ? ' ' + m + ' min' : '') : m + ' min'; }
  function plural(n, w, ws) { return fmtN(n, 0) + ' ' + (n === 1 ? w : (ws || w + 's')); }
  function sget(ctx, k, def) {
    try { var s = ctx && ctx.settings; var v = s && s.get(k); if (v === undefined || v === null) v = s && s.get('ui.' + k); return v === undefined || v === null ? def : v; } catch (e) { return def; }
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  function info(id, text) { return ' <i data-info="life.' + id + '" data-text="' + esc(text) + '"></i>'; }
  function qparam(name) { var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(location.search); return m ? decodeURIComponent(m[1]) : null; }
  function isVisible(el) { return !!(el && el.isConnected && el.offsetParent !== null && !document.hidden); }
  function currency(ctx) { return String(sget(ctx, 'life.money.currency', null) || sget(ctx, 'energy.currency', '$') || '$'); }
  function money(ctx, v) { var a = Math.abs(+v || 0); return currency(ctx) + a.toLocaleString(undefined, { minimumFractionDigits: a < 100 ? 2 : 0, maximumFractionDigits: a < 100 ? 2 : 0 }); }

  // vault folder name = the AI name (config "aiName", default HariAI); the helper can fill the hg-ainame meta tag
  var VAULT = (function () { try { var m = document.querySelector('meta[name="hg-ainame"]'); var v = m && m.getAttribute('content'); if (v && v.indexOf('__') !== 0 && v.indexOf('{{') !== 0) return v; } catch (e) { } return 'HariAI'; })();
  // Developer folder (on the second drive): the helper fills the hg-devdir meta tag when it serves the page.
  var VAULT_DIR = (function () { try { var m = document.querySelector('meta[name="hg-devdir"]'); var v = m && m.getAttribute('content'); if (v && v.indexOf('__') !== 0) return v; } catch (e) { } return 'Developer'; })() + '\\' + VAULT;
  var IMPORTS_DIR = VAULT_DIR + '\\00 Inbox\\Imports';
  function noteHref(path) { if (!path) return ''; return 'obsidian://open?vault=' + encodeURIComponent(VAULT) + '&file=' + encodeURIComponent(String(path).replace(/\\/g, '/').replace(/\.md$/i, '')); }

  var ICON = {
    life: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/><path d="M8.5 12h2l1-2 1.5 4 1-2h1.5"/></svg>',
    check: '<svg viewBox="0 0 16 16" aria-hidden="true" class="hg-life-ic"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plus: '<svg viewBox="0 0 16 16" aria-hidden="true" class="hg-life-ic"><path d="M8 3.5v9M3.5 8h9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    minus: '<svg viewBox="0 0 16 16" aria-hidden="true" class="hg-life-ic"><path d="M3.5 8h9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    note: '<svg viewBox="0 0 16 16" aria-hidden="true" class="hg-life-ic"><path d="M4 2.5h5.5L12 5v8.5H4z M9.5 2.5V5H12 M6 8h4M6 10.5h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    refresh: '<svg viewBox="0 0 16 16" aria-hidden="true" class="hg-life-ic"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    sprout: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20v-8M12 12c0-4 3-6 7-6 0 4-3 6-7 6zM12 14c0-3-2.5-5-6-5 0 3 2.5 5 6 5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  /* ---------------- habits ---------------- */
  var DEFAULT_HABITS = [
    { id: 'water', name: 'Water' }, { id: 'workout', name: 'Workout' }, { id: 'read', name: 'Read 20 min' },
    { id: 'code', name: 'Code 30 min' }, { id: 'sleep_by_1', name: 'Sleep by 1 AM' }, { id: 'no_phone_bed', name: 'No phone in bed' }
  ];
  function slugId(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40); }
  function normHabits(list) {
    return asArr(list).map(function (h) {
      if (h == null) return null;
      if (typeof h === 'string') return { id: slugId(h), name: h };
      var name = h.name || h.label || h.title || h.id; var id = h.id || slugId(name);
      return id ? { id: String(id), name: String(name || id), done: !!h.done } : null;
    }).filter(Boolean);
  }
  /* API list first (it reads Habits.md), then the Settings list, then the defaults */
  function habitList(ctx, today) {
    var a = normHabits(today && today.habits); if (a.length) return a;
    var s = normHabits(sget(ctx, 'life.habits', null)); if (s.length) return s;
    return DEFAULT_HABITS.slice();
  }

  /* ---------------- mock (only with ?lifemock=...) ---------------- */
  var MOCK = qparam('lifemock');
  var TESTDATE = /^\d{4}-\d{2}-\d{2}$/.test(qparam('lifedate') || '') ? qparam('lifedate') : null;
  /* life.mode: "simple" (default: Today, Habits, Weekly) or "full" (all tabs). ?lifemode=full|simple overrides for testing only. */
  var MODE_OVERRIDE = /^(simple|full)$/.test(qparam('lifemode') || '') ? qparam('lifemode') : null;
  function lifeMode(ctx) { if (MODE_OVERRIDE) return MODE_OVERRIDE; return sget(ctx, 'life.mode', 'simple') === 'full' ? 'full' : 'simple'; }
  var SIMPLE_TABS = { today: 1, habits: 1, weekly: 1 };
  var ALLOWED = { mood: 'int', energy: 'int', sleep_hours: 'num', habits_done: 'list', workout: 'text', workout_minutes: 'num', weight_lb: 'num', steps: 'int', work_win: 'text', learned: 'text', study_minutes: 'num', gaming_minutes: 'num' };
  var Mock = MOCK ? (function () {
    var seed = 7; function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
    function pick(a) { return a[Math.floor(rnd() * a.length)]; }
    var store = {}, ver = 1, dver = {}, today = dayKey(new Date());
    var car = { maintenance: [], coding: [] }, imports = { waiting: [], processed: [] };
    if (MOCK !== 'empty') {
      var w = 176.4;
      for (var i = 70; i >= 1; i--) {
        var k = addDays(today, -i); if (rnd() < 0.14) continue;
        var p = { mood: 2 + Math.floor(rnd() * 4), energy: 1 + Math.floor(rnd() * 5), sleep_hours: Math.round((5 + rnd() * 4) * 2) / 2 };
        p.habits_done = DEFAULT_HABITS.filter(function (h, j) { return rnd() < [0.85, 0.5, 0.45, 0.6, 0.4, 0.3][j]; }).map(function (h) { return h.id; });
        if (p.habits_done.indexOf('workout') >= 0) { p.workout = pick(['chest', 'legs', 'back', 'run', 'arms', 'shoulders']); p.workout_minutes = 30 + Math.round(rnd() * 10) * 5; }
        w += (rnd() - 0.58) * 0.6; if (rnd() < 0.45) p.weight_lb = Math.round(w * 10) / 10;
        p.steps = 2500 + Math.round(rnd() * 10500);
        if (rnd() < 0.25) p.work_win = pick(['Shipped the report a day early', 'Fixed the login bug everyone was stuck on', 'Got good feedback in the team meeting', 'Closed out 6 tickets', 'Helped a new teammate get set up']);
        if (rnd() < 0.3) p.learned = pick(['How SQL indexes actually work', 'Keyboard shortcuts in VS Code for multi-cursor', 'What a 401k match really means', 'How to read a torque spec chart', 'Git rebase vs merge']);
        if (rnd() < 0.5) p.study_minutes = 15 + Math.round(rnd() * 9) * 10;
        store[k] = p;
      }
      car.maintenance = [
        { date: addDays(today, -160), mileage: 41200, what: 'Oil change and filter', cost: 129, notes: 'LL-01 0W-30' },
        { date: addDays(today, -95), mileage: 44850, what: 'Front brake pads', cost: 310, notes: '' },
        { date: addDays(today, -20), mileage: 47320, what: 'Cabin air filter', cost: 38, notes: 'Did it myself' }];
      car.coding = [{ date: addDays(today, -60), mileage: 46010, what: 'Turned off seatbelt chime', cost: 0, notes: 'Easy one' }];
      imports.waiting = [{ id: 'imp-1', name: 'export.zip', kind: 'Apple Health', size: 184000000, status: 'needs-ok', plan: 'Will add steps, sleep and workouts for 70 days (Sep 21 to Nov 29). Nothing you typed in yourself gets overwritten.' }];
      imports.processed = [{ name: 'bank-2026-10.csv', kind: 'Bank CSV', when: new Date(Date.now() - 864e5 * 9).toISOString(), status: 'done', message: '212 transactions added to October' }];
    }
    function todayObj(date) {
      var p = store[date] || {}, done = p.habits_done || [];
      return { date: date, props: JSON.parse(JSON.stringify(p)), habits: DEFAULT_HABITS.map(function (h) { return { id: h.id, name: h.name, done: done.indexOf(h.id) >= 0 }; }), note: '05 Daily/' + date + '.md', version: dver[date] || 0 };
    }
    function moneyObj(months) {
      if (MOCK === 'empty') return { months: [], topMerchants: [] };
      var cats = ['Groceries', 'Eating out', 'Gas', 'Car', 'Subscriptions', 'Shopping', 'Bills'], out = [], d = new Date(); d.setDate(1);
      seed = 99;
      for (var i = 0; i < months; i++) {
        var m = d.getFullYear() + '-' + pad(d.getMonth() + 1), c = {}, tot = 0;
        cats.forEach(function (x, j) { var v = Math.round([380, 240, 160, 90, 62, 150, 420][j] * (0.6 + rnd() * 0.8) * (i === 0 ? 0.85 : 1)); c[x] = v; tot += v; });
        out.push({ month: m, total: tot, categories: c }); d.setMonth(d.getMonth() - 1);
      }
      return { months: out.reverse(), budgets: { Groceries: 350, 'Eating out': 180, Gas: 150, Car: 120, Subscriptions: 60, Shopping: 150, Bills: 450 }, topMerchants: [{ merchant: 'Kroger', amount: 612.4, count: 14 }, { merchant: 'Shell', amount: 288.1, count: 9 }, { merchant: 'Chipotle', amount: 174.9, count: 11 }, { merchant: 'Amazon', amount: 166.2, count: 6 }, { merchant: 'Netflix', amount: 46.5, count: 3 }] };
    }
    var weeklyText = '---\nweek: 2026-W48\n---\n# Your week, 23 to 29 Nov\n\nSolid week. You logged **6 of 7 days** and kept water going all week.\n\n## Highlights\n- Slept 7.1 h on average, up from 6.4 h the week before\n- 3 workouts: chest, legs and a run (2 h 15 min total)\n- Work win: shipped the report a day early\n\n## Worth a look\n- Thursday was rough (mood 2) after only 5 h of sleep\n- Spending on eating out was a bit higher than usual\n\n## Next week, maybe\n1. Try lights out by 1 AM on weeknights\n2. One more short workout\n\n> Small steps count. You are doing better than you think.';
    return {
      get: function (path) {
        var u = path.split('?'), q = u[1] || '', p = u[0];
        var param = function (n, d) { var m = new RegExp('(?:^|&)' + n + '=([^&]*)').exec(q); return m ? +m[1] || d : d; };
        if (p === '/api/life/version') return { version: ver };
        if (p === '/api/life/today') return todayObj(today);
        if (p === '/api/life/range') { var n = param('days', 30), days = []; for (var i = n - 1; i >= 0; i--) { var k = addDays(today, -i); if (store[k]) days.push({ date: k, props: JSON.parse(JSON.stringify(store[k])) }); } return { days: days }; }
        if (p === '/api/life/money') return moneyObj(param('months', 3));
        if (p === '/api/life/imports') { var pl = imports.waiting.filter(function (f) { return f.plan; })[0]; return { folder: IMPORTS_DIR, running: false, waiting: imports.waiting.map(function (f) { return { name: f.name, kind: f.kind, size: f.size, status: f.plan ? 'waiting' : f.status }; }), processed: imports.processed.slice(), plan: pl ? { id: pl.id, summary: pl.plan } : null }; }
        if (p === '/api/life/weekly/latest') return MOCK === 'empty' ? { text: '', path: '' } : { text: weeklyText, path: '05 Daily/Weekly/2026-W48.md', week: '2026-W48' };
        if (p === '/api/life/car') return { maintenance: car.maintenance.slice(), coding: car.coding.slice() };
        var e = new Error('Not found'); throw e;
      },
      post: function (path, body) {
        if (path === '/api/life/log') {
          var date = body.date || today;
          if (body.ifVersion != null && body.ifVersion !== (dver[date] || 0)) return { ok: false, status: 409, message: 'The note changed since it was read' };
          var cur = store[date] = store[date] || {};
          var set = body.set || {};
          for (var k in set) {
            if (!ALLOWED[k]) return { ok: false, message: 'Unknown property: ' + k };
            if (set[k] === null || set[k] === '') delete cur[k]; else cur[k] = set[k];
          }
          if (body.habitsDone) cur.habits_done = body.habitsDone.slice();
          ver++; dver[date] = (dver[date] || 0) + 1; return todayObj(date);
        }
        if (path === '/api/life/car') { var r = body.row || {}; (car[body.kind] || car.maintenance).push(r); ver++; return { ok: true, row: r }; }
        if (path === '/api/life/imports/run') {
          var n = imports.waiting.length;
          imports.waiting.forEach(function (f) { imports.processed.unshift({ name: f.name, kind: f.kind, when: new Date().toISOString(), status: 'done', message: 'Steps, sleep and workouts added for 70 days' }); });
          imports.waiting = []; ver++; return { ok: true, processed: n, message: n ? 'Processed ' + plural(n, 'file') + '.' : 'Nothing waiting in the folder.' };
        }
        if (path === '/api/life/imports/plan') {
          var it = imports.waiting.filter(function (f) { return f.id === body.id; })[0]; if (!it) return { ok: false, message: 'That import is gone already.' };
          imports.waiting = imports.waiting.filter(function (f) { return f !== it; });
          imports.processed.unshift({ name: it.name, kind: it.kind, when: new Date().toISOString(), status: body.decision === 'apply' ? 'done' : 'skipped', message: body.decision === 'apply' ? 'Added 70 days of steps, sleep and workouts' : 'Cancelled, nothing was added' });
          ver++; return { ok: true, message: body.decision === 'apply' ? 'Done. 70 days added to your notes.' : 'Cancelled. Nothing was added.' };
        }
        return { ok: false, message: 'Not found' };
      },
      /* lets the browser test simulate an outside edit (AI chat / phone / importer) */
      external: function (date, set) { date = date || today; var cur = store[date] = store[date] || {}; for (var k in set) cur[k] = set[k]; ver++; dver[date] = (dver[date] || 0) + 1; }
    };
  })() : null;

  /* ---------------- data layer: window.HGLife ---------------- */
  var CKEY = 'harisGift.life.cache.' + (MOCK ? 'mock-' + MOCK + '.' : '');   /* sample mode never touches the real cache */
  var subs = [];
  var L = window.HGLife = {
    mock: MOCK, testDate: TESTDATE, mockApi: Mock,
    state: 'unknown',          /* unknown | ok | missing (helper has no /api/life yet) | offline */
    version: null,
    on: function (fn) { subs.push(fn); return function () { subs = subs.filter(function (f) { return f !== fn; }); }; },
    emit: function (type, data) { subs.slice().forEach(function (f) { try { f(type, data); } catch (e) { if (window.console) console.error('[HGLife]', e); } }); },
    cached: function (path) { try { var x = JSON.parse(lsGet(CKEY + path) || 'null'); return x && x.d !== undefined ? x.d : null; } catch (e) { return null; } },
    remember: function (path, d) { try { lsSet(CKEY + path, JSON.stringify({ t: Date.now(), d: d })); } catch (e) { /* quota */ } },
    get: function (ctx, path) {
      if (Mock) return new Promise(function (res, rej) { setTimeout(function () { try { var d = Mock.get(path); L.state = 'ok'; res(d); } catch (e) { e.kind = 'missing'; rej(e); } }, 60); });
      if (!ctx || !ctx.online || !ctx.api) { var e0 = new Error('nolive'); e0.kind = 'nolive'; L.state = 'offline'; return Promise.reject(e0); }
      return Promise.resolve(ctx.api.get(path)).then(function (r) {
        L.state = 'ok';
        if (path.indexOf('/api/life/version') !== 0) L.remember(path, r);
        return r;
      }, function (e) {
        var m = String((e && e.message) || '');
        var err = new Error(m || 'error');
        err.kind = /not found|404/i.test(m) ? 'missing' : /abort|failed to fetch|network|offline|load failed/i.test(m) || e instanceof TypeError ? 'offline' : 'error';
        if (err.kind === 'offline') L.state = 'offline';
        if (err.kind === 'missing' && path.indexOf('/api/life/version') !== 0) L.state = 'missing';
        throw err;
      });
    },
    post: function (ctx, path, body) {
      var p = Mock ? new Promise(function (res) { setTimeout(function () { res(Mock.post(path, body)); }, 90); })
        : (!ctx || !ctx.online || !ctx.api) ? Promise.reject(new Error("Open PC Manager from the desktop icon to save this."))
        : Promise.resolve(ctx.api.post(path, body));
      return p.then(function (r) {
        if (!r || r.ok === false) {
          var e1 = new Error(friendlyErr(r && r.message));
          if (r && (r.status === 409 || r.code === 409 || r.conflict === true || /\b409\b|conflict|changed since/i.test(String(r.message || '')))) e1.conflict = true;
          throw e1;
        }
        if (path !== '/api/life/log') L.broadcast();
        return r;
      }, function (e) { throw new Error(friendlyErr(e && e.message)); });
    },
    normToday: function (r) {
      var t = (r && (r.today || r.data)) || r || {};
      var o = { date: t.date || dayKey(new Date()), props: t.props || t.properties || {}, habits: normHabits(t.habits), note: t.note || t.path || '', version: t.noteVersion != null ? String(t.noteVersion) : (Mock && t.version != null ? t.version : null) };
      if (o.version != null) L.dayVer[o.date] = o.version;
      return o;
    },
    today: function (ctx) {
      if (TESTDATE && Mock) return L.get(ctx, '/api/life/today').then(function (r) {
        var t = L.normToday(r), mem = L._test || {};
        return { date: TESTDATE, props: mem.props || {}, habits: t.habits.map(function (h) { return { id: h.id, name: h.name, done: (mem.props && mem.props.habits_done || []).indexOf(h.id) >= 0 }; }), note: mem.note || '', version: null };
      });
      if (TESTDATE) return L.get(ctx, '/api/life/today?date=' + TESTDATE).then(L.normToday);
      return L.get(ctx, '/api/life/today').then(L.normToday);
    },
    cachedToday: function () { if (TESTDATE) return null; var c = L.cached('/api/life/today'); if (!c) return null; var t = L.normToday(c); return t.date === dayKey(new Date()) ? t : null; },
    /* one save at a time, in order; resolves with the new today object */
    _q: Promise.resolve(),
    dayVer: {},
    /* opts.toggle = {id, on}: on a 409 the habit change is re-applied to the fresh list instead of overwriting it */
    log: function (ctx, body, opts) {
      body = Object.assign({}, body); if (TESTDATE) body.date = TESTDATE;
      var retried = false;
      var attempt = function () {
        var v = L.dayVer[body.date || dayKey(new Date())]; if (v != null) body.ifVersion = v; else delete body.ifVersion;
        return L.post(ctx, '/api/life/log', body).then(function (r) {
          var t = L.normToday(r);
          if (TESTDATE) L._test = { props: t.props, note: t.note };
          else L.remember('/api/life/today', r.today || r);
          L.emit('saved', t); L.broadcast(t.version);
          return t;
        }, function (e) {
          if (!e.conflict || retried) throw e;
          retried = true;            /* someone else (AI chat, phone, importer) wrote first: refetch, re-apply, retry once */
          return L.get(ctx, '/api/life/today' + (body.date && !Mock ? '?date=' + body.date : '')).then(function (r) {
            var fresh = L.normToday(r), tg = opts && opts.toggle;
            if (body.habitsDone && tg) { var l = asArr(fresh.props.habits_done).filter(function (x) { return x !== tg.id; }); if (tg.on) l.push(tg.id); body.habitsDone = l; }
            L.emit('rebased', fresh);
            return attempt();
          });
        });
      };
      var p = L._q.then(attempt, attempt); L._q = p.catch(function () {}); return p;
    },
    range: function (ctx, days) { return L.get(ctx, '/api/life/range?days=' + days).then(normRange); }
  };
  function friendlyErr(m) {
    m = String(m || '');
    if (/not found|404/i.test(m)) return "The life tracker part of the app isn't switched on yet.";
    if (/abort|failed to fetch|network|load failed/i.test(m)) return "The app is restarting. Give it a few seconds and try again.";
    m = m.replace(/\bhelper\b/gi, 'app');
    return m || 'Something went wrong.';
  }
  function normRange(r) {
    var days = asArr(r && (r.days || r.data || r)).map(function (d) { return d && d.date ? { date: String(d.date).slice(0, 10), props: d.props || d.properties || {} } : null; }).filter(Boolean);
    days.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return days;
  }
  var AUTO_PROPS = { gaming_minutes: 1, music_minutes: 1 };
  function hasData(p) { if (!p) return false; for (var k in p) { if (AUTO_PROPS[k]) continue; var v = p[k]; if (v != null && v !== '' && v !== false && !(Array.isArray(v) && !v.length)) return true; } return false; }
  L.hasData = hasData;

  /* ---------------- live: poll /api/life/version every 3 s while something Life is on screen ---------------- */
  var watchers = [];     /* {el, refresh(force)} */
  var pollT = 0, slowT = 0, verMissing = false, pollFails = 0;
  L.watch = function (el, refresh) { watchers = watchers.filter(function (w) { return w.el.isConnected && w.el !== el; }); watchers.push({ el: el, refresh: refresh }); ensurePoll(); };
  function visibleWatchers() { watchers = watchers.filter(function (w) { return w.el.isConnected; }); return watchers.filter(function (w) { return isVisible(w.el); }); }
  /* every 3 s; while the app is unreachable back off to 5 s, then 10 s */
  function pollDelay() { return pollFails === 0 ? 3000 : pollFails < 3 ? 5000 : 10000; }
  function schedulePoll(ms) { clearTimeout(pollT); pollT = setTimeout(function () { pollTick(); schedulePoll(pollDelay()); }, ms); }
  function ensurePoll() { if (!pollT) schedulePoll(0); }
  var lastCtx = null;
  function pollTick() {
    var vis = visibleWatchers(); if (!vis.length || !lastCtx) return;
    if (verMissing) {                                   /* no version endpoint: gentle 20 s refresh instead */
      if (Date.now() - slowT < 20000) return; slowT = Date.now();
      vis.forEach(function (w) { try { w.refresh(false); } catch (e) { /* view handles its own errors */ } }); return;
    }
    if (lastCtx.online === false && !Mock) return;
    L.get(lastCtx, '/api/life/version').then(function (r) {
      var v = r && (r.version != null ? r.version : r.v != null ? r.v : r.stamp != null ? r.stamp : JSON.stringify(r));
      var back = pollFails > 0;
      pollFails = 0; L.reachable = true;
      if (back || (L.version !== null && String(v) !== String(L.version))) L.emit('changed', v);   /* back after an outage: refresh what's on screen */
      L.version = v;
    }, function (e) {
      if (e && e.kind === 'missing') { verMissing = true; return; }
      pollFails++; L.reachable = false; L.version = null;
    });
  }
  L.on(function (type) {
    if (type !== 'changed') return;
    visibleWatchers().forEach(function (w) { try { w.refresh(false); } catch (e) { /* ignore */ } });
    /* hidden ones refresh when they are shown again */
    watchers.forEach(function (w) { if (!isVisible(w.el)) w.el.__lifeStale = true; });
  });
  L.setCtx = function (ctx) { if (ctx) lastCtx = ctx; };
  /* every open PC Manager window or tab hears about a write right away */
  var bc = null;
  try { bc = new BroadcastChannel('hg-life'); bc.onmessage = function (ev) { var d = ev && ev.data; if (d && d.type === 'changed') L.emit('changed', d.version); }; } catch (e) { bc = null; }
  L.broadcast = function (v) { try { if (bc) bc.postMessage({ type: 'changed', version: v == null ? null : v, at: Date.now() }); } catch (e) { /* closed */ } };
  document.addEventListener('visibilitychange', function () { if (!document.hidden) pollTick(); });

  /* ---------------- shared view chrome ---------------- */
  var TABS = [['today', 'Today'], ['habits', 'Habits'], ['health', 'Health'], ['money', 'Money'], ['car', 'Car'], ['career', 'Career'], ['imports', 'Imports'], ['weekly', 'Weekly']];
  var PANES = {};
  function card(key, title, infoText, inner, tools, cls) {
    return '<section class="hg-life-card' + (cls ? ' ' + cls : '') + '" data-section="life-' + key + '"><header class="hg-life-card-h"><h3>' + esc(title) + (infoText ? info(key, infoText) : '') + '</h3>' + (tools || '') + '</header><div class="hg-life-card-b">' + inner + '</div></section>';
  }
  function empty(title, sub, link) {
    return '<div class="hg-life-empty"><span class="hg-life-empty-ic">' + ICON.sprout + '</span><b>' + esc(title) + '</b>' + (sub ? '<span>' + esc(sub) + '</span>' : '') + (link ? '<a class="act" href="#life" data-life-tab="today">' + ICON.plus + 'Log today</a>' : '') + '</div>';
  }
  function skeleton(n) { var s = ''; for (var i = 0; i < (n || 2); i++) s += '<div class="hg-life-card hg-life-skel" aria-hidden="true"><span></span><span></span><span></span></div>'; return '<p class="hg-life-sr" role="status">Loading</p>' + s; }
  function problem(err, what) {
    var k = err && err.kind;
    if (k === 'nolive') return empty('Open Hari\'s Gift from the desktop icon', 'This page was opened as a plain file, so ' + (what || 'this') + ' cannot load here.');
    if (k === 'offline') return empty('The app is restarting', 'This fills in when it\'s back, usually in a few seconds. No need to do anything.');
    if (k === 'missing') return empty('Almost ready', 'The life tracker part of the app is not switched on yet. Hari is setting it up, so this fills in soon.');
    return empty('Could not load ' + (what || 'this') + ' right now', friendlyErr(err && err.message) + ' It tries again by itself in a few seconds.');
  }
  function seg(name, opts, cur) {
    return '<div class="hg-life-seg" role="group" aria-label="' + esc(name) + '">' + opts.map(function (o) { return '<button type="button" data-v="' + esc(o[0]) + '" aria-pressed="' + (String(o[0]) === String(cur)) + '">' + esc(o[1]) + '</button>'; }).join('') + '</div>';
  }
  function wireSeg(root, sel, fn) {
    var g = root.querySelector(sel); if (!g) return;
    g.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-v]'); if (!b) return;
      g.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      fn(b.getAttribute('data-v'));
    });
  }
  function tiles(list) {
    return '<div class="hg-life-tiles">' + list.map(function (t) { return '<div class="hg-life-tile"><span class="hg-life-tile-l">' + esc(t[0]) + (t[3] ? info(t[3][0], t[3][1]) : '') + '</span><b>' + esc(t[1]) + '</b><span class="hg-life-tile-s">' + esc(t[2] || '') + '</span></div>'; }).join('') + '</div>';
  }
  function chart(kind, el, opts) {
    if (!el) return null;
    if (!window.HGCharts || typeof window.HGCharts[kind] !== 'function') { el.innerHTML = '<p class="hg-life-muted">Charts are still loading.</p>'; return null; }
    try { return window.HGCharts[kind](el, opts); } catch (e) { if (window.console) console.error('[life chart]', e); el.innerHTML = '<p class="hg-life-muted">This chart hit a problem.</p>'; return null; }
  }
  function pts(days, key, xform) { return days.map(function (d) { var v = num(d.props[key]); return v == null ? null : [fromKey(d.date) + 12 * 36e5, xform ? xform(v) : v]; }).filter(Boolean); }
  function weekStart(k) { var t = new Date(fromKey(k)); var dow = (t.getDay() + 6) % 7; t.setDate(t.getDate() - dow); return dayKey(t); }
  function weekly(days, key, nDays) {
    var start = addDays(dayKey(new Date()), -(nDays - 1)), map = {}, ws = weekStart(start), endW = weekStart(dayKey(new Date()));
    for (var w = ws; w <= endW; w = addDays(w, 7)) map[w] = 0;
    days.forEach(function (d) { var v = num(d.props[key]); if (v != null && d.date >= start) { var k = weekStart(d.date); map[k] = (map[k] || 0) + v; } });
    return Object.keys(map).sort().map(function (k) { return [fromKey(k), map[k]]; });
  }

  /* Each tab: paint from cache instantly, then fetch; redraw only when the answer changed. */
  function makeTab(id, title, spec) {
    PANES[id] = {
      title: title,
      mount: function (box, ctx) {
        L.setCtx(ctx);
        box.classList.add('hg-life-root');
        var st = { id: id, box: box, ctx: ctx, sig: null, busy: false };
        box.innerHTML = (spec.lede ? '<p class="hg-life-lede">' + spec.lede(ctx) + '</p>' : '') + '<div class="hg-life-body" data-life-body></div>';
        st.body = box.querySelector('[data-life-body]');
        if (spec.gate && !spec.gate(ctx)) { st.body.innerHTML = spec.gateMsg; return; }
        st.refresh = function (force) {
          if (st.busy) return; st.busy = true;
          var paths = spec.paths(st);
          Promise.all(paths.map(function (p) { return L.get(ctx, p); })).then(function (res) {
            st.busy = false; st.err = null; box.__lifeStale = false;
            var sig = JSON.stringify(res);
            if (!force && sig === st.sig) return;
            st.sig = sig; st.draw(res, false);
          }, function (err) {
            st.busy = false;
            /* "It tries again by itself": retry in about 7 s while the tab is still on the page */
            clearTimeout(st.retryT);
            if (err && err.kind !== 'nolive' && err.kind !== 'missing') st.retryT = setTimeout(function () { if (st.box.isConnected && isVisible(st.box)) st.refresh(false); }, 7000);
            if (spec.onError && spec.onError(st, err)) return;
            if (st.sig) return;                  /* keep showing the cached view */
            st.err = err; st.body.innerHTML = problem(err, spec.what); try { ctx.enhance(st.body); } catch (e) { /* optional */ }
          });
        };
        st.draw = function (res, fromCache) { try { spec.draw(st, res, fromCache); ctx.enhance(st.body); } catch (e) { if (window.console) console.error('[life ' + id + ']', e); st.body.innerHTML = problem({ message: 'This part hit a problem.' }, spec.what); } };
        st.repaint = function () { st.sig = null; var c = spec.paths(st).map(function (p) { return L.cached(p); }); if (c.every(function (x) { return x != null; })) { st.sig = JSON.stringify(c); st.draw(c, true); } else st.body.innerHTML = skeleton(spec.skel || 2); st.refresh(false); };
        if (spec.setup) spec.setup(st);
        st.repaint();
        L.watch(box, st.refresh);
        L.on(function (type) { if (type === 'saved' && box.isConnected) { if (isVisible(box)) st.refresh(false); else box.__lifeStale = true; } });
        box.__lifeShow = function () { setTimeout(function () { st.refresh(false); }, 0); };
        PANES[id]._st = st;
      }
    };
  }

  /* ======================= Today ======================= */
  var MOOD = ['Rough', 'Meh', 'Okay', 'Good', 'Great'], ENERGY = ['Empty', 'Low', 'Okay', 'Good', 'Charged'];
  var FIELDS = {
    sleep_hours: { min: 0, max: 24, step: 0.5, unit: 'h', label: 'Sleep' },
    workout_minutes: { min: 0, max: 1440, step: 5, unit: 'min', label: 'Workout length', int: true },
    weight_lb: { min: 40, max: 900, step: 0.1, unit: 'lb', label: 'Weight' },
    steps: { min: 0, max: 300000, step: 1, unit: 'steps', label: 'Steps', int: true },
    study_minutes: { min: 0, max: 1440, step: 5, unit: 'min', label: 'Study', int: true }
  };
  function scale(prop, words, cur) {
    return '<div class="hg-life-scale" role="group" aria-label="' + esc(prop === 'mood' ? 'Mood' : 'Energy') + ', 1 to 5">' + words.map(function (w, i) {
      var n = i + 1; return '<button type="button" data-scale="' + prop + '" data-n="' + n + '" aria-pressed="' + (cur === n) + '" aria-label="' + n + ', ' + esc(w) + '"><b>' + n + '</b><span>' + esc(w) + '</span></button>';
    }).join('') + '</div>';
  }
  function numField(prop, val, ph) {
    var f = FIELDS[prop];
    return '<span class="hg-life-num"><input type="number" inputmode="decimal" data-prop="' + prop + '" min="' + f.min + '" max="' + f.max + '" step="' + f.step + '" value="' + (val == null ? '' : esc(val)) + '" placeholder="' + esc(ph ? 'e.g. ' + ph : '') + '" aria-label="' + esc(f.label + ' in ' + f.unit) + '"><em>' + esc(f.unit) + '</em></span>';
  }
  function textField(prop, val, ph, label) { return '<input type="text" class="hg-life-text" data-prop="' + prop + '" maxlength="' + (prop === 'workout' ? 80 : 300) + '" value="' + esc(val || '') + '" placeholder="' + esc(ph) + '" aria-label="' + esc(label) + '">'; }

  makeTab('today', 'Today', {
    what: "today's check-in", skel: 3,
    lede: function () { return esc(fmtLong(TESTDATE || dayKey(new Date()))) + '. About 20 seconds. Everything saves straight into today\'s note in your vault, right here on this PC.' + (TESTDATE ? ' <b class="hg-life-test">Test date ' + esc(TESTDATE) + '</b>' : '') + (MOCK ? ' <b class="hg-life-test">Sample data, nothing is saved</b>' : ''); },
    paths: function () { return ['/api/life/today']; },
    setup: function (st) {
      /* Today keeps its own copy so optimistic taps never get overwritten by an older answer */
      st.pending = 0;
      var orig = st.refresh;
      st.refresh = function (force) {
        if (st.pending || TESTDATE) { if (TESTDATE && !st.t) { L.today(st.ctx).then(function (t) { st.t = t; buildToday(st); }, function (e) { st.body.innerHTML = problem(e, "today's check-in"); }); } return; }
        orig(force);
      };
      L.on(function (type, t) { if (type === 'saved' && st.t && t && t.date === st.t.date && !st.pending) { st.t = t; syncToday(st); } });
    },
    draw: function (st, res, fromCache) {
      var t = L.normToday(res[0]);
      if (TESTDATE) return;
      if (fromCache && t.date !== dayKey(new Date())) { st.sig = null; st.body.innerHTML = skeleton(3); return; }
      var firstTime = !st.t || st.t.date !== t.date;
      st.t = t;
      if (firstTime || !st.body.querySelector('[data-today]')) buildToday(st); else syncToday(st);
    }
  });

  function buildToday(st) {
    var t = st.t, p = t.props || {}, ctx = st.ctx, habits = habitList(ctx, t), done = asArr(p.habits_done), full = lifeMode(ctx) === 'full';
    st.body.innerHTML =
      '<div class="hg-life-status" data-today>' +
        '<span class="hg-life-pill" data-logged></span>' +
        '<span class="hg-life-saved" data-saved aria-live="polite"></span>' +
        '<a class="hg-life-notelink" data-notelink href="#">' + ICON.note + 'Open today\'s note</a>' + info('note', "Opens today's note in Obsidian. It's a plain text file in your notes vault (05 Daily) on this PC, so you can add anything else you want there too.") +
      '</div>' +
      '<div class="hg-life-grid">' +
      card('checkin', "How you're doing", 'A quick read on your day. Tap a number, it saves right away. Tap the same number again to clear it.',
        '<div class="hg-life-row"><span class="hg-life-k">Mood' + info('mood', 'How the day felt overall. 1 is rough, 5 is great. No wrong answers, this is just for you to spot patterns over time.') + '</span>' + scale('mood', MOOD, num(p.mood)) + '</div>' +
        (full ? '<div class="hg-life-row"><span class="hg-life-k">Energy' + info('energy', 'How charged you felt. 1 is running on empty, 5 is full battery.') + '</span>' + scale('energy', ENERGY, num(p.energy)) + '</div>' : '') +
        '<div class="hg-life-row"><span class="hg-life-k">Sleep' + info('sleep', 'Roughly how many hours you slept last night. Half hours are fine, close enough is good enough.') + '</span>' +
          '<div class="hg-life-sleep"><button type="button" class="hg-life-step" data-step="-0.5" aria-label="Half an hour less">' + ICON.minus + '</button>' + numField('sleep_hours', num(p.sleep_hours), '7.5') + '<button type="button" class="hg-life-step" data-step="0.5" aria-label="Half an hour more">' + ICON.plus + '</button>' +
          '<span class="hg-life-quick">' + [6, 7, 8, 9].map(function (h) { return '<button type="button" data-sleep="' + h + '">' + h + ' h</button>'; }).join('') + '</span></div></div>', '', 'hg-life-span') +
      card('habits', 'Habits', 'Tap a habit when you have done it today, tap again to undo. The list comes from your vault (02 Areas, Health, Habits) and you can change it in Settings.',
        '<div class="hg-life-chips" role="group" aria-label="Habits done today">' + habits.map(function (h) { return '<button type="button" class="hg-life-chip" data-habit="' + esc(h.id) + '" aria-pressed="' + (done.indexOf(h.id) >= 0) + '">' + ICON.check + '<span>' + esc(h.name) + '</span></button>'; }).join('') + '</div>' +
        '<p class="hg-life-muted" data-habitcount></p>') +
      card('body', full ? 'Body' : 'Workout', full ? 'Workout, weight and steps. Fill in what you have, skip the rest. Your iPhone Health export (Imports tab) can fill steps and workouts in automatically.' : 'What you trained today and for how long. Rest day? Leave it empty, rest counts too.',
        '<div class="hg-life-fgrid"><label class="hg-life-f"><span>' + (full ? 'Workout' : 'What') + info('workout', 'What you trained, like chest, legs or a run. Leave it empty on rest days.') + '</span>' + textField('workout', p.workout, 'chest, legs, run...', 'Workout') + '</label>' +
        '<label class="hg-life-f"><span>How long</span>' + numField('workout_minutes', num(p.workout_minutes), '45') + '</label>' +
        (full ? '<label class="hg-life-f"><span>Weight' + info('weight', 'Your weight in pounds, if you weighed in today. Once or twice a week is plenty, the chart smooths it out.') + '</span>' + numField('weight_lb', num(p.weight_lb), '172') + '</label>' +
        '<label class="hg-life-f"><span>Steps' + info('steps', 'Steps from your phone or watch today.') + '</span>' + numField('steps', num(p.steps), '8000') + '</label>' : '') + '</div>') +
      (full ? card('work', 'Work and learning', 'One good thing from work and one thing you learned. Over time this turns into a log you can look back on, handy for reviews and for remembering how far you have come.',
        '<div class="hg-life-fgrid hg-life-fgrid3"><label class="hg-life-f"><span>Work win' + info('win', 'Something that went well at work. Small wins count.') + '</span>' + textField('work_win', p.work_win, 'Fixed the thing nobody could fix', 'Work win') + '</label>' +
        '<label class="hg-life-f"><span>Learned' + info('learned', 'Something new you picked up today, at work or anywhere else.') + '</span>' + textField('learned', p.learned, 'How SQL indexes work', 'Learned today') + '</label>' +
        '<label class="hg-life-f"><span>Study' + info('study', 'Minutes spent studying or practicing on purpose.') + '</span>' + numField('study_minutes', num(p.study_minutes), '30') + '</label></div>', '', 'hg-life-span') : '') +
      card('notes', 'A note for today', 'Anything else on your mind. It is added to the bottom of today\'s note as a new line, so you can read it back in Obsidian or the weekly note can pick it up.',
        '<form class="hg-life-noteform" data-noteform><textarea class="hg-life-text hg-life-area" maxlength="500" rows="2" placeholder="How the day went, an idea, anything" aria-label="Add a line to today\'s note"></textarea>' +
        '<div class="hg-life-formact"><button type="submit" class="act">' + ICON.plus + 'Add to today\'s note</button><span class="hg-life-faint" data-noteok aria-live="polite"></span></div></form>', '', 'hg-life-span') +
      '</div>';
    wireToday(st); syncToday(st);
  }

  function syncToday(st) {
    var t = st.t, p = t.props || {}, b = st.body, done = asArr(p.habits_done);
    b.querySelectorAll('[data-scale]').forEach(function (x) { x.setAttribute('aria-pressed', String(num(p[x.getAttribute('data-scale')]) === +x.getAttribute('data-n'))); });
    b.querySelectorAll('[data-habit]').forEach(function (x) { x.setAttribute('aria-pressed', String(done.indexOf(x.getAttribute('data-habit')) >= 0)); });
    b.querySelectorAll('[data-prop]').forEach(function (x) {
      if (x === document.activeElement || x.__dirty) return;
      var v = p[x.getAttribute('data-prop')]; x.value = v == null ? '' : v; x.classList.remove('bad');
    });
    var n = b.querySelectorAll('[data-habit]').length, d = b.querySelectorAll('[data-habit][aria-pressed="true"]').length;
    var hc = b.querySelector('[data-habitcount]'); if (hc) hc.textContent = n ? (d === n ? 'All ' + n + ' done. Look at you.' : d + ' of ' + n + ' done today.') : '';
    var lg = b.querySelector('[data-logged]'), on = hasData(p) || !!st.noteAdded;
    if (lg) { lg.className = 'hg-life-pill' + (on ? ' on' : ''); lg.innerHTML = on ? ICON.check + 'Logged today' : 'Nothing logged yet today'; }
    var nl = b.querySelector('[data-notelink]');
    if (nl) { var href = noteHref(t.note || ('05 Daily/' + t.date + '.md')); nl.setAttribute('href', href); nl.hidden = !on && !t.note; }
  }

  var lastToast = 0;
  function savedMsg(st, err) {
    var s = st.body.querySelector('[data-saved]'); if (!s) return;
    if (err) { s.textContent = ''; return; }
    s.textContent = 'Saved ' + new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (Date.now() - lastToast > 8000) { lastToast = Date.now(); try { st.ctx.toast(MOCK ? 'Saved (sample mode, nothing written)' : 'Saved to your notes', 'ok'); } catch (e) { /* optional */ } }
  }
  /* optimistic save: apply locally now, send, roll back on error */
  function saveToday(st, set, habitsDone, toggle) {
    var t = st.t, before = JSON.parse(JSON.stringify(t.props || {}));
    var p = t.props = t.props || {};
    if (set) for (var k in set) { if (set[k] === null) delete p[k]; else p[k] = set[k]; }
    if (habitsDone) p.habits_done = habitsDone.slice();
    syncToday(st);
    var body = { date: t.date }; if (set) body.set = set; if (habitsDone) body.habitsDone = habitsDone;
    st.pending++;
    return L.log(st.ctx, body, { toggle: toggle }).then(function (nt) {
      st.pending--;
      if (!st.pending) { st.t = nt; syncToday(st); }
      savedMsg(st);
    }, function (e) {
      st.pending--;
      if (set) for (var k2 in set) { if (before[k2] === undefined) delete p[k2]; else p[k2] = before[k2]; }
      if (habitsDone) { if (before.habits_done === undefined) delete p.habits_done; else p.habits_done = before.habits_done; }
      st.body.querySelectorAll('[data-prop]').forEach(function (x) { if (set && x.getAttribute('data-prop') in set) x.__dirty = false; });
      syncToday(st); savedMsg(st, true);
      try { st.ctx.toast("Couldn't save that, so I put it back.", 'bad'); } catch (x) { /* optional */ }
    });
  }
  function parseField(prop, raw) {
    var f = FIELDS[prop]; if (!f) { var s = String(raw || '').trim(); return { v: s === '' ? null : s }; }
    if (String(raw).trim() === '') return { v: null };
    var v = num(raw); if (v == null || v < f.min || v > f.max) return { bad: f.label + ' should be between ' + f.min + ' and ' + fmtN(f.max, 0) + ' ' + f.unit + '.' };
    if (f.int) v = Math.round(v); else v = Math.round(v * 100) / 100;
    return { v: v };
  }
  function wireToday(st) {
    var b = st.body;
    if (!b.__lifeWired) { b.__lifeWired = true; b.addEventListener('click', function (e) {
      var s = e.target.closest('[data-scale]');
      if (s) { var prop = s.getAttribute('data-scale'), n = +s.getAttribute('data-n'), cur = num(st.t.props[prop]), o = {}; o[prop] = cur === n ? null : n; saveToday(st, o); return; }
      var h = e.target.closest('[data-habit]');
      if (h) { var id = h.getAttribute('data-habit'), list = asArr(st.t.props.habits_done).slice(), i = list.indexOf(id); if (i >= 0) list.splice(i, 1); else list.push(id); saveToday(st, null, list, { id: id, on: i < 0 }); return; }
      var stp = e.target.closest('[data-step]'), q = e.target.closest('[data-sleep]');
      if (stp || q) {
        var inp = b.querySelector('[data-prop="sleep_hours"]'), cv = num(inp.value);
        var nv = q ? +q.getAttribute('data-sleep') : Math.max(0, Math.min(24, (cv == null ? 7 : cv) + +stp.getAttribute('data-step')));
        inp.value = nv; inp.__dirty = true; clearTimeout(inp.__t); inp.__t = setTimeout(function () { commit(inp); }, q ? 0 : 700); return;
      }
      var nl = e.target.closest('[data-notelink]');
      if (nl && nl.getAttribute('href') === '#') e.preventDefault();
    }); }
    function commit(inp) {
      clearTimeout(inp.__t);
      var prop = inp.getAttribute('data-prop'), r = parseField(prop, inp.value);
      if (r.bad) { inp.__dirty = true; inp.classList.add('bad'); inp.setAttribute('aria-invalid', 'true'); inp.title = r.bad; try { st.ctx.toast(r.bad, 'bad'); } catch (e) { /* optional */ } return; }
      inp.classList.remove('bad'); inp.removeAttribute('aria-invalid'); inp.title = '';
      var cur = st.t.props[prop]; inp.__dirty = false;
      if ((cur == null ? null : String(cur)) === (r.v == null ? null : String(r.v))) return;
      var o = {}; o[prop] = r.v; saveToday(st, o);
    }
    var nf = b.querySelector('[data-noteform]');
    if (nf) {
      var ta = nf.querySelector('textarea'), nb = nf.querySelector('[type="submit"]'), ok = nf.querySelector('[data-noteok]');
      var send = function () {
        var txt = ta.value.replace(/\s+$/, '').trim(); if (!txt || nb.getAttribute('aria-busy')) return;
        nb.setAttribute('aria-busy', 'true'); ok.textContent = '';
        L.log(st.ctx, { date: st.t.date, append: txt }).then(function (nt) {
          nb.removeAttribute('aria-busy'); ta.value = ''; st.noteAdded = true;
          if (!st.pending) { st.t = nt; syncToday(st); }
          ok.textContent = 'Added ' + new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + '.';
          savedMsg(st);
        }, function (e) { nb.removeAttribute('aria-busy'); try { st.ctx.toast("Couldn't add that, your text is still there.", 'bad'); } catch (x) { /* optional */ } });
      };
      nf.addEventListener('submit', function (e) { e.preventDefault(); send(); });
      ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
    }
    b.querySelectorAll('[data-prop]').forEach(function (inp) {
      inp.addEventListener('input', function () { inp.__dirty = true; clearTimeout(inp.__t); inp.__t = setTimeout(function () { commit(inp); }, inp.type === 'text' ? 1400 : 900); });
      inp.addEventListener('change', function () { commit(inp); });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); commit(inp); } });
    });
  }

  /* ======================= Habits ======================= */
  function streaks(days, id, span) {
    var set = {}; days.forEach(function (d) { if (asArr(d.props.habits_done).indexOf(id) >= 0) set[d.date] = 1; });
    var today = dayKey(new Date()), cur = 0, k = set[today] ? today : addDays(today, -1);
    while (set[k]) { cur++; k = addDays(k, -1); }
    var best = 0, run = 0; for (var i = span - 1; i >= 0; i--) { if (set[addDays(today, -i)]) { run++; if (run > best) best = run; } else run = 0; }
    var count = 0; for (var j = 0; j < span; j++) if (set[addDays(today, -j)]) count++;
    return { cur: cur, best: Math.max(best, cur), count: count, set: set };
  }
  makeTab('habits', 'Habits', {
    what: 'your habits',
    lede: function () { return 'Streaks for each habit. Every square is a day, filled means done. Miss a day? No stress, the best streak stays on the board.'; },
    setup: function (st) { st.span = +(lsGet('harisGift.life.habitSpan') || 30) === 90 ? 90 : 30; },
    paths: function () { return ['/api/life/range?days=90', '/api/life/today']; },
    draw: function (st, res) {
      var days = normRange(res[0]), t = L.normToday(res[1]), habits = habitList(st.ctx, t), span = st.span, today = dayKey(new Date());
      var any = days.some(function (d) { return asArr(d.props.habits_done).length; });
      var tools = seg('Days shown', [[30, '30 days'], [90, '90 days']], span);
      if (!any) { st.body.innerHTML = card('habitgrid', 'Your habits', 'Each habit gets a streak grid here once you start ticking them off on the Today tab.', empty('Day 1. Log something and your charts start here.', 'Tick a habit on Today and your first square lights up.', true) + '<div class="hg-life-hlist hg-life-ghost">' + habits.map(function (h) { return '<div class="hg-life-hrow"><b>' + esc(h.name) + '</b></div>'; }).join('') + '</div>'); return; }
      var stats = habits.map(function (h) { var s = streaks(days, h.id, span); s.h = h; return s; });
      var perDay = []; for (var i = span - 1; i >= 0; i--) { var k = addDays(today, -i), d = days.filter(function (x) { return x.date === k; })[0]; if (d) perDay.push([fromKey(k) + 12 * 36e5, asArr(d.props.habits_done).filter(function (id) { return habits.some(function (h) { return h.id === id; }); }).length]); }
      var avg = perDay.length ? perDay.reduce(function (a, p) { return a + p[1]; }, 0) / perDay.length : 0;
      var top = stats.slice().sort(function (a, b) { return b.count - a.count; })[0];
      var sum = 'On the days you logged, you did ' + fmtN(avg, 1) + ' of ' + habits.length + ' habits on average.' + (top && top.count ? ' Strongest: ' + top.h.name + ', done ' + plural(top.count, 'day') + ' out of ' + span + '.' : '');
      var rows = stats.map(function (s) {
        var cells = ''; for (var i = span - 1; i >= 0; i--) { var k = addDays(today, -i), on = !!s.set[k]; cells += '<span class="hg-life-cell' + (on ? ' on' : '') + (i === 0 ? ' today' : '') + '" title="' + esc(fmtShort(k) + (on ? ': done' : ': not logged')) + '"></span>'; }
        return '<div class="hg-life-hrow"><div class="hg-life-hmeta"><b>' + esc(s.h.name) + '</b><span>' + (s.cur ? 'Streak ' + plural(s.cur, 'day') : 'No streak right now') + ', best ' + plural(s.best, 'day') + '</span><span class="hg-life-faint">' + s.count + ' of ' + span + ' days</span></div>' +
          '<div class="hg-life-cells" role="img" aria-label="' + esc(s.h.name + ': done ' + s.count + ' of the last ' + span + ' days, current streak ' + s.cur + ', best ' + s.best) + '">' + cells + '</div></div>';
      }).join('');
      st.body.innerHTML =
        card('habitchart', 'Habits per day', 'How many of your habits you ticked off each day you logged. The line only has points on days you checked in.', '<div data-c="hpd"></div>', tools) +
        card('habitgrid', 'Streaks', 'Current streak counts back from today (or yesterday, so it does not reset in the morning before you log). Best is the longest run in the days shown.', '<div class="hg-life-hlist hg-life-span' + span + '">' + rows + '</div>');
      chart('line', st.body.querySelector('[data-c="hpd"]'), { height: 200, series: [{ name: 'Habits done', points: perDay }], yMin: 0, yMax: habits.length, xRange: [fromKey(addDays(today, -(span - 1))), fromKey(today) + 864e5], yFormat: function (v) { return fmtN(v, 0); }, tooltipFormat: function (v) { return fmtN(v, 0) + ' of ' + habits.length; }, deltaFormat: function (dv) { return (dv >= 0 ? '+' : '') + fmtN(dv, 1) + ' vs avg'; }, summary: sum });
      wireSeg(st.body, '.hg-life-seg', function (v) { st.span = +v; lsSet('harisGift.life.habitSpan', String(v)); st.draw(res); });
    }
  });

  /* ======================= Health ======================= */
  function trackOn(ctx, k) { return sget(ctx, 'life.track.' + k, true) !== false; }
  function offMsg(what) { return empty(what + ' tracking is turned off', 'Turn it back on in Settings, under Life and AI.'); }
  makeTab('health', 'Health', {
    what: 'your health charts',
    gate: function (ctx) { return trackOn(ctx, 'health'); }, gateMsg: offMsg('Health'),
    lede: function () { return 'Sleep, weight, steps and workouts from your check-ins (and your iPhone Health export, once you drop it in Imports).'; },
    setup: function (st) { st.span = +(lsGet('harisGift.life.healthSpan') || 30) === 90 ? 90 : 30; },
    paths: function () { return ['/api/life/range?days=90']; },
    draw: function (st, res) {
      var all = normRange(res[0]), span = st.span, today = dayKey(new Date()), from = addDays(today, -(span - 1));
      var days = all.filter(function (d) { return d.date >= from; });
      var xr = [fromKey(from), fromKey(today) + 864e5];
      var sl = pts(days, 'sleep_hours'), wt = pts(days, 'weight_lb'), stp = pts(days, 'steps'), wk = days.filter(function (d) { return d.props.workout || num(d.props.workout_minutes); });
      var tools = seg('Days shown', [[30, '30 days'], [90, '90 days']], span);
      if (!sl.length && !wt.length && !stp.length && !wk.length) {
        st.body.innerHTML = card('healthempty', 'Your health', 'Charts for sleep, weight, steps and workouts show up here as you log them.', empty('Day 1. Log something and your charts start here.', 'Add last night\'s sleep on Today and the first point lands here.', true), tools);
        wireSeg(st.body, '.hg-life-seg', function (v) { st.span = +v; lsSet('harisGift.life.healthSpan', v); st.draw(res); }); return;
      }
      var avg = function (a) { return a.length ? a.reduce(function (s, p) { return s + p[1]; }, 0) / a.length : null; };
      var aS = avg(sl), aSt = avg(stp), wMin = wk.reduce(function (s, d) { return s + (num(d.props.workout_minutes) || 0); }, 0);
      var wFirst = wt[0], wLast = wt[wt.length - 1];
      st.body.innerHTML = tiles([
        ['Sleep, average', aS != null ? fmtN(aS, 1) + ' h' : 'n/a', sl.length ? plural(sl.length, 'night') + ' logged' : 'not logged yet'],
        ['Weight, latest', wLast ? fmtN(wLast[1], 1) + ' lb' : 'n/a', wLast && wFirst && wt.length > 1 ? (wLast[1] - wFirst[1] >= 0 ? 'up ' : 'down ') + fmtN(Math.abs(wLast[1] - wFirst[1]), 1) + ' lb in ' + span + ' days' : 'weigh in to start a trend'],
        ['Steps, average', aSt != null ? fmtN(aSt, 0) : 'n/a', stp.length ? 'per day logged' : 'not logged yet'],
        ['Workouts', String(wk.length), wk.length ? hm(wMin) + ' in total' : 'none logged yet']
      ]) + '<div class="hg-life-grid2">' +
        card('sleep', 'Sleep', 'Hours of sleep you logged each night. The dashed line is 7 hours, a decent target for most adults.', sl.length ? '<div data-c="sleep"></div>' : empty('No sleep logged yet', 'Add it on Today, it takes two taps.'), tools) +
        card('weight', 'Weight', 'Your weigh-ins in pounds. Day to day it bounces around with water and food, so look at the overall direction, not single days.', wt.length ? '<div data-c="weight"></div>' : empty('No weigh-ins yet', 'Log your weight on Today whenever you step on the scale.')) +
        card('steps', 'Steps', 'Steps per day you logged. 8,000 or more is a nice active day.', stp.length ? '<div data-c="steps"></div>' : empty('No steps yet', 'Type them in on Today, or let the iPhone Health import fill them in.')) +
        card('workouts', 'Workouts', 'Total workout minutes per week. Each bar is a week, labelled with its Monday.', wk.length ? '<div data-c="wk"></div>' : empty('No workouts yet', 'Log one on Today, like "chest, 45 min".')) +
        '</div>';
      var bestN = sl.reduce(function (m, p) { return !m || p[1] > m[1] ? p : m; }, null);
      chart('line', st.body.querySelector('[data-c="sleep"]'), { height: 210, series: [{ name: 'Sleep', points: sl }], yUnit: 'h', yMin: 0, xRange: xr, thresholds: [{ value: 7, label: '7 h', color: 'var(--ok)' }],
        summary: sl.length ? 'You slept ' + fmtN(aS, 1) + ' h on average over ' + plural(sl.length, 'logged night') + '.' + (bestN ? ' Best night: ' + fmtN(bestN[1], 1) + ' h on ' + fmtMD(dayKey(bestN[0])) + '.' : '') + ' ' + plural(sl.filter(function (p) { return p[1] >= 7; }).length, 'night') + ' hit 7 h or more.' : '' });
      chart('line', st.body.querySelector('[data-c="weight"]'), { height: 210, series: [{ name: 'Weight', points: wt }], yUnit: 'lb', xRange: xr, yFormat: function (v) { return fmtN(v, 1) + ' lb'; },
        summary: wt.length > 1 ? 'Weight went from ' + fmtN(wFirst[1], 1) + ' lb to ' + fmtN(wLast[1], 1) + ' lb (' + (wLast[1] - wFirst[1] >= 0 ? 'up ' : 'down ') + fmtN(Math.abs(wLast[1] - wFirst[1]), 1) + ' lb) across ' + plural(wt.length, 'weigh-in') + '.' : wt.length ? 'First weigh-in: ' + fmtN(wt[0][1], 1) + ' lb. One more and you have a trend.' : '' });
      chart('line', st.body.querySelector('[data-c="steps"]'), { height: 210, series: [{ name: 'Steps', points: stp }], yMin: 0, xRange: xr, thresholds: [{ value: 8000, label: '8,000', color: 'var(--ok)' }], yFormat: function (v) { return fmtN(v, 0); },
        summary: stp.length ? 'You averaged ' + fmtN(aSt, 0) + ' steps on the days you logged. ' + plural(stp.filter(function (p) { return p[1] >= 8000; }).length, 'day') + ' hit 8,000.' : '' });
      var wkPts = weekly(days, 'workout_minutes', span), kinds = {};
      wk.forEach(function (d) { var k = String(d.props.workout || '').trim().toLowerCase(); if (k) kinds[k] = (kinds[k] || 0) + 1; });
      var topK = Object.keys(kinds).sort(function (a, b) { return kinds[b] - kinds[a]; })[0];
      chart('bar', st.body.querySelector('[data-c="wk"]'), { height: 230, items: wkPts.map(function (p) { return { label: fmtMD(dayKey(p[0])), value: Math.round(p[1]) }; }), unit: 'min', itemNoun: 'week',
        summary: wk.length ? plural(wk.length, 'workout') + ' in the last ' + span + ' days, ' + hm(wMin) + ' in total.' + (topK ? ' Most often: ' + topK + '.' : '') : '' });
      wireSeg(st.body, '.hg-life-seg', function (v) { st.span = +v; lsSet('harisGift.life.healthSpan', v); st.draw(res); });
    }
  });

  /* ======================= Money ======================= */
  function normMoney(r) {
    r = r || {};
    var months = asArr(r.months || r.byMonth || r.summary).map(function (m) {
      if (!m) return null;
      var cats = m.categories || m.byCategory || {}, cl = [];
      if (Array.isArray(cats)) cl = cats.map(function (c) { return { name: c.category || c.name, amount: Math.abs(num(c.amount != null ? c.amount : c.spent != null ? c.spent : c.total) || 0), budget: num(c.budget), over: c.over, projected: num(c.projected), projectedOver: c.projectedOver }; });
      else for (var k in cats) cl.push({ name: k, amount: Math.abs(num(cats[k]) || 0) });
      var tot = num(m.total != null ? m.total : m.spent != null ? m.spent : m.spend); if (tot == null) tot = cl.reduce(function (a, c) { return a + c.amount; }, 0);
      return { month: String(m.month || m.key || ''), total: Math.abs(tot), cats: cl, count: num(m.count), exists: m.exists !== false, projected: num(m.projectedSpent), raw: m };
    }).filter(function (m) { return m && m.month; }).sort(function (a, b) { return a.month < b.month ? -1 : 1; });
    var merch = asArr(r.topMerchants || r.merchants || r.top_merchants).map(function (x) { return x && { name: x.merchant || x.name, amount: Math.abs(num(x.amount != null ? x.amount : x.total) || 0), count: num(x.count) }; }).filter(function (x) { return x && x.name; });
    var budgets = {}, bsrc = r.budgets || {};
    /* the helper puts each category's budget on the category itself */
    months.forEach(function (m) { m.cats.forEach(function (c) { if (c.budget != null && c.budget > 0) budgets[c.name] = c.budget; }); });
    if (Array.isArray(bsrc)) bsrc.forEach(function (b) { var n = b && (b.category || b.name), v = b && num(b.budget != null ? b.budget : b.amount); if (n && v != null) budgets[n] = Math.abs(v); });
    else for (var bk in bsrc) { var bv = num(bsrc[bk]); if (bv != null) budgets[bk] = Math.abs(bv); }
    var rule = r.overRule || {};
    var any = months.some(function (m) { return m.exists && (m.count || m.total); });
    return { months: any ? months : [], merchants: merch.sort(function (a, b) { return b.amount - a.amount; }), budgets: budgets, overD: num(rule.dollars), overP: num(rule.percent), currency: r.currency };
  }
  function monthLabel(m, long) { var x = /^(\d{4})-(\d{2})/.exec(m); return x ? new Date(+x[1], +x[2] - 1, 1).toLocaleDateString(undefined, long ? { month: 'long', year: 'numeric' } : { month: 'short' }) : m; }
  function importHelper(kind) {
    return '<div class="hg-life-drop"><div><b>' + (kind === 'bank' ? 'Drop your bank CSV into the Imports folder' : 'The Imports folder') + '</b><span>It gets picked up by itself, sorted into categories and stays on this PC.</span></div>' +
      '<code class="hg-life-path">' + esc(IMPORTS_DIR) + '</code><button type="button" class="act" data-copy="' + esc(IMPORTS_DIR) + '">Copy folder path</button></div>';
  }
  function wireCopy(root, ctx) {
    root.querySelectorAll('[data-copy]').forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.getAttribute('data-copy'), done = function () { try { ctx.toast('Folder path copied. Paste it into File Explorer\'s address bar.', 'ok'); } catch (e) { /* optional */ } };
        try { navigator.clipboard.writeText(v).then(done, function () { try { ctx.toast(v); } catch (e) { /* optional */ } }); } catch (e) { try { ctx.toast(v); } catch (x) { /* optional */ } }
      });
    });
  }
  makeTab('money', 'Money', {
    what: 'your spending',
    gate: function (ctx) { return trackOn(ctx, 'money'); }, gateMsg: offMsg('Money'),
    lede: function () { return 'Where the money went, by month and category, from bank CSVs you drop in. Nothing connects to your bank, it all stays on this PC.'; },
    setup: function (st) { st.months = [3, 6, 12].indexOf(+lsGet('harisGift.life.moneyMonths')) >= 0 ? +lsGet('harisGift.life.moneyMonths') : 6; },
    paths: function (st) { return ['/api/life/money?months=' + st.months]; },
    draw: function (st, res) {
      var m = normMoney(res[0]), ctx = st.ctx, tools = seg('Months shown', [[3, '3 months'], [6, '6 months'], [12, '12 months']], st.months);
      var setMonths = function (v) { st.months = +v; lsSet('harisGift.life.moneyMonths', v); st.sig = null; var c = L.cached('/api/life/money?months=' + v); if (c) st.draw([c]); st.refresh(true); };
      if (!m.months.length) {
        st.body.innerHTML = card('moneyempty', 'Spending', 'Once a bank CSV is imported, this shows what you spent each month and on what.', empty('No spending data yet', 'Download your transactions as a CSV from your bank\'s website and drop the file in the Imports folder. That\'s it.'), tools) + card('moneydrop', 'Add your bank data', 'Your bank lets you download transactions as a CSV file (a simple spreadsheet). PC Manager reads it here, nothing is sent anywhere.', importHelper('bank') + bankSteps());
        wireSeg(st.body, '.hg-life-seg', setMonths); wireCopy(st.body, ctx); return;
      }
      var last = m.months[m.months.length - 1], prev = m.months[m.months.length - 2], full = m.months.slice(0, -1);
      var avg = full.length ? full.reduce(function (a, x) { return a + x.total; }, 0) / full.length : null;
      var catTot = {}; m.months.forEach(function (x) { x.cats.forEach(function (c) { catTot[c.name] = (catTot[c.name] || 0) + c.amount; }); });
      var cats = Object.keys(catTot).map(function (k) { return { label: k, value: Math.round(catTot[k]) }; }).sort(function (a, b) { return b.value - a.value; });
      var curMonth = last.month === dayKey(new Date()).slice(0, 7);
      var now = new Date(), dom = now.getDate(), dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      var pace = curMonth && dom >= 3 ? (last.projected != null ? last.projected : last.total / dom * dim) : null;     /* too noisy in the first two days */
      var bud = budgetRows(ctx, m, last, curMonth, dom, dim);
      st.body.innerHTML = tiles([
        [curMonth ? 'This month so far' : monthLabel(last.month, true), money(ctx, last.total), curMonth && avg != null ? (last.total <= avg ? 'under' : 'over') + ' your usual ' + money(ctx, avg) : ''],
        [prev ? monthLabel(prev.month, true) : 'Last month', prev ? money(ctx, prev.total) : 'n/a', ''],
        ['Monthly average', avg != null ? money(ctx, avg) : 'n/a', full.length ? 'over ' + plural(full.length, 'full month') : 'needs one full month'],
        pace != null ? ['At this pace', money(ctx, pace), 'by the end of ' + monthLabel(last.month, true).split(' ')[0] + (avg != null ? ', ' + (pace <= avg ? 'under' : 'over') + ' your usual' : ''), ['pace', 'A simple projection: what you have spent so far this month, divided by the days gone, times the days in the month. It gets more accurate as the month goes on.']]
          : ['Biggest category', cats[0] ? cats[0].label : 'n/a', cats[0] ? money(ctx, cats[0].value) + ' in ' + plural(m.months.length, 'month') : '']
      ]) + bud.html + '<div class="hg-life-grid2">' +
        card('bymonth', 'Spend by month, in ' + currency(ctx), 'Total money out each month, from the imported bank CSVs. Transfers between your own accounts are left out when the importer can tell.', '<div data-c="bymonth"></div>', tools) +
        card('bycat', 'By category, in ' + currency(ctx), 'Where it went across the months shown. Categories are guessed from the merchant name, you can fix them in the CSV files in your vault.', '<div data-c="bycat"></div>') +
        '</div>' +
        (m.merchants.length ? card('merchants', 'Top merchants', 'The places you spent the most at in the months shown.', m.merchants.length ? '<div class="hg-life-tablewrap"><table class="hg-life-table"><thead><tr><th>Merchant</th><th>Visits</th><th class="r">Total</th></tr></thead><tbody>' +
          m.merchants.slice(0, 8).map(function (x) { return '<tr><td>' + esc(x.name) + '</td><td>' + (x.count != null ? fmtN(x.count, 0) : '') + '</td><td class="r">' + esc(money(ctx, x.amount)) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '') : '') +
        card('moneydrop', 'Add more months', 'Download a fresh CSV from your bank every month or so and drop it in. Duplicates are skipped.', importHelper('bank'));
      var cur = currency(ctx);
      var mItems = m.months.map(function (x) { return { label: monthLabel(x.month), value: Math.round(x.total) }; });
      if (pace != null) mItems.push({ label: 'Pace', value: Math.round(pace), color: 'color-mix(in srgb, var(--accent) 38%, transparent)' });
      chart('bar', st.body.querySelector('[data-c="bymonth"]'), { height: 230, items: mItems, unit: '', itemNoun: 'month',
        summary: (avg != null ? 'You usually spend about ' + money(ctx, avg) + ' a month. ' : '') + (curMonth ? 'So far this month: ' + money(ctx, last.total) + '.' + (pace != null ? ' At this pace you end the month around ' + money(ctx, pace) + ' (the faded bar).' : '') : 'Latest month: ' + money(ctx, last.total) + '.') });
      var bc = st.body.querySelector('[data-c="bycat"]');
      chart('bar', bc, { horizontal: true, items: cats.slice(0, 8), unit: '', summary: cats[0] ? 'Most went to ' + cats[0].label + ' (' + money(ctx, cats[0].value) + ')' + (cats[1] ? ', then ' + cats[1].label + ' (' + money(ctx, cats[1].value) + ').' : '.') : '' });
      void cur;
      wireSeg(st.body, '.hg-life-seg', setMonths); wireCopy(st.body, ctx);
    }
  });
  /* Budgets (02 Areas/Money/budgets.csv via the helper). A category is flagged only when it is over by BOTH
     a dollar amount and a percent (settings life.money.overDollars, default 20, and life.money.overPct, default 10),
     so a $3 overshoot on a $20 budget or 4% over on rent never nags. */
  function budgetRows(ctx, m, last, curMonth, dom, dim) {
    var keys = Object.keys(m.budgets || {});
    if (!keys.length) return { html: card('budgets', 'Budgets', 'Optional monthly limits per category, from budgets.csv in your vault (02 Areas, Money), with the columns category and monthly_budget.', '<p class="hg-life-muted">No budgets set. If you want them, add lines like <b>Groceries,350</b> under the header <b>category,monthly_budget</b> in budgets.csv in 02 Areas, Money. You only get flagged when a category is clearly over, not for pocket change.</p>') };
    /* the helper's rule wins (it reads life.money.overDollars / overPct), else the same settings here */
    var fd = m.overD != null ? m.overD : num(sget(ctx, 'life.money.overDollars', 20)), fp = m.overP != null ? m.overP : num(sget(ctx, 'life.money.overPct', 10));
    if (fd == null) fd = 20; if (fp == null) fp = 10;
    var spent = {}, hc = {}; last.cats.forEach(function (c) { spent[c.name] = c.amount; hc[c.name] = c; });
    var flagged = 0, paceWarn = 0;
    var rows = keys.sort(function (a, b) { return (spent[b] || 0) / m.budgets[b] - (spent[a] || 0) / m.budgets[a]; }).map(function (k) {
      var b = m.budgets[k], v = spent[k] || 0, over = v - b, pct = b ? over / b * 100 : 0;
      var h = hc[k] || {}, flag = typeof h.over === 'boolean' ? h.over : over >= fd && pct >= fp;
      var proj = curMonth && dom >= 3 ? (h.projected != null ? h.projected : v / dom * dim) : null, po = proj != null ? proj - b : 0;
      var pflag = !flag && proj != null && (typeof h.projectedOver === 'boolean' ? h.projectedOver : po >= fd && b && po / b * 100 >= fp);
      if (flag) flagged++; if (pflag) paceWarn++;
      var w = Math.min(100, b ? v / b * 100 : 0), mk = curMonth ? Math.min(100, dom / dim * 100) : null;
      return '<li class="hg-life-bud' + (flag ? ' over' : pflag ? ' pace' : '') + '"><div class="hg-life-bud-t"><b>' + esc(k) + '</b><span>' + esc(money(ctx, v)) + ' of ' + esc(money(ctx, b)) + '</span></div>' +
        '<div class="hg-life-bud-bar" role="img" aria-label="' + esc(k + ': ' + money(ctx, v) + ' of ' + money(ctx, b)) + '"><i style="width:' + w.toFixed(1) + '%"></i>' + (mk != null ? '<u style="left:' + mk.toFixed(1) + '%" title="Where you would be if you spent evenly through the month"></u>' : '') + '</div>' +
        '<span class="hg-life-bud-n">' + (flag ? 'Over by ' + esc(money(ctx, over)) + ' (' + Math.round(pct) + '%)' : pflag ? 'On pace for ' + esc(money(ctx, proj)) + ', heads up' : over > 0 ? 'A little over, no big deal' : esc(money(ctx, b - v)) + ' left') + '</span></li>';
    }).join('');
    var head = flagged ? plural(flagged, 'category is', 'categories are') + ' clearly over budget this month.' : paceWarn ? 'All good so far, ' + plural(paceWarn, 'category is', 'categories are') + ' on pace to go over.' : 'Everything is inside budget' + (curMonth ? ' so far this month.' : '.');
    var tip = 'How this month compares to your budgets (from budgets.csv in 02 Areas, Money). A category only turns red when it is over by more than ' + money(ctx, fd) + ' and more than ' + fp + '%, so small overshoots never nag. The thin mark shows how far through the month you are.';
    return { html: card('budgets', 'Budgets, ' + monthLabel(last.month, true), tip, '<p class="hg-life-sum">' + esc(head) + '</p><ul class="hg-life-buds">' + rows + '</ul>') };
  }
  function bankSteps() {
    return '<ol class="hg-life-steps"><li>On this PC, sign in to your bank\'s website like you normally do.</li><li>Open the account, find <b>Download</b> or <b>Export transactions</b>, and pick <b>CSV</b>.</li><li>Choose the dates you want (a few months is great) and save the file.</li><li>Move the file into the Imports folder above. PC Manager handles the rest, usually within a minute.</li></ol>';
  }

  /* ======================= Car ======================= */
  var carSession = { maintenance: [], coding: [] };
  function normCar(r) {
    r = r || {};
    var f = function (a) { return asArr(a).map(function (x) { return x && { date: String(x.date || '').slice(0, 10), mileage: num(x.mileage), what: x.what || x.item || '', cost: num(x.cost), notes: x.notes || '' }; }).filter(Boolean).sort(function (a, b) { return a.date < b.date ? 1 : -1; }); };
    var rows = function (x) { return x && !Array.isArray(x) && x.rows ? x.rows : x; };
    return { maintenance: f(rows(r.maintenance)), coding: f(rows(r.coding)) };
  }
  function carTable(rows, kind, ctx) {
    if (!rows.length) return '<p class="hg-life-muted">' + (kind === 'coding' ? 'No coding changes logged yet. Add the next tweak you make with the form below.' : 'Nothing logged yet. Add your last oil change below and the reminder starts working.') + '</p>';
    return '<div class="hg-life-tablewrap"><table class="hg-life-table"><thead><tr><th>Date</th><th class="r">Mileage</th><th>What</th>' + (kind === 'coding' ? '' : '<th class="r">Cost</th>') + '<th>Notes</th></tr></thead><tbody>' +
      rows.map(function (x) { return '<tr><td data-label="Date">' + esc(fmtMD(x.date) + ' ' + x.date.slice(0, 4)) + '</td><td data-label="Mileage" class="r">' + (x.mileage != null ? fmtN(x.mileage, 0) + ' mi' : '') + '</td><td data-label="What">' + esc(x.what) + '</td>' + (kind === 'coding' ? '' : '<td data-label="Cost" class="r">' + (x.cost != null ? esc(money(ctx, x.cost)) : '') + '</td>') + '<td data-label="Notes">' + esc(x.notes) + '</td></tr>'; }).join('') + '</tbody></table></div>';
  }
  function serviceLine(ctx, curMiles) {
    var ns = sget(ctx, 'life.car.nextService', null) || {}, mi = num(ns.mileage), dt = ns.date && fromKey(ns.date), parts = [], soon = false;
    if (mi != null && curMiles != null) { var left = mi - curMiles; parts.push(left > 0 ? 'in ' + fmtN(left, 0) + ' miles' : fmtN(-left, 0) + ' miles overdue'); if (left < 500) soon = true; }
    else if (mi != null) parts.push('at ' + fmtN(mi, 0) + ' miles');
    if (dt) { var dd = Math.round((dt - fromKey(dayKey(new Date()))) / 864e5); parts.push(dd > 0 ? 'in ' + plural(dd, 'day') + ' (' + fmtMD(ns.date) + ')' : dd === 0 ? 'today' : plural(-dd, 'day') + ' overdue'); if (dd < 21) soon = true; }
    if (!parts.length) return { text: 'Set the next service mileage or date below and a reminder shows up right here.', soon: false, set: false };
    return { text: 'Next service ' + parts.join(' or ') + (parts.length > 1 ? ', whichever comes first.' : '.'), soon: soon, set: true };
  }
  makeTab('car', 'Car', {
    what: 'your car log',
    gate: function (ctx) { return trackOn(ctx, 'car'); }, gateMsg: offMsg('Car'),
    lede: function () { return 'The car log: maintenance, coding changes and when the next service is due. Rows go into your vault (02 Areas, Car).'; },
    paths: function () { return ['/api/life/car']; },
    draw: function (st, res) {
      var fe = document.activeElement;
      if (fe && st.body.contains(fe) && /^(INPUT|TEXTAREA)$/.test(fe.tagName) && fe.value && fe.closest('form')) { st.sig = null; return; }   /* don't wipe a half-typed row */
      st.carLive = true; drawCar(st, normCar(res[0]), true);
    },
    /* GET /api/life/car is not in the first spec: without it, show the form and this window's rows */
    onError: function (st, err) {
      if (!err || err.kind === 'offline' || err.kind === 'error') return false;
      st.carLive = false;
      if (!st.body.querySelector('[data-carform]')) { drawCar(st, { maintenance: carSession.maintenance.slice(), coding: carSession.coding.slice() }, false); try { st.ctx.enhance(st.body); } catch (e) { /* optional */ } }
      return true;
    }
  });
  function drawCar(st, data, live) {
    var ctx = st.ctx, all = data.maintenance.concat(data.coding), curMiles = all.reduce(function (m, x) { return x.mileage != null && (m == null || x.mileage > m) ? x.mileage : m; }, null);
    var sv = serviceLine(ctx, curMiles), ns = sget(ctx, 'life.car.nextService', null) || {};
    var kind = st.carKind || 'maintenance';
    st.body.innerHTML =
      '<div class="hg-life-service' + (sv.soon ? ' soon' : '') + '"><b>' + (sv.set ? (sv.soon ? 'Service coming up' : 'Service reminder') : 'No service reminder yet') + '</b><span>' + esc(sv.text) + '</span>' + (curMiles != null ? '<span class="hg-life-faint">Last logged mileage: ' + fmtN(curMiles, 0) + ' mi</span>' : '') + '</div>' +
      (live ? '' : '<p class="hg-life-note">Showing rows added in this window. The full log is in your vault: 02 Areas, Car, Maintenance log and Coding log.</p>') +
      card('maint', 'Maintenance log', 'Oil changes, brakes, tires, anything done to the car. Mileage helps the reminder know when the next service is due.', carTable(data.maintenance, 'maintenance', ctx)) +
      card('coding', 'Coding log', 'Feature changes coded into the car (like turning off the seatbelt chime). Handy to remember what you changed before a dealer visit or an update.', carTable(data.coding, 'coding', ctx)) +
      card('caradd', 'Add a row', 'Fill in what you have. Date defaults to today. It is added as a new table row in the matching note in your vault.',
        '<form class="hg-life-form" data-carform>' + seg('Which log', [['maintenance', 'Maintenance'], ['coding', 'Coding']], kind) +
        '<div class="hg-life-formgrid"><label class="hg-life-f"><span>Date</span><input type="date" name="date" value="' + dayKey(new Date()) + '" required></label>' +
        '<label class="hg-life-f"><span>Mileage</span><span class="hg-life-num"><input type="number" name="mileage" min="0" max="999999" step="1" placeholder="e.g. ' + (curMiles != null ? curMiles : '47500') + '"><em>mi</em></span></label>' +
        '<label class="hg-life-f hg-life-wide"><span>What</span><input type="text" class="hg-life-text" name="what" maxlength="120" required placeholder="' + (kind === 'coding' ? 'Turned off auto start/stop memory' : 'Oil change and filter') + '"></label>' +
        '<label class="hg-life-f" data-costf' + (kind === 'coding' ? ' hidden' : '') + '><span>Cost</span><span class="hg-life-num"><input type="number" name="cost" min="0" max="100000" step="0.01" placeholder="0"><em>' + esc(currency(ctx)) + '</em></span></label>' +
        '<label class="hg-life-f hg-life-wide"><span>Notes</span><input type="text" class="hg-life-text" name="notes" maxlength="300" placeholder="Optional"></label></div>' +
        '<div class="hg-life-formact"><button type="submit" class="act primary">' + ICON.plus + 'Add to the log</button></div></form>') +
      card('nextsvc', 'Next service', 'Type the mileage or date your next service is due (it is on the service sticker or in the iDrive service menu). Whichever comes first triggers the reminder.',
        '<form class="hg-life-formgrid" data-svcform><label class="hg-life-f"><span>At mileage</span><span class="hg-life-num"><input type="number" name="mileage" min="0" max="999999" step="1" value="' + (num(ns.mileage) != null ? num(ns.mileage) : '') + '" placeholder="e.g. 52000"><em>mi</em></span></label>' +
        '<label class="hg-life-f"><span>By date</span><input type="date" name="date" value="' + esc(ns.date || '') + '"></label>' +
        '<div class="hg-life-formact"><button type="submit" class="act">Save reminder</button></div></form>');
    var form = st.body.querySelector('[data-carform]');
    wireSeg(form, '.hg-life-seg', function (v) { st.carKind = v; form.querySelector('[data-costf]').hidden = v === 'coding'; });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var fd = function (n) { var x = form.querySelector('[name="' + n + '"]'); return x ? x.value.trim() : ''; };
      var row = { date: fd('date') || dayKey(new Date()), mileage: num(fd('mileage')), what: fd('what'), cost: st.carKind === 'coding' ? null : num(fd('cost')), notes: fd('notes') };
      if (!row.what) { try { ctx.toast('Add a few words about what was done.', 'bad'); } catch (x) { /* optional */ } return; }
      var k = st.carKind || 'maintenance', btn = form.querySelector('[type="submit"]'); btn.setAttribute('aria-busy', 'true');
      L.post(ctx, '/api/life/car', { kind: k, row: row }).then(function () {
        btn.removeAttribute('aria-busy'); carSession[k].unshift(row); try { document.activeElement.blur(); } catch (x) { /* fine */ }
        try { ctx.toast(k === 'coding' ? 'Added to your coding log.' : 'Added to your maintenance log.', 'ok'); } catch (x) { /* optional */ }
        if (st.carLive) st.refresh(true); else { drawCar(st, { maintenance: carSession.maintenance.slice(), coding: carSession.coding.slice() }, false); ctx.enhance(st.body); }
      }, function (err) { btn.removeAttribute('aria-busy'); try { ctx.toast("Couldn't add that row.", 'bad'); } catch (x) { /* optional */ } });
    });
    st.body.querySelector('[data-svcform]').addEventListener('submit', function (e) {
      e.preventDefault(); var f = e.currentTarget, mi = num(f.querySelector('[name="mileage"]').value), dt = f.querySelector('[name="date"]').value;
      try { ctx.settings.set('life.car.nextService', mi == null && !dt ? null : { mileage: mi, date: dt || null }); ctx.toast('Reminder saved.', 'ok'); } catch (x) { /* optional */ }
      drawCar(st, data, live); ctx.enhance(st.body);
    });
  }

  /* ======================= Career ======================= */
  makeTab('career', 'Career', {
    what: 'your career log',
    gate: function (ctx) { return trackOn(ctx, 'career'); }, gateMsg: offMsg('Career'),
    lede: function () { return 'Your work wins, what you learned and how much you studied. Future you, writing a review or a resume, will be glad this exists.'; },
    setup: function (st) { st.span = +(lsGet('harisGift.life.careerSpan') || 90) === 30 ? 30 : 90; },
    paths: function () { return ['/api/life/range?days=90']; },
    draw: function (st, res) {
      var span = st.span, today = dayKey(new Date()), from = addDays(today, -(span - 1));
      var days = normRange(res[0]).filter(function (d) { return d.date >= from; });
      var wins = days.filter(function (d) { return d.props.work_win; }).reverse(), learned = days.filter(function (d) { return d.props.learned; }).reverse();
      var study = days.reduce(function (a, d) { return a + (num(d.props.study_minutes) || 0); }, 0);
      var tools = seg('Days shown', [[30, '30 days'], [90, '90 days']], span);
      var reseg = function () { wireSeg(st.body, '.hg-life-seg', function (v) { st.span = +v; lsSet('harisGift.life.careerSpan', v); st.draw(res); }); };
      if (!wins.length && !learned.length && !study) { st.body.innerHTML = card('careerempty', 'Your career log', 'Work wins, things you learned and study time from your daily check-ins.', empty('Day 1. Log something and your charts start here.', 'Add a work win or something you learned on Today. Small stuff counts.', true), tools); reseg(); return; }
      var list = function (a, key) { return a.length ? '<ul class="hg-life-log">' + a.slice(0, 40).map(function (d) { return '<li><time>' + esc(fmtMD(d.date)) + '</time><span>' + esc(d.props[key]) + '</span></li>'; }).join('') + '</ul>' : '<p class="hg-life-muted">Nothing here yet in the days shown.</p>'; };
      var wk = weekly(days, 'study_minutes', span), bestW = wk.reduce(function (m, p) { return !m || p[1] > m[1] ? p : m; }, null);
      st.body.innerHTML = tiles([['Work wins', String(wins.length), 'in ' + span + ' days'], ['Things learned', String(learned.length), 'in ' + span + ' days'], ['Study time', hm(study), 'in ' + span + ' days']]) +
        card('study', 'Study minutes', 'Minutes of focused study or practice per week, from the Study box on Today. Each bar is a week, labelled with its Monday.', '<div data-c="study"></div>', tools) +
        '<div class="hg-life-grid2">' + card('wins', 'Wins log', 'Every work win you logged, newest first. Copy from here when it is review season.', list(wins, 'work_win')) + card('learnedlog', 'Learned log', 'Everything you noted as learned, newest first.', list(learned, 'learned')) + '</div>';
      chart('bar', st.body.querySelector('[data-c="study"]'), { height: 230, items: wk.map(function (p) { return { label: fmtMD(dayKey(p[0])), value: Math.round(p[1]) }; }), unit: 'min', itemNoun: 'week',
        summary: study ? 'You studied ' + hm(study) + ' in the last ' + span + ' days.' + (bestW && bestW[1] ? ' Best week: ' + hm(bestW[1]) + ', starting ' + fmtMD(dayKey(bestW[0])) + '.' : '') : 'No study time logged in these days yet.' });
      reseg();
    }
  });

  /* ======================= Imports ======================= */
  function fmtSize(b) { b = num(b); if (b == null) return ''; return b >= 1e9 ? fmtN(b / 1e9, 1) + ' GB' : b >= 1e6 ? fmtN(b / 1e6, 0) + ' MB' : b >= 1e3 ? fmtN(b / 1e3, 0) + ' KB' : b + ' B'; }
  function normImports(r) {
    r = r || {};
    var KIND = { 'apple-health': 'Apple Health', 'bank-csv': 'Bank CSV', spotify: 'Spotify', 'health-push': 'Phone health', unknown: 'Not sure what this is yet' };
    var f = function (x) { return x && { name: String(x.name || x.file || '').replace(/^\d{8}-\d{6}_/, ''), kind: KIND[x.kind] || x.kind || x.type || x.source || '', size: x.size || x.bytes || (num(x.sizeKB) != null ? num(x.sizeKB) * 1024 : null), status: String(x.status || x.state || '').toLowerCase(), message: x.message || x.note || (typeof x.result === 'string' ? x.result : '') || '', when: x.when || x.processed || x.processedAt || x.time || x.at, id: x.id, plan: x.plan || x.preview || null }; };
    var files = asArr(r.files).map(f).filter(Boolean);
    var waiting = asArr(r.waiting || r.pending).map(f).filter(Boolean).concat(files.filter(function (x) { return !/done|processed|ok|error|failed|skipped/.test(x.status); }));
    var processed = asArr(r.processed || r.done || r.history).map(f).filter(Boolean).map(function (x) { if (!x.status) x.status = 'done'; return x; }).concat(files.filter(function (x) { return /done|processed|ok|error|failed|skipped/.test(x.status); }));
    var plan = r.plan && (r.plan.summary || r.plan.text) ? { id: r.plan.id, text: r.plan.summary || r.plan.text, files: asArr(r.plan.files) } : null;
    var prog = r.progress && (r.progress.message || r.progress.summary || r.progress.step) || '';
    return { folder: r.folder || r.path || IMPORTS_DIR, waiting: waiting, processed: processed, auto: r.auto !== false, running: !!r.running, progress: String(prog || ''), plan: plan };
  }
  function ago(t) { var ms = typeof t === 'number' ? t : Date.parse(t); if (isNaN(ms)) return ''; var s = (Date.now() - ms) / 1000; if (s < 90) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  makeTab('imports', 'Imports', {
    what: 'the imports',
    gate: function (ctx) { return sget(ctx, 'life.imports.enabled', true) !== false; }, gateMsg: empty('Imports are turned off', 'Turn them back on in Settings, under Life and AI.'),
    lede: function () { return 'Drop exports into one folder and PC Manager files them into your notes by itself. Raw files never leave this PC and big ones are not copied into notes.'; },
    paths: function () { return ['/api/life/imports']; },
    setup: function (st) { if (st.impT) clearInterval(st.impT); st.impT = setInterval(function () { if (!st.box || !st.box.isConnected) { clearInterval(st.impT); return; } if (st.hasWaiting && isVisible(st.box)) st.refresh(false); }, 3000); },
    draw: function (st, res) {
      var r = normImports(res[0]), ctx = st.ctx, busy = r.running || r.waiting.some(function (x) { return /process|running|working/.test(x.status); });
      var skip = lsGet('harisGift.life.planSkip');
      var gp = r.plan && r.plan.id !== skip ? '<li class="hg-life-imp plan"><span class="hg-life-dot" aria-hidden="true"></span><div><b>Ready when you are</b><p class="hg-life-plan">' + esc(r.plan.text) + '</p>' +
        '<div class="hg-life-planact"><button type="button" class="act primary" data-plan="apply" data-id="' + esc(r.plan.id || '') + '">OK, add it</button><button type="button" class="act" data-plan="cancel" data-id="' + esc(r.plan.id || '') + '">Not now</button></div></div><em>Needs your OK</em></li>' : '';
      var row = function (x, done) {
        var bad = /error|fail|unknown/.test(x.status), proc = /process|running|working/.test(x.status);
        var plan = !done && x.plan ? (typeof x.plan === 'string' ? x.plan : x.plan.text || x.plan.summary || '') : '';
        if (plan) return '<li class="hg-life-imp plan"><span class="hg-life-dot" aria-hidden="true"></span><div><b>' + esc(x.name) + '</b><span>' + esc([x.kind, fmtSize(x.size)].filter(Boolean).join(', ')) + '</span><p class="hg-life-plan">' + esc(plan) + '</p>' +
          '<div class="hg-life-planact"><button type="button" class="act primary" data-plan="apply" data-id="' + esc(x.id || x.name) + '">OK, add it</button><button type="button" class="act" data-plan="cancel" data-id="' + esc(x.id || x.name) + '">Cancel</button></div></div><em>Needs your OK</em></li>';
        return '<li class="hg-life-imp' + (bad ? ' bad' : done ? ' ok' : proc ? ' busy' : '') + '"><span class="hg-life-dot" aria-hidden="true"></span><div><b>' + esc(x.name) + '</b><span>' + esc([x.kind, fmtSize(x.size)].filter(Boolean).join(', ')) + '</span>' + (x.message ? '<span class="hg-life-impmsg">' + esc(x.message) + '</span>' : '') + '</div><em>' + esc(done ? (bad ? 'Needs a look' : 'Done') + (x.when ? ', ' + ago(x.when) : '') : proc ? 'Working on it' : /needs-ok/.test(x.status) ? 'Needs your OK' : /unknown/.test(x.status) ? 'Not sure what this is' : 'Waiting') + '</em></li>';
      };
      st.body.innerHTML =
        card('impstatus', 'The Imports folder', 'Anything you drop in this folder is picked up by itself within a few seconds. After it is processed the file moves to the Done part of Imports, so you can see what was handled.',
          '<div class="hg-life-impbar"><span class="hg-life-live' + (busy ? ' busy' : '') + '"><i></i>' + esc(busy ? (r.progress || 'Processing now') : 'Watching the folder') + '</span><code class="hg-life-path">' + esc(r.folder) + '</code><button type="button" class="act" data-copy="' + esc(r.folder) + '">Copy folder path</button><button type="button" class="act" data-run title="Normally not needed, files are picked up by themselves">' + ICON.refresh + 'Run imports now</button></div>' +
          (gp || r.waiting.some(function (x) { return x.plan; }) ? '<p class="hg-life-note">Big or unusual files wait for your OK before anything is written. Everything else goes in by itself.</p>' : '') +
          '<h4 class="hg-life-h4">Waiting' + (r.waiting.length ? ' (' + r.waiting.length + ')' : '') + '</h4>' + (r.waiting.length || gp ? '<ul class="hg-life-imps">' + gp + r.waiting.map(function (x) { return row(x, false); }).join('') + '</ul>' : '<p class="hg-life-muted">Nothing waiting. Drop a file in and it shows up here.</p>') +
          '<h4 class="hg-life-h4">Recently done</h4>' + (r.processed.length ? '<ul class="hg-life-imps">' + r.processed.slice(0, 12).map(function (x) { return row(x, true); }).join('') + '</ul>' : '<p class="hg-life-muted">Nothing processed yet.</p>')) +
        '<div class="hg-life-grid2">' +
        card('howiphone', 'iPhone Health', 'Steps, sleep, workouts and weight your iPhone already tracks. One export fills in months of charts at once.',
          '<ol class="hg-life-steps"><li>On your iPhone, open the <b>Health</b> app and tap your picture in the top right.</li><li>Tap <b>Export All Health Data</b>, then <b>Export</b>. It can take a few minutes, that is normal.</li><li>Tap <b>Save to Files</b> and save <b>export.zip</b> on your iPhone.</li><li>Plug the iPhone into this PC with a USB cable and tap <b>Trust</b> if it asks.</li><li>Open the <b>Apple Devices</b> app on the PC, pick your iPhone, go to <b>Files</b>, and drag export.zip into the Imports folder.</li></ol>' +
          '<p class="hg-life-muted">Easier option if you are fine with it: email the file to yourself and save the attachment into the folder. That way it passes through your email provider, so it is up to you. Nothing uses iCloud or OneDrive.</p>') +
        card('howbank', 'Bank CSV', 'Your spending, month by month, without connecting anything to your bank.', bankSteps()) +
        card('howspotify', 'Spotify history', 'Your listening history, for fun stats later. Spotify takes a few days to prepare it.',
          '<ol class="hg-life-steps"><li>On this PC, sign in at spotify.com and open <b>Account</b>, then <b>Privacy settings</b>.</li><li>Under <b>Download your data</b>, tick <b>Account data</b> (or Extended streaming history for everything) and request it.</li><li>Confirm the email Spotify sends. A few days later you get a second email with the download.</li><li>Download the zip and drop it into the Imports folder.</li></ol>') +
        '</div>';
      wireCopy(st.body, ctx);
      st.body.querySelectorAll('[data-plan]').forEach(function (b) {
        b.addEventListener('click', function () {
          var li = b.closest('li'); li.querySelectorAll('button').forEach(function (x) { x.disabled = true; }); b.setAttribute('aria-busy', 'true');
          var id = b.getAttribute('data-id'), apply = b.getAttribute('data-plan') === 'apply';
          if (!apply && !Mock) { lsSet('harisGift.life.planSkip', id); try { ctx.toast('Okay, nothing was added. It stays in the folder if you change your mind.', 'ok'); } catch (e) { /* optional */ } st.sig = null; st.refresh(true); return; }
          (Mock ? L.post(ctx, '/api/life/imports/plan', { id: id, decision: apply ? 'apply' : 'cancel' }) : L.post(ctx, '/api/life/imports/apply', { planId: id })).then(function (x) {
            try { ctx.toast((x && x.message) || (x && x.result && x.result.summary) || (apply ? 'Added to your notes.' : 'Cancelled, nothing was added.'), 'ok'); } catch (e) { /* optional */ }
            st.refresh(true);
          }).then(null, function (e) { li.querySelectorAll('button').forEach(function (x) { x.disabled = false; }); b.removeAttribute('aria-busy'); try { ctx.toast("Couldn't do that.", 'bad'); } catch (x) { /* optional */ } });
        });
      });
      var rb = st.body.querySelector('[data-run]');
      rb.addEventListener('click', function () {
        rb.setAttribute('aria-busy', 'true');
        L.post(ctx, '/api/life/imports/run', {}).then(function (x) { rb.removeAttribute('aria-busy'); try { ctx.toast((x && x.message) || (x && x.result && x.result.summary) || (x && x.state === 'running' ? 'Working on it in the background.' : 'Imports ran.'), 'ok'); } catch (e) { /* optional */ } st.refresh(true); },
          function (e) { rb.removeAttribute('aria-busy'); try { ctx.toast("Couldn't run the imports.", 'bad'); } catch (x) { /* optional */ } });
      });
      /* while something is waiting or processing, check the folder every 3 s even without a version bump */
      st.hasWaiting = r.waiting.length > 0 || busy;
    }
  });

  /* ======================= Weekly ======================= */
  function inlineMd(s) {
    s = esc(s);
    s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1');
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>').replace(/(^|[\s(])_([^_\s][^_]*)_/g, '$1<i>$2</i>');
    return s;
  }
  function md(text) {
    text = String(text || '').replace(/\r/g, '').replace(/^---\n[\s\S]*?\n---\n?/, '');
    var out = [], list = null, para = [], tbl = null;
    var flushP = function () { if (para.length) { out.push('<p>' + inlineMd(para.join(' ')) + '</p>'); para = []; } };
    var flushL = function () { if (list) { out.push('<' + list.t + '>' + list.items.join('') + '</' + list.t + '>'); list = null; } };
    var flushT = function () { if (tbl) { out.push('<div class="hg-life-tablewrap"><table class="hg-life-table">' + tbl.map(function (r, i) { return '<tr>' + r.map(function (c) { return (i ? '<td>' : '<th>') + inlineMd(c) + (i ? '</td>' : '</th>'); }).join('') + '</tr>'; }).join('') + '</table></div>'); tbl = null; } };
    text.split('\n').forEach(function (ln) {
      var m;
      if (/^\s*\|.*\|\s*$/.test(ln)) { flushP(); flushL(); if (/^\s*\|[\s:|-]+\|\s*$/.test(ln)) return; (tbl = tbl || []).push(ln.trim().replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); })); return; }
      flushT();
      if (!ln.trim()) { flushP(); flushL(); return; }
      if ((m = /^(#{1,6})\s+(.*)$/.exec(ln))) { flushP(); flushL(); var lv = Math.min(5, m[1].length + 2); out.push('<h' + lv + '>' + inlineMd(m[2]) + '</h' + lv + '>'); return; }
      if ((m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(ln))) { flushP(); if (!list || list.t !== 'ul') { flushL(); list = { t: 'ul', items: [] }; } list.items.push('<li class="task' + (m[1] !== ' ' ? ' done' : '') + '">' + inlineMd(m[2]) + '</li>'); return; }
      if ((m = /^\s*[-*+]\s+(.*)$/.exec(ln))) { flushP(); if (!list || list.t !== 'ul') { flushL(); list = { t: 'ul', items: [] }; } list.items.push('<li>' + inlineMd(m[1]) + '</li>'); return; }
      if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(ln))) { flushP(); if (!list || list.t !== 'ol') { flushL(); list = { t: 'ol', items: [] }; } list.items.push('<li>' + inlineMd(m[1]) + '</li>'); return; }
      if ((m = /^>\s?(.*)$/.exec(ln))) { flushP(); flushL(); out.push('<blockquote>' + inlineMd(m[1]) + '</blockquote>'); return; }
      if (/^(-{3,}|\*{3,})$/.test(ln.trim())) { flushP(); flushL(); out.push('<hr>'); return; }
      flushL(); para.push(ln.trim());
    });
    flushP(); flushL(); flushT();
    return out.join('');
  }
  L.md = md;
  function weeklyWhen(ctx) {
    var t = String(sget(ctx, 'ai.weekly.time', 'Sun 19:00') || 'Sun 19:00'), m = /^(\w{3})\w*\s+(\d{1,2}):(\d{2})/.exec(t);
    var days = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
    if (!m) return 'Sunday evening';
    var d = new Date(2000, 0, 1, +m[2], +m[3]);
    return (days[m[1]] || 'Sunday') + ' at ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  makeTab('weekly', 'Weekly', {
    what: 'your weekly note',
    lede: function (ctx) { return 'A short "your week" note your local AI writes from your logs and PC data, every ' + esc(weeklyWhen(ctx)) + '. It is saved in your vault too.'; },
    paths: function () { return ['/api/life/weekly/latest']; },
    draw: function (st, res) {
      var r = res[0] || {}, text = r.available === false ? '' : (r.text || r.markdown || r.content || ''), ctx = st.ctx, path = r.path || '';
      if (sget(ctx, 'ai.weekly.enabled', true) === false && !text) { st.body.innerHTML = empty('Weekly notes are turned off', 'Turn them on in Settings, under Life and AI, and the first one shows up ' + weeklyWhen(ctx) + '.'); return; }
      if (!String(text).trim()) { st.body.innerHTML = card('weeklyempty', 'Your week', 'Written by the AI running on this PC, never online. It reads your check-ins and a few PC stats, nothing else.', empty('Your first weekly note lands ' + weeklyWhen(ctx) + '.', 'The more days you log this week, the better it gets.', true)); return; }
      st.body.innerHTML = card('weeklynote', r.title || (r.week ? 'Week ' + String(r.week).replace(/^\d{4}-W/, '') : 'Latest week'), 'Written by the AI running on this PC from your logs. It can be wrong, so take it as a friendly summary, not gospel.',
        '<article class="hg-life-md">' + md(text) + '</article>' + (path ? '<p class="hg-life-foot"><a class="hg-life-notelink" href="' + esc(noteHref(path)) + '">' + ICON.note + 'Open it in Obsidian</a><span class="hg-life-faint">' + esc(String(path).replace(/\//g, ', ').replace(/\.md$/, '')) + '</span></p>' : ''));
    }
  });

  /* ======================= the Life view: one page, inner tabs ======================= */
  var TAB_KEY = 'harisGift.life.tab';
  var views = [], modeSub = false;
  /* a mode or settings change redraws Life in place (cached data makes it instant) */
  function rerender() { var list = views.filter(function (v) { return v.box.isConnected; }); views = []; list.forEach(function (v) { V.life.render(v.box, v.ctx); try { v.ctx.enhance(v.box); } catch (e) { /* optional */ } }); }
  function curTab(ctx) { var t = lsGet(TAB_KEY); if (!PANES[t]) return 'today'; if (ctx && lifeMode(ctx) !== 'full' && !SIMPLE_TABS[t]) return 'today'; return t; }
  function showTab(v, id, focus) {
    if (!PANES[id] || (lifeMode(v.ctx) !== 'full' && !SIMPLE_TABS[id])) id = 'today';
    lsSet(TAB_KEY, id);
    v.nav.querySelectorAll('[data-life-tab]').forEach(function (b) { var on = b.getAttribute('data-life-tab') === id; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    Object.keys(v.panes).forEach(function (k) { v.panes[k].hidden = k !== id; });
    var pane = v.panes[id];
    if (!pane) {
      pane = v.panes[id] = document.createElement('div');
      pane.className = 'hg-life-pane'; pane.id = 'hg-life-pane-' + id; pane.setAttribute('role', 'tabpanel'); pane.setAttribute('aria-labelledby', 'hg-life-tab-' + id);
      v.wrap.appendChild(pane);
      try { PANES[id].mount(pane, v.ctx); v.ctx.enhance(pane); } catch (e) { if (window.console) console.error('[life ' + id + ']', e); pane.innerHTML = empty('This tab hit a problem', 'The rest of the app is fine. Try another tab and come back.'); }
    } else if (pane.__lifeShow) pane.__lifeShow();
  }
  /* other modules (Home card, AI chat) can open a tab: HGLife.openTab('money') */
  L.openTab = function (id) {
    lsSet(TAB_KEY, PANES[id] ? id : 'today');   /* showTab falls back to Today when the tab is not in Simple mode */
    views = views.filter(function (v) { return v.box.isConnected; });
    views.forEach(function (v) { showTab(v, id); });
    if (location.hash !== '#life') location.hash = '#life';
  };
  V.life = {
    title: 'Life',
    icon: ICON.life,
    render: function (box, ctx) {
      L.setCtx(ctx);
      box.classList.add('hg-life-root');
      var mode = lifeMode(ctx), tabs = TABS.filter(function (t) { return mode === 'full' || SIMPLE_TABS[t[0]]; });
      box.innerHTML = '<div class="subnav hg-life-top"><div class="hg-life-headrow"><h2 class="vh hg-life-h">Life</h2><div class="hg-life-mode"><span class="hg-life-faint">Mode</span>' +
        seg('Life mode', [['simple', 'Simple'], ['full', 'Full']], mode) + info('mode', 'Simple is a quick daily check-in, your habits and the weekly note. Full adds health charts, money, the car log, career and imports. Switch any time, nothing gets deleted. Also in Settings, under Life and AI.') + '</div></div>' +
        '<div class="subnav hg-life-tabs" role="tablist" aria-label="Life sections">' + tabs.map(function (t) { return '<button type="button" role="tab" id="hg-life-tab-' + t[0] + '" aria-controls="hg-life-pane-' + t[0] + '" data-life-tab="' + t[0] + '" aria-selected="false" tabindex="-1">' + esc(t[1]) + '</button>'; }).join('') + '</div>' +
        '</div><div class="hg-life-panes"></div>';
      var v = { box: box, ctx: ctx, nav: box.querySelector('.hg-life-tabs'), wrap: box.querySelector('.hg-life-panes'), panes: {}, tabs: tabs };
      wireSeg(box, '.hg-life-mode', function (m) {
        if (MODE_OVERRIDE) { MODE_OVERRIDE = m; rerender(); return; }
        try { ctx.settings.set('life.mode', m); } catch (e) { /* settings store unavailable */ }
        if (!modeSub) rerender();
      });
      views = views.filter(function (x) { return x.box.isConnected; }); views.push(v);
      v.nav.addEventListener('click', function (e) { var b = e.target.closest('[data-life-tab]'); if (b) showTab(v, b.getAttribute('data-life-tab')); });
      v.nav.addEventListener('keydown', function (e) {
        var ids = v.tabs.map(function (t) { return t[0]; }), i = ids.indexOf(curTab(ctx)), n = null;
        if (e.key === 'ArrowRight') n = ids[(i + 1) % ids.length]; else if (e.key === 'ArrowLeft') n = ids[(i - 1 + ids.length) % ids.length]; else if (e.key === 'Home') n = ids[0]; else if (e.key === 'End') n = ids[ids.length - 1];
        if (n) { e.preventDefault(); showTab(v, n, true); }
      });
      /* links inside the panes, like the empty state's "Log today" */
      box.__lifeV = v;
      if (!box.__lifeWired) box.__lifeWired = true, box.addEventListener('click', function (e) { var a = e.target.closest('a[data-life-tab]'); if (a && box.__lifeV) { e.preventDefault(); showTab(box.__lifeV, a.getAttribute('data-life-tab')); window.scrollTo({ top: 0, behavior: 'smooth' }); } });
      if (sget(ctx, 'life.enabled', true) === false) { v.nav.hidden = true; v.wrap.innerHTML = empty('Life tracking is turned off', 'Switch it back on any time in Settings, under Life and AI.'); return; }
      showTab(v, curTab(ctx));
      if (!modeSub && ctx.settings && ctx.settings.onChange) { modeSub = true; ctx.settings.onChange(function (k) { if (/^(ui\.)?life\.(mode|enabled|habits|track\.)/.test(String(k))) rerender(); }); }
      /* coming back to the page refreshes the open tab */
      window.addEventListener('hashchange', function () { if (location.hash === '#life' && box.isConnected && views.indexOf(v) >= 0) { var p = v.panes[curTab(ctx)]; if (p && p.__lifeShow) p.__lifeShow(); } });
    },
    destroy: function () { views = []; }
  };

  /* test hooks (no side effects) */
  L._streaks = streaks; L._normMoney = normMoney; L._normImports = normImports; L.habitList = habitList; L.icons = ICON; L.noteHref = noteHref; L.dayKey = dayKey; L.normRange = normRange;
})();
