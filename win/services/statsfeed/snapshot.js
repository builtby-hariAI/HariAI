// Built by Hari - MIT License
'use strict';
// Pure: turns PC Manager's answers into the compact `stats` message. Rule: unknown stays null, it is NEVER turned into 0.
// Stats only. No process names and no window titles; the game name travels only when the owner enabled "show game name".
const SPEC = 1;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clampInt = (v, lo, hi) => { const n = num(v); return n == null ? null : Math.min(hi, Math.max(lo, Math.round(n))); };
const gb = (v) => { const n = num(v); return n == null || n < 0 ? null : Math.round(n * 10) / 10; };
const bool = (v) => (typeof v === 'boolean' ? v : null);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// a game name is shown only on request: one line, printable, at most 60 characters
const cleanGame = (s) => { if (typeof s !== 'string') return null; const t = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60); return t || null; };

/**
 * @param {{stats?:object|null, gameMode?:object|null, detect?:object|null}} src  PC Manager /v1/system_stats, /v1/game_mode, /v1/game_detect bodies (null = not answered)
 * @param {{seq:number, ts:number, showGameName?:boolean, gameName?:string|null}} meta
 */
function buildSnapshot(src, meta) {
  const s = obj(src && src.stats), gm = obj(src && src.gameMode), det = obj(src && src.detect);
  const have = !!(src && src.stats);
  const cpu = obj(s.cpu), gpu = obj(s.gpu), ram = obj(s.ram);
  const rpms = Array.isArray(s.fans) ? s.fans.map((f) => clampInt(obj(f).rpm, 1, 99999)).filter((x) => x != null).slice(0, 6) : [];
  const ramTotal = gb(ram.totalGB);
  const out = {
    t: 'stats', v: SPEC, seq: meta.seq, ts: meta.ts,
    src: !have ? 'none' : s.source === 'basic' ? 'basic' : 'sensors',
    age: have ? clampInt(s.ageSec, 0, 86400) : null,
    cpu: { load: clampInt(cpu.loadPct, 0, 100), temp: clampInt(cpu.tempC, 0, 150) },
    gpu: { load: clampInt(gpu.loadPct, 0, 100), temp: clampInt(gpu.tempC, 0, 150), vram_used: clampInt(gpu.vramUsedMB, 0, 1048576), vram_total: clampInt(gpu.vramTotalMB, 0, 1048576) },
    ram: { used: gb(ram.usedGB), total: ramTotal },
    fans: rpms.length ? rpms : null, // no fan reports an RPM: unknown, not "0 fans"
    game_mode: bool(gm.active),
    gaming: bool(det.detected),
  };
  if (meta.showGameName === true) { const g = out.gaming === true ? cleanGame(meta.gameName) : null; if (g) out.game = g; }
  return out;
}

module.exports = { SPEC, buildSnapshot, cleanGame };
