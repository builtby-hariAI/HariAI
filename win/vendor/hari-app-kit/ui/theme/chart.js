// Built by Hari - MIT License
// Line-with-soft-fill chart for the Hari Signature theme. Put the svg inside a ".card.sheet".
//   <svg class="chart" viewBox="0 0 520 150" role="img" aria-label="..."></svg>
//   lineChart(svg, [31, 38, 35, 44], {labels: ['Sep', 'Oct', 'Nov'], max: 80})
let n = 0;

/** Returns the svg markup string (pure, testable). */
export function lineChartSvg(data, { labels = [], max, W = 520, H = 150, id = 'hs-fill-' + (++n) } = {}) {
  const L = 4, R = 6, T = 10, B = 20;
  const top = max || Math.max(1, ...data);
  const x = (i) => L + i * (W - L - R) / Math.max(1, data.length - 1);
  const y = (v) => T + (1 - v / top) * (H - T - B);
  const pts = data.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' L');
  const last = data.length - 1;
  const anchor = ['start', 'middle', 'end'];
  const ticks = labels.map((m, i) => {
    const px = labels.length < 2 ? L : L + i * (W - L - R) / (labels.length - 1);
    const a = labels.length < 2 ? 'start' : i === 0 ? 'start' : i === labels.length - 1 ? 'end' : anchor[1];
    return `<text class="ax" x="${px}" y="${H - 4}" text-anchor="${a}">${m}</text>`;
  }).join('');
  return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--a);stop-opacity:.34"/><stop offset="1" style="stop-color:var(--a);stop-opacity:0"/></linearGradient></defs>` +
    `<path fill="url(#${id})" d="M${pts} L${x(last)},${H - B} L${x(0)},${H - B} Z"/>` +
    `<path class="ln" d="M${pts}"/><circle class="dot" cx="${x(last)}" cy="${y(data[last])}" r="4.5"/>` + ticks;
}

export function lineChart(svg, data, opts) {
  if (!data || !data.length) { svg.textContent = ''; return; }
  svg.innerHTML = lineChartSvg(data, opts);
}
