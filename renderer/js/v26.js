// BLA Vector 0.26 — schedule analysis & risk: network diagram (PDM, activity on node with ES/EF/LS/LF/float), Monte
// Carlo / PERT risk (finish distribution P50/P80/P90, chance of meeting a date, criticality index), weekly progress
// history (realisation line on the S-curve, log table), earned-schedule forecast (v25 weeklyFigures) and an N-week
// look-ahead table that follows its schedule.
import * as M from './model.js';
import * as G from './geom.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';
import * as V16 from './v16.js';
import * as V21 from './v21.js';
import * as V22 from './v22.js';
import * as V25 from './v25.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const DAY = 86400000;
const isoDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const dmy = (n) => { const d = new Date(n * DAY); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };
const ddmm = (n) => { const d = new Date(n * DAY); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const r2 = (v) => Math.round(v * 100) / 100;
const f2 = (v) => (r2(v) + 0).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f1 = (v) => (Math.round(v * 10) / 10 + 0).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const baseOf = (p) => (p?.dateBase ? V21.parseDate(p.dateBase) : null);
const rowsOf = (opts) => opts.rows || (typeof opts.data === 'string' ? V22.textRows(opts.data) : Array.isArray(opts.data) ? opts.data : null);
const srcRows = (t) => { const key = V16.tableKey(t), gs = V16.sourceTables(key); return { key, gs: gs.length ? gs : [t], rows: V22.tableRows(gs.length ? gs : [t]) }; };
const todayAbs = (s) => (s != null && s !== '' ? V21.parseDate(s) : Math.floor(Date.now() / DAY));
const RED = '#d04a3a', INK = '#3c4148', GREY = '#5a6068';
const CRIT_BG = '#f6d5d0', BAR_BG = '#cfe0f3';

V12.CHART_KEYS.push('net', 'history');

// ================================================================ A. network diagram (PDM)
/** Schedule plan → network data for the 'network' chart: nodes (layer = longest predecessor chain) and links. */
export function networkOf(p) {
  const n = p.labels.length, preds = p.deps || p.labels.map(() => []);
  const layer = new Array(n).fill(-1);
  if (p.hasDeps) {
    const lay = (i, seen) => {
      if (layer[i] >= 0) return layer[i];
      if (seen.has(i)) return 0;
      seen.add(i); let L = 0;
      for (const j of preds[i]) L = Math.max(L, lay(j, seen) + 1);
      seen.delete(i); return (layer[i] = L);
    };
    for (let i = 0; i < n; i++) lay(i, new Set());
  } else {
    const ss = [...new Set(p.start)].sort((a, b) => a - b);
    p.start.forEach((s, i) => { layer[i] = ss.indexOf(s); });
  }
  const nL = Math.max(...layer) + 1, cols = Array.from({ length: nL }, () => []);
  layer.forEach((L, i) => cols[L].push(i));
  const pos = new Array(n).fill(0);
  cols.forEach((c) => { c.sort((a, b) => p.start[a] - p.start[b] || a - b); c.forEach((i, k) => { pos[i] = k; }); });
  // barycentre sweeps: a node sits near the average row of its predecessors
  for (let sweep = 0; sweep < 3; sweep++) {
    for (let L = 1; L < nL; L++) {
      const bc = (i) => (preds[i].length ? preds[i].reduce((a, j) => a + pos[j], 0) / preds[i].length : pos[i]);
      const key = new Map(cols[L].map((i) => [i, bc(i)]));
      cols[L].sort((a, b) => key.get(a) - key.get(b) || p.start[a] - p.start[b]); cols[L].forEach((i, k) => { pos[i] = k; });
    }
  }
  const ef = p.labels.map((_, i) => (p.dur[i] > 0 ? Math.ceil(p.end[i] - 1e-9) - 1 : p.start[i]));
  const nodes = p.labels.map((label, i) => ({
    no: p.nos[i], label, dur: r2(p.dur[i]), es: p.start[i], ef: ef[i], ls: r2(p.start[i] + p.float[i]), lf: r2(ef[i] + p.float[i]),
    float: r2(p.float[i]), crit: !!p.critical[i], layer: layer[i], pos: pos[i],
  }));
  const links = [];
  preds.forEach((ps, i) => ps.forEach((j, k) => links.push([j, i, p.types?.[i]?.[k] || 'FS', r2(p.lags?.[i]?.[k] || 0), !!(p.critical[i] && p.critical[j])])));
  const counts = cols.map((c) => c.length);
  return { nodes, links, counts, dateBase: p.dateBase || null, finish: p.finish };
}
/** Critical chain as text, e.g. "1 → 2 → 4". */
export function criticalChain(net) {
  const crit = net.nodes.map((x, i) => (x.crit ? i : -1)).filter((i) => i >= 0);
  if (!crit.length) return '';
  crit.sort((a, b) => net.nodes[a].es - net.nodes[b].es || net.nodes[a].layer - net.nodes[b].layer);
  return crit.map((i) => net.nodes[i].no).join(' → ');
}
const NW = 46 * MM, NH = 20 * MM, GX = 14 * MM, GY = 7 * MM, PAD = 3 * MM;
/** Natural size (pt) of the node area. */
export function networkSize(net) {
  const nL = net.counts.length, rows = Math.max(1, ...net.counts);
  return { w: PAD * 2 + nL * NW + (nL - 1) * GX, h: PAD * 2 + rows * NH + (rows - 1) * GY, rows };
}
V12.chartBuilders.network = (ctx) => {
  const { c, W, H, fs, kids, txt, lineP, mw, top, bottom } = ctx;
  const net = c.net;
  if (!net?.nodes?.length) { kids.push(ctx.frame()); return { kids, w: W, h: H }; }
  const sz = networkSize(net);
  const k = Math.max(0.05, Math.min(W / sz.w, (bottom - top) / sz.h, 1.6));
  const ox = (W - sz.w * k) / 2, oy = top + Math.max(0, (bottom - top - sz.h * k) / 2);
  const base = net.dateBase ? V21.parseDate(net.dateBase) : null;
  const nf = (v) => (base != null ? ddmm(base + v) : V12.fmtNum(v, 1));
  const box = (i) => {
    const nd = net.nodes[i], cnt = net.counts[nd.layer];
    const x = ox + (PAD + nd.layer * (NW + GX)) * k;
    const y = oy + (PAD + (nd.pos + (sz.rows - cnt) / 2) * (NH + GY)) * k;
    return [x, y, NW * k, NH * k];
  };
  const tfs = Math.max(2, NH * k * 0.15), sfs = tfs * 0.82;
  // links first (under the boxes)
  for (const [a, b, type, lag, crit] of net.links) {
    const [xa, ya, wa, ha] = box(a), [xb, yb, , hb] = box(b);
    const y1 = ya + ha / 2, y2 = yb + hb / 2, x1 = xa + wa, x2 = xb, xm = x2 - GX * k * 0.5;
    const cc = crit ? RED : '#7d858e', sw = crit ? 0.9 : 0.55;
    const pts = Math.abs(y1 - y2) < 1e-6 ? [[x1, y1], [x2 - 1.6 * k * MM, y2]] : [[x1, y1], [xm, y1], [xm, y2], [x2 - 1.6 * k * MM, y2]];
    const ln = lineP(pts, cc, sw, 'link'); ln.dataIndex = b;
    const ah = 1.6 * k * MM;
    lineP([[x2, y2], [x2 - ah, y2 - ah * 0.5], [x2 - ah, y2 + ah * 0.5]], null, 0, 'linkHead', true, cc);
    if (type !== 'FS' || lag) txt(xm + 1, y2 - 1, `${type !== 'FS' ? type : ''}${lag ? (lag > 0 ? '+' : '−') + V12.fmtNum(Math.abs(lag), 1) : ''}`, { size: sfs * 0.9, fill: cc, part: 'linkLabel' });
  }
  net.nodes.forEach((nd, i) => {
    const [x, y, w, hh] = box(i);
    const stroke = nd.crit ? RED : INK;
    const bx = lineP([[x, y], [x + w, y], [x + w, y + hh], [x, y + hh]], stroke, nd.crit ? 1 : 0.6, 'node', true, nd.crit ? '#fdeeec' : '#ffffff'); bx.dataIndex = i;
    const y1 = y + hh * 0.3, y2 = y + hh * 0.7;
    lineP([[x, y1], [x + w, y1]], stroke, 0.35, 'nodeLine'); lineP([[x, y2], [x + w, y2]], stroke, 0.35, 'nodeLine');
    for (const f of [1 / 3, 2 / 3]) { lineP([[x + w * f, y], [x + w * f, y1]], stroke, 0.35, 'nodeLine'); lineP([[x + w * f, y2], [x + w * f, y + hh]], stroke, 0.35, 'nodeLine'); }
    const cell = (col, yy, s, o = {}) => txt(x + w * (col + 0.5) / 3, yy, s, { align: 'center', size: sfs, fill: GREY, ...o });
    const ty = y + hh * 0.15 + sfs * 0.35, by = y + hh * 0.85 + sfs * 0.35;
    cell(0, ty, nf(nd.es), { part: 'es' }); cell(1, ty, V12.fmtNum(nd.dur, 1) + ' hr', { part: 'dur', fill: INK, weight: 700 }); cell(2, ty, nf(nd.ef), { part: 'ef' });
    cell(0, by, nf(nd.ls), { part: 'ls' }); cell(1, by, 'F ' + V12.fmtNum(nd.float, 1), { part: 'float', fill: nd.crit ? RED : nd.float > 0 ? '#2e7d4f' : GREY, weight: 700 }); cell(2, by, nf(nd.lf), { part: 'lf' });
    let s = `${nd.no}. ${nd.label}`;
    const maxW = w - 3;
    if (mw(s, { size: tfs, weight: 700 }) > maxW) { while (s.length > 2 && mw(s + '…', { size: tfs, weight: 700 }) > maxW) s = s.slice(0, -1); s += '…'; }
    txt(x + w / 2, y + hh / 2 + tfs * 0.35, s, { align: 'center', size: tfs, weight: 700, fill: nd.crit ? RED : '#1d1d1f', part: 'nodeName' });
  });
  void fs;
  kids.push(ctx.frame());
  return { kids, w: W, h: H };
};
const netNote = (net) => {
  const base = net.dateBase ? V21.parseDate(net.dateBase) : null;
  const chain = criticalChain(net);
  return `Kotak: Mulai awal | Durasi | Selesai awal — Mulai akhir | Float | Selesai akhir` + (chain ? ` · Jalur kritis ${chain}` : '') + ` · selesai ${base != null ? dmy(base + Math.ceil(net.finish - 1e-9) - 1) : 'hari ' + V12.fmtNum(net.finish, 1)}`;
};
V22.SCHED_KINDS.network = (rows) => { const p = V22.planOf(rows); if (!p) return null; const net = networkOf(p); return { net, note: netNote(net) }; };
/** Natural chart size for a network (title + note + nodes). */
const netChartSize = (net, size = V12.CHART_DEFAULTS.size, title = true) => { const sz = networkSize(net); return { w: Math.max(80 * MM, sz.w + 4), h: sz.h + 4 + (title ? size * 2.3 : 0) + size * 1.5 }; };
/** Network diagram (PDM) from a schedule: opts.rows / opts.data. */
CMD.insertNetwork = (opts = {}) => {
  const rows = rowsOf(opts), p = rows && V22.planOf(rows);
  if (!p) { toast('Jadwal tidak terbaca (kolom: pekerjaan, mulai, durasi, pendahulu)'); return null; }
  V22.warnPlan(p);
  const net = networkOf(p), sz = netChartSize(net, opts.size, opts.title !== '');
  const o = { title: 'Diagram Jaringan (PDM)', legend: false, ...opts, type: 'network', data: { labels: p.labels, series: [{ name: 'Durasi', values: p.dur }] }, net, note: opts.note ?? netNote(net) };
  if (o.w === undefined) o.w = sz.w;
  if (o.h === undefined) o.h = sz.h;
  delete o.rows;
  return CMD.insertChart(o);
};
CMD.networkFromTable = (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const p = V22.planOf(srcRows(t).rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const sz = netChartSize(networkOf(p), opts.size);
  return V22.fromTable('network', CMD.insertNetwork, 'Diagram Jaringan', { w: sz.w, h: sz.h, ...opts });
};
export const SAMPLE = 'No\tPekerjaan\tMulai\tDurasi\tOptimis\tPesimis\tPendahulu\tBobot\tProgres\n1\tPersiapan\t07/12/2026\t5\t4\t7\t\t5\t100\n2\tGalian\t\t10\t8\t15\t1\t15\t60\n3\tPondasi\t\t14\t12\t21\t2\t30\t10\n4\tSloof\t\t7\t6\t10\t3\t20\t0\n5\tUtilitas\t\t6\t5\t12\t2SS+3\t10\t0\n6\tSerah terima (m)\t\t0\t0\t0\t4,5\t0\t0';
CMD.networkDialog = async () => {
  if (selTables()[0]) return CMD.networkFromTable();
  const r = await modal('Diagram Jaringan (PDM)', [{ key: 'data', label: 'Jadwal (No, Pekerjaan, Mulai, Durasi, Pendahulu)', type: 'area', rows: 8, value: SAMPLE }], 'Buat');
  return r ? CMD.insertNetwork({ data: r.data }) : null;
};

// ================================================================ B. Monte Carlo / PERT risk
/** Seeded random numbers in [0, 1) (mulberry32): same seed → same analysis. */
export function rng(seed = 1) {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const normal = (u) => { let x; do x = u(); while (x <= 1e-12); return Math.sqrt(-2 * Math.log(x)) * Math.cos(2 * Math.PI * u()); };
/** Standard normal CDF (Abramowitz–Stegun 7.1.26). */
export function phi(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
function gamma(a, u) {
  if (a < 1) return gamma(a + 1, u) * Math.pow(Math.max(1e-12, u()), 1 / a);
  const d = a - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do { x = normal(u); v = 1 + c * x; } while (v <= 0);
    v = v * v * v; const U = Math.max(1e-12, u());
    if (U < 1 - 0.0331 * x ** 4 || Math.log(U) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
/** Beta-PERT sample between a (optimistic) and b (pessimistic) with mode m. */
export function samplePert(a, m, b, u, lambda = 4) {
  if (!(b > a)) return m;
  const x = gamma(1 + (lambda * (m - a)) / (b - a), u), y = gamma(1 + (lambda * (b - m)) / (b - a), u);
  return a + ((b - a) * x) / (x + y);
}
/** Triangular sample. */
export function sampleTri(a, m, b, u) {
  if (!(b > a)) return m;
  const r = u(), f = (m - a) / (b - a);
  return r < f ? a + Math.sqrt(r * (b - a) * (m - a)) : b - Math.sqrt((1 - r) * (b - a) * (b - m));
}
/** PERT mean and standard deviation of one estimate. */
export const pertStats = (a, m, b) => ({ mean: (a + 4 * m + b) / 6, sd: (b - a) / 6 });
/** "10,30" / "10/30" / "20" → [lower %, upper %]. */
export function parseSpread(s) {
  if (Array.isArray(s)) return s.map(Number);
  const v = String(s ?? '').match(/\d+(?:\.\d+)?/g)?.map(Number);   // comma separates the two values
  return v?.length ? [v[0], v[1] ?? v[0]] : null;
}
/** Three-point estimates per task: { a, m, b, fixed }. Empty cells: spread (default 10 % / 30 % when no O/P columns). */
export function estimates(rows, p, o = {}) {
  const g = (rows || []).map((r) => r.map((x) => String(x ?? '').trim())).filter((r) => r.some(Boolean));
  const body = g.slice(1).filter((r) => r[p.cols.task]);
  const cO = p.cols.opt ?? -1, cP = p.cols.pes ?? -1;
  const spread = parseSpread(o.spread) || (cO < 0 && cP < 0 ? [10, 30] : null);
  const num = (x) => { const v = V12.parseNum(x); return Number.isFinite(v) ? v : null; };
  return p.labels.map((_, i) => {
    const r = body[p.rows[i] - 1] || [], m = p.dur[i];
    let a = cO >= 0 ? num(r[cO]) : null, b = cP >= 0 ? num(r[cP]) : null;
    if (a == null) a = spread ? m * (1 - spread[0] / 100) : m;
    if (b == null) b = spread ? m * (1 + spread[1] / 100) : m;
    a = Math.max(0, Math.min(a, m)); b = Math.max(b, m);
    return { a: r2(a), m, b: r2(b), fixed: !(b > a) };
  });
}
const pctile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
/**
 * Monte Carlo schedule risk: each run draws every duration (Beta-PERT, or triangular with o.dist 'tri') from its
 * Optimis / Durasi / Pesimis, rewrites the Durasi cells and recomputes the plan (calendars and links included).
 * o: { n (runs, default 1000), seed, dist, spread, target (date) }.
 * → { n, det, finishes (sorted offsets, exclusive end), p50, p80, p90, mean, sd, probDet, target, probTarget,
 *     crit [% of runs critical], est, bins: { labels, pct, cum, from }, base, plan, ms }.
 */
export function monteCarlo(rows, o = {}) {
  const t0 = performance.now();
  const cal = V22.calHook.get();
  const p0 = V22.planOf(rows, cal); if (!p0) return null;
  const cD = p0.cols.dur; if (cD < 0) return { error: 'Perlu kolom Durasi (nilai paling mungkin)' };
  const g = rows.map((r) => r.map((x) => String(x ?? '').trim())).filter((r) => r.some(Boolean));
  const head = g[0], body = g.slice(1).filter((r) => r[p0.cols.task]);
  const est = estimates(rows, p0, o);
  const n = Math.max(20, Math.min(20000, Math.round(+o.n || 1000)));
  const u = rng(o.seed ?? 1), draw = o.dist === 'tri' ? sampleTri : samplePert;
  const work = [head, ...body.map((r) => r.slice())];
  const nT = p0.labels.length, fin = new Array(n), crit = new Array(nT).fill(0);
  // 0.27: correlation between tasks (Gaussian copula over each task's own sampled distribution) and risk events
  const corr = Math.max(0, Math.min(1, +o.corr || 0));
  const QN = 512, quant = corr > 0 ? est.map((e) => { if (e.fixed) return null; const uq = rng((o.seed ?? 1) * 7919 + 13); return Array.from({ length: QN }, () => draw(e.a, e.m, e.b, uq)).sort((a, b) => a - b); }) : null;
  const risks = (o.risks || []).map((r) => ({ ...r, prob: r.prob > 1 ? r.prob / 100 : r.prob, idx: (r.tasks || []).map((t) => { if (typeof t === 'number') return t; const s = String(t).trim(), i = p0.nos.indexOf(s); return i >= 0 ? i : p0.labels.findIndex((l) => l.toLowerCase() === s.toLowerCase()); }).filter((i) => i >= 0) })).filter((r) => r.prob > 0 && r.idx.length);
  const keep = o.keep || risks.length || o.sens;
  const durs = keep ? new Float32Array(n * nT) : null, hits = risks.length ? new Uint8Array(n * risks.length) : null;
  const add = new Array(nT).fill(0);
  for (let k = 0; k < n; k++) {
    const Z = corr > 0 ? normal(u) : 0;
    add.fill(0);
    risks.forEach((r, j) => {
      if (u() >= r.prob) return;
      hits[k * risks.length + j] = 1;
      const im = r.impact || { a: 0, m: 0, b: 0 }, v = draw(im.a, im.m, im.b, u);
      for (const i of r.idx) add[i] += v;
    });
    for (let i = 0; i < nT; i++) {
      const e = est[i];
      let d = e.m;
      if (!e.fixed) {
        if (corr > 0) { const z = Math.sqrt(corr) * Z + Math.sqrt(1 - corr) * normal(u); d = quant[i][Math.min(QN - 1, Math.floor(phi(z) * QN))]; } else d = draw(e.a, e.m, e.b, u);
      }
      d = Math.max(0, Math.round(d + add[i]));
      if (durs) durs[k * nT + i] = d;
      if (!e.fixed || add[i]) work[p0.rows[i]][cD] = String(d);
      else work[p0.rows[i]][cD] = body[p0.rows[i] - 1][cD];
    }
    const p = V22.planOf(work, cal);
    fin[k] = p.finish;
    if (p.hasDeps) for (let i = 0; i < nT; i++) if (p.critical[i]) crit[i]++;
  }
  // sensitivity: correlation of each task's duration and each risk's occurrence with the finish
  let sens = null;
  if (durs) {
    const cor = (get) => { let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0; for (let k = 0; k < n; k++) { const x = get(k), y = fin[k]; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; } const vx = sxx - sx * sx / n, vy = syy - sy * sy / n; return vx > 1e-9 && vy > 1e-9 ? (sxy - sx * sy / n) / Math.sqrt(vx * vy) : 0; };
    sens = [
      ...p0.labels.map((l, i) => ({ kind: 'task', i, name: `${p0.nos[i]}. ${l}`, r: est[i].fixed ? 0 : cor((k) => durs[k * nT + i]) })),
      ...risks.map((r, j) => {
        let on = 0, sOn = 0, sOff = 0;
        for (let k = 0; k < n; k++) { if (hits[k * risks.length + j]) { on++; sOn += fin[k]; } else sOff += fin[k]; }
        return { kind: 'risk', j, name: `⚠ ${r.name}`, r: cor((k) => hits[k * risks.length + j]), hit: (100 * on) / n, delay: on && on < n ? sOn / on - sOff / (n - on) : 0 };
      }),
    ].sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
  }
  const finishes = fin.slice().sort((a, b) => a - b);
  const mean = finishes.reduce((a, v) => a + v, 0) / n, sd = Math.sqrt(finishes.reduce((a, v) => a + (v - mean) ** 2, 0) / n);
  const base = baseOf(p0), det = p0.finish;
  const within = (lim) => finishes.filter((v) => v <= lim + 1e-9).length / n * 100;
  const tgt = o.target != null && o.target !== '' ? (base != null ? (V21.parseDate(o.target) ?? NaN) - base + 1 : +o.target) : null;
  // histogram per finish day (grouped when the spread is wide)
  const lo = Math.floor(finishes[0]), hi = Math.ceil(finishes[n - 1]);
  const bw = Math.max(1, Math.ceil((hi - lo + 1) / 30));
  const from = [], pct = [];
  for (let b = lo; b <= hi; b += bw) { from.push(b); pct.push(0); }
  for (const v of finishes) pct[Math.min(from.length - 1, Math.floor((v - lo) / bw))] += 100 / n;
  let s = 0; const cum = pct.map((v) => (s += v));
  const dayLbl = (f) => (base != null ? ddmm(base + f - 1) : V12.fmtNum(f, 1));
  return {
    n, det, finishes, p50: pctile(finishes, 0.5), p80: pctile(finishes, 0.8), p90: pctile(finishes, 0.9), mean, sd,
    probDet: within(det), target: Number.isFinite(tgt) ? tgt : null, probTarget: Number.isFinite(tgt) ? within(tgt) : null,
    crit: crit.map((c) => (100 * c) / n), est, base, plan: p0, ms: performance.now() - t0, sens, risks, corr,
    bins: { labels: from.map((f) => (bw > 1 ? `${dayLbl(f)}–${dayLbl(f + bw - 1)}` : dayLbl(f))), pct: pct.map(r2), cum: cum.map(r2), from, width: bw },
  };
}
/** Offset (exclusive end) → finish date text. */
export const finishText = (mc, f) => (mc.base != null ? dmy(mc.base + Math.ceil(f - 1e-9) - 1) : 'hari ' + V12.fmtNum(f, 1));
export function riskChartData(mc) {
  const note = `${mc.n} simulasi · P50 ${finishText(mc, mc.p50)} · P80 ${finishText(mc, mc.p80)} · P90 ${finishText(mc, mc.p90)} · peluang selesai ≤ rencana (${finishText(mc, mc.det)}) ${f1(mc.probDet)}%` +
    (mc.probTarget != null ? ` · ≤ target ${finishText(mc, mc.target)}: ${f1(mc.probTarget)}%` : '');
  return { labels: mc.bins.labels, series: [{ name: 'Frekuensi (%)', values: mc.bins.pct }, { name: 'Kumulatif (%)', values: mc.bins.cum }], type: 'combo', lineSeries: [1], axis2: true, unit: '%', unit2: '%', note, legend: true };
}
/** Extra Monte Carlo options for linked risk charts (0.27 adds correlation and the risk register). */
export const riskHook = { extra: (sc) => ({}) };
const riskOpts = (sc) => ({ n: sc.n, seed: sc.seed, dist: sc.dist, spread: sc.spread, target: sc.target, ...riskHook.extra(sc) });
V22.SCHED_KINDS.risk = (rows, sc = {}) => { const mc = monteCarlo(rows, riskOpts(sc)); return mc && !mc.error ? riskChartData(mc) : null; };
/** Criticality table rows: No, Pekerjaan, O, M, P, PERT mean, Indeks kritis — most critical first. */
export function criticalityRows(mc) {
  const p = mc.plan;
  const ids = p.labels.map((_, i) => i).sort((a, b) => mc.crit[b] - mc.crit[a] || a - b);
  return [['No', 'Pekerjaan', 'Optimis', 'Durasi', 'Pesimis', 'Rata-rata PERT', 'Indeks kritis (%)'],
    ...ids.map((i) => { const e = mc.est[i]; return [p.nos[i], p.labels[i], V12.fmtNum(e.a, 1), V12.fmtNum(e.m, 1), V12.fmtNum(e.b, 1), f1(pertStats(e.a, e.m, e.b).mean), f1(mc.crit[i])]; })];
}
/** Risk chart from a schedule (opts.rows / opts.data); opts: { n, seed, dist, spread, target, table }. */
CMD.riskAnalysis = (opts = {}) => {
  const rows = rowsOf(opts);
  const mc = rows && monteCarlo(rows, opts);
  if (!mc) { toast('Jadwal tidak terbaca'); return null; }
  if (mc.error) { toast(mc.error); return null; }
  const d = riskChartData(mc);
  const o = { title: 'Analisis Risiko Jadwal (Monte Carlo)', w: Math.max(150 * MM, Math.min(330 * MM, d.labels.length * 9 * MM + 40 * MM)), h: 85 * MM, ...opts, type: 'combo', data: { labels: d.labels, series: d.series }, lineSeries: d.lineSeries, axis2: true, unit: '%', unit2: '%', note: opts.note ?? d.note, legend: true };
  for (const k of ['rows', 'n', 'seed', 'dist', 'spread', 'target', 'table', 'corr', 'risks', 'sens', 'keep', 'register', 'tornado']) delete o[k];
  const ch = CMD.insertChart(o);
  if (ch) ch.__mc = mc;
  return ch;
};
/** Risk chart from the selected schedule table (follows it); opts.table also places the criticality table. */
CMD.riskFromTable = (opts = {}) => {
  const ch = V22.fromTable('risk', CMD.riskAnalysis, 'Analisis Risiko', { ...opts, commit: false });
  if (!ch) return null;
  if (ch.chart.sched) Object.assign(ch.chart.sched, { n: opts.n ?? 1000, seed: opts.seed ?? 1, dist: opts.dist || 'pert', spread: opts.spread ?? null, target: opts.target ?? null, corr: opts.corr ?? 0, register: opts.register ?? null });
  const made = [ch];
  if (opts.table && ch.__mc) {
    const tb = CMD.insertTable({ data: criticalityRows(ch.__mc), header: true, size: 7, commit: false });
    if (tb) {
      tb.name = 'Indeks Kritis';
      const cs = {}; criticalityRows(ch.__mc).slice(1).forEach((r, k) => { const v = V12.parseNum(r[6]); if (v >= 50) cs[`${k + 1},6`] = { fill: RED, weight: 700 }; });
      tb.tbl.cellStyle = cs; V12.rebuildTable(tb);
      const cb = M.objBox(ch), bb = M.objBox(tb); M.transformObj(tb, G.tr(cb[2] + 8 * MM - bb[0], cb[1] - bb[1]));
      made.push(tb);
    }
  }
  if (opts.commit !== false) { S.sel = made.map((x) => x.id); M.commit('Analisis Risiko'); emit('selection'); R.request(); }
  return ch;
};
CMD.riskDialog = async () => {
  const t = selTables()[0];
  const r = await modal('Analisis Risiko Jadwal (Monte Carlo / PERT)', [
    ...(t ? [] : [{ key: 'data', label: 'Jadwal (Pekerjaan, Mulai, Durasi, Optimis, Pesimis, Pendahulu)', type: 'area', rows: 8, value: SAMPLE }]),
    { key: 'n', label: 'Jumlah simulasi', type: 'num', value: 1000 },
    { key: 'dist', label: 'Sebaran durasi', type: 'select', value: 'pert', options: [['pert', 'Beta-PERT'], ['tri', 'Segitiga']] },
    { key: 'spread', label: 'Tanpa Optimis/Pesimis: −% / +% (mis. 10,30)', type: 'text', value: '' },
    { key: 'target', label: 'Tanggal target (opsional)', type: 'text', value: '' },
    { key: 'table', label: 'Buat tabel indeks kritis', type: 'check', value: true },
  ], 'Hitung');
  if (!r) return null;
  const o = { n: +r.n || 1000, dist: r.dist, spread: r.spread || null, target: r.target || null };
  return t ? CMD.riskFromTable({ ...o, table: r.table }) : CMD.riskAnalysis({ ...o, data: r.data });
};

// ================================================================ C. weekly progress history
/** Progress % of a plan, weighted as the S-curve weighs it (Bobot, else Nilai, else duration). */
export function progressPct(p) {
  if (!p?.prog) return null;
  const s = V22.scurveSeries(p);
  return V22.scurvePlan(s[0].values, s[1].values, s[2].values, p.prog).actual;
}
export const progressLog = (key) => S.doc.progressLog?.[key] || [];
const historyOf = (key) => { const lg = progressLog(key); return lg.length ? lg.map((e) => [e.day, r2(e.pct)]) : null; };
/** Records today's (opts.today) progress of the selected schedule table → { day, pct, tasks }. */
CMD.recordProgress = (opts = {}) => {
  const t = opts.table || selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const { key, rows } = srcRows(t);
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  if (!p.prog) { toast('Perlu kolom Progres (%)'); return null; }
  const d = todayAbs(opts.today); if (d == null) { toast('Tanggal tidak terbaca'); return null; }
  const tasks = {}; p.labels.forEach((l, i) => { tasks[p.nos[i]] = p.prog[i] || 0; });
  const e = { day: isoDay(d), pct: r2(progressPct(p)), tasks, labels: p.labels.slice() };
  S.doc.progressLog ||= {};
  const lg = (S.doc.progressLog[key] ||= []);
  const at = lg.findIndex((x) => x.day === e.day);
  if (at >= 0) lg[at] = e; else lg.push(e);
  lg.sort((a, b) => (a.day < b.day ? -1 : 1));
  if (opts.commit !== false) { M.commit('Catat Progres'); R.request(); toast(`Progres ${f2(e.pct)}% tercatat (${dmy(d)})`); }
  return e;
};
/** Removes one recorded day (opts.day) or the whole log of the selected table. */
CMD.clearProgress = (opts = {}) => {
  const t = opts.table || selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return 0; }
  const key = V16.tableKey(t), lg = S.doc.progressLog?.[key]; if (!lg?.length) return 0;
  let n;
  if (opts.day) { const iso = isoDay(V21.parseDate(opts.day)); n = lg.length; S.doc.progressLog[key] = lg.filter((x) => x.day !== iso); n -= S.doc.progressLog[key].length; } else { n = lg.length; delete S.doc.progressLog[key]; }
  if (n) { M.commit('Hapus Riwayat Progres'); R.request(); }
  return n;
};
CMD.recordProgressDialog = async () => {
  if (!selTables()[0]) { toast('Pilih tabel jadwal dulu'); return null; }
  const r = await modal('Catat Progres Mingguan', [{ key: 'today', label: 'Tanggal opname (kosong = hari ini)', type: 'text', value: '' }], 'Catat');
  return r ? CMD.recordProgress({ today: r.today || null }) : null;
};
// S-curves that follow a table show its recorded history
{
  const prevS = V22.SCHED_KINDS.scurve;
  V22.SCHED_KINDS.scurve = (rows, sc = {}) => { const d = prevS(rows, sc); if (d) d.history = sc.src ? historyOf(sc.src) : null; return d; };
}
/** Log rows: No, Pekerjaan, one column per recorded date (cumulative %), total row. Readable as a matrix opname. */
export function progressLogRows(key, p = null) {
  const lg = progressLog(key); if (!lg.length) return null;
  const last = lg[lg.length - 1];
  const nos = p ? p.nos : Object.keys(last.tasks), labels = p ? p.labels : last.labels || nos;
  const rows = [['No', 'Pekerjaan', ...lg.map((e) => dmy(V21.parseDate(e.day)))]];
  nos.forEach((no, i) => rows.push([no, labels[i] ?? no, ...lg.map((e) => (e.tasks[no] != null ? f2(e.tasks[no]) : ''))]));
  rows.push(['', 'Total tertimbang (%)', ...lg.map((e) => f2(e.pct))]);
  return rows;
}
const logSig = (key, rows) => JSON.stringify([progressLog(key), rows]);
/** Log table of the selected schedule table, placed under it and kept up to date. */
CMD.progressLogTable = (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const { key, rows } = srcRows(t);
  const p = V22.planOf(rows);
  const data = progressLogRows(key, p); if (!data) { toast('Belum ada progres tercatat — Catat Progres dulu'); return null; }
  const g = CMD.insertTable({ data, header: true, size: opts.size || 7, commit: false }); if (!g) return null;
  g.name = 'Riwayat Progres';
  g.tbl.cellStyle = { [`${data.length - 1},1`]: { weight: 700 } };
  g.tbl.sched = { src: key, kind: 'progresslog', sig: logSig(key, rows) };
  V12.rebuildTable(g);
  const b = M.objBox(t), tb = M.objBox(g); M.transformObj(g, G.tr(b[0] - tb[0], b[3] + 6 * MM - tb[1]));
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Tabel Riwayat Progres'); emit('selection'); R.request(); }
  return g;
};
// the weekly report draws the recorded history on its S-curve
{
  const prevWR = CMD.weeklyReport;
  CMD.weeklyReport = (opts = {}) => {
    if (opts.history === undefined) { const t = selTables()[0]; const hh = t && historyOf(V16.tableKey(t)); if (hh) opts = { ...opts, history: hh }; }
    return prevWR(opts);
  };
}

// ================================================================ D. earned schedule (forecast)
export const earnedSchedule = V25.earnedSchedule;
/** Forecast from the selected table at opts.today → v25 weeklyFigures (planPct, actualPct, spi, spiT, forecast …). */
CMD.scheduleForecast = (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const p = V22.planOf(srcRows(t).rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const fig = V25.weeklyFigures(p, opts);
  if (opts.toast !== false) toast(fig.forecast != null ? `Prakiraan selesai ${fig.base != null ? dmy(fig.forecast) : fig.forecast} (rencana ${fig.base != null ? dmy(fig.finish) : fig.finish}) · SPI(t) ${f2(fig.spiT)}` : 'Perlu kolom Progres untuk prakiraan');
  return fig;
};

// ================================================================ E. N-week look-ahead
const resText = (r) => (r ? Object.entries(r).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${V12.fmtNum(v, 1)}`).join(', ') : '');
/**
 * Look-ahead from status day (opts.today, default today) over opts.weeks (default 3): unfinished tasks active in that
 * window. → { rows, header, cellStyle, tasks, weeks, t0 }.
 */
export function lookahead(p, o = {}) {
  const weeks = Math.max(1, Math.min(12, Math.round(+o.weeks || 3)));
  const base = baseOf(p), tAbs = todayAbs(o.today);
  const t0 = base != null ? tAbs - base : +o.today || 0, t1 = t0 + 7 * weeks;
  const hol = p.workDays?.cal?.holidays || [];
  const wcs = new Map();
  const isWork = (i, d) => {
    if (base == null) return true;
    const days = p.workDays?.cals?.[i] ?? p.workDays?.days ?? 7;
    if (!wcs.has(days)) wcs.set(days, V22.workCal({ days, holidays: hol }));
    const wc = wcs.get(days); return !wc || wc.isWork(base + d);
  };
  const tasks = p.labels.map((_, i) => i).filter((i) => {
    if (p.prog && (p.prog[i] || 0) >= 100 - 1e-9) return false;
    const s = p.start[i], e = Math.max(p.end[i], s + (p.dur[i] > 0 ? 0 : 1));
    return s < t1 - 1e-9 && e > t0 + 1e-9;
  }).sort((a, b) => p.start[a] - p.start[b] || a - b);
  const days = (i, a, b) => { let n = 0; const s = Math.max(a, Math.floor(p.start[i])), e = Math.min(b, Math.ceil(p.end[i] - 1e-9)); for (let d = s; d < e; d++) if (isWork(i, d)) n++; return p.dur[i] > 0 ? n : (p.start[i] >= a && p.start[i] < b ? 'M' : 0); };
  const dTxt = (v) => (base != null ? dmy(base + v) : V12.fmtNum(v, 1));
  const head = ['No', 'Pekerjaan', 'Mulai', 'Selesai', 'Float', 'Tenaga', ...(p.prog ? ['Progres (%)'] : []), ...Array.from({ length: weeks }, (_, k) => `Mg ${k + 1}`)];
  const w0 = head.length - weeks;
  const rows = [head, ['', '', '', '', '', '', ...(p.prog ? [''] : []), ...Array.from({ length: weeks }, (_, k) => (base != null ? `${ddmm(base + t0 + 7 * k)}–${ddmm(base + t0 + 7 * k + 6)}` : `${t0 + 7 * k}–${t0 + 7 * k + 6}`))]];
  const cs = {};
  tasks.forEach((i) => {
    const r = rows.length;
    const last = p.dur[i] > 0 ? Math.ceil(p.end[i] - 1e-9) - 1 : p.start[i];
    rows.push([p.nos[i], p.labels[i], dTxt(p.start[i]), dTxt(last), V12.fmtNum(p.float[i], 1), resText(p.res?.[i]), ...(p.prog ? [f2(p.prog[i] || 0)] : []),
      ...Array.from({ length: weeks }, (_, k) => { const v = days(i, t0 + 7 * k, t0 + 7 * k + 7); if (v) cs[`${r},${w0 + k}`] = { bg: p.critical[i] ? CRIT_BG : BAR_BG }; return v ? String(v) : ''; })]);
    if (p.critical[i]) cs[`${r},1`] = { fill: RED, weight: 700 };
  });
  return { rows, header: 2, cellStyle: cs, tasks, weeks, t0 };
}
const laSig = (rows, sc) => JSON.stringify([rows, sc.weeks, sc.today, sc.today ? null : Math.floor(Date.now() / DAY)]) + V22.schedSig([]);
/** Look-ahead table from the selected schedule table, under it; follows it. opts: { weeks, today, link }. */
CMD.lookaheadFromTable = (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const { key, rows } = srcRows(t);
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const la = lookahead(p, opts);
  if (!la.tasks.length) toast('Tidak ada pekerjaan aktif di jendela ini');
  const g = CMD.insertTable({ data: la.rows, header: la.header, size: opts.size || 7, commit: false }); if (!g) return null;
  g.name = `Look-ahead ${la.weeks} Minggu`;
  g.tbl.cellStyle = la.cellStyle;
  if (opts.link !== false) { const sc = { src: key, kind: 'lookahead', weeks: la.weeks, today: opts.today || null }; sc.sig = laSig(rows, sc); g.tbl.sched = sc; }
  V12.rebuildTable(g);
  const b = M.objBox(t), tb = M.objBox(g); M.transformObj(g, G.tr(b[0] - tb[0], b[3] + 6 * MM - tb[1]));
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Look-ahead'); emit('selection'); R.request(); }
  return g;
};
CMD.lookaheadDialog = async () => {
  if (!selTables()[0]) { toast('Pilih tabel jadwal dulu'); return null; }
  const r = await modal('Jadwal Look-ahead', [
    { key: 'weeks', label: 'Jumlah minggu', type: 'num', value: 3 },
    { key: 'today', label: 'Mulai dari tanggal (kosong = hari ini)', type: 'text', value: '' },
  ], 'Buat');
  return r ? CMD.lookaheadFromTable({ weeks: +r.weeks || 3, today: r.today || null }) : null;
};

// ================================================================ linked tables (look-ahead, progress log) + history sig
const setRows = (g, rows, header, cs) => {
  const same = JSON.stringify(rows) === JSON.stringify(g.tbl.rows) && JSON.stringify(cs) === JSON.stringify(g.tbl.cellStyle || {});
  if (same) return false;
  const widthChanged = rows[0].length !== g.tbl.rows[0]?.length;
  g.tbl.rows = rows; g.tbl.header = header; g.tbl.cellStyle = cs;
  if (widthChanged) { delete g.tbl.colW; delete g.tbl.fmt; }
  V12.rebuildTable(g);
  return true;
};
export function syncTable26(g, tables) {
  const sc = g.tbl.sched; if (!sc || (sc.kind !== 'lookahead' && sc.kind !== 'progresslog')) return false;
  const gs = V16.sourceTables(sc.src, tables).filter((x) => x !== g); if (!gs.length) return false;
  const rows = V22.tableRows(gs);
  const sig = sc.kind === 'lookahead' ? laSig(rows, sc) : logSig(sc.src, rows);
  if (sig === sc.sig) return false;
  sc.sig = sig;
  const p = V22.planOf(rows); if (!p) return false;
  if (sc.kind === 'lookahead') { const la = lookahead(p, sc); return setRows(g, la.rows, la.header, la.cellStyle); }
  const data = progressLogRows(sc.src, p); if (!data) return false;
  return setRows(g, data, 1, { [`${data.length - 1},1`]: { weight: 700 } });
}
export function updateTables26() {
  let tables = null;
  for (const g of V16.allTables()) {
    const k = g.tbl.sched?.kind; if (k !== 'lookahead' && k !== 'progresslog') continue;
    tables ||= V16.allTables();
    try { syncTable26(g, tables); } catch (e) { console.error(e); }
  }
}
{
  const prev = M.hooks.preCommit;
  M.hooks.preCommit = () => {
    // a new progress record → linked S-curves redraw (runs before v22's schedule sync in the chain)
    for (const g of V16.allCharts()) {
      const sc = g.chart.sched; if (sc?.kind !== 'scurve') continue;
      const hs = JSON.stringify(progressLog(sc.src));
      if (hs !== sc.hsig) { sc.hsig = hs; sc.sig = null; }
    }
    prev?.();
    updateTables26();
  };
}

// ================================================================ panel
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (t) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Diagram Jaringan', () => CMD.networkFromTable(), 'Diagram PDM: kotak ES/EF/LS/LF/float, jalur kritis merah'),
      btn('Analisis Risiko…', () => CMD.riskDialog(), 'Monte Carlo / PERT dari Optimis–Durasi–Pesimis: P50/P80/P90, indeks kritis'),
      btn('Catat Progres…', () => CMD.recordProgressDialog(), 'Simpan progres hari ini → garis realisasi di kurva S'),
      btn('Look-ahead…', () => CMD.lookaheadDialog(), 'Tabel pekerjaan 3 minggu ke depan, ikut tabel jadwal')));
  };
}
