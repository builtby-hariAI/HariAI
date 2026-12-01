/*
 * face.js  (<hari-face>)
 * HariAI robot face. Dependency-free custom element: SVG + CSS, no canvas.
 *
 * Attributes: face-style (minimal|metallic|pixel|hologram), state
 * (idle|listening|thinking|speaking|sleep), level (0..1), brain
 * (cloud|local|home), theme (auto|light|dark), motion (auto|reduce).
 * ("face-style" because the plain `style` attribute is the HTML inline style.)
 * API: el.state / el.level / el.brain / el.faceStyle (get+set),
 *      el.set({...}), el.blink(). Event: "facechange" (detail: changed keys).
 *
 * CPU: blink, drift and waveform are CSS animations. requestAnimationFrame
 * runs only while the level envelope is catching up in listening/speaking,
 * and everything pauses when the face is off-screen or the tab is hidden.
 * Reduce-motion (OS setting, or motion="reduce") removes blink, drift and
 * waveform animation; the ring and waveform height still follow the level.
 */
import { FaceModel, STATES, STYLES, BRAINS } from "./face-core.js";

export { STATES, STYLES, BRAINS };

const L = 86, R = 154, EY = 76, CX = 120; // eye centres; see SWIFT-PORT.md
const BARS = 21;

const CSS = `
:host{display:inline-block;width:240px;aspect-ratio:240/180;contain:layout paint;
  --coral:#d9573a;--blue:#4257b3;--home:#16915a;--plate:#e1e6f7;--edge:#c9d1ee;--lvl:0;--amp:.2}
:host([hidden]){display:none}
:host([data-theme="dark"]){--coral:#ff8a6b;--blue:#86b4e8;--home:#4fd08a;--plate:#292f5c;--edge:#363d70}
:host([brain="cloud"]){--c:var(--coral)}
:host([brain="local"]){--c:var(--blue)}
:host([brain="home"]){--c:var(--home)}
svg{width:100%;height:100%;display:block;overflow:visible}
.eye,.lid,.drift,.wave,.bar,.dots,.ring,.zz,.eyes{transform-box:fill-box;transform-origin:center}
.glow{fill:var(--c);filter:drop-shadow(0 0 6px var(--c))}
.ring{fill:none;stroke:var(--c);stroke-width:3;filter:drop-shadow(0 0 5px var(--c))}

/* drift: slow and small (+-4px x, +-2.5px y over 11s) */
.drift{animation:drift 11s ease-in-out infinite;transition:transform .5s ease}
@keyframes drift{0%,100%{transform:translate(0,0)}25%{transform:translate(4px,-2px)}50%{transform:translate(-3px,2.5px)}75%{transform:translate(-4px,-1.5px)}}
/* blink: CSS only, eyes closed ~3% of a 5.2s cycle */
.lid{animation:blink 5.2s infinite;transition:transform .25s ease}
@keyframes blink{0%,93%,100%{transform:scaleY(1)}96%{transform:scaleY(.08)}}
:host([face-style="pixel"]) .lid{animation-timing-function:steps(2,end)}

/* states */
.eyes{transition:transform .3s ease,opacity .3s ease}
:host([state="listening"]) .eyes{transform:scale(1.07)}
:host([state="thinking"]) .drift{animation:none;transform:translate(-7px,-5px)}
:host([state="sleep"]) .drift{animation:none}
:host([state="sleep"]) .lid{animation:none;transform:scaleY(.1)}
:host([state="sleep"]) .eyes{opacity:.55}
.ring,.wave,.dots,.zz{opacity:0;transition:opacity .25s ease}
:host([state="speaking"]) .ring{opacity:calc(.18 + .62 * var(--lvl));transform:scale(calc(1 + .14 * var(--lvl)))}
:host([state="listening"]) .wave{opacity:1;transform:scaleY(var(--amp))}
:host([state="thinking"]) .dots{opacity:1}
:host([state="sleep"]) .zz{opacity:.7;animation:zz 4s ease-in-out infinite}
.bar{fill:var(--c);animation:bar 1.1s ease-in-out infinite}
@keyframes bar{0%,100%{transform:scaleY(.3)}50%{transform:scaleY(1)}}
.dot{fill:var(--c);animation:dot 1.2s ease-in-out infinite}
.dot:nth-child(2){animation-delay:.2s}.dot:nth-child(3){animation-delay:.4s}
@keyframes dot{0%,100%{opacity:.3}40%{opacity:1}}
@keyframes zz{0%,100%{transform:translateY(0);opacity:.35}50%{transform:translateY(-5px);opacity:.8}}
.zzt{font:700 16px system-ui,sans-serif;fill:var(--c)}

/* styles */
.plate{display:none}
:host([face-style="metallic"]) .plate{display:block}
.steel{fill:url(#steel);stroke:var(--edge);stroke-width:2}
.screw{fill:var(--edge)}
.eye-minimal,.eye-metallic,.eye-pixel,.eye-hologram{display:none}
:host([face-style="minimal"]) .eye-minimal,:host(:not([face-style])) .eye-minimal,
:host([face-style="metallic"]) .eye-metallic,:host([face-style="pixel"]) .eye-pixel,
:host([face-style="hologram"]) .eye-hologram{display:inline}
.holo{fill:none;stroke:var(--c);stroke-width:2;stroke-opacity:.9;filter:drop-shadow(0 0 4px var(--c))}
.scan{stroke:var(--c);stroke-width:1;stroke-opacity:.35}
:host([face-style="hologram"]) svg{animation:flick 6s steps(1,end) infinite}
@keyframes flick{0%,96%,100%{opacity:1}97%{opacity:.82}98%{opacity:1}99%{opacity:.9}}
:host([face-style="pixel"]) svg{shape-rendering:crispEdges}
:host([face-style="pixel"]) *{filter:none!important}

/* paused (hidden / off-screen) */
:host([data-paused]) *,:host([data-paused]) svg{animation-play-state:paused!important}
/* reduced motion: nothing animates or eases */
:host([data-reduce]) *,:host([data-reduce]) svg{animation:none!important;transition:none!important}
:host([data-reduce]) .bar{transform:scaleY(.6)}
:host([data-reduce][state="thinking"]) .drift{transform:none}
`;

function eyeShapes(cx) {
  const y = EY;
  return `
  <g class="eye-minimal"><rect class="glow" x="${cx - 13}" y="${y - 17}" width="26" height="34" rx="13"/></g>
  <g class="eye-metallic">
    <circle cx="${cx}" cy="${y}" r="19" fill="#0e1330" stroke="var(--edge)" stroke-width="3"/>
    <circle class="glow" cx="${cx}" cy="${y}" r="12"/><circle cx="${cx - 4}" cy="${y - 5}" r="3.5" fill="#fff" fill-opacity=".75"/>
  </g>
  <g class="eye-pixel"><rect class="glow" x="${cx - 12}" y="${y - 16}" width="24" height="32"/>
    <rect x="${cx - 12}" y="${y - 16}" width="8" height="8" fill="#fff" fill-opacity=".55"/></g>
  <g class="eye-hologram"><rect class="holo" x="${cx - 13}" y="${y - 17}" width="26" height="34" rx="13"/>
    <g class="scan">${[-9, -3, 3, 9].map((o) => `<line x1="${cx - 11}" x2="${cx + 11}" y1="${y + o}" y2="${y + o}"/>`).join("")}</g></g>`;
}

function template() {
  const bars = Array.from({ length: BARS }, (_, i) => {
    const x = CX + (i - (BARS - 1) / 2) * 6;
    return `<rect class="bar" x="${x - 1.5}" y="116" width="3" height="32" rx="1.5" style="animation-duration:${(0.9 + ((i * 7) % 11) * 0.06).toFixed(2)}s;animation-delay:-${((i * 5) % 9) * 0.11}s"/>`;
  }).join("");
  const screws = [[30, 24], [210, 24], [30, 156], [210, 156]].map(([x, y]) => `<circle class="screw" cx="${x}" cy="${y}" r="3"/>`).join("");
  return `<style>${CSS}</style>
<svg viewBox="0 0 240 180" role="img" aria-label="Hari face">
  <defs><linearGradient id="steel" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="var(--plate)"/><stop offset="1" stop-color="var(--edge)"/></linearGradient></defs>
  <g class="plate"><rect class="steel" x="14" y="8" width="212" height="164" rx="36"/>${screws}</g>
  <circle class="ring" cx="${CX}" cy="${EY}" r="64"/>
  <g class="drift"><g class="eyes"><g class="lid">${eyeShapes(L)}</g><g class="lid">${eyeShapes(R)}</g></g></g>
  <g class="wave">${bars}</g>
  <g class="dots"><circle class="dot" cx="108" cy="132" r="3.5"/><circle class="dot" cx="120" cy="132" r="3.5"/><circle class="dot" cx="132" cy="132" r="3.5"/></g>
  <g class="zz"><text class="zzt" x="${R + 22}" y="${EY - 22}">z</text><text class="zzt" x="${R + 34}" y="${EY - 36}" style="font-size:12px">z</text></g>
</svg>`;
}

const Base = typeof HTMLElement === "undefined" ? class {} : HTMLElement;

export class HariFace extends Base {
  static get observedAttributes() { return ["face-style", "state", "level", "brain", "theme", "motion"]; }

  constructor() {
    super();
    this.model = new FaceModel();
    this._raf = 0; this._last = 0; this._visible = true; this._inView = true;
    this.attachShadow({ mode: "open" }).innerHTML = template();
    this.model.subscribe((_, keys) => this._onModel(keys));
  }

  connectedCallback() {
    for (const [a, k] of [["face-style", "faceStyle"], ["state", "state"], ["brain", "brain"], ["level", "level"]]) {
      if (this.hasAttribute(a)) this.model.set({ [k]: this.getAttribute(a) });
    }
    this._sync(["faceStyle", "state", "brain", "level"]);
    this._mq = matchMedia("(prefers-reduced-motion: reduce)");
    this._dq = matchMedia("(prefers-color-scheme: dark)");
    this._envFn = () => this._env();
    this._mq.addEventListener("change", this._envFn); this._dq.addEventListener("change", this._envFn);
    this._visFn = () => this._setVisible(!document.hidden && this._inView);
    document.addEventListener("visibilitychange", this._visFn);
    if (typeof IntersectionObserver !== "undefined") {
      this._io = new IntersectionObserver((e) => { this._inView = e[e.length - 1].isIntersecting; this._visFn(); });
      this._io.observe(this);
    }
    this._mo = new MutationObserver(this._envFn);
    this._mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    this._env(); this._visFn();
  }

  disconnectedCallback() {
    this._stop();
    this._mq?.removeEventListener("change", this._envFn); this._dq?.removeEventListener("change", this._envFn);
    document.removeEventListener("visibilitychange", this._visFn);
    this._io?.disconnect(); this._mo?.disconnect();
  }

  attributeChangedCallback(name, _old, v) {
    if (name === "theme" || name === "motion") return this._env();
    if (this._reflecting) return;
    const key = name === "face-style" ? "faceStyle" : name;
    this.model.set({ [key]: v });
    // Reflect the normalised value so CSS selectors only ever see valid ones.
    if (name !== "level" && this.getAttribute(name) !== this.model[key]) this._reflect(name, this.model[key]);
  }

  /* ---- API ---- */
  get state() { return this.model.state; }          set state(v) { this.model.set({ state: v }); }
  get faceStyle() { return this.model.faceStyle; }  set faceStyle(v) { this.model.set({ faceStyle: v }); }
  get brain() { return this.model.brain; }          set brain(v) { this.model.set({ brain: v }); }
  get level() { return this.model.level; }          set level(v) { this.model.set({ level: v }); }
  set(patch) { return this.model.set(patch); }
  /** Blink once now by restarting the CSS blink animation. */
  blink() {
    for (const l of this.shadowRoot.querySelectorAll(".lid")) { l.style.animation = "none"; void l.getBoundingClientRect(); l.style.animation = ""; }
  }

  /* ---- internals ---- */
  _onModel(keys) {
    this._sync(keys);
    this.dispatchEvent(new CustomEvent("facechange", { detail: keys }));
    if (this.model.needsLoop) this._start();
  }

  _sync(keys) {
    const m = this.model;
    for (const [a, k] of [["face-style", "faceStyle"], ["state", "state"], ["brain", "brain"]]) {
      if (this.getAttribute(a) !== m[k]) this._reflect(a, m[k]);
    }
    if (keys.includes("state") || keys.includes("level")) this._paint();
  }

  _reflect(attr, v) { this._reflecting = true; this.setAttribute(attr, v); this._reflecting = false; }

  _paint() { // --lvl drives the ring, --amp (0.2..1) the waveform height
    const s = this.model.shown;
    this.style.setProperty("--lvl", s.toFixed(3));
    this.style.setProperty("--amp", (0.2 + 0.8 * s).toFixed(3));
  }

  _env() {
    const motion = this.getAttribute("motion");
    this.toggleAttribute("data-reduce", motion === "reduce" || !!this._mq?.matches);
    const t = this.getAttribute("theme");
    const root = document.documentElement.dataset.theme;
    const dark = t === "dark" || (t !== "light" && (root ? root === "dark" : !!this._dq?.matches));
    if (dark) this.setAttribute("data-theme", "dark"); else this.removeAttribute("data-theme");
  }

  _setVisible(v) {
    this._visible = v;
    this.toggleAttribute("data-paused", !v);
    if (!v) this._stop(); else if (this.model.needsLoop) this._start();
  }

  _start() {
    if (this._raf || !this._visible) return;
    this._last = 0;
    const step = (t) => {
      const dt = this._last ? Math.min((t - this._last) / 1000, 0.1) : 1 / 60;
      this._last = t;
      this.model.tick(dt); this._paint();
      this._raf = this.model.needsLoop && this._visible ? requestAnimationFrame(step) : 0;
    };
    this._raf = requestAnimationFrame(step);
  }

  _stop() { if (this._raf) cancelAnimationFrame(this._raf); this._raf = 0; }
}

if (typeof customElements !== "undefined" && !customElements.get("hari-face")) customElements.define("hari-face", HariFace);
