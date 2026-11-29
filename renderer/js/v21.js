// v0.21: waterfall (air terjun), Pareto, radar and Gantt charts (Gantt straight from a schedule table with dates),
// saved table styles (your own next to the ready-made ones, default for new tables), and presets + a per-line report
// for the external validator (callas pdfToolbox / PitStop templates; BLA Vector only runs the tool).
import * as M from './model.js';
import * as G from './geom.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';
import * as V13 from './v13.js';
import * as V14 from './v14.js';
import * as V20 from './v20.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const clone = (x) => JSON.parse(JSON.stringify(x));
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const selCharts = () => S.sel.map(M.get).filter(V12.isChart);
const persist = (patch) => { if (S.settings) Object.assign(S.settings, patch); if (!S.test) { try { window.bla.saveSettings(patch); } catch { /* */ } } };
const darken = (c, k) => { const m = String(c).replace('#', ''); return '#' + [0, 2, 4].map((i) => Math.round(parseInt(m.slice(i, i + 2), 16) * (1 - k)).toString(16).padStart(2, '0')).join(''); };

// ================================================================ shared bits
function legendRow(ctx, items, bottom) {
  const { c, W, fs, txt, rect, mw } = ctx;
  if (!c.legend || items.length < 2) return bottom;
  const sw = fs * 0.8, gap = fs * 1.2, tw = items.reduce((s, [n]) => s + sw + 3 + mw(n) + gap, 0) - gap;
  let x = Math.max(0, (W - tw) / 2); const y = bottom - fs * 1.1;
  for (const [n, cc] of items) { rect(x, y, sw, sw, cc, 'legend'); txt(x + sw + 3, y + sw * 0.9, n, { part: 'legend' }); x += sw + 3 + mw(n) + gap; }
  return bottom - fs * 1.9;
}
const decOf = (step) => (step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));
/** Category labels under bands, shrunk to fit. */
function catLabels(ctx, labels, left, band, y) {
  const { fs, txt, mw } = ctx;
  labels.forEach((l, i) => { const s = String(l); txt(left + band * i + band / 2, y, s, { align: 'center', size: Math.min(fs, fs * band * 0.95 / Math.max(1, mw(s))), part: 'cat' }); });
}

// ================================================================ waterfall
const TOTAL_RE = /^\s*(total|jumlah|saldo|sub\s*-?total|grand\s*total|akhir|nilai\s+akhir)\b/i;
/** Steps of a waterfall: [{ label, v, from, to, kind: 'up'|'down'|'total' }]; a total shows the running sum. */
export function waterfallSteps(labels, values, totals = null) {
  let run = 0; const out = [];
  labels.forEach((l, i) => {
    const isTot = totals ? totals.includes(i) : i > 0 && TOTAL_RE.test(String(l)) && !/\bawal\b/i.test(String(l));   // "Saldo awal" is a start, not a total
    const v = Number.isFinite(values[i]) ? values[i] : 0;
    if (isTot) out.push({ label: l, v: run, from: 0, to: run, kind: 'total' });
    else { out.push({ label: l, v, from: run, to: run + v, kind: v < 0 ? 'down' : 'up' }); run += v; }
  });
  return out;
}
V12.chartBuilders.waterfall = (ctx) => {
  const { c, W, fs, kids, txt, lineP, mw, labels, series, unit } = ctx;
  const s0 = series[0] || { values: [] };
  const steps = waterfallSteps(labels, s0.values, c.totals || null);
  const cUp = c.colors?.[0] || '#3a9a5b', cDown = c.colors?.[1] || '#d04a3a', cTot = c.colors?.[2] || '#2b3a4a';
  const lv = steps.flatMap((s) => [s.from, s.to]);
  const ax = V12.niceTicks(Math.min(0, ...lv), Math.max(0, ...lv, 1e-9), 5, true);
  const dy = decOf(ax.step), yl = (v) => V12.fmtNum(v, dy) + unit;
  let bottom = legendRow(ctx, [['Naik', cUp], ['Turun', cDown], ['Total', cTot]], ctx.bottom);
  const top = ctx.top;
  if (c.yTitle) txt(2, top + fs * 0.9, c.yTitle, { weight: 700, part: 'axisTitle' });
  const plotTop = top + fs * (c.yTitle ? 1.9 : 0.8) + (c.values ? fs : 0), plotBottom = bottom - fs * 1.8;
  const left = Math.max(...ax.ticks.map((v) => mw(yl(v)))) + 6, right = W - 6;
  const Y = (v) => plotBottom - ((v - ax.min) / (ax.max - ax.min)) * (plotBottom - plotTop);
  for (const v of ax.ticks) { const p = Y(v); lineP([[left, p], [right, p]], c.grid, 0.4, 'grid'); txt(left - 4, p + fs * 0.35, yl(v), { align: 'right', fill: '#5a6068', part: 'tick' }); }
  const n = Math.max(1, steps.length), band = (right - left) / n, bw = band * 0.62;
  steps.forEach((s, i) => {
    const x = left + band * i + (band - bw) / 2, y0 = Y(Math.max(s.from, s.to)), y1 = Y(Math.min(s.from, s.to));
    const p = M.makePath(G.rectSubs(x, y0, bw, Math.max(0.3, y1 - y0)), { fill: s.kind === 'up' ? cUp : s.kind === 'down' ? cDown : cTot, stroke: null, sw: 0 });
    p.chartPart = s.kind; p.dataIndex = i; kids.push(p);
    if (i < n - 1) { const ln = lineP([[x + bw, Y(s.to)], [x + band, Y(s.to)]], '#8a939c', 0.5, 'connector'); ln.dash = [1.5, 1.2]; }
    if (c.values) {
      const t = s.kind === 'total' || i === 0 ? V12.fmtNum(s.v, Math.max(dy, 0)) : (s.v >= 0 ? '+' : '−') + V12.fmtNum(Math.abs(s.v), Math.max(dy, 0));
      txt(x + bw / 2, s.kind === 'down' ? y1 + fs * 1.05 : y0 - 2.5, t + unit, { align: 'center', size: fs * 0.9, part: 'value' });
    }
  });
  lineP([[left, plotTop], [left, plotBottom]], c.axis, 0.6, 'axis');
  lineP([[left, Y(0)], [right, Y(0)]], c.axis, 0.6, 'axis');
  catLabels(ctx, steps.map((s) => s.label), left, band, plotBottom + fs * 1.3);
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};

// ================================================================ pareto
/** Pareto order: [{ label, v, cum (0..100) }] largest first. */
export function paretoRows(labels, values) {
  const rows = labels.map((l, i) => ({ label: l, v: Number.isFinite(values[i]) ? Math.max(0, values[i]) : 0, i })).sort((a, b) => b.v - a.v || a.i - b.i);
  const tot = rows.reduce((s, r) => s + r.v, 0) || 1; let run = 0;
  return rows.map((r) => { run += r.v; return { label: r.label, v: r.v, cum: (run / tot) * 100 }; });
}
V12.chartBuilders.pareto = (ctx) => {
  const { c, W, fs, kids, txt, lineP, mw, labels, series, unit, col } = ctx;
  const rows = paretoRows(labels, (series[0] || { values: [] }).values);
  const ref = c.paretoRef === null || c.paretoRef === false ? null : Number.isFinite(+c.paretoRef) && c.paretoRef !== '' && c.paretoRef !== undefined ? +c.paretoRef : 80;
  const ax = V12.niceTicks(0, Math.max(1e-9, ...rows.map((r) => r.v)), 5, true);
  const dy = decOf(ax.step), yl = (v) => V12.fmtNum(v, dy) + unit;
  const cBar = col(0), cCum = c.colors?.[1] || '#d04a3a';
  let bottom = legendRow(ctx, [[(series[0]?.name) || 'Nilai', cBar], ['Kumulatif %', cCum]], ctx.bottom);
  const top = ctx.top;
  const plotTop = top + fs * 1.2 + (c.values ? fs : 0), plotBottom = bottom - fs * 1.8;
  const left = Math.max(...ax.ticks.map((v) => mw(yl(v)))) + 6, right = W - mw('100%') - 8;
  const Y = (v) => plotBottom - (v / ax.max) * (plotBottom - plotTop), Yp = (p) => plotBottom - (p / 100) * (plotBottom - plotTop);
  for (const v of ax.ticks) { const p = Y(v); lineP([[left, p], [right, p]], c.grid, 0.4, 'grid'); txt(left - 4, p + fs * 0.35, yl(v), { align: 'right', fill: '#5a6068', part: 'tick' }); }
  for (const p of [0, 20, 40, 60, 80, 100]) txt(right + 4, Yp(p) + fs * 0.35, p + '%', { fill: '#5a6068', part: 'tick2' });
  const n = Math.max(1, rows.length), band = (right - left) / n, bw = band * 0.72;
  let crossed = false;
  const pts = [];
  rows.forEach((r, i) => {
    const x = left + band * i + (band - bw) / 2, y = Y(r.v);
    const vital = !crossed; if (ref != null && r.cum >= ref - 1e-9) crossed = true;
    const p = M.makePath(G.rectSubs(x, y, bw, Math.max(0.2, plotBottom - y)), { fill: vital || ref == null ? cBar : V20.mix(cBar, 0.5), stroke: null, sw: 0 });
    p.chartPart = 'bar'; p.dataIndex = i; p.vital = vital; kids.push(p);
    if (c.values) txt(x + bw / 2, y - 2.5, V12.fmtNum(r.v, dy), { align: 'center', size: fs * 0.85, part: 'value' });
    pts.push([x + bw / 2, Yp(r.cum)]);
  });
  if (ref != null) { const ln = lineP([[left, Yp(ref)], [right, Yp(ref)]], '#8a939c', 0.6, 'ref'); ln.dash = [3, 2]; }
  lineP(pts, cCum, 1.2, 'cum');
  rows.forEach((r, i) => { const d = M.makePath(G.ellipseSubs(pts[i][0], pts[i][1], 1.4, 1.4), { fill: cCum, stroke: '#ffffff', sw: 0.4 }); d.chartPart = 'cumDot'; d.dataIndex = i; kids.push(d); });
  lineP([[left, plotTop], [left, plotBottom], [right, plotBottom], [right, plotTop]], c.axis, 0.6, 'axis');
  catLabels(ctx, rows.map((r) => r.label), left, band, plotBottom + fs * 1.3);
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};

// ================================================================ radar
V12.chartBuilders.radar = (ctx) => {
  const { c, W, H, fs, kids, txt, lineP, mw, labels, series, col } = ctx;
  const n = labels.length;
  const bottom = legendRow(ctx, series.map((s, i) => [s.name, col(i)]), ctx.bottom), top = ctx.top;
  if (n < 3) { txt(W / 2, (top + bottom) / 2, 'Radar perlu ≥ 3 kategori', { align: 'center', part: 'note' }); kids.push(ctx.frame()); return { kids, w: W, h: H }; }
  const vals = series.flatMap((s) => V12.seriesNums(s));
  const ax = V12.niceTicks(c.zero === false ? Math.min(...vals) : 0, Math.max(1e-9, ...vals), 4, c.zero !== false);
  const lw = Math.max(...labels.map((l) => mw(String(l)))) + 4;
  const cx = W / 2, cy = (top + bottom) / 2, rad = Math.max(5, Math.min(W / 2 - lw - 2, (bottom - top) / 2 - fs * 1.4));
  const ang = (i) => -Math.PI / 2 + (2 * Math.PI * i) / n;
  const P = (i, v) => { const k = Math.max(0, (v - ax.min) / (ax.max - ax.min)); return [cx + Math.cos(ang(i)) * rad * k, cy + Math.sin(ang(i)) * rad * k]; };
  for (const t of ax.ticks) { if (t === ax.min) continue; lineP(labels.map((_, i) => P(i, t)), c.grid, 0.5, 'ring', true); txt(cx + 2, P(0, t)[1] + fs * 0.35, V12.fmtNum(t, decOf(ax.step)), { size: fs * 0.8, fill: '#8a939c', part: 'tick' }); }
  labels.forEach((l, i) => {
    lineP([[cx, cy], P(i, ax.max)], c.grid, 0.5, 'spoke');
    const a = ang(i), x = cx + Math.cos(a) * (rad + 4), y = cy + Math.sin(a) * (rad + 4) + fs * 0.35 + Math.sin(a) * fs * 0.4;
    txt(x, y, String(l), { align: Math.abs(Math.cos(a)) < 0.2 ? 'center' : Math.cos(a) > 0 ? 'left' : 'right', part: 'cat' });
  });
  series.forEach((s, si) => {
    const pts = labels.map((_, i) => P(i, s.miss?.includes(i) || !Number.isFinite(s.values[i]) ? ax.min : s.values[i]));
    const a = lineP(pts, null, 0, 'area', true, col(si)); a.opacity = 0.18; a.seriesIndex = si;
    const ln = lineP(pts, col(si), 1.2, 'line', true); ln.seriesIndex = si;
    pts.forEach((p, i) => { if (s.miss?.includes(i)) return; const d = M.makePath(G.ellipseSubs(p[0], p[1], 1.3, 1.3), { fill: col(si), stroke: '#ffffff', sw: 0.3 }); d.chartPart = 'dot'; d.seriesIndex = si; d.dataIndex = i; kids.push(d); });
  });
  kids.push(ctx.frame());
  return { kids, w: W, h: H };
};

// ================================================================ gantt
const BULAN = ['jan', 'feb', 'mar', 'apr', 'mei', 'jun', 'jul', 'agu', 'sep', 'okt', 'nov', 'des'];
const BULAN_EN = { may: 4, aug: 7, oct: 9, dec: 11 };
const DAY = 86400000;
/** A date cell → UTC day number (days since 1970-01-01), or null. YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, '1 Des 2026'. */
export function parseDate(s) {
  if (s instanceof Date) return Math.floor(s.getTime() / DAY);
  const t = String(s ?? '').trim(); let y, m, d, k;
  if ((k = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) [y, m, d] = [+k[1], +k[2], +k[3]];
  else if ((k = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(t))) [d, m, y] = [+k[1], +k[2], +k[3] < 100 ? 2000 + +k[3] : +k[3]];
  else if ((k = /^(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4})$/i.exec(t))) { const b = k[2].toLowerCase(); const mi = BULAN.indexOf(b) >= 0 ? BULAN.indexOf(b) : BULAN_EN[b] ?? -1; if (mi < 0) return null; [d, m, y] = [+k[1], mi + 1, +k[3]]; }
  else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, m - 1, d); const back = new Date(ms); if (back.getUTCDate() !== d) return null;
  return Math.round(ms / DAY);
}
export const fmtDay = (n, withYear = false) => { const dt = new Date(n * DAY); return `${dt.getUTCDate()} ${BULAN[dt.getUTCMonth()][0].toUpperCase()}${BULAN[dt.getUTCMonth()].slice(1)}${withYear ? ' ' + dt.getUTCFullYear() : ''}`; };
const isoDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
/**
 * Schedule rows (first row = header) → { labels, start, end, prog, dateBase }.
 * Columns: task, start, end (inclusive) or duration (header with dur/lama/hari/minggu), optional progress (% / progres).
 * Dates become day offsets from the earliest start (dateBase = that day as YYYY-MM-DD); plain numbers stay as they are.
 */
export function ganttRows(rows) {
  const g = rows.map((r) => r.map((x) => String(x ?? '').trim())).filter((r) => r.some(Boolean));
  if (g.length < 2) return null;
  const head = g[0].map((x) => x.toLowerCase());
  const isDur = /dur|lama|hari|minggu|bulan|week|day/.test(head[2] || '');
  let pc = head.findIndex((x, i) => i >= 2 && /%|progres|progress|realisasi|capaian/.test(x));
  if (pc === 2 && !isDur && g.length > 1 && head.length > 3) pc = -1;
  const body = g.slice(1).filter((r) => r[0] && (r[1] || r[2]));
  const anyDate = body.some((r) => parseDate(r[1]) != null);
  const conv = (x) => (anyDate ? parseDate(x) : V12.isNum(x) ? V12.parseNum(x) : null);
  const items = [];
  for (const r of body) {
    const s = conv(r[1]); if (s == null) continue;
    let e;
    if (isDur) { const d = V12.parseNum(r[2]); e = s + (Number.isFinite(d) ? Math.max(0, d) : 0); }
    else { const x = conv(r[2]); e = x == null ? s : x + 1; }   // end column is inclusive
    if (!isDur && (!r[2] || conv(r[2]) === s) && /milestone|tonggak|\(m\)/i.test(r[0])) e = s;   // same-day task named milestone/tonggak = diamond
    const p = pc >= 0 ? V12.parseNum(r[pc]) : NaN;
    items.push({ label: r[0], s, e: Math.max(s, e), p: Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : null });
  }
  if (!items.length) return null;
  const base = anyDate ? Math.min(...items.map((x) => x.s)) : 0;
  return {
    labels: items.map((x) => x.label), start: items.map((x) => x.s - base), end: items.map((x) => x.e - base),
    prog: items.some((x) => x.p != null) ? items.map((x) => x.p ?? 0) : null, dateBase: anyDate ? isoDay(base) : null,
  };
}
const ganttGrid = (gr) => [['Tugas', 'Mulai', 'Selesai', ...(gr.prog ? ['Progres'] : [])], ...gr.labels.map((l, i) => [l, gr.start[i], gr.end[i], ...(gr.prog ? [gr.prog[i]] : [])])]
  .map((r) => r.map((x) => String(x).replace(/\t/g, ' ')).join('\t')).join('\n');
V12.chartBuilders.gantt = (ctx) => {
  const { c, W, fs, kids, txt, lineP, mw, labels, series, col } = ctx;
  const st = series[0]?.values || [], en = series[1]?.values || [], pr = series[2]?.values || null;
  const base = c.dateBase ? parseDate(c.dateBase) : null;
  const items = labels.map((l, i) => ({ l: String(l), s: st[i], e: Number.isFinite(en[i]) ? Math.max(st[i], en[i]) : st[i], p: pr ? pr[i] : null })).filter((x) => Number.isFinite(x.s));
  const lo = Math.min(0, ...items.map((x) => x.s)), hi = Math.max(lo + 1, ...items.map((x) => x.e));
  const top = ctx.top, bottom = ctx.bottom;
  const lw = Math.min(W * 0.4, Math.max(...items.map((x) => mw(x.l)), 10) + 8);
  const left = lw, right = W - 6 - (c.values ? mw('100%') + 3 : 0), axisY = top + fs * 1.6;
  const X = (v) => left + ((v - lo) / (hi - lo)) * (right - left);
  // time ticks
  let ticks = [];
  if (base != null) {
    const span = hi - lo, step = [1, 2, 7, 14, 28, 56, 91, 182].find((s) => span / s <= 10) || 365;
    const first = Math.ceil(lo / step) * step;
    // weekly steps start on Monday of the base week (1970-01-01 was a Thursday)
    const shift = step >= 7 && step < 28 ? ((4 + base) % 7 + 6) % 7 : 0;
    for (let v = first - shift; v <= hi + 1e-9; v += step) if (v >= lo - 1e-9) ticks.push([v, fmtDay(base + v)]);
    if (!ticks.length) ticks.push([lo, fmtDay(base + lo)]);
  } else { const ax = V12.niceTicks(lo, hi, 8, true); ticks = ax.ticks.filter((v) => v <= hi + 1e-9).map((v) => [v, V12.fmtNum(v, decOf(ax.step))]); }
  const rowH = Math.max(fs * 1.4, Math.min(fs * 2.6, (bottom - axisY - 2) / Math.max(1, items.length)));
  const plotBottom = axisY + rowH * items.length;
  for (const [v, s] of ticks) { const x = X(v); lineP([[x, axisY], [x, plotBottom]], c.grid, 0.4, 'grid'); txt(x + 1.5, axisY - fs * 0.45, s, { size: fs * 0.85, fill: '#5a6068', part: 'tick' }); }
  if (base != null && ticks.length) txt(right, top + fs * 0.5, String(new Date((base + lo) * DAY).getUTCFullYear()) + (new Date((base + hi) * DAY).getUTCFullYear() !== new Date((base + lo) * DAY).getUTCFullYear() ? '–' + new Date((base + hi) * DAY).getUTCFullYear() : ''), { size: fs * 0.8, align: 'right', fill: '#8a939c', part: 'year' });
  items.forEach((it, i) => {
    const y = axisY + rowH * i, cyy = y + rowH / 2;
    if (i % 2 === 1) { const z = M.makePath(G.rectSubs(0, y, right, rowH), { fill: '#f4f6f9', stroke: null, sw: 0 }); z.chartPart = 'zebra'; kids.splice(0, 0, z); }
    txt(2, cyy + fs * 0.35, it.l, { part: 'task' });
    const cc = c.pointColors?.[0]?.[i] || col(0);
    if (it.e - it.s < 1e-9) {   // milestone
      const r = rowH * 0.3, d = lineP([[X(it.s), cyy - r], [X(it.s) + r, cyy], [X(it.s), cyy + r], [X(it.s) - r, cyy]], null, 0, 'milestone', true, darken(cc, 0.25)); d.dataIndex = i;
      if (c.values) txt(X(it.s) + r + 2, cyy + fs * 0.35, base != null ? fmtDay(base + it.s) : V12.fmtNum(it.s, 2), { size: fs * 0.85, part: 'value' });
      return;
    }
    const bh = rowH * 0.56, x0 = X(it.s), x1 = X(it.e);
    const b = M.makePath(G.rectSubs(x0, cyy - bh / 2, Math.max(0.5, x1 - x0), bh), { fill: it.p != null ? V20.mix(cc, 0.45) : cc, stroke: null, sw: 0 }); b.chartPart = 'bar'; b.dataIndex = i; kids.push(b);
    if (it.p != null && it.p > 0) { const p = M.makePath(G.rectSubs(x0, cyy - bh / 2, Math.max(0.3, (x1 - x0) * it.p / 100), bh), { fill: cc, stroke: null, sw: 0 }); p.chartPart = 'progress'; p.dataIndex = i; kids.push(p); }
    if (c.values) {
      const d = it.e - it.s, s = it.p != null ? `${V12.fmtNum(it.p, 0)}%` : base != null ? `${V12.fmtNum(d, 0)} hr` : V12.fmtNum(d, 2);
      txt(x1 + 2, cyy + fs * 0.33, s, { size: fs * 0.85, fill: '#3b3f45', part: 'value' });
    }
  });
  lineP([[left, axisY], [right, axisY]], c.axis, 0.6, 'axis');
  lineP([[left, axisY], [left, plotBottom]], c.axis, 0.6, 'axis');
  const today = c.today == null || c.today === '' ? null : base != null ? (parseDate(c.today) ?? null) - base : +c.today;
  if (today != null && Number.isFinite(today) && today >= lo && today <= hi) {
    const ln = lineP([[X(today), axisY - 1], [X(today), plotBottom]], '#d04a3a', 0.9, 'today'); ln.dash = [2, 1.5];
    txt(X(today), plotBottom + fs * 1.1, base != null ? 'Hari ini ' + fmtDay(base + today) : 'Saat ini', { align: 'center', size: fs * 0.8, fill: '#d04a3a', part: 'today' });
  }
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};
/** Gantt chart from a schedule (text / rows): see ganttRows. opts as insertChart plus today. */
CMD.insertGantt = (opts = {}) => {
  const rows = opts.rows || (typeof opts.data === 'string' ? opts.data.split(/\r?\n/).map((l) => l.split(/\t|;(?=[^;]*$)|;/)) : null);
  const gr = rows && ganttRows(rows); if (!gr) { toast('Jadwal tidak terbaca (kolom: tugas, mulai, selesai/durasi, progres)'); return null; }
  const o = { ...opts, type: 'gantt', data: ganttGrid(gr), dateBase: gr.dateBase || null };
  delete o.rows;
  if (o.h === undefined) o.h = Math.max(45 * MM, (gr.labels.length * 7 + 22) * MM * 0.9);
  if (o.legend === undefined) o.legend = false;
  return CMD.insertChart(o);
};
/** Gantt from the selected table (its shown values), placed under it. */
CMD.ganttFromTable = (opts = {}) => {
  const g = selTables()[0]; if (!g) { toast('Pilih tabel jadwal dulu'); return null; }
  const rows = V12.shownGrid(g.tbl.rows, g.tbl).map((r) => r.map((x) => String(x ?? '')));
  const b = M.objBox(g);
  const w = opts.w || Math.max(120 * MM, b[2] - b[0]);
  const ch = CMD.insertGantt({ title: opts.title ?? 'Jadwal', ...opts, rows, w });
  if (ch) { const cb = M.objBox(ch); M.transformObj(ch, G.tr(b[0] - cb[0], b[3] + 6 * MM - cb[1])); M.commit('Gantt dari Tabel'); R.request(); }
  return ch;
};
CMD.ganttDialog = async () => {
  const t = selTables()[0];
  const r = await modal('Gantt dari Jadwal', [
    ...(t ? [] : [{ key: 'data', label: 'Jadwal (tempel dari Excel: Tugas, Mulai, Selesai/Durasi, Progres %)', type: 'area', rows: 8, value: 'Tugas\tMulai\tSelesai\tProgres\nPersiapan\t01/12/2026\t05/12/2026\t100\nGalian\t06/12/2026\t15/12/2026\t60\nPondasi\t12/12/2026\t28/12/2026\t0' }]),
    { key: 'title', label: 'Judul', type: 'text', value: 'Jadwal Pekerjaan' },
    { key: 'today', label: 'Garis hari ini (tanggal; kosong = tidak ada)', type: 'text', value: '' },
    { key: 'values', label: 'Tampilkan durasi / progres', type: 'check', value: true },
  ], 'Buat');
  if (!r) return;
  if (t) CMD.ganttFromTable({ title: r.title, today: r.today || null, values: r.values });
  else CMD.insertGantt({ data: r.data, title: r.title, today: r.today || null, values: r.values });
};

V12.CHART_TYPES.push(['waterfall', 'Air terjun'], ['pareto', 'Pareto'], ['radar', 'Radar'], ['gantt', 'Gantt (jadwal)']);
V12.CHART_KEYS.push('totals', 'paretoRef', 'dateBase', 'today');
V12.chartFormHooks.push({
  fields: (c) => [
    { key: 'paretoRef', label: 'Pareto: garis acuan % (kosong = tanpa)', type: 'text', value: c.paretoRef === null ? '' : c.paretoRef ?? 80 },
    { key: 'today', label: 'Gantt: garis hari ini (tanggal / angka)', type: 'text', value: c.today ?? '' },
  ],
  read: (r, o) => {
    const pr = String(r.paretoRef ?? '').trim(); o.paretoRef = pr === '' ? null : Number.isFinite(+pr) ? +pr : 80;
    o.today = String(r.today ?? '').trim() || null;
  },
});

// ================================================================ saved table styles
export const BUILTIN_TABLE_STYLES = new Set(Object.keys(V14.TABLE_STYLES));
const TSTYLE_KEYS = ['headFill', 'headInk', 'zebraFill', 'bodyFill', 'ink', 'line', 'border', 'zebra', 'totalFill', 'totalInk', 'size', 'pad'];
const userTableStyles = () => (S.settings && S.settings.tableStyles) || {};
const keyOf = (name) => String(name || '').trim().toLowerCase();
/** Puts your saved styles into the ready-made list (the panel swatches and CMD.tableStyle use it). */
export function syncTableStyles() {
  for (const k of Object.keys(V14.TABLE_STYLES)) if (!BUILTIN_TABLE_STYLES.has(k) && !userTableStyles()[k]) delete V14.TABLE_STYLES[k];
  for (const [k, st] of Object.entries(userTableStyles())) if (!BUILTIN_TABLE_STYLES.has(k)) V14.TABLE_STYLES[k] = clone(st);
}
export const listTableStyles = () => { syncTableStyles(); return Object.entries(V14.TABLE_STYLES).map(([k, s]) => ({ key: k, label: s.label || k, builtin: BUILTIN_TABLE_STYLES.has(k) })); };
/** Saves the selected table's look (colours, borders, zebra, size) as a named style. */
CMD.saveTableStyle = (name) => {
  const g = selTables()[0]; if (!g) { toast('Pilih tabel dulu'); return null; }
  const k = keyOf(name); if (!k) return null;
  if (BUILTIN_TABLE_STYLES.has(k)) { toast('Nama dipakai gaya bawaan'); return null; }
  const t = { ...V12.TABLE_DEFAULTS, ...g.tbl };
  const st = { label: String(name).trim(), ...Object.fromEntries(TSTYLE_KEYS.map((x) => [x, t[x] ?? null])) };
  // total row colours come from its cell styles
  if (t.totalRow != null) { const cs = Object.entries(t.cellStyle || {}).find(([kk]) => +kk.split(',')[0] === t.totalRow)?.[1]; if (cs) { st.totalFill = cs.bg || null; st.totalInk = cs.fill || null; } }
  persist({ tableStyles: { ...userTableStyles(), [k]: st } }); syncTableStyles(); emit('selection'); toast('Gaya tabel disimpan: ' + st.label);
  return st;
};
CMD.deleteTableStyle = (name) => {
  const k = keyOf(name), u = { ...userTableStyles() }; if (!u[k]) return false;
  delete u[k]; const patch = { tableStyles: u };
  if (S.settings?.tableStyleDefault === k) patch.tableStyleDefault = null;
  persist(patch); syncTableStyles(); emit('selection'); return true;
};
CMD.setDefaultTableStyle = (name) => { syncTableStyles(); const k = keyOf(name); persist({ tableStyleDefault: k && V14.TABLE_STYLES[k] ? k : null }); };
{
  const ts = CMD.tableStyle;
  CMD.tableStyle = (name = 'biru') => {
    syncTableStyles();
    const n = ts(name); const st = V14.TABLE_STYLES[keyOf(name)];
    if (n && st && (st.size || st.pad)) { for (const g of selTables()) { if (st.size) g.tbl.size = st.size; if (st.pad) g.tbl.pad = st.pad; V12.rebuildTable(g); } M.commit('Gaya Tabel'); R.request(); }
    return n;
  };
  const ins = CMD.insertTable;
  CMD.insertTable = (opts = {}) => {
    const g = ins(opts); const dn = S.settings?.tableStyleDefault;
    if (g && dn && !opts.noStyle && opts.headFill === undefined) { syncTableStyles(); if (V14.TABLE_STYLES[dn]) { const keep = S.sel; S.sel = [g.id]; CMD.tableStyle(dn); S.sel = keep; } }
    return g;
  };
}
CMD.tableStylesDialog = async () => {
  const g = selTables()[0];
  const all = listTableStyles();
  const r = await modal('Gaya Tabel Saya', [
    { key: 'apply', label: 'Terapkan ke tabel terpilih', type: 'select', value: g?.tbl.style || '', options: [['', '— jangan ubah —'], ...all.map((s) => [s.key, s.label + (s.builtin ? '' : ' (milik saya)')])] },
    { key: 'save', label: 'Simpan gaya tabel terpilih sebagai (nama baru)', type: 'text', value: '' },
    { key: 'def', label: 'Gaya untuk tabel baru', type: 'select', value: S.settings?.tableStyleDefault || '', options: [['', 'Biasa (bawaan)'], ...all.map((s) => [s.key, s.label])] },
    { key: 'del', label: 'Hapus gaya milik saya', type: 'select', value: '', options: [['', '— tidak —'], ...all.filter((s) => !s.builtin).map((s) => [s.key, s.label])] },
  ], 'OK');
  if (!r) return;
  if (r.save && g) CMD.saveTableStyle(r.save);
  if (r.apply && g) CMD.tableStyle(r.apply);
  if ((r.def || null) !== (S.settings?.tableStyleDefault || null)) CMD.setDefaultTableStyle(r.def || null);
  if (r.del) CMD.deleteTableStyle(r.del);
};
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    syncTableStyles();
    prev?.(b, t, c, btn);
    if (t) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Gaya Saya…', () => CMD.tableStylesDialog(), 'Simpan / hapus gaya tabel, atur gaya default'),
      btn('Gantt…', () => CMD.ganttDialog(), 'Buat grafik Gantt dari tabel jadwal ini')));
  };
}

// ================================================================ external validator: presets + report
/** Templates only: check the tool's own manual for the exact arguments of your version. */
export const PDFX_PRESETS = {
  pdftoolbox: { name: 'callas pdfToolbox CLI', find: ['pdfToolbox.exe'], args: '{profile} {file}', profile: '', pass: '', okCodes: '0', note: 'Profil .kfpx (mis. PDF/X-4) dari pdfToolbox.' },
  pitstop: { name: 'PitStop Server CLI', find: ['PitStopServerCLI.exe', 'PitStop Server CLI.exe'], args: '-input {file} -profile {profile}', profile: '', pass: '', okCodes: '0', note: 'Profil preflight .ppp dari PitStop.' },
  custom: { name: 'Alat lain', find: [], args: '{file}', profile: '', pass: '', okCodes: '0', note: '' },
};
/** Output lines → { items: [{ level, text }], errors, warnings }. */
export function parseToolReport(text) {
  const items = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const sev = /severity\s*=\s*"(\w+)"/i.exec(line)?.[1]?.toLowerCase();
    let level = null;
    if (sev) level = /err|fail|fatal/.test(sev) ? 'error' : /warn/.test(sev) ? 'warning' : 'info';
    else if (/\b(error|errors|fail(ed|ure)?|fatal|gagal|galat|fehler|kesalahan)\b|✗/i.test(line) && !/\b0\s+(error|errors|gagal|kesalahan)\b|no errors|tanpa (galat|kesalahan)/i.test(line)) level = 'error';
    else if (/\b(warn(ing|ings)?|peringatan|warnung)\b|⚠/i.test(line) && !/\b0\s+(warning|warnings|peringatan)\b/i.test(line)) level = 'warning';
    if (level) items.push({ level, text: line.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240) });
  }
  return { items, errors: items.filter((x) => x.level === 'error').length, warnings: items.filter((x) => x.level === 'warning').length };
}
const quoteArg = (s) => (/\s/.test(s) ? `"${s}"` : s);
/** Applies a preset; finds the program in Program Files when possible. Returns the saved tool or null. */
CMD.applyPdfxPreset = async (key, over = {}) => {
  const p = PDFX_PRESETS[key]; if (!p) return null;
  let exe = over.exe || null;
  if (!exe && p.find.length && window.bla.findTool) { const f = await window.bla.findTool(p.find); exe = f?.[0] || null; }
  if (!exe) { toast(`${p.name} tidak ditemukan — isi lokasi programnya`); return null; }
  const tool = { name: over.name || p.name, exe, args: over.args || p.args, profile: over.profile ?? p.profile, pass: over.pass ?? p.pass, okCodes: over.okCodes ?? p.okCodes, preset: key };
  CMD.setPdfxTool(tool);
  if (S.settings?.pdfxTool) Object.assign(S.settings.pdfxTool, { profile: tool.profile, okCodes: tool.okCodes, preset: key });
  persist({ pdfxTool: { ...S.settings.pdfxTool } });
  return S.settings.pdfxTool;
};
CMD.pdfxPresetDialog = async () => {
  const t = V20.pdfxTool() || {};
  const r = await modal('Preset Alat Validasi Luar', [
    { key: 'preset', label: 'Alat', type: 'select', value: t.preset || 'pdftoolbox', options: Object.entries(PDFX_PRESETS).map(([k, p]) => [k, p.name]) },
    { key: 'exe', label: 'Lokasi program (kosong = cari di Program Files)', type: 'text', value: t.exe || '' },
    { key: 'profile', label: 'File profil ({profile}), mis. PDF-X-4.kfpx / .ppp', type: 'text', value: t.profile || '' },
    { key: 'okCodes', label: 'Kode keluar yang dihitung lulus (pisah koma)', type: 'text', value: t.okCodes || '0' },
    { key: 'pass', label: 'Atau lulus bila keluaran cocok regex (kosong = pakai kode keluar)', type: 'text', value: t.pass || '' },
  ], 'Simpan');
  if (!r) return;
  const res = await CMD.applyPdfxPreset(r.preset, { exe: String(r.exe || '').trim() || null, profile: String(r.profile || '').trim(), okCodes: r.okCodes, pass: r.pass });
  if (res) toast('Alat validasi: ' + res.name + ' — templat argumen bisa berbeda per versi, cek manual alatnya');
};
{
  const run = CMD.validatePdfExternal;
  CMD.validatePdfExternal = async (path = null, opts = {}) => {
    const tool0 = opts.tool || V20.pdfxTool();
    if (!tool0?.exe) return run(path, opts);
    const tool = { ...tool0, args: String(tool0.args || '{file}').split('{profile}').join(tool0.profile ? quoteArg(tool0.profile) : '') };
    const r = await run(path, { ...opts, tool, show: false });
    if (!r) return r;
    if (!tool.pass && tool.okCodes) { const ok = String(tool.okCodes).split(/[\s,;]+/).filter(Boolean).map(Number); r.pass = !r.error && ok.includes(r.code); }
    r.report = parseToolReport(r.output);
    if (opts.show !== false) {
      const rp = r.report, head = `Kode keluar ${r.code ?? '-'}${r.error ? ' · ' + r.error : ''} · ${rp.errors} galat · ${rp.warnings} peringatan`;
      const list = rp.items.length ? rp.items.map((x) => (x.level === 'error' ? '✗ ' : '⚠ ') + x.text).join('\n') + '\n\n— keluaran lengkap —\n' : '';
      await modal(`Validasi luar (${r.tool}) — ${r.pass ? 'LULUS' : 'TIDAK LULUS'}`, [{ key: 'out', label: head, type: 'area', rows: 16, value: list + (r.output || '(tanpa keluaran)') }]);
    }
    return r;
  };
}

export { ganttGrid };
