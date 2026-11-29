// Shared style logic used by both the canvas renderer and the SVG/PDF writer:
// arrowheads, dashes, gradients (relative to the object's bounding box), effects parameters.
import * as G from './geom.js';

export const ARROWS = [
  { id: null, name: 'None' },
  { id: 'triangle', name: 'Triangle' },
  { id: 'open', name: 'Open' },
  { id: 'stealth', name: 'Stealth' },
  { id: 'circle', name: 'Circle' },
  { id: 'dot', name: 'Circle (open)' },
  { id: 'square', name: 'Square' },
  { id: 'diamond', name: 'Diamond' },
  { id: 'bar', name: 'Bar' },
];
export const DASH_PRESETS = [
  { name: 'Solid', dash: null },
  { name: 'Dashed 4/2', dash: [4, 2] },
  { name: 'Dashed 6/3', dash: [6, 3] },
  { name: 'Dotted', dash: [0, 2], cap: 'round' },
  { name: 'Dash-dot', dash: [8, 2, 1, 2] },
  { name: 'Long 12/4', dash: [12, 4] },
];

/** Arrowhead geometry for one path end. tip = { x, y, dx, dy } (direction points outward). Base sits at the path end. */
export function arrowGeom(type, tip, sw, scalePct = 100) {
  if (!type || !tip) return null;
  const w = Math.max(sw, 0.25) * (scalePct / 100);
  const { x, y, dx, dy } = tip;
  const nx = -dy, ny = dx; // normal
  const P = (along, side) => [x + dx * along + nx * side, y + dy * along + ny * side];
  const poly = (pts, closed = true) => [{ closed, nodes: pts.map(([px, py]) => G.N(px, py)) }];
  switch (type) {
    case 'triangle': { const L = w * 4.5, H = w * 2.2; return { subs: poly([P(L, 0), P(0, H), P(0, -H)]), fill: true }; }
    case 'stealth': { const L = w * 5, H = w * 2.3; return { subs: poly([P(L, 0), P(-w * 0.6, H), P(w * 0.9, 0), P(-w * 0.6, -H)]), fill: true }; }
    case 'open': { const L = w * 4, H = w * 2.6; return { subs: poly([P(-L + w * 0.5, H), P(w * 0.5, 0), P(-L + w * 0.5, -H)], false), fill: false, sw: w }; }
    case 'circle': { const r = w * 2.2; return { subs: G.ellipseSubs(x + dx * r * 0.6, y + dy * r * 0.6, r, r), fill: true }; }
    case 'dot': { const r = w * 2.2; return { subs: G.ellipseSubs(x + dx * r, y + dy * r, r, r), fill: false, sw: w, bg: true }; }
    case 'square': { const h = w * 2; return { subs: poly([P(-h * 0.2, h), P(h * 1.8, h), P(h * 1.8, -h), P(-h * 0.2, -h)]), fill: true }; }
    case 'diamond': { const h = w * 2.6; return { subs: poly([P(-h * 0.3, 0), P(h * 0.85, h * 0.85), P(h * 2, 0), P(h * 0.85, -h * 0.85)]), fill: true }; }
    case 'bar': { const h = w * 3; return { subs: poly([P(0, h), P(0, -h)], false), fill: false, sw: w * 1.2 }; }
    default: return null;
  }
}
/** Arrow shapes for an object (open subs only). */
export function arrowsFor(o) {
  const out = [];
  if (o.type !== 'path' || !o.stroke || !(o.arrowS || o.arrowE)) return out;
  for (const s of o.subs) {
    if (s.closed || s.nodes.length < 2) continue;
    if (o.arrowS) { const a = arrowGeom(o.arrowS, G.endTangent(s, false), o.sw, o.arrowScale || 100); if (a) out.push(a); }
    if (o.arrowE) { const a = arrowGeom(o.arrowE, G.endTangent(s, true), o.sw, o.arrowScale || 100); if (a) out.push(a); }
  }
  return out;
}

/** Gradient endpoints in document space for a gradient paint over box b. */
export function gradGeom(g, b) {
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, w = b[2] - b[0], h = b[3] - b[1];
  if (g.g === 'radial') {
    const r = (g.r != null ? g.r : 0.5) * Math.max(w, h) * (g.r != null ? 1 : 1.0) ;
    const ox = g.cx != null ? b[0] + g.cx * w : cx, oy = g.cy != null ? b[1] + g.cy * h : cy;
    return { radial: true, x: ox, y: oy, r: Math.max(r, 0.01) };
  }
  const a = ((g.angle || 0) * Math.PI) / 180, dx = Math.cos(a), dy = -Math.sin(a);
  const half = (Math.abs(dx) * w + Math.abs(dy) * h) / 2 * (g.len || 1);
  const mx = g.cx != null ? b[0] + g.cx * w : cx, my = g.cy != null ? b[1] + g.cy * h : cy; // optional centre (Gradient tool)
  return { radial: false, x1: mx - dx * half, y1: my - dy * half, x2: mx + dx * half, y2: my + dy * half };
}
export function canvasPaint(ctx, p, box) {
  if (!p) return null;
  if (typeof p === 'string') return p;
  if (!G.boxOk(box)) return p.stops?.[0]?.c || '#000';
  const gg = gradGeom(p, box);
  const gr = gg.radial ? ctx.createRadialGradient(gg.x, gg.y, 0, gg.x, gg.y, gg.r) : ctx.createLinearGradient(gg.x1, gg.y1, gg.x2, gg.y2);
  for (const s of p.stops) gr.addColorStop(Math.max(0, Math.min(1, s.o)), stopColor(s));
  return gr;
}
export function stopColor(s) {
  if (s.a == null || s.a >= 1) return s.c;
  const n = parseInt(s.c.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${s.a})`;
}
export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'];
export const canvasBlend = (b) => (!b || b === 'normal' ? 'source-over' : b);

export function hexToRgb(h) { const n = parseInt((h || '#000000').slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
export function rgbToHex(r, g, b) { return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join(''); }
export function mixHex(a, b, t) { const A = hexToRgb(a), B = hexToRgb(b); return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t); }
export function rgbToHsb(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round(((h * 60) + 360) % 360), mx ? Math.round((d / mx) * 100) : 0, Math.round(mx * 100)];
}
export function hsbToRgb(h, s, v) {
  s /= 100; v /= 100;
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5) * 255, f(3) * 255, f(1) * 255];
}
export function normHex(v) {
  let s = String(v || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/i.test(s) ? '#' + s.toLowerCase() : null;
}

// ---------------------------------------------------------------- print colour (0.17)
// Display model for CMYK: each ink filters light like a transparent film (subtractive), with
// process-ink colours close to ISO coated stock. Good enough for screen preview; real separation
// values are what the user types (or what hexToCmyk picks) and go into the print PDF unchanged.
export const INKS = { c: [0, 174, 239], m: [236, 0, 140], y: [255, 242, 0], k: [35, 31, 32] };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
function cmykRgb01(c, m, y, k) {
  const out = [1, 1, 1];
  const inks = [[INKS.c, c], [INKS.m, m], [INKS.y, y], [INKS.k, k]];
  for (const [ink, a] of inks) for (let i = 0; i < 3; i++) out[i] *= 1 - a * (1 - ink[i] / 255);
  return out;
}
/** [c,m,y,k] in percent → '#rrggbb' for screen. */
export function cmykToHex(v) {
  const [c, m, y, k] = (v || [0, 0, 0, 0]).map((x) => clamp01((+x || 0) / 100));
  const r = cmykRgb01(c, m, y, k);
  return rgbToHex(r[0] * 255, r[1] * 255, r[2] * 255);
}
const cmykCache = new Map();
/** '#rrggbb' → [c,m,y,k] percent (whole numbers). Neutral greys go to black only; others are solved
 *  against the display model with light grey-component replacement and a 320 % ink limit. */
export function hexToCmyk(hex) {
  const h = normHex(hex) || '#000000';
  if (cmykCache.has(h)) return cmykCache.get(h).slice();
  const t = hexToRgb(h).map((v) => v / 255);
  let res;
  const mx = Math.max(...t), mn = Math.min(...t);
  if (mx - mn <= 6 / 255) {
    const avg = (t[0] + t[1] + t[2]) / 3, kmin = INKS.k[0] / 255;
    res = [0, 0, 0, Math.round(clamp01((1 - avg) / (1 - kmin)) * 100)];
  } else {
    const err = (c, m, y, k) => { const r = cmykRgb01(c, m, y, k); return (r[0] - t[0]) ** 2 + (r[1] - t[1]) ** 2 + (r[2] - t[2]) ** 2; };
    let best = null;
    const kTop = clamp01(1 - mx + 0.15);
    for (let k = 0; k <= kTop + 1e-9; k += 0.02) {
      // Gauss–Newton on c,m,y for this k (numeric Jacobian, clamped to [0,1])
      let x = [clamp01(1 - t[0] - k), clamp01(1 - t[1] - k), clamp01(1 - t[2] - k)];
      for (let it = 0; it < 12; it++) {
        const f = (v) => { const r = cmykRgb01(v[0], v[1], v[2], k); return [r[0] - t[0], r[1] - t[1], r[2] - t[2]]; };
        const f0 = f(x), J = [[], [], []], e = 1e-4;
        for (let j = 0; j < 3; j++) { const xe = x.slice(); xe[j] += e; const fj = f(xe); for (let i = 0; i < 3; i++) J[i][j] = (fj[i] - f0[i]) / e; }
        const d = solve3(J, f0.map((v) => -v)); if (!d) break;
        let moved = 0; for (let j = 0; j < 3; j++) { const nx = clamp01(x[j] + d[j]); moved += Math.abs(nx - x[j]); x[j] = nx; }
        if (moved < 1e-6) break;
      }
      const tac = x[0] + x[1] + x[2] + k;
      if (tac > 3.2) continue;
      const score = err(x[0], x[1], x[2], k) + 0.00025 * (x[0] + x[1] + x[2]) + 0.00005 * k;
      if (!best || score < best.s) best = { s: score, v: [...x, k] };
    }
    res = (best ? best.v : [0, 0, 0, 1]).map((v) => Math.round(v * 100));
  }
  cmykCache.set(h, res);
  return res.slice();
}
function solve3(A, b) {
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(A); if (Math.abs(D) < 1e-12) return null;
  return [0, 1, 2].map((j) => det(A.map((row, i) => row.map((v, c) => (c === j ? b[i] : v)))) / D);
}
/** Swatch/paint colour at a tint (0–100 %): mixed towards paper white. */
export const tintHex = (hex, tint) => (tint == null || tint >= 100 ? hex : mixHex('#ffffff', hex, Math.max(0, tint) / 100));
