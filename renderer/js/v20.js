// v0.20: statistics charts (histogram with optional normal curve, box-and-whisker), table heatmaps over a block of
// columns (one shared scale, text colour follows the cell), saved chart styles (built-in + your own, default for new
// charts), and an external PDF/X validator hook (any command-line tool, e.g. callas pdfToolbox / PitStop CLI).
import * as M from './model.js';
import * as G from './geom.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';
import * as V13 from './v13.js';
import * as V15 from './v15.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const clone = (x) => JSON.parse(JSON.stringify(x));
const selCharts = () => S.sel.map(M.get).filter(V12.isChart);
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const hex = (c) => { const m = String(c || '#000').replace('#', ''); const f = m.length === 3 ? m.split('').map((x) => x + x).join('') : m; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) || 0); };
const toHex = (a) => '#' + a.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const mix = (c, k) => toHex(hex(c).map((v) => v + (255 - v) * k));   // k = share of white
/** Relative luminance 0..1 (sRGB). */
export function luminance(c) {
  const [r, g, b] = hex(c).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// ================================================================ statistics
/** Quantile p ∈ [0, 1] of sorted numbers, linear between ranks (Excel QUARTILE.INC / PERCENTILE.INC). */
export function quantile(sorted, p) {
  const n = sorted.length; if (!n) return NaN;
  const k = (n - 1) * Math.max(0, Math.min(1, p)), i = Math.floor(k), f = k - i;
  return i + 1 < n ? sorted[i] + (sorted[i + 1] - sorted[i]) * f : sorted[i];
}
/** Five-number summary + Tukey whiskers (1.5 × IQR) and outliers. */
export function boxStats(vals) {
  const s = vals.filter(Number.isFinite).slice().sort((a, b) => a - b), n = s.length;
  if (!n) return null;
  const q1 = quantile(s, 0.25), med = quantile(s, 0.5), q3 = quantile(s, 0.75), iqr = q3 - q1;
  const fl = q1 - 1.5 * iqr, fh = q3 + 1.5 * iqr;
  const inside = s.filter((v) => v >= fl - 1e-12 && v <= fh + 1e-12);
  const mean = s.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(s.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, min: s[0], max: s[n - 1], q1, med, q3, iqr, mean, sd, lo: inside[0], hi: inside[inside.length - 1], out: s.filter((v) => v < fl - 1e-12 || v > fh + 1e-12) };
}
const niceStep = (raw) => { if (!(raw > 0)) return 1; const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
/** Bins for a histogram: { edges, counts, width }. opts.bins (count, 0 = Sturges), opts.width (bin width wins over count), opts.start. */
export function histBins(vals, opts = {}) {
  const v = vals.filter(Number.isFinite); if (!v.length) return { edges: [0, 1], counts: [0], width: 1 };
  let lo = Math.min(...v), hi = Math.max(...v);
  if (hi - lo < 1e-12) { lo -= 0.5; hi += 0.5; }
  const exact = +opts.bins > 0 && !(+opts.width > 0);   // a bin count asked for: exactly that many, from the minimum
  const w = +opts.width > 0 ? +opts.width : exact ? (hi - lo) / +opts.bins : niceStep((hi - lo) / (Math.ceil(Math.log2(v.length)) + 1));
  const start = opts.start != null && opts.start !== '' && Number.isFinite(+opts.start) ? +opts.start : exact ? lo : Math.floor(lo / w + 1e-9) * w;
  const k = Math.min(200, exact ? Math.round(+opts.bins) : Math.max(1, Math.ceil((hi - start) / w - 1e-9)));   // the max on the last edge counts in the last bin
  const edges = Array.from({ length: k + 1 }, (_, i) => +(start + i * w).toPrecision(12)), counts = new Array(k).fill(0);
  for (const x of v) { const i = Math.floor((x - start) / w + 1e-9); if (i >= 0 && i < k) counts[i]++; else if (i === k && Math.abs(x - edges[k]) < 1e-9) counts[k - 1]++; }
  return { edges, counts, width: w };
}
const normPdf = (x, m, sd) => Math.exp(-0.5 * ((x - m) / sd) ** 2) / (sd * Math.sqrt(2 * Math.PI));
const decOf = (step) => (step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));
/** Fewest decimals that show every value exactly (22.5 → 1, 25 → 0). */
const decAll = (vals) => { for (let d = 0; d < 6; d++) { const f = 10 ** d; if (vals.every((v) => Math.abs(v * f - Math.round(v * f)) < 1e-6 * Math.max(1, Math.abs(v * f)))) return d; } return 6; };

/** Legend row at the bottom; returns the new bottom. */
function legend(ctx, items, bottom) {
  const { c, W, fs, txt, rect, mw } = ctx;
  if (!c.legend || items.length < 2) return bottom;
  const sw = fs * 0.8, gap = fs * 1.2, tw = items.reduce((s, [n]) => s + sw + 3 + mw(n) + gap, 0) - gap;
  let x = Math.max(0, (W - tw) / 2); const y = bottom - fs * 1.1;
  for (const [n, cc] of items) { rect(x, y, sw, sw, cc, 'legend'); txt(x + sw + 3, y + sw * 0.9, n, { part: 'legend' }); x += sw + 3 + mw(n) + gap; }
  return bottom - fs * 1.9;
}
/** Value axis (vertical) + grid; returns the scale. */
function yAxis(ctx, ax, left, right, plotTop, plotBottom, lab) {
  const { c, fs, txt, lineP } = ctx;
  const Y = (v) => plotBottom - ((v - ax.min) / (ax.max - ax.min)) * (plotBottom - plotTop);
  for (const v of ax.ticks) { const p = Y(v); lineP([[left, p], [right, p]], c.grid, 0.4, 'grid'); txt(left - 4, p + fs * 0.35, lab(v), { align: 'right', fill: '#5a6068', part: 'tick' }); }
  return Y;
}

// ================================================================ histogram
V12.chartBuilders.histogram = (ctx) => {
  const { c, W, fs, kids, txt, rect, lineP, mw, series, unit, col } = ctx;
  const sets = series.map((s) => ({ name: s.name, v: V12.seriesNums(s) })).filter((s) => s.v.length);
  const allV = sets.flatMap((s) => s.v);
  const bins = histBins(allV, { bins: c.bins, width: c.binWidth, start: c.binStart });
  const counts = sets.map((s) => histBins(s.v, { width: bins.width, start: bins.edges[0] }).counts.concat(new Array(bins.counts.length).fill(0)).slice(0, bins.counts.length));
  // normal curve (all data) in count units
  const st = c.normal && allV.length > 1 ? V12Stats(allV) : null;
  const peak = st && st.sd > 0 ? normPdf(st.mean, st.mean, st.sd) * allV.length * bins.width / Math.max(1, sets.length) : 0;
  const maxC = Math.max(1, ...counts.flat(), peak);
  const ax = V12.niceTicks(0, maxC, 5);
  if (ax.step < 1) { ax.step = 1; ax.max = Math.ceil(maxC); ax.ticks = Array.from({ length: ax.max + 1 }, (_, i) => i); }
  let bottom = legend(ctx, sets.map((s, i) => [s.name, col(i)]), ctx.bottom);
  const xTitle = c.xTitle || (sets.length === 1 ? sets[0].name : '') || '', yTitle = c.yTitle || 'Frekuensi';
  const top = ctx.top;
  if (yTitle) txt(2, top + fs * 0.9, yTitle, { weight: 700, part: 'axisTitle' });
  const plotTop = top + fs * (yTitle ? 1.9 : 0.6) + (c.values ? fs : 0), plotBottom = bottom - fs * 1.8 - (xTitle ? fs * 1.4 : 0);
  const left = Math.max(...ax.ticks.map((v) => mw(String(v)))) + 6, right = W - 6;
  const Y = yAxis(ctx, ax, left, right, plotTop, plotBottom, (v) => V12.fmtNum(v, 0));
  const k = bins.counts.length, bw = (right - left) / k, dx = decAll(bins.edges);
  const X = (v) => left + ((v - bins.edges[0]) / (bins.edges[k] - bins.edges[0])) * (right - left);
  const every = Math.max(1, Math.ceil((mw(V12.fmtNum(bins.edges[k], dx) + unit) + fs) / bw));
  bins.edges.forEach((e, i) => { if (i % every === 0 || i === k) txt(X(e), plotBottom + fs * 1.25, V12.fmtNum(e, dx) + unit, { align: 'center', fill: '#5a6068', part: 'tick' }); });
  const many = sets.length > 1;
  counts.forEach((cs, si) => cs.forEach((n, i) => {
    if (!n) return;
    const y = Y(n), r = M.makePath(G.rectSubs(left + i * bw, y, bw, plotBottom - y), { fill: (c.pointColors?.[si]?.[i]) || col(si), stroke: '#ffffff', sw: 0.5 });
    r.chartPart = 'bin'; r.dataIndex = i; r.seriesIndex = si; if (many) r.opacity = 0.6; kids.push(r);
    if (c.values) txt(left + i * bw + bw / 2, y - 2.5, String(n), { align: 'center', size: fs * 0.9, part: 'value' });
  }));
  lineP([[left, plotTop], [left, plotBottom], [right, plotBottom]], c.axis, 0.6, 'axis');
  if (st && st.sd > 0) {
    const pts = []; const a = bins.edges[0], b = bins.edges[k];
    for (let i = 0; i <= 60; i++) { const x = a + (b - a) * i / 60; pts.push([X(x), Y(Math.min(ax.max, normPdf(x, st.mean, st.sd) * allV.length * bins.width / Math.max(1, sets.length)))]); }
    const ln = lineP(pts, '#3b3f45', 1, 'normal'); ln.dash = [3, 2];
    txt(right - 2, plotTop + fs * 0.4, `x̄ = ${V12.fmtNum(st.mean, 2)}${unit} · s = ${V12.fmtNum(st.sd, 2)}`, { align: 'right', size: fs * 0.85, fill: '#3b3f45', part: 'stat' });
  }
  if (xTitle) txt((left + right) / 2, bottom - fs * 0.3, xTitle, { align: 'center', weight: 700, part: 'axisTitle' });
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};
function V12Stats(v) { const n = v.length, m = v.reduce((a, b) => a + b, 0) / n; return { mean: m, sd: n > 1 ? Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1)) : 0 }; }

// ================================================================ box and whisker
V12.chartBuilders.box = (ctx) => {
  const { c, W, fs, kids, txt, lineP, mw, series, unit, col } = ctx;
  const boxes = series.map((s, i) => ({ name: s.name, i, st: boxStats(V12.seriesNums(s)) })).filter((b) => b.st);
  const lo = Math.min(...boxes.map((b) => b.st.min), Infinity), hi = Math.max(...boxes.map((b) => b.st.max), -Infinity);
  const ax = V12.niceTicks(Number.isFinite(lo) ? lo : 0, Number.isFinite(hi) ? (hi > lo ? hi : hi + 1) : 1, 5, c.zero === true);
  const dy = decOf(ax.step), yl = (v) => V12.fmtNum(v, dy) + unit;
  const top = ctx.top, bottom = ctx.bottom, yTitle = c.yTitle || '';
  if (yTitle) txt(2, top + fs * 0.9, yTitle, { weight: 700, part: 'axisTitle' });
  const plotTop = top + fs * (yTitle ? 1.9 : 0.8), plotBottom = bottom - fs * 1.8 - (c.xTitle ? fs * 1.4 : 0);
  const left = Math.max(...ax.ticks.map((v) => mw(yl(v)))) + 6, right = W - 6;
  const Y = yAxis(ctx, ax, left, right, plotTop, plotBottom, yl);
  lineP([[left, plotTop], [left, plotBottom], [right, plotBottom]], c.axis, 0.6, 'axis');
  const n = Math.max(1, boxes.length), band = (right - left) / n, bw = Math.min(band * 0.5, 30 * MM);
  boxes.forEach((b, k) => {
    const cx = left + band * k + band / 2, cc = col(b.i), s = b.st;
    txt(cx, plotBottom + fs * 1.3, b.name, { align: 'center', size: Math.min(fs, fs * band * 0.95 / Math.max(1, mw(b.name))), part: 'cat' });
    const w1 = lineP([[cx, Y(s.lo)], [cx, Y(s.q1)]], cc, 0.8, 'whisker'); w1.dataIndex = k;
    const w2 = lineP([[cx, Y(s.q3)], [cx, Y(s.hi)]], cc, 0.8, 'whisker'); w2.dataIndex = k;
    lineP([[cx - bw * 0.25, Y(s.lo)], [cx + bw * 0.25, Y(s.lo)]], cc, 0.8, 'cap');
    lineP([[cx - bw * 0.25, Y(s.hi)], [cx + bw * 0.25, Y(s.hi)]], cc, 0.8, 'cap');
    const bx = M.makePath(G.rectSubs(cx - bw / 2, Y(s.q3), bw, Math.max(0.3, Y(s.q1) - Y(s.q3))), { fill: mix(cc, 0.62), stroke: cc, sw: 0.9 }); bx.chartPart = 'box'; bx.dataIndex = k; kids.push(bx);
    const md = lineP([[cx - bw / 2, Y(s.med)], [cx + bw / 2, Y(s.med)]], cc, 1.6, 'median'); md.dataIndex = k; md.cap = 'butt';
    if (c.mean) { const m = Y(s.mean), r = Math.max(1.6, fs * 0.25); lineP([[cx - r, m - r], [cx + r, m + r]], '#3b3f45', 0.8, 'mean'); lineP([[cx - r, m + r], [cx + r, m - r]], '#3b3f45', 0.8, 'mean'); }
    for (const v of s.out) { const d = M.makePath(G.ellipseSubs(cx, Y(v), 1.6, 1.6), { fill: '#ffffff', stroke: cc, sw: 0.8 }); d.chartPart = 'outlier'; d.dataIndex = k; kids.push(d); }
    if (c.values) for (const [v, part] of [[s.med, 'value'], [s.q1, 'value'], [s.q3, 'value']]) txt(cx + bw / 2 + 2, Y(v) + fs * 0.32, V12.fmtNum(v, Math.max(dy, 1)) + unit, { size: fs * 0.8, fill: '#5a6068', part });
  });
  if (c.xTitle) txt((left + right) / 2, bottom - fs * 0.3, c.xTitle, { align: 'center', weight: 700, part: 'axisTitle' });
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};

V12.CHART_TYPES.push(['histogram', 'Histogram'], ['box', 'Kotak-garis']);
V12.CHART_KEYS.push('bins', 'binWidth', 'binStart', 'normal', 'mean', 'zero');
V12.chartFormHooks.push({
  fields: (c) => [
    { key: 'colors', label: 'Warna seri (hex dipisah koma; kosong = palet)', type: 'text', value: (c.colors || []).join(', ') },
    { key: 'bins', label: 'Histogram: jumlah kelas (0 = otomatis)', type: 'num', value: c.bins || 0 },
    { key: 'binWidth', label: 'Histogram: lebar kelas (0 = otomatis)', type: 'num', value: c.binWidth || 0 },
    { key: 'normal', label: 'Histogram: kurva normal', type: 'check', value: !!c.normal },
    { key: 'mean', label: 'Kotak-garis: tanda rata-rata (×)', type: 'check', value: !!c.mean },
  ],
  read: (r, o) => {
    const cs = String(r.colors || '').split(/[\s,;]+/).map((x) => x.trim()).filter((x) => /^#?[0-9a-f]{6}$/i.test(x)).map((x) => (x[0] === '#' ? x : '#' + x).toLowerCase());
    o.colors = cs.length ? cs : null;
    o.bins = +r.bins > 0 ? Math.round(+r.bins) : null; o.binWidth = +r.binWidth > 0 ? +r.binWidth : null;
    o.normal = !!r.normal; o.mean = !!r.mean;
  },
});

// ================================================================ table heatmap
export const HEAT_SCALES = {
  ...Object.fromEntries(Object.entries(V15.SCALES).map(([k, s]) => [k, s])),
  panas: { label: 'Kuning → Merah tua', stops: ['#fff5d6', '#fdbf6f', '#e8552f', '#8c1d18'] },
  'biru-merah': { label: 'Biru → Putih → Merah (divergen)', stops: ['#2f6db5', '#f5f5f5', '#c8382f'] },
  hijau: { label: 'Putih → Hijau tua', stops: ['#f5fbf5', '#7cc68a', '#1e6b3a'] },
  abu: { label: 'Putih → Abu (cetak hitam-putih)', stops: ['#ffffff', '#4a4a4a'] },
};
const nColsOf = (t) => Math.max(1, ...t.rows.map((r) => r.length));
/** 'r,c' → { bg, fill } of the heatmap of `t` (t.heat = { c0, c1, scale, ink: 'auto'|null, mid }). */
export function heatLooks(t, rows = t.rows) {
  const hm = t.heat; if (!hm) return null;
  const vals = V13.evalGrid(rows), nR = rows.length, nC = Math.max(1, ...rows.map((r) => r.length)), hd = t.header ?? 1;
  const c0 = Math.max(0, hm.c0 ?? 1), c1 = Math.min(nC - 1, hm.c1 ?? nC - 1);
  const body = []; for (let r = hd; r < nR; r++) if (r !== t.totalRow) body.push(r);
  const cells = [];
  for (const r of body) for (let c = c0; c <= c1; c++) { const s = String(vals[r]?.[c] ?? '').trim(); if (V12.isNum(s)) cells.push([r, c, V12.parseNum(s)]); }
  if (!cells.length) return null;
  let lo = Math.min(...cells.map((x) => x[2])), hi = Math.max(...cells.map((x) => x[2]));
  const stops = HEAT_SCALES[hm.scale]?.stops || hm.stops || HEAT_SCALES.panas.stops;
  const mid = Number.isFinite(+hm.mid) && hm.mid !== null && hm.mid !== '' ? +hm.mid : null;   // divergent scales centre on mid
  const out = new Map();
  for (const [r, c, v] of cells) {
    let u;
    if (mid != null) { const d = Math.max(hi - mid, mid - lo, 1e-12); u = 0.5 + (v - mid) / (2 * d); } else u = hi > lo ? (v - lo) / (hi - lo) : 1;
    const bg = V15.scaleColor(stops, u), o = { bg };
    if (hm.ink !== null) o.fill = luminance(bg) < 0.33 ? '#ffffff' : '#1d1d1f';
    out.set(`${r},${c}`, o);
  }
  return out;
}
{
  const pl = V12.tableHooks.looks;
  V12.tableHooks.looks = (t, rows) => { const a = pl?.(t, rows), b = heatLooks(t, rows); if (!a) return b; if (b) for (const [k, v] of b) a.set(k, { ...v, ...(a.get(k) || {}) }); return a; };
}
/** Heatmap on the selected tables: { c0, c1, scale, ink: 'auto'|null, mid } (column numbers 0-based or letters); null removes it. */
CMD.setHeatmap = (opts = {}) => {
  const gs = selTables(); if (!gs.length) { toast('Pilih tabel dulu'); return 0; }
  const col = (x) => (typeof x === 'string' && /^[A-Z]{1,3}$/i.test(x) ? V13.colIndex(x) : x == null || x === '' ? null : +x | 0);
  for (const g of gs) {
    if (opts === null) delete g.tbl.heat;
    else {
      const nC = nColsOf(g.tbl), hm = { scale: opts.scale || 'panas' };
      const c0 = col(opts.c0), c1 = col(opts.c1);
      hm.c0 = Math.max(0, Math.min(nC - 1, c0 ?? 1)); hm.c1 = Math.max(hm.c0, Math.min(nC - 1, c1 ?? nC - 1));
      if (opts.ink === null || opts.ink === false) hm.ink = null;
      if (opts.mid != null && opts.mid !== '' && Number.isFinite(+opts.mid)) hm.mid = +opts.mid;
      g.tbl.heat = hm;
    }
    V12.rebuildTable(g);
  }
  M.commit(opts === null ? 'Hapus Peta Panas' : 'Peta Panas'); emit('selection'); R.request();
  return gs.length;
};
CMD.clearHeatmap = () => CMD.setHeatmap(null);
CMD.heatmapDialog = async () => {
  const g = selTables()[0]; if (!g) { toast('Pilih tabel dulu'); return; }
  const t = g.tbl, nC = nColsOf(t), hm = t.heat || {};
  const opts = Array.from({ length: nC }, (_, c) => [String(c), `${V13.colName ? V13.colName(c) : c + 1} — ${String(t.rows[0]?.[c] ?? '').slice(0, 24)}`]);
  const r = await modal('Peta Panas Tabel', [
    { key: 'c0', label: 'Dari kolom', type: 'select', value: String(hm.c0 ?? Math.min(1, nC - 1)), options: opts },
    { key: 'c1', label: 'Sampai kolom', type: 'select', value: String(hm.c1 ?? nC - 1), options: opts },
    { key: 'scale', label: 'Skala warna', type: 'select', value: hm.scale || 'panas', options: Object.entries(HEAT_SCALES).map(([k, s]) => [k, s.label]) },
    { key: 'mid', label: 'Titik tengah (skala divergen; kosong = tidak ada)', type: 'text', value: hm.mid ?? '' },
    { key: 'ink', label: 'Warna teks menyesuaikan (putih di sel gelap)', type: 'check', value: hm.ink !== null },
  ], 'Terapkan');
  if (r) CMD.setHeatmap({ c0: +r.c0, c1: +r.c1, scale: r.scale, mid: r.mid, ink: r.ink ? 'auto' : null });
};

// ================================================================ chart styles
const STYLE_KEYS = ['colors', 'ink', 'grid', 'axis', 'size', 'legend', 'values'];
export const BUILTIN_STYLES = {
  Standar: { colors: null, ink: '#1d1d1f', grid: '#e1e5ea', axis: '#8a939c', size: 8, legend: true, values: false },
  'BLA Biru': { colors: ['#123a6b', '#1f6fd1', '#6aa5e8', '#a9c9f0', '#d4e4f7'], ink: '#14253a', grid: '#dfe7f1', axis: '#7f93ab' },
  Monokrom: { colors: ['#1d1d1f', '#5a5d63', '#8f9298', '#b9bbbf', '#dcdddf'], ink: '#1d1d1f', grid: '#e4e4e4', axis: '#7a7a7a' },
  Hangat: { colors: ['#b3261e', '#e8552f', '#f39c34', '#f7c948', '#8c5a3c'], ink: '#2a1d16', grid: '#efe5dc', axis: '#a08c7c' },
  Pastel: { colors: ['#8fb8de', '#f4b6a6', '#a8d5ba', '#f6d98b', '#c6b3e0'], ink: '#33363b', grid: '#ececec', axis: '#a2a6ab' },
};
const userStyles = () => (S.settings && S.settings.chartStyles) || {};
const persist = (patch) => { if (S.settings) Object.assign(S.settings, patch); if (!S.test) { try { window.bla.saveSettings(patch); } catch { /* */ } } };
export const listChartStyles = () => [...Object.keys(BUILTIN_STYLES).map((n) => ({ name: n, builtin: true })), ...Object.keys(userStyles()).map((n) => ({ name: n, builtin: false }))];
export const chartStyle = (name) => clone(userStyles()[name] || BUILTIN_STYLES[name] || null);
/** The style keys of a chart. */
export const styleOf = (chart) => Object.fromEntries(STYLE_KEYS.filter((k) => chart[k] !== undefined).map((k) => [k, clone(chart[k])]));
/** Saves the selected chart's look as a named style. */
CMD.saveChartStyle = (name) => {
  const g = selCharts()[0]; if (!g) { toast('Pilih grafik dulu'); return null; }
  name = String(name || '').trim(); if (!name) return null;
  if (BUILTIN_STYLES[name]) { toast('Nama dipakai gaya bawaan'); return null; }
  const st = styleOf({ ...V12.CHART_DEFAULTS, ...g.chart });
  persist({ chartStyles: { ...userStyles(), [name]: st } }); emit('chartstyles'); toast('Gaya grafik disimpan: ' + name);
  return st;
};
CMD.deleteChartStyle = (name) => {
  const u = { ...userStyles() }; if (!u[name]) return false;
  delete u[name]; const patch = { chartStyles: u };
  if (S.settings?.chartStyleDefault === name) patch.chartStyleDefault = null;
  persist(patch); emit('chartstyles'); return true;
};
/** Applies a style to the selected charts. */
CMD.applyChartStyle = (name) => {
  const st = chartStyle(name); if (!st) { toast('Gaya tidak ada: ' + name); return 0; }
  const full = { ...styleOf(V12.CHART_DEFAULTS), ...st };
  for (const g of selCharts()) g.chart.style = name;
  const n = CMD.setChart(full);
  return n;
};
/** The style new charts start with (null = Standar). */
CMD.setDefaultChartStyle = (name) => { persist({ chartStyleDefault: name && chartStyle(name) ? name : null }); emit('chartstyles'); };
{
  const ins = CMD.insertChart;
  CMD.insertChart = (opts = {}) => {
    const dn = S.settings?.chartStyleDefault, st = dn ? chartStyle(dn) : null;
    if (st) { const o = { ...opts }; for (const k of STYLE_KEYS) if (o[k] === undefined && st[k] !== undefined) o[k] = st[k]; const g = ins(o); if (g) g.chart.style = dn; return g; }
    return ins(opts);
  };
}
CMD.chartStyleDialog = async () => {
  const g = selCharts()[0];
  const names = listChartStyles().map((s) => [s.name, s.name + (s.builtin ? '' : ' (milik saya)')]);
  const r = await modal('Gaya Grafik', [
    { key: 'apply', label: 'Terapkan ke grafik terpilih', type: 'select', value: g?.chart.style || 'Standar', options: [['', '— jangan ubah —'], ...names] },
    { key: 'save', label: 'Simpan gaya grafik terpilih sebagai (nama baru)', type: 'text', value: '' },
    { key: 'def', label: 'Gaya untuk grafik baru', type: 'select', value: S.settings?.chartStyleDefault || '', options: [['', 'Standar'], ...names] },
    { key: 'del', label: 'Hapus gaya milik saya', type: 'select', value: '', options: [['', '— tidak —'], ...listChartStyles().filter((s) => !s.builtin).map((s) => [s.name, s.name])] },
  ], 'OK');
  if (!r) return;
  if (r.save && g) CMD.saveChartStyle(r.save);
  if (r.apply && g) CMD.applyChartStyle(r.apply);
  if ((r.def || null) !== (S.settings?.chartStyleDefault || null)) CMD.setDefaultChartStyle(r.def || null);
  if (r.del) CMD.deleteChartStyle(r.del);
};
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (c) {
      const sel = h('select', { title: 'Gaya grafik', onchange: (e) => { if (e.target.value) CMD.applyChartStyle(e.target.value); } },
        h('option', { value: '' }, 'Gaya…'), ...listChartStyles().map((s) => h('option', { value: s.name, selected: c.chart.style === s.name }, s.name)));
      b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } }, sel, btn('Kelola Gaya…', () => CMD.chartStyleDialog(), 'Simpan / hapus gaya, atur gaya default')));
    }
    if (t) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Peta Panas…', () => CMD.heatmapDialog(), 'Warnai blok angka dengan satu skala bersama'),
      ...(t.tbl.heat ? [btn('Hapus Peta Panas', () => CMD.clearHeatmap())] : [])));
  };
}

// ================================================================ external PDF/X validator
/** Split an argument template ("--x a {file}", quotes allowed) into args with {file} filled. */
export function toolArgs(tpl, file) {
  const out = []; const re = /"([^"]*)"|(\S+)/g; let m;
  while ((m = re.exec(String(tpl || '')))) out.push((m[1] ?? m[2]).split('{file}').join(file));
  if (!/\{file\}/.test(String(tpl || ''))) out.push(file);
  return out;
}
export const pdfxTool = () => (S.settings && S.settings.pdfxTool) || null;
/** tool = { exe, args, pass (regex on output; default exit code 0), name }. */
CMD.setPdfxTool = (tool) => { persist({ pdfxTool: tool && tool.exe ? { exe: tool.exe, args: tool.args || '{file}', pass: tool.pass || '', name: tool.name || '' } : null }); };
CMD.pdfxToolDialog = async () => {
  const t = pdfxTool() || {};
  const r = await modal('Alat Validasi PDF/X Luar', [
    { key: 'name', label: 'Nama (mis. pdfToolbox, PitStop)', type: 'text', value: t.name || '' },
    { key: 'exe', label: 'Program (.exe / .bat) — kosong = pilih file', type: 'text', value: t.exe || '' },
    { key: 'args', label: 'Argumen ({file} = PDF yang diperiksa)', type: 'text', value: t.args || '--profile "PDF/X-4" {file}' },
    { key: 'pass', label: 'Lulus bila keluaran cocok regex (kosong = kode keluar 0)', type: 'text', value: t.pass || '' },
  ], 'Simpan');
  if (!r) return;
  let exe = String(r.exe || '').trim();
  if (!exe) { exe = await window.bla.openAnyDialog?.({ filters: [{ name: 'Program', extensions: ['exe', 'bat', 'cmd'] }] }); if (!exe) return; }
  CMD.setPdfxTool({ exe, args: r.args, pass: r.pass, name: r.name });
  toast('Alat validasi disimpan');
};
/** Runs the external tool on a PDF (path; null = this document's print PDF, written to a temp file). */
CMD.validatePdfExternal = async (path = null, opts = {}) => {
  const tool = opts.tool || pdfxTool();
  if (!tool?.exe) { toast('Atur alat validasi luar dulu (Cetak › Atur Alat Validasi Luar…)'); return null; }
  let input = null;
  if (!path) { const { bytes } = await CMD.exportPrintPdf({ ...(opts.print || {}), bytesOnly: true }); input = bytes; }
  const res = await window.bla.runTool({ exe: tool.exe, args: toolArgs(tool.args || '{file}', '{file}'), file: path, input, timeout: opts.timeout || 120000 });
  const text = (res.stdout || '') + (res.stderr ? '\n' + res.stderr : '');
  let pass = res.code === 0 && !res.error;
  if (tool.pass) { try { pass = !res.error && new RegExp(tool.pass, 'i').test(text); } catch { /* bad regex: keep exit code */ } }
  const r = { pass, code: res.code, error: res.error || null, output: text.trim(), tool: tool.name || tool.exe.split(/[\\/]/).pop(), file: res.file || path };
  if (opts.show !== false) await modal(`Validasi luar (${r.tool}) — ${pass ? 'LULUS' : 'TIDAK LULUS'}`, [{ key: 'out', label: `Kode keluar ${r.code ?? '-'}${r.error ? ' · ' + r.error : ''}`, type: 'area', rows: 14, value: r.output || '(tanpa keluaran)' }]);
  return r;
};
CMD.validatePdfExternalFile = async () => {
  const p = await window.bla.openAnyDialog?.({ filters: [{ name: 'PDF', extensions: ['pdf'] }] }); if (!p) return null;
  return CMD.validatePdfExternal(p);
};

export { mix, STYLE_KEYS };
