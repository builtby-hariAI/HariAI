/*
 * face-core.js  (HariAI face, DOM-free logic)
 * State model + level envelope. No DOM, so it runs in node tests and is the
 * reference for the Swift port (see SWIFT-PORT.md for the numbers below).
 */

export const STATES = Object.freeze(["idle", "listening", "thinking", "speaking", "sleep"]);
export const STYLES = Object.freeze(["minimal", "metallic", "pixel", "hologram"]);
export const BRAINS = Object.freeze(["cloud", "local", "home"]);
export const DEFAULTS = Object.freeze({ state: "idle", faceStyle: "minimal", brain: "local", level: 0 });

/** Level envelope time constants in seconds (fast attack, slower release). */
export const ENVELOPE = Object.freeze({ attack: 0.06, release: 0.22, epsilon: 0.002 });

const pick = (list, v, fallback) => {
  const s = String(v ?? "").trim().toLowerCase();
  return list.includes(s) ? s : fallback;
};

export const normState = (v, fb = DEFAULTS.state) => pick(STATES, v, fb);
export const normStyle = (v, fb = DEFAULTS.faceStyle) => pick(STYLES, v, fb);
export const normBrain = (v, fb = DEFAULTS.brain) => pick(BRAINS, v, fb);

/** Clamp to 0..1; NaN, null and garbage become 0. */
export function normLevel(v) {
  const n = typeof v === "number" ? v : parseFloat(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** One envelope step: move `current` toward `target` over `dt` seconds. */
export function smoothLevel(current, target, dt) {
  const tau = target > current ? ENVELOPE.attack : ENVELOPE.release;
  const k = 1 - Math.exp(-Math.max(0, dt) / tau);
  const next = current + (target - current) * k;
  return Math.abs(next - target) < ENVELOPE.epsilon ? target : next;
}

/** Only these states show level-driven visuals (ring + waveform). */
export const levelDriven = (state) => state === "listening" || state === "speaking";

/**
 * FaceModel: validated state holder with change subscription.
 * set() returns true if anything changed. Invalid values are ignored
 * (state/style/brain keep their old value; level becomes 0).
 */
export class FaceModel {
  constructor(init = {}) {
    this.state = normState(init.state);
    this.faceStyle = normStyle(init.faceStyle);
    this.brain = normBrain(init.brain);
    this.level = normLevel(init.level);
    this.shown = this.level; // smoothed level actually drawn
    this._subs = new Set();
  }

  set(patch = {}) {
    const prev = { state: this.state, faceStyle: this.faceStyle, brain: this.brain, level: this.level };
    if ("state" in patch) this.state = normState(patch.state, this.state);
    if ("faceStyle" in patch) this.faceStyle = normStyle(patch.faceStyle, this.faceStyle);
    if ("brain" in patch) this.brain = normBrain(patch.brain, this.brain);
    if ("level" in patch) this.level = normLevel(patch.level);
    const changed = Object.keys(prev).filter((k) => prev[k] !== this[k]);
    if (changed.length) for (const fn of this._subs) fn(this, changed);
    return changed.length > 0;
  }

  subscribe(fn) { this._subs.add(fn); return () => this._subs.delete(fn); }

  /** The rAF loop is needed only while the drawn level has not caught up. */
  get needsLoop() {
    const target = levelDriven(this.state) ? this.level : 0;
    return this.shown !== target;
  }

  /** Advance the drawn level by dt seconds; returns the new value. */
  tick(dt) {
    const target = levelDriven(this.state) ? this.level : 0;
    this.shown = smoothLevel(this.shown, target, dt);
    return this.shown;
  }
}
