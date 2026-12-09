// Dependency-free SVG price chart with volume bars and a hover crosshair.
import { svg, el, clear } from './dom.js';
import { price, usd } from './format.js';

export function renderChart(box, candles, { range } = {}) {
  clear(box);
  const pts = candles.filter(c => Number.isFinite(c[4]) && c[4] > 0);
  if (pts.length < 2) {
    box.appendChild(el('div.muted', { style: { display: 'grid', 'place-items': 'center', height: '100%', 'font-size': '14px' } }, 'Not enough price history for this range.'));
    return;
  }
  const W = Math.max(280, box.clientWidth || 600), H = box.clientHeight || 280;
  const padL = 8, padR = 64, padT = 12, volH = Math.round(H * 0.18), padB = 22;
  const plotH = H - padT - padB - volH - 6;
  const xs = pts.map(p => p[0]);
  const x0 = xs[0], x1 = xs[xs.length - 1];
  const closes = pts.map(p => p[4]);
  let lo = Math.min(...pts.map(p => Number.isFinite(p[3]) && p[3] > 0 ? p[3] : p[4]));
  let hi = Math.max(...pts.map(p => Number.isFinite(p[2]) ? p[2] : p[4]));
  if (hi === lo) { hi *= 1.01; lo *= 0.99; }
  const pad = (hi - lo) * 0.08; hi += pad; lo = Math.max(0, lo - pad);
  const X = t => padL + ((t - x0) / Math.max(1, x1 - x0)) * (W - padL - padR);
  const Y = v => padT + (1 - (v - lo) / (hi - lo)) * plotH;
  const vmax = Math.max(1e-9, ...pts.map(p => p[5] || 0));
  const up = closes[closes.length - 1] >= closes[0];
  const color = up ? '#3FD49B' : '#F2766B';

  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[4]).toFixed(1)}`).join('');
  const area = `${line}L${X(x1).toFixed(1)},${(padT + plotH).toFixed(1)}L${X(x0).toFixed(1)},${(padT + plotH).toFixed(1)}Z`;
  const gid = 'g' + Math.random().toString(36).slice(2, 8);
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `Price chart, ${range}` });
  s.appendChild(svg('defs', {}, svg('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 },
    svg('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': 0.22 }),
    svg('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': 0 }))));
  // grid + y labels
  for (let i = 0; i <= 4; i++) {
    const v = lo + (hi - lo) * (i / 4);
    const y = Y(v);
    s.appendChild(svg('line', { x1: padL, x2: W - padR, y1: y, y2: y, stroke: '#1E2630', 'stroke-width': 1 }));
    s.appendChild(svg('text', { x: W - padR + 8, y: y + 4, fill: '#5F6B78', 'font-size': 11 }, price(v)));
  }
  // volume bars
  const bw = Math.max(1, (W - padL - padR) / pts.length - 1);
  const vy = H - padB;
  for (const p of pts) {
    const h = ((p[5] || 0) / vmax) * volH;
    if (h <= 0) continue;
    s.appendChild(svg('rect', { x: X(p[0]) - bw / 2, y: vy - h, width: bw, height: h, fill: '#2A3441', rx: 1 }));
  }
  s.appendChild(svg('path', { d: area, fill: `url(#${gid})` }));
  s.appendChild(svg('path', { d: line, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }));
  // x labels
  const fmt = (t) => {
    const d = new Date(t * 1000);
    return range === '24h' ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };
  for (let i = 0; i < 4; i++) {
    const t = x0 + (x1 - x0) * (i + 0.5) / 4;
    s.appendChild(svg('text', { x: X(t), y: H - 6, fill: '#5F6B78', 'font-size': 11, 'text-anchor': 'middle' }, fmt(t)));
  }
  // crosshair
  const vline = svg('line', { y1: padT, y2: H - padB, stroke: '#3B4A5C', 'stroke-dasharray': '3 3', visibility: 'hidden' });
  const dot = svg('circle', { r: 4, fill: color, stroke: '#0B0F14', 'stroke-width': 2, visibility: 'hidden' });
  s.appendChild(vline); s.appendChild(dot);
  box.appendChild(s);
  const tip = el('div.chart-tip', { hidden: true });
  box.appendChild(tip);
  const move = (clientX) => {
    const r = s.getBoundingClientRect();
    const px = (clientX - r.left) * (W / r.width);
    const t = x0 + ((px - padL) / (W - padL - padR)) * (x1 - x0);
    let best = pts[0];
    for (const p of pts) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
    const cx = X(best[0]), cy = Y(best[4]);
    vline.setAttribute('x1', cx); vline.setAttribute('x2', cx); vline.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.replaceChildren(el('b', price(best[4])), `${new Date(best[0] * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · vol ${usd(best[5] || 0)}`);
    const left = Math.min(Math.max(cx * (r.width / W), 70), r.width - 70);
    tip.style.left = left + 'px';
    tip.style.top = Math.max(cy * (r.height / H), 40) + 'px';
  };
  const leave = () => { vline.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  s.addEventListener('pointermove', e => move(e.clientX));
  s.addEventListener('pointerleave', leave);
  s.addEventListener('touchend', leave, { passive: true });
}

export function sparkline(values, { color = '#7AA7FF', height = 44 } = {}) {
  const v = values.filter(Number.isFinite);
  const W = 300, H = height;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'spark', 'aria-hidden': 'true' });
  if (v.length < 2) return s;
  let lo = Math.min(...v), hi = Math.max(...v);
  if (hi === lo) { hi += 1; lo -= 1; }
  const d = v.map((y, i) => `${i ? 'L' : 'M'}${(i / (v.length - 1) * W).toFixed(1)},${(2 + (1 - (y - lo) / (hi - lo)) * (H - 4)).toFixed(1)}`).join('');
  s.appendChild(svg('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }));
  return s;
}
