// Built by Hari - MIT License
'use strict';
// Instant intent matcher: rules + anchored patterns, English first. Pure and synchronous (no I/O, no model).
// match(text) -> {intent, ...args} for a CONFIDENT full match, otherwise null (the caller falls through to the brain).
// Every pattern is anchored to the whole sentence, so ordinary chat that merely mentions a word never matches.

const MAX_LEN = 120;

const norm = (t) => String(t).toLowerCase().replace(/[‘’]/g, "'").replace(/[?!.,;]+$/g, '').replace(/\s+/g, ' ').trim();
const LEAD = /^(?:(?:hey|hi|ok|okay)\s+)?(?:hari[,\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|i\s+(?:want|need)\s+(?:you\s+)?to\s+)?/;
const TAIL = /\s+(?:please|for me|right now|now|thanks|thank you)$/;
const strip = (t) => { let s = t.replace(LEAD, ''); for (let i = 0; i < 2; i++) s = s.replace(TAIL, ''); return s.replace(/^hari[\s,]+/, '').trim(); };

// ---------- math ----------
const WORD_OPS = [
  [/\bto the power of\b/g, '^'], [/\bsquared\b/g, '^2'], [/\bcubed\b/g, '^3'],
  [/\bmultiplied by\b/g, '*'], [/\bdivided by\b/g, '/'], [/\bplus\b/g, '+'], [/\bminus\b/g, '-'], [/\btimes\b/g, '*'], [/\bover\b/g, '/'],
];
function parseExpr(src) {
  const s = src.replace(/\s+/g, '');
  let i = 0;
  const peek = () => s[i];
  function num() {
    const m = /^\d+(?:\.\d+)?|^\.\d+/.exec(s.slice(i));
    if (!m) return NaN;
    i += m[0].length;
    return parseFloat(m[0]);
  }
  function primary() {
    if (peek() === '(') { i++; const v = add(); if (peek() !== ')') return NaN; i++; return v; }
    if (s.startsWith('sqrt(', i)) { i += 4; const v = primary(); return v < 0 ? NaN : Math.sqrt(v); }
    if (peek() === '-') { i++; return -power(); }
    if (peek() === '+') { i++; return power(); }
    const v = num();
    if (peek() === '%') { i++; return v / 100; }
    return v;
  }
  function power() { const b = primary(); if (peek() === '^') { i++; const e = power(); return Math.pow(b, e); } return b; }
  function mul() {
    let v = power();
    while (peek() === '*' || peek() === '/') { const op = s[i++]; const r = power(); v = op === '*' ? v * r : v / r; }
    return v;
  }
  function add() {
    let v = mul();
    while (peek() === '+' || peek() === '-') { const op = s[i++]; const r = mul(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  const v = add();
  if (i !== s.length) return NaN;
  return v;
}
const MATH_CUE = /^(?:what(?:'s| is)|whats|calculate|calc|compute|how much is|work out|solve)\s+/;
function matchMath(s) {
  let body = s; let cued = false;
  const m = MATH_CUE.exec(body);
  if (m) { body = body.slice(m[0].length); cued = true; }
  body = body.replace(/\bthe square root of\b|\bsquare root of\b|\bsqrt of\b/g, 'sqrt').replace(/\bsqrt\s*(\d+(?:\.\d+)?)/g, 'sqrt($1)');
  body = body.replace(/(\d+(?:\.\d+)?)\s*(?:percent|%)\s+of\s+(\d[\d,]*(?:\.\d+)?)/g, '($1/100*$2)');
  for (const [re, to] of WORD_OPS) body = body.replace(re, ` ${to} `);
  body = body.replace(/(\d)\s*x\s*(?=[\d(])/g, '$1*').replace(/(\d),(\d{3})/g, '$1$2').replace(/\s*=\s*\??$/, '').trim();
  if (!/^[\d\s.+\-*/^()%sqrt]+$/.test(body) || !/\d/.test(body)) return null;
  const hasOp = /[+*/^%]|sqrt|\s-\s/.test(body) || (cued && /\d\s*-\s*\d/.test(body));
  if (!hasOp) return null;
  if (!cued && /^[\d\s.]+$/.test(body)) return null;
  if (body.length > 80) return null;
  const v = parseExpr(body);
  if (Number.isNaN(v)) return null;
  return { intent: 'math', value: v, expr: body };
}

// ---------- units ----------
const UNITS = {
  length: { m: 1, meter: 1, meters: 1, metre: 1, metres: 1, km: 1000, kilometer: 1000, kilometers: 1000, kilometre: 1000, kilometres: 1000, cm: 0.01, centimeter: 0.01, centimeters: 0.01, mm: 0.001, millimeter: 0.001, millimeters: 0.001,
    mi: 1609.344, mile: 1609.344, miles: 1609.344, ft: 0.3048, foot: 0.3048, feet: 0.3048, in: 0.0254, inch: 0.0254, inches: 0.0254, yd: 0.9144, yard: 0.9144, yards: 0.9144 },
  mass: { kg: 1, kilogram: 1, kilograms: 1, kilo: 1, kilos: 1, g: 0.001, gram: 0.001, grams: 0.001, lb: 0.45359237, lbs: 0.45359237, pound: 0.45359237, pounds: 0.45359237, oz: 0.028349523125, ounce: 0.028349523125, ounces: 0.028349523125 },
  volume: { l: 1, liter: 1, liters: 1, litre: 1, litres: 1, ml: 0.001, milliliter: 0.001, milliliters: 0.001, gal: 3.785411784, gallon: 3.785411784, gallons: 3.785411784, cup: 0.2365882365, cups: 0.2365882365 },
  temp: { c: 'c', celsius: 'c', centigrade: 'c', f: 'f', fahrenheit: 'f', k: 'k', kelvin: 'k' },
};
const UNIT_KIND = {};
for (const [kind, tbl] of Object.entries(UNITS)) for (const u of Object.keys(tbl)) if (!UNIT_KIND[u]) UNIT_KIND[u] = kind;
const UN = '[a-z]{1,12}';
const NUM = '-?\\d+(?:\\.\\d+)?';
const RE_CONV = [
  new RegExp(`^(?:convert|change)\\s+(${NUM})\\s*(?:degrees?\\s+)?(${UN})\\s+(?:to|into|in)\\s+(?:degrees?\\s+)?(${UN})$`),
  new RegExp(`^how many\\s+(${UN})\\s+(?:are there\\s+)?(?:in|are in|is in)\\s+(?:a\\s+|an\\s+)?(${NUM})?\\s*(${UN})$`),
  new RegExp(`^(?:what(?:'s| is)\\s+)?(${NUM})\\s*(?:degrees?\\s+)?(${UN})\\s+(?:to|in|into)\\s+(?:degrees?\\s+)?(${UN})$`),
];
function toTemp(v, from, to) {
  const c = from === 'c' ? v : from === 'f' ? (v - 32) * 5 / 9 : v - 273.15;
  return to === 'c' ? c : to === 'f' ? c * 9 / 5 + 32 : c + 273.15;
}
function matchUnits(s) {
  let value; let from; let to;
  let m = RE_CONV[0].exec(s) || RE_CONV[2].exec(s);
  if (m) { value = parseFloat(m[1]); from = m[2]; to = m[3]; } else if ((m = RE_CONV[1].exec(s))) { to = m[1]; value = m[2] === undefined ? 1 : parseFloat(m[2]); from = m[3]; } else return null;
  const kf = UNIT_KIND[from]; const kt = UNIT_KIND[to];
  if (!kf || kf !== kt || Number.isNaN(value)) return null;
  const out = kf === 'temp' ? toTemp(value, UNITS.temp[from], UNITS.temp[to]) : value * UNITS[kf][from] / UNITS[kf][to];
  return { intent: 'units', value, from, to, result: out };
}

// ---------- timers and reminders ----------
const DUR_UNITS = { s: 1, sec: 1, secs: 1, second: 1, seconds: 1, m: 60, min: 60, mins: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600 };
const NUMWORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty five': 45, sixty: 60, half: 0.5 };
const DUR = '((?:\\d+(?:\\.\\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty five|forty|sixty|half(?: an)?)\\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)(?:\\s*(?:and\\s+)?(?:\\d+|a|one|two|three|four|five|ten|fifteen|twenty|thirty|forty five)\\s*(?:s|secs?|seconds?|m|mins?|minutes?))?|an hour and a half|half an hour|a quarter of an hour)';
function parseDur(t) {
  if (t === 'an hour and a half') return 5400;
  if (t === 'half an hour') return 1800;
  if (t === 'a quarter of an hour') return 900;
  let total = 0; let any = false;
  const re = /(\d+(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty five|forty|sixty|half(?: an)?)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)\b/g;
  let m;
  while ((m = re.exec(t))) {
    const raw = m[1].replace(/^half an$/, 'half');
    const n = /^[\d.]/.test(raw) ? parseFloat(raw) : NUMWORDS[raw];
    if (n === undefined) return null;
    const u = DUR_UNITS[m[2]]; if (!u) return null;
    total += n * u; any = true;
  }
  return any && total > 0 && total <= 86400 ? Math.round(total) : null;
}
const RE_TIMER = [
  new RegExp(`^(?:set|start|create|make)\\s+(?:me\\s+)?(?:a|an|the)?\\s*timer\\s+(?:for|of)\\s+${DUR}(?:\\s+(?:called|named|for)\\s+(.{1,40}))?$`),
  new RegExp(`^(?:set|start|create|make)\\s+(?:me\\s+)?(?:a|an)\\s+${DUR}\\s+timer$`),
  new RegExp(`^timer\\s+(?:for\\s+)?${DUR}$`),
  new RegExp(`^(?:set|start)\\s+(?:a\\s+)?timer\\s+${DUR}$`),
];
const RE_REMIND_IN = [
  new RegExp(`^remind me\\s+in\\s+${DUR}\\s+(?:to|about|that)\\s+(.{1,80})$`),
  new RegExp(`^remind me\\s+(?:to|about|that)\\s+(.{1,80}?)\\s+in\\s+${DUR}$`),
  new RegExp(`^set (?:a )?reminder\\s+(?:for|in)\\s+${DUR}\\s+(?:to|about|that)\\s+(.{1,80})$`),
];
const RE_REMIND_AT = [
  /^remind me\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s+(?:to|about|that)\s+(.{1,80})$/,
  /^remind me\s+(?:to|about|that)\s+(.{1,80}?)\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/,
];
function secondsUntil(h, mi, ap, now) {
  if (ap) { if (h < 1 || h > 12) return null; h = (h % 12) + (ap === 'pm' ? 12 : 0); }
  if (h > 23 || mi > 59) return null;
  const d = new Date(now); d.setHours(h, mi, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return Math.round((d - now) / 1000);
}
const RE_TIMER_LIST = /^(?:(?:show|list|what are|what's|whats)\s+)?(?:(?:me\s+)?my\s+|the\s+)?(?:(?:active|running|current)\s+)?(?:timers|reminders|timers and reminders|reminders and timers)$|^(?:do i have|have i got|are there)\s+(?:any\s+)?(?:timers|reminders)(?:\s+(?:set|running|active))?$|^what timers do i have$|^how much time (?:is )?left(?: on (?:my|the) timer)?$/;
const RE_TIMER_CANCEL = /^(?:cancel|stop|delete|clear|remove)\s+(?:(?:all|every)\s+(?:of\s+)?)?(?:(?:my|the)\s+)?(?:(?:all\s+)?(?:timers|reminders)|(?:timer|reminder)(?:\s+(?:called|named|for)?\s*(.{1,40}))?)$/;

function matchTimers(s, now) {
  let m;
  if ((m = RE_TIMER[0].exec(s))) { const sec = parseDur(m[1]); return sec ? { intent: 'timer_set', seconds: sec, label: (m[2] || '').trim() } : null; }
  for (let k = 1; k < RE_TIMER.length; k++) {
    if (!(m = RE_TIMER[k].exec(s))) continue;
    const sec = parseDur(m[1]);
    return sec ? { intent: 'timer_set', seconds: sec, label: '' } : null;
  }
  if ((m = RE_REMIND_IN[0].exec(s))) { const sec = parseDur(m[1]); return sec ? { intent: 'timer_set', seconds: sec, label: m[2], reminder: true } : null; }
  if ((m = RE_REMIND_IN[1].exec(s))) { const sec = parseDur(m[2]); return sec ? { intent: 'timer_set', seconds: sec, label: m[1], reminder: true } : null; }
  if ((m = RE_REMIND_IN[2].exec(s))) { const sec = parseDur(m[1]); return sec ? { intent: 'timer_set', seconds: sec, label: m[2], reminder: true } : null; }
  if ((m = RE_REMIND_AT[0].exec(s))) { const sec = secondsUntil(+m[1], +(m[2] || 0), m[3], now); return sec ? { intent: 'timer_set', seconds: sec, label: m[4], reminder: true } : null; }
  if ((m = RE_REMIND_AT[1].exec(s))) { const sec = secondsUntil(+m[2], +(m[3] || 0), m[4], now); return sec ? { intent: 'timer_set', seconds: sec, label: m[1], reminder: true } : null; }
  if (RE_TIMER_LIST.test(s)) return { intent: 'timer_list' };
  if ((m = RE_TIMER_CANCEL.exec(s))) return { intent: 'timer_cancel', label: (m[1] || '').trim(), all: /\b(?:timers|reminders|all|every)\b/.test(s) };
  return null;
}

// ---------- time / date ----------
const RE_TIME = /^(?:what(?:'s| is)\s+)?(?:the\s+)?(?:current\s+)?time(?:\s+is\s+it)?(?:\s+(?:now|right now|currently))?$|^what time is it(?:\s+(?:now|right now))?$|^(?:tell me )?the time$|^got the time$|^(?:tell me )?what time it is$/;
const RE_DATE = /^(?:what(?:'s| is)\s+)?(?:the\s+)?(?:today's date|date(?: today)?|current date)$|^what(?:'s| is)\s+today(?:'s date)?$|^what day (?:is it|of the week is it)(?:\s+today)?$|^which day is it(?: today)?$/;

// ---------- apps and sites ----------
const SITES = {
  youtube: 'https://www.youtube.com', google: 'https://www.google.com', gmail: 'https://mail.google.com', github: 'https://github.com',
  reddit: 'https://www.reddit.com', wikipedia: 'https://www.wikipedia.org', twitch: 'https://www.twitch.tv', netflix: 'https://www.netflix.com',
  amazon: 'https://www.amazon.com', 'google maps': 'https://maps.google.com', maps: 'https://maps.google.com', 'google drive': 'https://drive.google.com',
  'google calendar': 'https://calendar.google.com', chatgpt: 'https://chatgpt.com', claude: 'https://claude.ai', twitter: 'https://x.com',
};
const OPEN_VERB = '(?:open|launch|start|run|fire up|bring up)';
const RE_OPEN_DOMAIN = new RegExp(`^(?:${OPEN_VERB}|go to|take me to|browse to|visit)\\s+(?:https?://)?((?:[a-z0-9-]+\\.)+(?:com|org|net|io|dev|app|ai|co|edu|gov|uk|de|tv|me)(?:/[\\w\\-./?=&%#]*)?)$`);
const RE_OPEN = new RegExp(`^${OPEN_VERB}\\s+(?:up\\s+)?(?:the\\s+)?([a-z0-9][a-z0-9 +.#-]{0,30}?)(?:\\s+(?:app|application|program|website|site|page))?$`);
const RE_GOTO = /^(?:go to|take me to|visit)\s+(?:the\s+)?([a-z]+(?: [a-z]+)?)(?:\s+(?:website|site|page))?$/;
const NOT_APP_FIRST = new Set(['a', 'an', 'my', 'this', 'that', 'these', 'those', 'your', 'our', 'his', 'her', 'their', 'it', 'some', 'any', 'up', 'in', 'on', 'out', 'source', 'the', 'one', 'new', 'old', 'all', 'each', 'every', 'what', 'how', 'why', 'when', 'where', 'who', 'if', 'to', 'for', 'with', 'about', 'and', 'or', 'but', 'i', 'you', 'we', 'they', 'he', 'she', 'there', 'here', 'no', 'not', 'is', 'are', 'was', 'be', 'do', 'does', 'can', 'will', 'its', 'by', 'at', 'of', 'from', 'as', 'door', 'doors', 'file', 'files', 'folder', 'folders', 'document', 'documents', 'email', 'emails', 'mind', 'minded', 'ended', 'discussion', 'question', 'questions', 'tab', 'window', 'account', 'bank', 'conversation', 'topic', 'chat', 'bottle', 'box', 'jar', 'case', 'letter', 'package', 'gift', 'present', 'wound']);
const NOT_APP_ANY = /\b(?:and|or|but|because|so|then|that|which|when|while|if|with|for|to|about|my|me|you|your|it|them|please|today|tomorrow|tonight|now|here|there|again|too|also|just|really|very|more|most|some|than|like|have|has|had|was|were|will|would|could|should|can|do|does|did|is|are|am|been|being)\b/;
function matchOpen(s) {
  let m = RE_OPEN_DOMAIN.exec(s);
  if (m) return { intent: 'open_site', site: m[1].split('/')[0], url: 'https://' + m[1] };
  m = RE_OPEN.exec(s) || RE_GOTO.exec(s);
  if (!m) return null;
  const name = m[1].trim();
  if (SITES[name]) return { intent: 'open_site', site: name, url: SITES[name] };
  if (/^(?:go to|take me to|visit)/.test(s)) return null; // "go to X" only for known sites or domains
  const words = name.split(' ');
  if (words.length > 3 || NOT_APP_FIRST.has(words[0]) || words.some((w) => NOT_APP_ANY.test(w))) return null;
  if (name.length < 2) return null;
  return { intent: 'open_app', name };
}

// ---------- PC stats, Game Mode, help, undo, yes/no ----------
const RE_STATS = [
  /^(?:how(?:'s| is)\s+)?(?:my\s+)?(?:pc|computer|system|machine|laptop)(?:'s)?\s+(?:stats|status|health|doing|performance|usage)$/,
  /^(?:pc|system|computer|hardware)\s+(?:stats|status|health|info|usage|performance)$/,
  /^(?:show|check|get|give me)\s+(?:me\s+)?(?:my\s+)?(?:pc\s+|system\s+|computer\s+)?(?:stats|status|health|temps|temperatures)$/,
  /^(?:what(?:'s| is)|how(?:'s| is)|check)\s+(?:my\s+|the\s+)?(?:cpu|gpu|ram|memory|disk|battery)(?:\s+(?:usage|load|temp|temperature|status|level))?(?:\s+(?:at|doing|like))?$/,
  /^(?:cpu|gpu|ram|memory|disk|battery)\s+(?:usage|load|temp|temperature|status|level)$/,
  /^how (?:much|hot)\s+(?:is\s+)?(?:my\s+)?(?:cpu|gpu|ram|memory|pc|computer)(?:\s+(?:using|used|usage|running))?$/,
  /^how much (?:ram|memory)\s+(?:am i using|is being used|is in use|is used|do i have (?:left|free))$/,
  /^how hot is (?:my\s+)?(?:pc|computer|cpu|gpu)$/,
  /^(?:what are )?(?:my\s+)?(?:pc\s+)?temperatures$/,
  /^how much battery (?:do i have|is left)(?: left)?$/,
];
const RE_GAME_ON = /^(?:(?:turn|switch|put|set)\s+game mode\s+on|(?:turn|switch) on game mode|enable game mode|start game mode|activate game mode|game mode on|go into game mode|enter game mode)$/;
const RE_GAME_OFF = /^(?:(?:turn|switch|set)\s+game mode\s+off|(?:turn|switch) off game mode|disable game mode|stop game mode|deactivate game mode|game mode off|exit game mode|end game mode)$/;
const RE_GAME_STATUS = /^(?:is game mode (?:on|active|enabled|running)|game mode (?:status|state)|(?:check|what(?:'s| is)) (?:the )?game mode(?: status| state)?|am i in game mode)$/;
const RE_HELP = /^(?:what can you do|what do you do|what are you able to do|what are your (?:features|abilities|skills|commands|capabilities)|help|help me|what can i ask you|what can i say|show (?:me )?(?:what you can do|your features|your commands)|list (?:your )?(?:commands|features)|how do you work|what are you good at)$/;
const RE_UNDO = /^(?:undo|undo that|undo it|undo the last (?:thing|action)|undo my last (?:thing|action)|take that back|revert that)$/;
const RE_YES = /^(?:yes|yeah|yep|yup|sure|ok|okay|do it|go ahead|confirm|yes please|go for it)$/;
const RE_NO = /^(?:no|nope|nah|cancel|don't|do not|never mind|nevermind|stop|abort|no thanks|no thank you)$/;

/** @returns {{intent:string}|null} */
function match(text, now = new Date()) {
  if (typeof text !== 'string') return null;
  const raw = text.trim();
  if (!raw || raw.length > MAX_LEN) return null;
  const s = strip(norm(raw));
  if (!s || s.length > MAX_LEN) return null;
  if (RE_YES.test(s)) return { intent: 'yes' };
  if (RE_NO.test(s)) return { intent: 'no' };
  if (RE_TIME.test(s)) return { intent: 'time' };
  if (RE_DATE.test(s)) return { intent: 'date' };
  if (RE_HELP.test(s)) return { intent: 'help' };
  if (RE_UNDO.test(s)) return { intent: 'undo' };
  if (RE_GAME_ON.test(s)) return { intent: 'game_on' };
  if (RE_GAME_OFF.test(s)) return { intent: 'game_off' };
  if (RE_GAME_STATUS.test(s)) return { intent: 'game_status' };
  for (let i = 0; i < RE_STATS.length; i++) if (RE_STATS[i].test(s)) return { intent: 'stats' };
  return matchTimers(s, now) || matchUnits(s) || matchMath(s) || matchOpen(s) || null;
}

module.exports = { match, parseExpr, MAX_LEN };
