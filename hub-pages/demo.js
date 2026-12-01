/* Hub demo mode. On when the URL has ?demo=1 or localStorage.hariDemo === "on".
   Sets <html data-demo="1">, exposes window.hariDemo (bool), and helpers on window.demo.
   In demo mode pages must not fetch personal APIs or read personal storage. */
(function(){
  "use strict";
  var on = /[?&]demo=1\b/.test(location.search);
  try { if (localStorage.getItem("hariDemo") === "on") on = true; } catch (e) {}
  window.hariDemo = on;
  var DASH = "—";
  var R = function(v){ return Math.round(v * 10) / 10; };
  function wave(p, a, b){ return a + (b - a) * (0.5 + 0.5 * Math.sin(Date.now() / p)); }

  var demo = window.demo = {
    on: on,
    city: "Sample City", event: "Sample event", dash: DASH,
    text: function(el, real, fake){ if (el) el.textContent = on ? fake : real; },
    pick: function(real, fake){ return on ? fake : real; },
    /* generic sample payloads, same shape as ../api/mac and ../api/pc */
    mac: function(){
      var cores = [], i;
      for (i = 0; i < 10; i++) cores.push({ kind: i < 4 ? "P" : "E", core: i, load: R(wave(2000 + i * 300, 8, 60)) });
      var load = R(wave(3000, 15, 45));
      return { ok: true, data: {
        cpu: { name: "Sample Mac", load: load, packageTemp: R(wave(5000, 42, 58)), clockAvgMHz: 2400, cores: cores,
          clusters: [{ name: "P", load: 35, clockMHz: 3200 }, { name: "E", load: 20, clockMHz: 1800 }] },
        gpu: { load: 12, temp: 41, power: 1.2 },
        temps: { "Sensor A": 52.1, "Sensor B": 47.3, "Sensor C": 44.8 },
        drives: [{ name: "Drive A", letters: [DASH], usedGB: 300, freeGB: 200, totalGB: 500, temp: 38 },
                 { name: "Drive B", letters: [DASH], usedGB: 800, freeGB: 200, totalGB: 1000, temp: 36 }],
        ram: { usedGB: 9.4, totalGB: 16, loadPct: R(wave(7000, 55, 62)), pressure: "normal", app: 5.2, wired: 2.1, compressed: 1.3, availableGB: 6.6, swapUsedGB: 0 },
        fans: [{ name: "Fan 1", rpm: 1300, minRpm: 1200, maxRpm: 5800, pct: 22 }],
        power: { systemW: 14.5, cpuW: 6.2, gpuW: 0.8, aneW: 0 },
        network: { downBps: R(wave(4000, 20000, 900000)), upBps: R(wave(4500, 3000, 120000)) }
      } };
    },
    pc: function(){
      return { ok: true, cpu: { load: R(wave(3000, 10, 40)), temp: 55 }, gpu: { load: R(wave(4000, 5, 30)), temp: 48 },
        ram: { used: 12, total: 32, percent: 37.5 },
        drives: [{ name: "Drive A", used: 400, total: 1000, percent: 40 }, { name: "Drive B", used: 700, total: 2000, percent: 35 }],
        fans: [{ name: "Fan 1", rpm: 900 }, { name: "Fan 2", rpm: 850 }],
        network: { down: 1.2, up: 0.3 }, power: { watts: 120 } };
    }
  };

  if (on) {
    document.documentElement.setAttribute("data-demo", "1");
    var st = document.createElement("style");
    st.textContent = 'html[data-demo="1"] [data-demo-hide]{display:none!important}';
    document.head.appendChild(st);
  }
  /* one switch for every page: reload when the flag changes in another tab */
  window.addEventListener("storage", function(e){
    if (e.key === "hariDemo" || e.key === null) location.reload();
  });
})();
