// v0.23: the schedule as a contractor uses it. A time schedule in the RAB style (task rows, weights from the work
// value in Rp, one column per week or month with the weight that falls in it, plan / cumulative rows and the S-curve
// drawn over the bars), the same numbers as a real table that follows the schedule table, a baseline kept on a Gantt
// to compare against later changes, and the whole schedule exported to Excel / CSV. Predecessor types SS / FF / SF
// live in v22's CPM (planOf).
import * as M from './model.js';
import * as G from './geom.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';
import * as V13 from './v13.js';
import * as V15 from './v15.js';
import * as V16 from './v16.js';
import * as V20 from './v20.js';
import * as V21 from './v21.js';
import * as V22 from './v22.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const DAY = 86400000;
const RED = '#d04a3a', GREEN = '#3a9a5b', ORANGE = '#e07b2a', NAVY = '#1f3a5f', GREY = '#8d96a0';
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const selCharts = () => S.sel.map(M.get).filter(V12.isChart);
const f2 = (v) => (Math.round(v * 100) / 100 + 0).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const raw2 = (v) => String(Math.round(v * 100) / 100);   // plain number text for export ("12.5")
const isoDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const dmy = (n) => { const d = new Date(n * DAY); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };

// ================================================================ periods
export const PERIODS = [['week', 'Mingguan (7 hari)'], ['2week', 'Dua mingguan (14 hari)'], ['month', 'Bulanan (kalender)']];
const periodWord = (p) => (p === 'month' ? 'Bulan' : p === '2week' ? 'Periode' : 'Minggu');
const periodShort = (p) => (p === 'month' ? 'Bln' : p === '2week' ? 'P' : 'Mg');
/**
 * Period boundaries covering lo..hi: [lo, lo+7, …] for weeks (the first week starts on the first day of the work),
 * 14 days for '2week', calendar months for 'month' when the schedule has dates (else 30 days). The last one is ≥ hi.
 */
export function periodBounds(lo, hi, base = null, period = 'week') {
  const b = [lo];
  if (hi <= lo) hi = lo + 1;
  if (period === 'month' && base != null) {
    let cur = lo;
    for (let n = 0; n < 600; n++) {
      const d = new Date((base + cur) * DAY);
      const nx = Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / DAY) - base;
      b.push(nx); cur = nx;
      if (nx >= hi - 1e-9) break;
    }
  } else {
    const st = period === 'month' ? 30 : period === '2week' ? 14 : Number.isFinite(+period) && +period > 0 ? +period : 7;
    for (let v = lo + st, n = 0; n < 600; v += st, n++) { b.push(v); if (v >= hi - 1e-9) break; }
  }
  return b;
}
/**
 * Weights spread over the periods. Tasks as start / end offsets (end exclusive), weights (any unit, e.g. Rp), progress %.
 * → { bounds, tasks: [{ index, pct, per: [% per period] }], plan: [% per period], cum: [cumulative %], actual (% or null),
 *     status: { idx, plan, actual, dev } | null, lo, hi, total }.
 * A task's weight is spread evenly over its days; a milestone (no duration) puts its weight in the period it falls in.
 */
export function timePlan(start, end, weight, prog = null, o = {}) {
  const it = start.map((s, i) => ({ i, s, e: Math.max(s, end[i]), w: Math.max(0, weight?.[i] || 0), p: prog ? prog[i] : null })).filter((x) => Number.isFinite(x.s) && Number.isFinite(x.e));
  if (!it.length) return null;
  let tot = it.reduce((a, x) => a + x.w, 0);
  if (!(tot > 0)) { it.forEach((x) => { x.w = Math.max(1, x.e - x.s); }); tot = it.reduce((a, x) => a + x.w, 0); }
  const lo = Math.min(...it.map((x) => x.s)), hi = Math.max(lo + 1, ...it.map((x) => x.e));
  const bounds = periodBounds(lo, hi, o.base ?? null, o.period || 'week');
  const nP = bounds.length - 1;
  // o.span(a, b) = work time between two offsets (0.24 work calendar); default calendar days
  const span = typeof o.span === 'function' ? (a, b) => (b <= a ? 0 : o.span(a, b)) : (a, b) => Math.max(0, b - a);
  const frac = (x, b0, b1, last) => { if (x.e - x.s < 1e-9) return x.s >= b0 - 1e-9 && (x.s < b1 - 1e-9 || (last && x.s <= b1 + 1e-9)) ? 1 : 0; const all = span(x.s, x.e); return all > 1e-9 ? span(Math.max(x.s, b0), Math.min(x.e, b1)) / all : Math.max(0, Math.min(x.e, b1) - Math.max(x.s, b0)) / (x.e - x.s); };
  const tasks = it.map((x) => {
    const pct = (100 * x.w) / tot;
    return { index: x.i, pct, per: bounds.slice(0, -1).map((b0, k) => pct * frac(x, b0, bounds[k + 1], k === nP - 1)) };
  });
  const plan = bounds.slice(0, -1).map((_, k) => tasks.reduce((a, t) => a + t.per[k], 0));
  const cum = []; plan.reduce((a, v, k) => (cum[k] = Math.min(100, a + v)), 0);
  const actual = prog ? (100 * it.reduce((a, x) => a + x.w * (x.p || 0) / 100, 0)) / tot : null;
  let status = null;
  const t = o.today;
  if (Number.isFinite(t)) {
    let idx = bounds.findIndex((b0, k) => k < nP && t >= b0 - 1e-9 && t < bounds[k + 1] - 1e-9);
    if (idx < 0) idx = t < lo ? 0 : nP - 1;
    const planAt = (100 * it.reduce((a, x) => a + x.w * (x.e - x.s < 1e-9 ? (t >= x.s ? 1 : 0) : t <= x.s ? 0 : t >= x.e ? 1 : span(x.s, x.e) > 1e-9 ? span(x.s, t) / span(x.s, x.e) : (t - x.s) / (x.e - x.s)), 0)) / tot;
    status = { t, idx, plan: planAt, actual, dev: actual == null ? null : actual - planAt };
  }
  return { bounds, tasks, plan, cum, actual, status, lo, hi, total: tot };
}
const periodDates = (tp, base) => (base == null ? null : tp.bounds.slice(0, -1).map((b) => V21.fmtDay(base + b)));
const todayOf = (c, base) => (c.today == null || c.today === '' ? NaN : base != null ? (V21.parseDate(c.today) ?? NaN) - base : +c.today);

/** Work days between two day offsets when the plan was made with a work calendar (else null). */
export function workSpan(p, base) {
  if (!p?.workDays || base == null) return null;
  const wc = V22.workCal(p.workDays.cal); if (!wc) return null;
  const W = V22.workIndex(wc, base);
  const at = (v) => { const f = Math.floor(v); return W.toW(base + f) + (wc.isWork(base + f) ? v - f : 0); };
  return (a, b) => at(b) - at(a);
}
/** A plan (V22.planOf) → time plan with the plan's weights (Bobot, else Nilai Rp, else duration). */
export function planTime(p, o = {}) {
  const sr = V22.scurveSeries(p);
  const base = p.dateBase ? V21.parseDate(p.dateBase) : null;
  const today = o.today == null || o.today === '' ? NaN : base != null ? (V21.parseDate(o.today) ?? NaN) - base : +o.today;
  return timePlan(sr[0].values, sr[1].values, sr[2].values, p.prog, { base, period: o.period || 'week', today, span: workSpan(p, base) });
}

// ================================================================ the weekly table (real table cells)
const BAR_BG = '#d3e2f4', CRIT_BG = '#f4cfc9';
/**
 * Table rows for the weekly time schedule: No, Uraian Pekerjaan, Bobot (%), one column per period (weight in it),
 * then rows Rencana per periode / Rencana kumulatif and, with progress and a status date, Realisasi / Deviasi.
 * → { rows, header, cellStyle, tp }.
 */
export function timeTable(p, o = {}) {
  const period = o.period || 'week';
  const tp = planTime(p, o); if (!tp) return null;
  const base = p.dateBase ? V21.parseDate(p.dateBase) : null;
  const nP = tp.plan.length, dates = periodDates(tp, base);
  const head = ['No', 'Uraian Pekerjaan', 'Bobot (%)', ...tp.plan.map((_, k) => `${periodShort(period)} ${k + 1}`)];
  const rows = [head];
  if (dates) rows.push(['', '', '', ...dates]);
  const header = rows.length, cs = {};
  tp.tasks.forEach((t) => {
    const r = rows.length, crit = p.critical?.[t.index];
    rows.push([p.nos?.[t.index] ?? String(t.index + 1), p.labels[t.index], f2(t.pct), ...t.per.map((v) => (v > 1e-9 ? f2(v) : ''))]);
    t.per.forEach((v, k) => { if (v > 1e-9) cs[`${r},${k + 3}`] = { bg: crit ? CRIT_BG : BAR_BG }; });
  });
  const foot = (label, vals, bobot = '') => { const r = rows.length; rows.push(['', label, bobot, ...vals]); cs[`${r},1`] = { weight: 700 }; return r; };
  foot('Rencana per ' + periodWord(period).toLowerCase() + ' (%)', tp.plan.map(f2), f2(tp.tasks.reduce((a, t) => a + t.pct, 0)));
  foot('Rencana kumulatif (%)', tp.cum.map(f2));
  if (tp.status && tp.actual != null) {
    const at = (v) => tp.plan.map((_, k) => (k === tp.status.idx ? v : ''));
    const ra = foot('Realisasi kumulatif (%)', at(f2(tp.actual)));
    const rd = foot('Deviasi (%)', at((tp.status.dev >= 0 ? '+' : '') + f2(tp.status.dev)));
    cs[`${ra},${tp.status.idx + 3}`] = { fill: ORANGE, weight: 700 };
    cs[`${rd},${tp.status.idx + 3}`] = { fill: tp.status.dev >= -1e-9 ? GREEN : RED, weight: 700 };
  }
  void nP;
  return { rows, header, cellStyle: cs, tp };
}
const sourceRows = (t) => { const key = V16.tableKey(t), gs = V16.sourceTables(key); return { key, rows: V22.tableRows(gs.length ? gs : [t]) }; };
/** Weekly time-schedule table from the selected schedule table, placed under it; follows it unless opts.link === false. */
CMD.timeTableFromTable = (opts = {}) => {
  const src = selTables()[0]; if (!src) { toast('Pilih tabel jadwal dulu'); return null; }
  const { key, rows } = sourceRows(src);
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca (kolom: pekerjaan, mulai, selesai/durasi, bobot/nilai)'); return null; }
  V22.warnPlan(p);
  const tt = timeTable(p, opts); if (!tt) return null;
  const g = CMD.insertTable({ data: tt.rows, header: tt.header, size: opts.size || 7, commit: false });
  if (!g) return null;
  g.name = 'Time Schedule';
  g.tbl.cellStyle = tt.cellStyle;
  if (opts.link !== false) g.tbl.sched = { src: key, kind: 'timetable', sig: JSON.stringify([rows, opts.period || 'week', opts.today || null]) + V22.schedSig([]), period: opts.period || 'week', today: opts.today || null };
  V12.rebuildTable(g);
  const b = M.objBox(src), tb = M.objBox(g);
  M.transformObj(g, G.tr(b[0] - tb[0], b[3] + 6 * MM - tb[1]));
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Time Schedule (tabel)'); emit('selection'); R.request(); }
  return g;
};
/** Brings one linked time-schedule table up to date; true when it changed. */
export function syncTimeTable(g, tables) {
  const sc = g.tbl.sched; if (!sc || sc.kind !== 'timetable') return false;
  const gs = V16.sourceTables(sc.src, tables).filter((x) => x !== g); if (!gs.length) return false;
  const rows = V22.tableRows(gs), sig = JSON.stringify([rows, sc.period, sc.today]) + V22.schedSig([]);
  if (sig === sc.sig) return false;
  sc.sig = sig;
  const p = V22.planOf(rows); if (!p) return false;
  const tt = timeTable(p, { period: sc.period, today: sc.today }); if (!tt) return false;
  const same = JSON.stringify(tt.rows) === JSON.stringify(g.tbl.rows) && JSON.stringify(tt.cellStyle) === JSON.stringify(g.tbl.cellStyle || {});
  if (same) return false;
  const widthChanged = tt.rows[0].length !== g.tbl.rows[0]?.length;
  g.tbl.rows = tt.rows; g.tbl.header = tt.header; g.tbl.cellStyle = tt.cellStyle;
  if (widthChanged) { delete g.tbl.colW; delete g.tbl.fmt; }
  V12.rebuildTable(g);
  return true;
}
export function updateTimeTables() {
  let tables = null;
  for (const g of V16.allTables()) {
    if (g.tbl.sched?.kind !== 'timetable') continue;
    tables ||= V16.allTables();
    try { syncTimeTable(g, tables); } catch (e) { console.error(e); }
  }
}
{
  const prev = M.hooks.preCommit;
  M.hooks.preCommit = () => { prev?.(); updateTimeTables(); };
}

// ================================================================ time schedule chart (RAB style, S-curve over the bars)
V12.CHART_KEYS.push('period', 'baseline', 'showBaseline');
V12.chartBuilders.timesched = (ctx) => {
  const { c, W, kids, txt, rect, lineP, mw, labels, series, col } = ctx;
  const S0 = series[0]?.values || [], E0 = series[1]?.values || [], Wt = series[2]?.values || [], P = series[3]?.values || null;
  const base = c.dateBase ? V21.parseDate(c.dateBase) : null, period = c.period || 'week';
  const today = todayOf(c, base);
  const tp = timePlan(S0, E0, Wt, P, { base, period, today });
  if (!tp) { kids.push(ctx.frame()); return { kids, w: W, h: ctx.H }; }
  const nT = tp.tasks.length, nP = tp.plan.length, bnd = tp.bounds;
  const showAct = !!(tp.status && tp.actual != null && today >= tp.lo - 1e-9 && today <= tp.hi + 1e-9);
  const crit = Array.isArray(c.crit) && c.crit.some(Boolean) ? c.crit : null;
  const headN = base != null ? 3 : 2, footN = 2 + (showAct ? 2 : 0);
  const legN = c.legend === false ? 0 : 1;
  const top = ctx.top, bottom = ctx.bottom - legN * ctx.fs * 1.7;
  const rowH = (bottom - top) / (headN + nT + footN);
  const fs = Math.max(2, Math.min(ctx.fs, rowH / 1.35));
  const small = fs * 0.78;
  // columns
  const cNo = Math.max(mw('No', { size: fs }), mw(String(nT), { size: fs })) + 4;
  const footLabels = [`Rencana / ${periodWord(period).toLowerCase()} (%)`, 'Rencana kumulatif (%)', 'Realisasi kumulatif (%)', 'Deviasi (%)'];
  const cTask = Math.min(W * 0.32, Math.max(mw('Uraian Pekerjaan', { size: fs }) * 1.12 + fs * 0.6,...labels.map((l) => mw(String(l), { size: fs })), ...footLabels.map((l) => mw(l, { size: small }) - cNo + 2)) + 6);
  const cB = Math.max(mw('Bobot', { size: fs }), mw('100,00', { size: fs })) + 6;
  const x0 = 1, xT = x0 + cNo, xB = xT + cTask, xP = xB + cB, xR = W - 1;
  const pw = (xR - xP) / nP;
  const X = (t) => {
    if (t <= bnd[0]) return xP;
    for (let k = 0; k < nP; k++) if (t <= bnd[k + 1] + 1e-9) return xP + pw * (k + (t - bnd[k]) / (bnd[k + 1] - bnd[k]));
    return xR;
  };
  const yH = top, yT = top + headN * rowH, yF = yT + nT * rowH, yE = yF + footN * rowH;
  // backgrounds
  rect(x0, yH, xR - x0, headN * rowH, '#e7ecf2', 'head');
  for (let i = 1; i < nT; i += 2) rect(x0, yT + i * rowH, xR - x0, rowH, '#f6f8fa', 'zebra');
  rect(x0, yF, xR - x0, footN * rowH, '#eef1f5', 'footBg');
  // header texts
  const midH = yH + (headN * rowH) / 2 + fs * 0.33;
  txt(x0 + cNo / 2, midH, 'No', { align: 'center', size: fs, weight: 700, part: 'headText' });
  txt(xT + 3, midH, 'Uraian Pekerjaan', { size: fs, weight: 700, part: 'headText' });
  txt(xB + cB / 2, midH - fs * 0.55, 'Bobot', { align: 'center', size: fs, weight: 700, part: 'headText' });
  txt(xB + cB / 2, midH + fs * 0.6, '(%)', { align: 'center', size: small, part: 'headText' });
  txt((xP + xR) / 2, yH + rowH / 2 + fs * 0.33, periodWord(period) + ' ke-', { align: 'center', size: fs, weight: 700, part: 'headText' });
  const dates = periodDates(tp, base);
  const pf = Math.min(small, (pw - 1) / Math.max(1, mw('00', { size: 1 })) * 0.95);
  for (let k = 0; k < nP; k++) {
    const cx = xP + pw * (k + 0.5);
    txt(cx, yH + rowH * 1.5 + pf * 0.33, String(k + 1), { align: 'center', size: Math.min(fs, pf * 1.15), weight: 700, part: 'period' });
    if (dates) { const ds = Math.min(small * 0.9, (pw - 1) / Math.max(1, mw(dates[k], { size: 1 }))); if (ds >= 1.4) txt(cx, yH + rowH * 2.5 + ds * 0.33, dates[k], { align: 'center', size: ds, fill: '#5a6068', part: 'date' }); }
  }
  // task rows
  const vfs = Math.min(small, (pw - 1) / Math.max(1, mw('00,00', { size: 1 })));
  tp.tasks.forEach((t, r) => {
    const i = t.index, y = yT + r * rowH, cy = y + rowH / 2;
    txt(x0 + cNo / 2, cy + fs * 0.33, String(r + 1), { align: 'center', size: fs, part: 'no' });
    txt(xT + 3, cy + fs * 0.33, String(labels[i] ?? ''), { size: fs, part: 'task' });
    txt(xP - 3, cy + fs * 0.33, f2(t.pct), { align: 'right', size: fs, part: 'weight' });
    const isCrit = crit && crit[i], cc = isCrit ? RED : col(0);
    const s = S0[i], e = Math.max(s, E0[i]);
    if (e - s < 1e-9) {
      const rr = rowH * 0.28, xm = X(s);
      const d = lineP([[xm, cy - rr], [xm + rr, cy], [xm, cy + rr], [xm - rr, cy]], null, 0, 'milestone', true, cc); d.dataIndex = i;
    } else {
      const bh = rowH * 0.46;
      const b = rect(X(s), cy - bh / 2, Math.max(0.4, X(e) - X(s)), bh, V20.mix(cc, 0.55), 'bar'); b.dataIndex = i;
    }
    if (c.values !== false && vfs >= 1.6) t.per.forEach((v, k) => { if (v > 1e-9) txt(xP + pw * (k + 0.5), cy + vfs * 0.33, f2(v), { align: 'center', size: vfs, fill: '#1d2733', part: 'cellValue' }); });
  });
  // footer rows
  const fRow = (n, label, vals, cols = null, bob = '') => {
    const y = yF + n * rowH, cy = y + rowH / 2;
    txt(x0 + 3, cy + small * 0.33, label, { size: small, weight: 700, part: 'foot' });
    if (bob) txt(xP - 3, cy + small * 0.33, bob, { align: 'right', size: small, weight: 700, part: 'foot' });
    vals.forEach((v, k) => { if (v === '' || v == null) return; const fsz = Math.min(small, (pw - 1) / Math.max(1, mw(String(v), { size: 1 }))); if (fsz >= 1.3) txt(xP + pw * (k + 0.5), cy + fsz * 0.33, String(v), { align: 'center', size: fsz, fill: cols?.[k] || '#1d2733', weight: cols?.[k] ? 700 : 400, part: 'footValue' }); });
  };
  fRow(0, footLabels[0], tp.plan.map(f2), null, f2(tp.tasks.reduce((a, t) => a + t.pct, 0)));
  fRow(1, footLabels[1], tp.cum.map(f2));
  if (showAct) {
    const at = (v) => tp.plan.map((_, k) => (k === tp.status.idx ? v : ''));
    fRow(2, footLabels[2], at(f2(tp.actual)), at(ORANGE));
    const dc = tp.status.dev >= -1e-9 ? GREEN : RED;
    fRow(3, footLabels[3], at((tp.status.dev >= 0 ? '+' : '−') + f2(Math.abs(tp.status.dev))), at(dc));
  }
  // grid
  const gc = '#b9c1ca';
  for (let r = 1; r < headN + nT + footN; r++) {
    const y = yH + r * rowH; if (r < headN) { lineP([[xP, y], [xR, y]], gc, 0.3, 'grid'); continue; }
    lineP([[x0, y], [xR, y]], r === headN || r === headN + nT ? '#6a7480' : gc, r === headN || r === headN + nT ? 0.6 : 0.3, 'grid');
  }
  for (const x of [xT, xB, xP]) lineP([[x, yH], [x, yE]], gc, 0.4, 'grid');
  for (let k = 1; k < nP; k++) lineP([[xP + pw * k, yH + rowH], [xP + pw * k, yE]], gc, 0.3, 'grid');
  const bd = lineP([[x0, yH], [xR, yH], [xR, yE], [x0, yE]], '#4a525c', 0.7, 'border', true); bd.join = 'miter';
  // the S-curve over the task rows: 0% at the bottom of the last task row, 100% at the top of the first
  const Y = (v) => yF - (Math.max(0, Math.min(100, v)) / 100) * (yF - yT);
  const pts = [[X(bnd[0]), Y(0)], ...tp.cum.map((v, k) => [X(bnd[k + 1]), Y(v)])];
  const cl = lineP(pts, c.curveColor || NAVY, 1.1, 'curve'); cl.seriesIndex = 0;
  pts.forEach(([x, y], k) => { const d = M.makePath(G.ellipseSubs(x, y, 0.7, 0.7), { fill: c.curveColor || NAVY, stroke: null, sw: 0 }); d.chartPart = 'curvePt'; d.dataIndex = k; kids.push(d); });
  txt(xR - 1.5, yT + fs * 0.95, '100%', { align: 'right', size: small, fill: c.curveColor || NAVY, part: 'curveLabel' });
  if (showAct) {
    const xt = X(today);
    const ln = lineP([[xt, yT], [xt, yE]], RED, 0.7, 'today'); ln.dash = [2, 1.5];
    const d1 = M.makePath(G.ellipseSubs(xt, Y(tp.status.plan), 1.2, 1.2), { fill: c.curveColor || NAVY, stroke: '#ffffff', sw: 0.3 }); d1.chartPart = 'planNow'; kids.push(d1);
    const d2 = M.makePath(G.ellipseSubs(xt, Y(tp.actual), 1.5, 1.5), { fill: ORANGE, stroke: '#ffffff', sw: 0.3 }); d2.chartPart = 'actual'; kids.push(d2);
  }
  // legend
  if (legN) {
    const lf = ctx.fs * 0.85, y = ctx.bottom - ctx.fs * 0.6;
    const items = [['line', 'Rencana kumulatif (kurva S)', c.curveColor || NAVY], ['bar', 'Durasi pekerjaan', V20.mix(col(0), 0.55)]];
    if (crit) items.push(['bar', 'Jalur kritis', V20.mix(RED, 0.55)]);
    if (showAct) items.push(['dot', `Realisasi ${f2(tp.actual)}% (rencana ${f2(tp.status.plan)}%)`, ORANGE]);
    let x = x0 + 2;
    for (const [kind, name, cc] of items) {
      if (kind === 'line') lineP([[x, y - lf * 0.3], [x + lf * 1.4, y - lf * 0.3]], cc, 1.1, 'legend');
      else if (kind === 'dot') { const d = M.makePath(G.ellipseSubs(x + lf * 0.7, y - lf * 0.3, lf * 0.35, lf * 0.35), { fill: cc, stroke: null, sw: 0 }); d.chartPart = 'legend'; kids.push(d); }
      else rect(x, y - lf * 0.6, lf * 1.4, lf * 0.6, cc, 'legend');
      txt(x + lf * 1.8, y, name, { size: lf, fill: '#3b3f45', part: 'legend' });
      x += lf * 1.8 + mw(name, { size: lf }) + lf * 1.6;
    }
  }
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};
V12.CHART_TYPES.push(['timesched', 'Time schedule + kurva S']);
V22.SCHED_KINDS.timesched = (rows) => { const p = V22.planOf(rows); return p && { labels: p.labels, series: V22.scurveSeries(p), dateBase: p.dateBase || null, crit: p.hasDeps ? p.critical : null }; };
/** Time schedule chart (RAB style) from a schedule: data text / rows, period 'week' | '2week' | 'month', today. */
CMD.insertTimeSchedule = (opts = {}) => {
  const rows = opts.rows || (typeof opts.data === 'string' ? V22.textRows(opts.data) : null);
  const p = rows && V22.planOf(rows);
  if (!p) { toast('Jadwal tidak terbaca (kolom: pekerjaan, mulai, selesai/durasi, bobot/nilai, progres)'); return null; }
  V22.warnPlan(p);
  const tp = planTime(p, opts);
  const nRows = (p.dateBase ? 3 : 2) + p.labels.length + 2 + (tp?.status && tp.actual != null ? 2 : 0);
  const o = { title: 'Time Schedule & Kurva S', ...opts, type: 'timesched', data: { labels: p.labels, series: V22.scurveSeries(p) }, dateBase: p.dateBase || null, crit: p.hasDeps && opts.critical !== false ? p.critical : null, period: opts.period || 'week' };
  delete o.rows;
  if (o.w === undefined) o.w = 260 * MM;
  if (o.h === undefined) o.h = (nRows * 5.2 + 22) * MM;
  if (o.values === undefined) o.values = true;
  return CMD.insertChart(o);
};
CMD.timeScheduleFromTable = (opts = {}) => {
  const t = selTables()[0];
  const w = opts.w || (t ? Math.max(240 * MM, M.objBox(t)[2] - M.objBox(t)[0]) : undefined);
  return V22.fromTable('timesched', CMD.insertTimeSchedule, 'Time Schedule dari Tabel', { ...opts, w });
};
const SAMPLE = 'No\tPekerjaan\tMulai\tDurasi\tPendahulu\tNilai (Rp)\tProgres\n1\tPersiapan\t01/12/2026\t5\t\t15.000.000\t100\n2\tGalian\t\t10\t1\t45.000.000\t60\n3\tPondasi\t\t14\t2SS+4\t120.000.000\t10\n4\tSloof\t\t7\t3\t80.000.000\t0\n5\tUtilitas\t\t6\t3FF\t40.000.000\t0\n6\tSerah terima (m)\t\t0\t4,5\t0\t0';
CMD.timeScheduleDialog = async () => {
  const t = selTables()[0];
  const r = await modal('Time Schedule & Kurva S (gaya RAB)', [
    ...(t ? [] : [{ key: 'data', label: 'Jadwal (No, Pekerjaan, Mulai, Durasi/Selesai, Pendahulu [2, 3SS+2, 4FF], Bobot atau Nilai Rp, Progres %)', type: 'area', rows: 8, value: SAMPLE }]),
    { key: 'title', label: 'Judul', type: 'text', value: 'Time Schedule & Kurva S' },
    { key: 'period', label: 'Kolom waktu', type: 'select', value: 'week', options: PERIODS },
    { key: 'today', label: 'Tanggal status (kosong = tanpa realisasi)', type: 'text', value: '' },
    { key: 'as', label: 'Bentuk', type: 'select', value: 'chart', options: [['chart', 'Gambar (batang + kurva S)'], ['table', 'Tabel (angka per minggu, bisa diekspor)'], ['both', 'Keduanya']] },
    ...(t ? [{ key: 'link', label: 'Ikuti tabel (berubah bila tabel diubah)', type: 'check', value: true }] : []),
  ], 'Buat');
  if (!r) return;
  const o = { title: r.title, period: r.period, today: r.today || null };
  if (!t) return CMD.insertTimeSchedule({ ...o, data: r.data });
  let ch = null, tb = null;
  if (r.as !== 'table') ch = CMD.timeScheduleFromTable({ ...o, link: r.link });
  if (r.as !== 'chart') { S.sel = [t.id]; tb = CMD.timeTableFromTable({ ...o, link: r.link }); if (tb && ch) { const a = M.objBox(ch), b = M.objBox(tb); M.transformObj(tb, G.tr(a[0] - b[0], a[3] + 6 * MM - b[1])); M.commit('Time Schedule'); R.request(); } }
  return ch || tb;
};

// ================================================================ baseline on a Gantt
const ganttOf = (gs) => gs.filter((g) => g.chart.type === 'gantt');
/** Keeps the current dates of the selected Gantt charts (all Gantt charts when none is selected) as their baseline. */
CMD.setBaseline = (opts = {}) => {
  let gs = ganttOf(selCharts()); if (!gs.length && !opts.selectedOnly) gs = ganttOf(V16.allCharts());
  if (!gs.length) { toast('Pilih grafik Gantt dulu'); return 0; }
  for (const g of gs) {
    const c = g.chart, base = c.dateBase ? V21.parseDate(c.dateBase) : null, off = base ?? 0;
    const st = c.series?.[0]?.values || [], en = c.series?.[1]?.values || [];
    c.baseline = { labels: (c.labels || []).map(String), start: st.map((v) => v + off), end: en.map((v, i) => (Number.isFinite(v) ? Math.max(st[i], v) : st[i]) + off), abs: base != null, at: isoDay(Math.floor(Date.now() / DAY)) };
    if (opts.at) c.baseline.at = String(opts.at);
    V12.rebuildChart(g);
  }
  M.commit('Simpan Baseline'); R.request();
  toast(`Baseline disimpan (${gs.length} Gantt)`);
  return gs.length;
};
CMD.clearBaseline = () => {
  const gs = ganttOf(selCharts()).filter((g) => g.chart.baseline); if (!gs.length) { toast('Gantt terpilih tidak punya baseline'); return 0; }
  for (const g of gs) { delete g.chart.baseline; V12.rebuildChart(g); }
  M.commit('Hapus Baseline'); R.request(); return gs.length;
};
/** Baseline vs current per task (by name): [{ label, start, end, bStart, bEnd, slipStart, slipEnd }] in the chart's day offsets. */
export function baselineDiff(c) {
  const bl = c.baseline; if (!bl || !Array.isArray(bl.start)) return [];
  const base = c.dateBase ? V21.parseDate(c.dateBase) : null, off = bl.abs ? base ?? 0 : 0;
  const idx = new Map(bl.labels.map((l, i) => [String(l), i]));
  const st = c.series?.[0]?.values || [], en = c.series?.[1]?.values || [];
  return (c.labels || []).map((l, i) => {
    const j = idx.get(String(l)); if (j == null) return null;
    const bS = bl.start[j] - off, bE = bl.end[j] - off;
    const e = Number.isFinite(en[i]) ? Math.max(st[i], en[i]) : st[i];
    return { i, label: String(l), start: st[i], end: e, bStart: bS, bEnd: bE, slipStart: st[i] - bS, slipEnd: e - bE };
  }).filter(Boolean);
}
{
  const prevGantt = V12.chartBuilders.gantt;
  V12.chartBuilders.gantt = (ctx) => {
    const out = prevGantt(ctx);
    const c = ctx.c;
    if (!c.baseline || c.showBaseline === false) return out;
    const diff = baselineDiff(c); if (!diff.length) return out;
    const { kids, fs, txt, rect, lineP, mw } = ctx;
    const frame = kids.pop();
    const st = c.series?.[0]?.values || [], en = c.series?.[1]?.values || [];
    const boxes = new Map(); let ref = null;
    for (const k of kids) {
      if ((k.chartPart !== 'bar' && k.chartPart !== 'milestone') || k.dataIndex == null) continue;
      const b = M.objBox(k); boxes.set(k.dataIndex, b);
      const d = en[k.dataIndex] - st[k.dataIndex];
      if (k.chartPart === 'bar' && d > 0 && (!ref || d > ref.d)) ref = { i: k.dataIndex, d, b };
    }
    if (!ref) { kids.push(frame); return out; }
    const kx = (ref.b[2] - ref.b[0]) / ref.d, X = (t) => ref.b[0] + (t - st[ref.i]) * kx;
    const lo = Math.min(0, ...st.filter(Number.isFinite)), hi = Math.max(lo + 1, ...en.filter(Number.isFinite));
    const xmin = X(lo), xmax = X(hi), bh = ref.b[3] - ref.b[1], hh = bh * 0.24;
    let late = 0;
    for (const d of diff) {
      const b = boxes.get(d.i); if (!b) continue;
      const yc = (b[1] + b[3]) / 2, y0 = yc + bh / 2 + bh * 0.07;
      if (d.bEnd - d.bStart < 1e-9) {
        const x = Math.max(xmin, Math.min(xmax, X(d.bStart))), r = hh * 0.9;
        const m = lineP([[x, y0], [x + r, y0 + r], [x, y0 + 2 * r], [x - r, y0 + r]], null, 0, 'baseline', true, GREY); m.dataIndex = d.i;
      } else {
        const a = Math.max(xmin, Math.min(xmax, X(d.bStart))), z = Math.max(xmin, Math.min(xmax, X(d.bEnd)));
        const p = rect(a, y0, Math.max(0.3, z - a), hh, GREY, 'baseline'); p.dataIndex = d.i;
      }
      if (d.slipEnd > 1e-6) late++;
      if (c.values !== false && Math.abs(d.slipEnd) >= 0.5) {
        const unit = c.dateBase ? ' hr' : '';
        const s = (d.slipEnd > 0 ? '+' : '−') + V12.fmtNum(Math.abs(d.slipEnd), 1) + unit;
        const t = txt(Math.min(xmax, Math.max(b[2], X(d.bEnd))) + 2, y0 + hh + fs * 0.12, s, { size: fs * 0.66, fill: d.slipEnd > 0 ? RED : GREEN, weight: 700, part: 'slip' }); t.dataIndex = d.i;
      }
    }
    // legend next to "Jalur kritis" (or on its own)
    const legs = kids.filter((k) => k.chartPart === 'legend');
    const x = legs.length ? Math.max(...legs.map((k) => M.objBox(k)[2])) + fs * 0.9 : 2;
    const y = ctx.top + fs * 1.6 - fs * 0.45;
    rect(x, y - fs * 0.42, fs * 0.9, fs * 0.28, GREY, 'legend');
    const lab = `Baseline${c.baseline.at ? ' ' + V21.fmtDay(V21.parseDate(c.baseline.at) ?? 0, true) : ''}${late ? ` — ${late} tugas mundur` : ''}`;
    txt(x + fs * 1.15, y, lab, { size: fs * 0.82, fill: late ? RED : '#5a6068', part: 'legend' });
    void mw;
    kids.push(frame);
    return out;
  };
}

// ================================================================ export the schedule (Excel / CSV)
/**
 * Plan → sheets for export: Jadwal (No, Uraian, Mulai, Selesai, Durasi, Pendahulu, Float, Kritis, Bobot %, Nilai,
 * Progres) and the weekly time schedule. → [{ name, t }] ready for V15.tablesToXlsx.
 */
export function scheduleSheets(p, o = {}) {
  const base = p.dateBase ? V21.parseDate(p.dateBase) : null;
  const sr = V22.scurveSeries(p), w = sr[2].values, tot = w.reduce((a, b) => a + b, 0) || 1;
  const head = ['No', 'Uraian Pekerjaan', 'Mulai', 'Selesai', base != null ? 'Durasi (hari)' : 'Durasi', 'Pendahulu', 'Float', 'Kritis', 'Bobot (%)'];
  if (p.value) head.push('Nilai (Rp)');
  if (p.prog) head.push('Progres (%)');
  const rows = [head];
  p.labels.forEach((l, i) => {
    const s = p.start[i], e = p.end[i], d = e - s;
    const day = (v) => (base != null ? isoDay(base + v) : raw2(v));
    const deps = (p.deps[i] || []).map((j, k) => V22.depText(p.nos?.[j] ?? String(j + 1), p.types?.[i]?.[k] || 'FS', p.lags[i][k])).join(', ');
    const r = [p.nos?.[i] ?? String(i + 1), l, day(s), day(d > 0 && base != null ? e - 1 : base != null ? s : e), raw2(d), deps, raw2(p.float?.[i] || 0), p.critical?.[i] ? 'Ya' : '', raw2((100 * w[i]) / tot)];
    if (p.value) r.push(raw2(p.value[i]));
    if (p.prog) r.push(raw2(p.prog[i]));
    rows.push(r);
  });
  const fmt = head.map((x, c) => (c === 2 || c === 3 ? (base != null ? { kind: 'date' } : null) : x === 'Nilai (Rp)' ? { kind: 'rp' } : x === 'Bobot (%)' ? { kind: 'num', dec: 2 } : null));
  const sheets = [{ name: 'Jadwal', t: V12.tableOpts({ rows, header: 1, size: 9, fmt }) }];
  const tt = timeTable(p, o);
  if (tt) {
    const rr = tt.rows.map((r, ri) => (ri < tt.header ? r : r.map((x, c) => (c >= 2 && x !== '' && V12.isNum(x) ? raw2(V12.parseNum(x)) : x))));
    sheets.push({ name: 'Time Schedule', t: V12.tableOpts({ rows: rr, header: tt.header, size: 9 }) });
  }
  return sheets;
}
const schedSource = () => {
  const t = selTables()[0]; if (t) return sourceRows(t).rows;
  const ch = selCharts().find((g) => g.chart.sched); if (ch) { const gs = V16.sourceTables(ch.chart.sched.src); if (gs.length) return V22.tableRows(gs); }
  const tt = selTables()[0] || V16.allTables().find((g) => g.tbl.sched?.kind === 'timetable' && S.sel.includes(g.id));
  if (tt?.tbl.sched) { const gs = V16.sourceTables(tt.tbl.sched.src); if (gs.length) return V22.tableRows(gs); }
  return null;
};
const docBase = () => String(S.name || 'Jadwal').replace(/\.[a-z]+$/i, '');
/**
 * Exports the schedule of the selected table (or of the table a selected schedule chart follows).
 * opts.fmt 'xlsx' (sheets Jadwal + Time Schedule) | 'csv' (Jadwal, ';') | 'csv,'; opts.path writes there,
 * opts.noSave returns { data, names } only; opts.period / today for the time-schedule sheet.
 */
CMD.exportSchedule = async (opts = {}) => {
  const rows = opts.rows || schedSource(); if (!rows) { toast('Pilih tabel jadwal (atau grafik jadwal yang tertaut) dulu'); return null; }
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const fmt = opts.fmt || 'xlsx', sheets = scheduleSheets(p, opts);
  const data = fmt === 'xlsx' ? V15.tablesToXlsx(sheets) : new TextEncoder().encode(V15.tableToCsv(sheets[0].t, fmt === 'csv,' ? ',' : ';'));
  const ext = fmt === 'xlsx' ? 'xlsx' : 'csv';
  if (opts.noSave) return { data, names: sheets.map((s) => s.name), plan: p };
  if (opts.path) { await window.bla.fs.write(opts.path, data); return { path: opts.path, names: sheets.map((s) => s.name) }; }
  const r = await window.bla.exportFile({ defaultPath: `${docBase()}-jadwal.${ext}`, filters: [ext === 'xlsx' ? { name: 'Excel', extensions: ['xlsx'] } : { name: 'CSV', extensions: ['csv'] }], data });
  if (r && r.path) toast('Jadwal diekspor ke ' + V13.baseName(r.path));
  return r;
};
CMD.exportScheduleDialog = async () => {
  const r = await modal('Ekspor Jadwal', [
    { key: 'fmt', label: 'Format', type: 'select', value: 'xlsx', options: [['xlsx', 'Excel .xlsx (Jadwal + Time Schedule)'], ['csv', 'CSV titik koma (Excel Indonesia)'], ['csv,', 'CSV koma']] },
    { key: 'period', label: 'Kolom waktu (sheet Time Schedule)', type: 'select', value: 'week', options: PERIODS },
    { key: 'today', label: 'Tanggal status (kosong = tanpa realisasi)', type: 'text', value: '' },
  ], 'Ekspor…');
  if (r) return CMD.exportSchedule({ fmt: r.fmt, period: r.period, today: r.today || null });
  return null;
};

// ================================================================ panel buttons
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (t) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Time Schedule…', () => CMD.timeScheduleDialog(), 'Time schedule gaya RAB: bobot per minggu + kurva S'),
      btn('Ekspor Jadwal…', () => CMD.exportScheduleDialog(), 'Jadwal (tanggal, float, kritis, bobot) + time schedule ke Excel / CSV')));
    if (c && c.chart?.type === 'gantt') b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Simpan Baseline', () => CMD.setBaseline({ selectedOnly: true }), 'Simpan tanggal saat ini sebagai baseline (pembanding)'),
      ...(c.chart.baseline ? [btn('Hapus Baseline', () => CMD.clearBaseline(), 'Hapus baseline grafik ini')] : [])));
  };
}
