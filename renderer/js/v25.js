// BLA Vector 0.25 — resource leveling with crew limits, calendar per task (v22 planOf), cost actuals from an opname
// table (EV / AC / SPI / CPI), Primavera P6 XER import + export, automatic weekly report (A4 artboard + PDF).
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
import * as V23 from './v23.js';
import * as V24 from './v24.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const DAY = 86400000;
const isoDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const dmy = (n) => { const d = new Date(n * DAY); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const r2 = (v) => Math.round(v * 100) / 100;
const rp = (v) => Math.round(v).toLocaleString('id-ID');
const f2 = (v) => (r2(v) + 0).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const baseOf = (p) => (p?.dateBase ? V21.parseDate(p.dateBase) : null);
const rowsOf = (opts) => opts.rows || (typeof opts.data === 'string' ? V22.textRows(opts.data) : Array.isArray(opts.data) ? opts.data : null);
const isFormula = (s) => typeof s === 'string' && s.length > 1 && s[0] === '=';
const srcRows = (t) => { const key = V16.tableKey(t), gs = V16.sourceTables(key); return { key, gs: gs.length ? gs : [t], rows: V22.tableRows(gs.length ? gs : [t]) }; };
const holDays = (p) => (p?.workDays?.cal?.holidays || []).map((x) => (typeof x === 'number' ? x : V21.parseDate(typeof x === 'string' ? x : x?.date))).filter((v) => v != null);
/** Per-task work index (absolute day numbers): { toW, fromW, cal, endCal, isWork }. */
function taskIndexes(p) {
  const base = baseOf(p) ?? 0, hol = holDays(p), cache = new Map();
  const ID = { toW: (d) => d - base, fromW: (k) => base + k, cal: (k) => base + k, endCal: (e) => base + e, isWork: () => true };
  const of = (days) => {
    if (!cache.has(days)) {
      const wc = p.dateBase ? V22.workCal({ days, holidays: hol }) : null;
      cache.set(days, wc ? { ...V22.workIndex(wc, base), isWork: wc.isWork } : ID);
    }
    return cache.get(days);
  };
  const def = p.workDays?.cal?.days || 7;
  return p.labels.map((_, i) => of(p.workDays?.cals?.[i] ?? def));
}

// ================================================================ resource leveling
/** "12" → { Total: 12 }; "Tukang 8, Pekerja 12" → per type (V22.parseRes); "Total 20, Tukang 8" → both. */
export function parseLimits(s) {
  if (s && typeof s === 'object') return s;
  const t = String(s ?? '').trim(); if (!t) return null;
  if (V12.isNum(t)) { const v = V12.parseNum(t); return v > 0 ? { Total: v } : null; }
  const r = V22.parseRes(t); if (!r) return null;
  for (const k of Object.keys(r)) if (/^(total|jumlah|semua|all)$/i.test(k)) { r.Total = r[k]; if (k !== 'Total') delete r[k]; }
  return r;
}
/**
 * Serial leveling: tasks in order of their CPM start (then float), each delayed (never pulled earlier) until the daily
 * crew stays within the limits. Dependencies are kept on the levelled dates; each task counts in its own calendar.
 * → { start, end (offsets like p), delay [calendar days], forced [task needed a later start of its own], finish,
 *     extension, peakBefore, peakAfter, moved: [i], over: [i where the task alone exceeds a limit], plan }.
 */
export function level(p, limits) {
  const lim = parseLimits(limits);
  if (!p?.res || !lim) return null;
  const n = p.labels.length, base = baseOf(p) ?? 0, W = taskIndexes(p);
  const ix = (w, day) => w.toW(Math.ceil(day - 1e-9));
  const succ = p.labels.map(() => []);
  p.deps.forEach((ps, i) => ps.forEach((j) => succ[j].push(i)));
  const usage = new Map();   // day → { type: n, Total }
  const use = (d) => { if (!usage.has(d)) usage.set(d, { Total: 0 }); return usage.get(d); };
  const tot = (r) => Object.values(r).reduce((a, v) => a + v, 0);
  const types = Object.keys(lim).filter((k) => k !== 'Total');
  const over = [], ES = new Array(n), EF = new Array(n), KS = new Array(n), forced = new Array(n).fill(false);
  const daysOf = (w, k, d) => { const out = []; for (let q = 0; q < Math.ceil(d - 1e-9); q++) out.push(w.fromW(k + q)); return out; };
  const fits = (r, days, skip) => days.every((day) => {
    const u = usage.get(day); if (!u) return true;
    if (lim.Total != null && !skip.has('Total') && u.Total + tot(r) > lim.Total + 1e-9) return false;
    return types.every((k) => skip.has(k) || !r[k] || (u[k] || 0) + r[k] <= lim[k] + 1e-9);
  });
  const done = new Array(n).fill(false), npred = p.deps.map((x) => x.length);
  const prio = p.labels.map((_, i) => i).sort((a, b) => p.start[a] - p.start[b] || (p.float[a] || 0) - (p.float[b] || 0) || a - b);
  for (let step = 0; step < n; step++) {
    const i = prio.find((x) => !done[x] && npred[x] === 0);
    if (i == null) break;
    const w = W[i], d = p.dur[i], r = p.res[i] || {};
    let k0 = ix(w, base + p.start[i]);
    const kOrig = k0;
    p.deps[i].forEach((j, q) => {
      const L = p.lags[i][q], t = p.types[i][q];
      k0 = Math.max(k0, t === 'SS' ? ix(w, ES[j]) + L : t === 'FF' ? ix(w, EF[j]) + L - d : t === 'SF' ? ix(w, ES[j]) + L - d : ix(w, EF[j]) + L);
    });
    const skip = new Set();
    if (lim.Total != null && tot(r) > lim.Total + 1e-9) skip.add('Total');
    for (const k of types) if ((r[k] || 0) > lim[k] + 1e-9) skip.add(k);
    if (skip.size) over.push(i);
    let k = k0;
    if (d > 0 && tot(r) > 0) {
      let tries = 0;
      while (!fits(r, daysOf(w, k, d), skip) && tries < 2000) { k++; tries++; }
      if (tries >= 2000) { k = k0; if (!over.includes(i)) over.push(i); }
      for (const day of daysOf(w, k, d)) { const u = use(day); u.Total += tot(r); for (const t in r) u[t] = (u[t] || 0) + r[t]; }
    }
    forced[i] = k > k0 + 1e-9 && k > kOrig;
    KS[i] = k; ES[i] = w.cal(k); EF[i] = d > 0 ? w.endCal(k + d) : ES[i];
    done[i] = true;
    for (const s of succ[i]) npred[s]--;
  }
  for (let i = 0; i < n; i++) if (!done[i]) { ES[i] = base + p.start[i]; EF[i] = base + p.end[i]; }
  const start = ES.map((v) => v - base), end = EF.map((v) => v - base);
  const finish = Math.max(...end);
  const plan = { ...p, start, end, finish };
  const mb = V24.manpower(p), ma = V24.manpower(plan);
  const delay = start.map((v, i) => r2(v - p.start[i]));
  return { start, end, delay, forced, finish, extension: r2(finish - p.finish), peakBefore: mb?.peak ?? 0, peakAfter: ma?.peak ?? 0, moved: delay.map((v, i) => i).filter((i) => delay[i] > 1e-9), over, plan, limits: lim };
}
const limitTotal = (lim) => (lim.Total != null ? lim.Total : Object.values(lim).reduce((a, v) => a + v, 0));
/** Before / after crew per period with the limit line. */
export function levelChart(p, lv, period = 'day') {
  const a = V24.manpower(p, { period }), b = V24.manpower(lv.plan, { period });
  const nL = Math.max(a.labels.length, b.labels.length), labels = (a.labels.length >= b.labels.length ? a : b).labels.slice(0, nL);
  const pad = (v) => labels.map((_, i) => v[i] ?? 0);
  const L = limitTotal(lv.limits);
  return {
    labels, type: 'combo', lineSeries: [2], legend: true,
    series: [{ name: 'Sebelum', values: pad(a.total) }, { name: 'Sesudah', values: pad(b.total) }, { name: 'Batas', values: labels.map(() => L) }],
    note: `Puncak ${V12.fmtNum(lv.peakBefore, 2)} → ${V12.fmtNum(lv.peakAfter, 2)} orang · ${lv.moved.length} tugas digeser · selesai ${lv.extension > 0 ? '+' + V12.fmtNum(lv.extension, 1) + ' hari' : 'tetap'}`,
  };
}
/**
 * Levels the selected schedule table: opts.limits ("12" or "Tukang 8, Pekerja 12"), opts.apply (default true) writes
 * the new start dates back (only tasks that need a later start of their own; Selesai too when there is no Durasi
 * column), opts.chart adds the before/after crew chart. → the level() result.
 */
CMD.levelSchedule = (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const { gs, rows } = srcRows(t);
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  if (!p.res) { toast('Tidak ada kolom tenaga kerja (Tenaga / Pekerja / Tukang)'); return null; }
  if (!p.dateBase) { toast('Perataan perlu kolom Mulai bertanggal'); return null; }
  const lv = level(p, opts.limits); if (!lv) { toast('Batas regu tidak terbaca (mis. "12" atau "Tukang 8, Pekerja 12")'); return null; }
  const base = baseOf(p), c = p.cols;
  let written = 0, skipped = 0;
  if (opts.apply !== false && lv.moved.length) {
    const want = new Map();   // label → queue of task indexes
    p.labels.forEach((l, i) => { const k = l.trim().toLowerCase(); if (!want.has(k)) want.set(k, []); want.get(k).push(i); });
    for (const g of gs) {
      const tb = M.get(g.id) || g, hd = V12.tableOpts(tb.tbl).header ?? 1;
      const hs = tb.tbl.rows[0] || [];
      if (!/mulai|start|awal/i.test(String(hs[c.start] ?? ''))) { skipped++; continue; }
      tb.tbl.rows.forEach((r, ri) => {
        if (ri < hd) return;
        const q = want.get(String(r[c.task] ?? '').trim().toLowerCase()); if (!q?.length) return;
        const i = q.shift(); if (!lv.forced[i]) return;
        if (isFormula(r[c.start])) { skipped++; return; }
        r[c.start] = dmy(base + lv.start[i]);
        if (c.dur < 0 && c.end >= 0 && !isFormula(r[c.end])) r[c.end] = dmy(base + Math.max(lv.start[i], Math.ceil(lv.end[i] - 1e-9) - 1));
        written++;
      });
      V12.rebuildTable(tb);
    }
  }
  let ch = null;
  if (opts.chart) {
    const d = levelChart(p, lv, opts.period || 'day');
    const b = M.objBox(t);
    ch = CMD.insertChart({ title: 'Perataan Tenaga Kerja', yTitle: 'Orang', w: Math.max(150 * MM, b[2] - b[0]), h: 75 * MM, type: 'combo', data: { labels: d.labels, series: d.series }, lineSeries: d.lineSeries, legend: true, note: d.note, commit: false });
    if (ch) { const cb = M.objBox(ch); M.transformObj(ch, G.tr(b[0] - cb[0], b[3] + 6 * MM - cb[1])); }
  }
  if (opts.commit !== false) { if (ch) S.sel = [ch.id]; M.commit('Perataan Sumber Daya'); emit('selection'); R.request(); }
  toast(lv.moved.length ? `${lv.moved.length} tugas digeser · puncak ${V12.fmtNum(lv.peakBefore, 2)} → ${V12.fmtNum(lv.peakAfter, 2)} orang · selesai ${lv.extension > 0 ? '+' + V12.fmtNum(lv.extension, 1) + ' hari' : 'tetap'}${lv.over.length ? ` · ${lv.over.length} tugas sendiri melebihi batas` : ''}` : 'Sudah dalam batas regu — tidak ada yang digeser');
  return { ...lv, written, skipped, chart: ch };
};
CMD.levelDialog = async () => {
  if (!selTables()[0]) { toast('Pilih tabel jadwal (dengan kolom Tenaga) dulu'); return null; }
  const r = await modal('Perataan Sumber Daya (batas regu)', [
    { key: 'limits', label: 'Batas orang per hari — angka (total) atau per jenis: "Tukang 8, Pekerja 12"', type: 'text', value: S.settings?.levelLimits || '12' },
    { key: 'apply', label: 'Tulis tanggal Mulai baru ke tabel', type: 'check', value: true },
    { key: 'chart', label: 'Grafik sebelum / sesudah', type: 'check', value: true },
    { key: 'period', label: 'Grafik per', type: 'select', value: 'day', options: V24.MP_PERIODS },
  ], 'Ratakan');
  if (!r) return null;
  if (S.settings) S.settings.levelLimits = r.limits;
  return CMD.levelSchedule({ limits: r.limits, apply: !!r.apply, chart: !!r.chart, period: r.period });
};

// ================================================================ cost actuals from an opname table
const H_ODATE = /^(tanggal|tgl\.?|date|minggu|mg\.?|periode|week|opname|s\.?\s?d\.?)/;
const H_AC = /realisasi biaya|biaya|\bac\b|aktual|pengeluaran|\brp\b|actual cost|keluar/;
const H_EV = /prestasi|progres|progress|fisik|%|\bev\b|capaian|bobot/;
const H_CUM = /kum|s\.?\s?d\.?|cum|total|akumulasi/;
const periodDay = (s, base) => {
  const d = V21.parseDate(s); if (d != null) return d;
  const k = /^(?:mg|minggu|m|week|w|p)?\.?\s*(\d+)$/i.exec(String(s ?? '').trim());
  return k && base != null ? base + 7 * +k[1] - 1 : null;
};
/**
 * Opname rows → { points: [{ day (absolute, the date it covers through), ac (Rp, cumulative) | null, ev (% , cumulative) | null }], layout }.
 * Long layout: a date / week column with Biaya (Rp) and/or Prestasi (%) columns (per period, or cumulative when the
 * header says kum / s.d.). Matrix layout: task rows × date columns of cumulative progress %, weighted with the plan.
 */
export function parseOpname(rows, p = null) {
  const g = (rows || []).map((r) => r.map((x) => String(x ?? '').trim())).filter((r) => r.some(Boolean));
  if (g.length < 2) return null;
  const head = g[0].map((x) => x.toLowerCase()), base = baseOf(p);
  const dateCols = head.map((x, i) => (i > 0 && V21.parseDate(g[0][i]) != null ? i : -1)).filter((i) => i >= 0);
  if (dateCols.length >= 1 && p && !head.some((x) => H_AC.test(x) && !V21.parseDate(x))) {
    // matrix: first non-date column = task
    const w = p.weight && p.weight.some((v) => v > 0) ? p.weight : p.start.map((s, i) => Math.max(1, p.end[i] - s));
    const W = w.reduce((a, v) => a + v, 0) || 1;
    const idx = new Map(p.labels.map((l, i) => [l.trim().toLowerCase(), i]));
    const cT = head.findIndex((x, i) => !dateCols.includes(i) && /tugas|pekerjaan|uraian|kegiatan|item|nama|task/.test(x));
    const tc = cT >= 0 ? cT : head.findIndex((_, i) => !dateCols.includes(i));
    const body = g.slice(1);
    const points = dateCols.map((c) => {
      let ev = 0, seen = 0;
      for (const r of body) { const i = idx.get(String(r[tc] ?? '').toLowerCase()); if (i == null) continue; const v = V12.parseNum(r[c]); if (Number.isFinite(v)) { ev += (w[i] * Math.max(0, Math.min(100, v))) / W; seen++; } }
      return seen ? { day: V21.parseDate(g[0][c]), ac: null, ev } : null;
    }).filter(Boolean);
    return points.length ? { points: points.sort((a, b) => a.day - b.day), layout: 'matrix' } : null;
  }
  const cD = head.findIndex((x) => H_ODATE.test(x));
  if (cD < 0) return null;
  const cA = head.findIndex((x, i) => i !== cD && H_AC.test(x) && !/%/.test(x));
  const cE = head.findIndex((x, i) => i !== cD && i !== cA && H_EV.test(x));
  if (cA < 0 && cE < 0) return null;
  const cumA = cA >= 0 && H_CUM.test(head[cA]), cumE = cE >= 0 && H_CUM.test(head[cE]);
  const pts = [];
  for (const r of g.slice(1)) {
    const day = periodDay(r[cD], base); if (day == null) continue;
    const a = cA >= 0 ? V12.parseNum(r[cA]) : NaN, e = cE >= 0 ? V12.parseNum(r[cE]) : NaN;
    if (!Number.isFinite(a) && !Number.isFinite(e)) continue;
    pts.push({ day, a: Number.isFinite(a) ? a : null, e: Number.isFinite(e) ? e : null });
  }
  if (!pts.length) return null;
  pts.sort((x, y) => x.day - y.day);
  let sa = 0, se = 0;
  const points = pts.map((x) => {
    let ac = null, ev = null;
    if (cA >= 0 && x.a != null) { sa = cumA ? x.a : sa + x.a; ac = sa; } else if (cA >= 0) ac = sa;
    if (cE >= 0 && x.e != null) { se = cumE ? x.e : se + x.e; ev = Math.min(100, se); } else if (cE >= 0) ev = se;
    return { day: x.day, ac, ev };
  });
  return { points, layout: 'long' };
}
/**
 * Earned value per period: plan (PV) from the schedule's cost S-curve, actual cost (AC) and earned value (EV) from the
 * opname. o: { period, total, costPct }. → { labels, bounds, pv, ac, ev (per period, Rp), cumPv, cumAc, cumEv, last,
 * status: { day, date, planPct, evPct, dev, spi, cpi, ac, evRp, pvRp } }.
 */
export function costActual(p, opn, o = {}) {
  const cf = V24.cashFlow(p, { ...o, termin: '' }); if (!cf || !opn?.points?.length) return null;
  const cc = V24.costCurve(p, o);
  const base = cc.base ?? 0, bac = cf.cost;
  const last = opn.points[opn.points.length - 1];
  const tLast = last.day - base + 1;   // offset just after the last opname day
  let bounds = cf.bounds;
  if (tLast > bounds[bounds.length - 1]) bounds = V23.periodBounds(cc.lo, tLast, cc.base, o.period || 'week');
  const nP = bounds.length - 1;
  const at = (key, t) => { let v = null; for (const x of opn.points) if (x.day - base + 1 <= t + 1e-9 && x[key] != null) v = x[key]; return v; };
  const cumPv = bounds.slice(1).map((b, k) => (k === nP - 1 && b >= cc.hi - 1e-9 ? bac : (Math.min(100, cc.cumAt(b)) * bac) / 100));
  const shown = (k) => bounds[k] < tLast - 1e-9;   // period started before the last opname
  const hasAc = opn.points.some((x) => x.ac != null), hasEv = opn.points.some((x) => x.ev != null);
  const cumAc = bounds.slice(1).map((b, k) => (hasAc && shown(k) ? at('ac', Math.min(b, tLast)) ?? 0 : null));
  const cumEv = bounds.slice(1).map((b, k) => (hasEv && shown(k) ? ((at('ev', Math.min(b, tLast)) ?? 0) * bac) / 100 : null));
  const per = (cum) => cum.map((v, k) => (v == null ? null : v - (k ? cum[k - 1] ?? 0 : 0)));
  const planPct = Math.min(100, cc.cumAt(tLast)), evPct = hasEv ? at('ev', tLast) ?? 0 : null, acRp = hasAc ? at('ac', tLast) ?? 0 : null;
  const evRp = evPct != null ? (evPct * bac) / 100 : null, pvRp = (planPct * bac) / 100;
  return {
    labels: bounds.slice(0, -1).map((_, k) => `${o.period === 'month' ? 'Bln' : o.period === '2week' ? 'P' : 'Mg'} ${k + 1}`), bounds, bac, total: cf.total,
    pv: per(cumPv), ac: per(cumAc), ev: per(cumEv), cumPv, cumAc, cumEv,
    status: { day: last.day, date: isoDay(last.day), planPct, evPct, dev: evPct != null ? evPct - planPct : null, spi: evRp != null && pvRp > 0 ? evRp / pvRp : null, cpi: evRp != null && acRp > 0 ? evRp / acRp : null, ac: acRp, evRp, pvRp, eac: evRp != null && acRp > 0 && evRp > 0 ? bac / (evRp / acRp) : null, vac: evRp != null && acRp > 0 && evRp > 0 ? bac - bac / (evRp / acRp) : null },
  };
}
export function costActualChart(ca) {
  const [k, u] = V24.rpScale(ca.bac);
  const sc = (v) => v.map((x) => (x == null ? 0 : r2(x / k)));
  const miss = (v) => v.map((x, i) => (x == null ? i : -1)).filter((i) => i >= 0);
  const series = [{ name: 'Biaya rencana', values: sc(ca.pv) }];
  if (ca.ac.some((x) => x != null)) series.push({ name: 'Biaya realisasi', values: sc(ca.ac), miss: miss(ca.ac) });
  const bars = series.length;
  series.push({ name: 'Kum. rencana (PV)', values: sc(ca.cumPv) });
  if (ca.cumEv.some((x) => x != null)) series.push({ name: 'Kum. prestasi (EV)', values: sc(ca.cumEv), miss: miss(ca.cumEv) });
  if (ca.cumAc.some((x) => x != null)) series.push({ name: 'Kum. realisasi (AC)', values: sc(ca.cumAc), miss: miss(ca.cumAc) });
  const s = ca.status;
  const note = `Opname s.d. ${V21.fmtDay(s.day, true)} · rencana ${f2(s.planPct)}%` + (s.evPct != null ? ` · prestasi ${f2(s.evPct)}% · deviasi ${s.dev >= 0 ? '+' : '−'}${f2(Math.abs(s.dev))}%` : '') + (s.spi != null ? ` · SPI ${V12.fmtNum(s.spi, 2)}` : '') + (s.cpi != null ? ` · CPI ${V12.fmtNum(s.cpi, 2)}` : '') + (s.ac != null ? ` · AC Rp ${rp(s.ac)}` : '') + (s.eac != null ? ` · EAC Rp ${rp(s.eac)}` : '');
  return { labels: ca.labels, series, type: 'combo', lineSeries: series.map((_, i) => i).filter((i) => i >= bars), axis2: true, unit: u, unit2: u, note, legend: true };
}
const opnRowsOf = (sc, tables) => { const gs = sc?.opn ? V16.sourceTables(sc.opn, tables) : []; return gs.length ? V22.tableRows(gs) : null; };
V22.SCHED_KINDS.costactual = (rows, sc = {}) => {
  const p = V22.planOf(rows), orows = sc.opnRows || opnRowsOf(sc);
  const ca = p && orows && costActual(p, parseOpname(orows, p), sc);
  return ca && costActualChart(ca);
};
/** Cost actual chart: opts.rows / opts.data = schedule, opts.opname = opname rows (2D) or text. */
CMD.insertCostActual = (opts = {}) => {
  const rows = rowsOf(opts), p = rows && V22.planOf(rows);
  if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const orows = typeof opts.opname === 'string' ? V22.textRows(opts.opname) : opts.opname;
  const opn = parseOpname(orows, p); if (!opn) { toast('Tabel opname tidak terbaca (Tanggal + Biaya Rp / Prestasi %, atau Pekerjaan × tanggal)'); return null; }
  const ca = costActual(p, opn, opts); if (!ca) { toast('Perlu kolom Nilai (Rp) atau nilai kontrak'); return null; }
  const d = costActualChart(ca);
  const o = { title: 'Realisasi Biaya (EV / AC)', w: Math.max(160 * MM, Math.min(380 * MM, d.labels.length * 10 * MM + 50 * MM)), h: 85 * MM, ...opts, type: 'combo', data: { labels: d.labels, series: d.series }, lineSeries: d.lineSeries, axis2: true, unit: d.unit, unit2: d.unit2, note: opts.note ?? d.note, legend: true };
  for (const k of ['rows', 'opname', 'total', 'costPct', 'period']) delete o[k];
  const ch = CMD.insertChart(o);
  if (ch) ch.__ca = ca;
  return ch;
};
const looksOpname = (rows) => {
  const head = (rows[0] || []).map((x) => String(x ?? '').trim().toLowerCase());
  if (head.filter((x, i) => i > 0 && V21.parseDate(x) != null).length >= 1 && !head.some((x) => /dur|pendahulu|predecessor|mulai/.test(x))) return true;
  return head.some((x) => H_ODATE.test(x)) && head.some((x) => H_AC.test(x) || H_EV.test(x)) && !head.some((x) => /dur|pendahulu|predecessor|mulai/.test(x));
};
/** Two selected tables: the schedule and the opname (either order). Follows both. */
CMD.costActualFromTables = (opts = {}) => {
  const ts = selTables();
  if (ts.length < 2) { toast('Pilih dua tabel: jadwal (dengan Nilai Rp) dan opname'); return null; }
  const info = ts.map((t) => ({ t, ...srcRows(t) }));
  let o = info.find((x) => looksOpname(x.rows)), s = info.find((x) => x !== o);
  if (!o || !s) { toast('Tabel opname tidak dikenali (kolom Tanggal/Minggu + Biaya Rp / Prestasi %)'); return null; }
  const keep = S.sel; S.sel = [s.t.id];
  const ch = V22.fromTable('costactual', CMD.insertCostActual, 'Realisasi Biaya', { ...opts, opname: o.rows, commit: false });
  S.sel = keep;
  if (!ch) return null;
  if (ch.chart.sched) Object.assign(ch.chart.sched, { opn: o.key, opnSig: JSON.stringify(o.rows), period: opts.period || 'week', total: opts.total ?? null, costPct: opts.costPct ?? null });
  if (opts.commit !== false) { S.sel = [ch.id]; M.commit('Realisasi Biaya'); emit('selection'); R.request(); }
  return ch;
};
{
  // the opname table changed → recompute (runs before v22's schedule sync in the chain)
  const prev = M.hooks.preCommit;
  M.hooks.preCommit = () => {
    let tables = null;
    for (const g of V16.allCharts()) {
      const sc = g.chart.sched; if (sc?.kind !== 'costactual' || !sc.opn) continue;
      tables ||= V16.allTables();
      const orows = opnRowsOf(sc, tables); const sig = orows ? JSON.stringify(orows) : '';
      if (sig !== sc.opnSig) { sc.opnSig = sig; sc.sig = null; }
    }
    prev?.();
  };
}
CMD.costActualDialog = async () => {
  if (selTables().length < 2) { toast('Pilih dua tabel: jadwal (Nilai Rp) dan opname (Tanggal + Biaya Rp / Prestasi %)'); return null; }
  const r = await modal('Realisasi Biaya dari Opname', [
    { key: 'period', label: 'Per', type: 'select', value: 'week', options: V23.PERIODS },
    { key: 'total', label: 'Nilai kontrak Rp (kosong = jumlah kolom Nilai)', type: 'text', value: '' },
    { key: 'costPct', label: 'Anggaran biaya (% dari nilai kontrak)', type: 'text', value: '100' },
    { key: 'link', label: 'Ikuti kedua tabel', type: 'check', value: true },
  ], 'Buat');
  if (!r) return null;
  return CMD.costActualFromTables({ period: r.period, total: r.total ? V12.parseNum(r.total) : null, costPct: V12.parseNum(r.costPct) || 100, link: r.link });
};
export const SAMPLE_OPNAME = ['Tanggal Opname\tBiaya Realisasi (Rp)\tPrestasi (%)', '13/12/2026\t14.000.000\t3,5', '20/12/2026\t32.000.000\t6,0', '27/12/2026\t41.000.000\t5,5'].join('\n');

// ================================================================ Primavera P6 XER
/** XER text → { header: [..], tables: { NAME: [{ field: value }] } } or null. */
export function parseXer(text) {
  const lines = String(text || '').split(/\r?\n/);
  if (!lines.length || !/^ERMHDR\t/.test(lines[0])) return null;
  const tables = {}; let cur = null, fields = null;
  for (const line of lines.slice(1)) {
    const c = line.split('\t');
    if (c[0] === '%T') { cur = c[1]; tables[cur] = []; fields = null; }
    else if (c[0] === '%F') fields = c.slice(1);
    else if (c[0] === '%R' && cur && fields) tables[cur].push(Object.fromEntries(fields.map((f, i) => [f, c[i + 1] ?? ''])));
    else if (c[0] === '%E') break;
  }
  return { header: lines[0].split('\t'), tables };
}
const xDay = (s) => { const k = /^(\d{4}-\d{2}-\d{2})/.exec(s || ''); return k ? V21.parseDate(k[1]) : null; };
const PRED = { PR_FS: 'FS', PR_SS: 'SS', PR_FF: 'FF', PR_SF: 'SF' };
/** clndr_data → { days (5|6|7, from the week pattern), holidays: [iso] }. */
export function xerCalendar(c) {
  const dayHr = +c.day_hr_cnt || 8;
  let days = Math.round((+c.week_hr_cnt || dayHr * 5) / dayHr);
  const data = String(c.clndr_data || '');
  const dow = /DaysOfWeek\(\)\((.*?)\)\)\s*\(0\|\|VIEW|DaysOfWeek\(\)\((.*)\)\s*\(0\|\|Exceptions/s.exec(data);
  if (dow) {
    const body = dow[1] || dow[2] || '', work = new Set();
    for (const m of body.matchAll(/\(0\|\|([1-7])\(\)\((.*?)\)\)(?=\s*\(0\|\|[1-7]\(\)|\s*$)/gs)) if (/s\|\d/.test(m[2])) work.add(+m[1]);
    if (work.size) { const mf = [2, 3, 4, 5, 6].every((d) => work.has(d)); days = mf && work.has(7) && work.has(1) ? 7 : mf && work.has(7) ? 6 : mf ? 5 : days; }
  }
  days = [5, 6, 7].includes(days) ? days : days > 7 ? 7 : 5;
  const holidays = [...data.matchAll(/\(d\|(\d+)\)\s*\(\s*\)/g)].map((m) => isoDay(+m[1] - 25569)).sort();
  return { days, holidays, dayHr };
}
/**
 * XER → { rows (schedule table), calendar { days, holidays } | null, title, tasks }. WBS summaries and level-of-effort
 * activities are left out; start dates only for tasks without predecessors (or already started), so the schedule
 * keeps following its logic; durations and lags in work days (hours ÷ hours per day of the task's calendar).
 */
export function importXer(text) {
  const x = parseXer(text); if (!x) return null;
  const T = x.tables, proj = (T.PROJECT || [])[0] || {};
  const cals = new Map((T.CALENDAR || []).map((c) => [c.clndr_id, xerCalendar(c)]));
  const pcal = cals.get(proj.clndr_id) || cals.get((T.CALENDAR || []).find((c) => c.default_flag === 'Y')?.clndr_id) || [...cals.values()][0] || null;
  const tasks = (T.TASK || []).filter((t) => !/TT_WBS|TT_LOE/.test(t.task_type || ''));
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const preds = new Map();
  for (const r of T.TASKPRED || []) {
    const t = byId.get(r.task_id), pr = byId.get(r.pred_task_id); if (!t || !pr) continue;
    const dh = (cals.get(t.clndr_id) || pcal)?.dayHr || 8;
    if (!preds.has(r.task_id)) preds.set(r.task_id, []);
    preds.get(r.task_id).push(V22.depText(pr.task_code, PRED[r.pred_type] || 'FS', r2((+r.lag_hr_cnt || 0) / dh)));
  }
  const cost = new Map(), res = new Map();
  const rsrc = new Map((T.RSRC || []).map((r) => [r.rsrc_id, r]));
  for (const c of T.PROJCOST || []) cost.set(c.task_id, (cost.get(c.task_id) || 0) + (+c.target_cost || 0));
  for (const a of T.TASKRSRC || []) {
    const r = rsrc.get(a.rsrc_id);
    if (+a.target_cost > 0 && !(T.PROJCOST || []).length) cost.set(a.task_id, (cost.get(a.task_id) || 0) + +a.target_cost);
    if (!r || (r.rsrc_type && r.rsrc_type !== 'RT_Labor')) continue;
    const q = +a.target_qty_per_hr || 0; if (!(q > 0)) continue;
    if (!res.has(a.task_id)) res.set(a.task_id, []);
    res.get(a.task_id).push(`${r.rsrc_name || r.rsrc_short_name} ${r2(q)}`);
  }
  const hasCost = tasks.some((t) => cost.get(t.task_id) > 0), hasRes = tasks.some((t) => res.has(t.task_id));
  const tdays = tasks.map((t) => (cals.get(t.clndr_id) || pcal)?.days ?? 7);
  const hasCal = new Set(tdays).size > 1 || (pcal && tdays.some((d) => d !== pcal.days));
  const head = ['No', 'Uraian Pekerjaan', 'Mulai', 'Durasi (hari)', 'Pendahulu', 'Progres (%)', ...(hasCal ? ['Kalender'] : []), ...(hasCost ? ['Nilai (Rp)'] : []), ...(hasRes ? ['Tenaga'] : [])];
  const rows = [head];
  tasks.forEach((t, i) => {
    const dh = (cals.get(t.clndr_id) || pcal)?.dayHr || 8;
    const ms = /TT_Mile|TT_FinMile/.test(t.task_type || '');
    const dur = ms ? 0 : r2((+t.target_drtn_hr_cnt || 0) / dh);
    const ps = preds.get(t.task_id) || [];
    const started = t.act_start_date && t.status_code !== 'TK_NotStart';
    const s = xDay(started ? t.act_start_date : t.early_start_date || t.target_start_date || t.restart_date);
    const name = t.task_name + (ms && !/milestone|tonggak|\(m\)/i.test(t.task_name) ? ' (M)' : '');
    rows.push([t.task_code, name, s != null && (!ps.length || started) ? dmy(s) : '', String(dur), ps.join(', '), String(r2(+t.phys_complete_pct || 0)),
      ...(hasCal ? [`${tdays[i]} hari`] : []), ...(hasCost ? [cost.get(t.task_id) ? rp(cost.get(t.task_id)) : ''] : []), ...(hasRes ? [(res.get(t.task_id) || []).join(', ')] : [])]);
  });
  const calendar = pcal && (pcal.days !== 7 || pcal.holidays.length) ? { days: pcal.days, holidays: pcal.holidays } : null;
  return { rows, calendar, title: proj.proj_short_name || '', tasks: tasks.length, skipped: (T.TASK || []).length - tasks.length };
}
const xTime = (n, hh) => `${isoDay(n)} ${hh}`;
const xSerial = (n) => n + 25569;
/** clndr_data for a work week of `days` days (08–12, 13–17) and the holidays (absolute day numbers). */
function clndrData(days, hol) {
  const wk = (d) => (days === 7 || (d >= 2 && d <= 6) || (days === 6 && d === 7));
  const dow = [1, 2, 3, 4, 5, 6, 7].map((d) => (wk(d) ? `(0||${d}()((0||0(s|08:00|f|12:00)())(0||1(s|13:00|f|17:00)())))` : `(0||${d}()())`)).join('');
  const ex = hol.map((n, i) => `(0||${i}(d|${xSerial(n)})())`).join('');
  return `(0||CalendarData()((0||DaysOfWeek()(${dow}))(0||VIEW(ShowTotal|Y)())(0||Exceptions()(${ex}))))`;
}
/**
 * Plan (V22.planOf) → XER text: PROJECT, CALENDAR (one per work week in use), PROJWBS root, TASK (early dates),
 * TASKPRED, RSRC + TASKRSRC (crew per hour), PROJCOST (Nilai). 8 hours a day. Not checked in P6 itself.
 */
export function exportXer(p, o = {}) {
  if (!p) return null;
  const base = baseOf(p) ?? V21.parseDate(isoDay(Math.floor(Date.now() / DAY)));
  const W = taskIndexes(p), hol = holDays(p);
  const def = p.workDays?.cal?.days || 7;
  const tdays = p.labels.map((_, i) => p.workDays?.cals?.[i] ?? def);
  const used = [...new Set([def, ...tdays])];
  const pid = '1000', wbs = '2000';
  const out = [];
  const tbl = (name, fields, recs) => { out.push(`%T\t${name}`, `%F\t${fields.join('\t')}`); for (const r of recs) out.push(`%R\t${fields.map((f) => String(r[f] ?? '').replace(/[\t\r\n]/g, ' ')).join('\t')}`); };
  const today = isoDay(Math.floor(Date.now() / DAY));
  out.push(`ERMHDR\t19.12\t${today}\tProject\tadmin\tBLA Vector\tdbxDatabaseNoName\tProject Management\tRupiah`);
  const title = String(o.title || 'BLA').slice(0, 40), short = title.replace(/\s+/g, '-').slice(0, 20) || 'BLA';
  const finish = base + p.finish;
  tbl('CALENDAR', ['clndr_id', 'default_flag', 'clndr_name', 'proj_id', 'base_clndr_id', 'last_chng_date', 'clndr_type', 'day_hr_cnt', 'week_hr_cnt', 'month_hr_cnt', 'year_hr_cnt', 'rsrc_private', 'clndr_data'],
    used.map((d) => ({ clndr_id: String(100 + d), default_flag: d === def ? 'Y' : 'N', clndr_name: `${d} hari kerja`, proj_id: '', base_clndr_id: '', last_chng_date: xTime(base, '00:00'), clndr_type: 'CA_Base', day_hr_cnt: 8, week_hr_cnt: 8 * d, month_hr_cnt: Math.round(8 * d * 4.33), year_hr_cnt: 8 * d * 52, rsrc_private: 'N', clndr_data: clndrData(d, hol) })));
  tbl('PROJECT', ['proj_id', 'fy_start_month_num', 'proj_short_name', 'clndr_id', 'plan_start_date', 'plan_end_date', 'scd_end_date', 'last_recalc_date', 'def_duration_type', 'def_complete_pct_type', 'task_code_prefix'],
    [{ proj_id: pid, fy_start_month_num: 1, proj_short_name: short, clndr_id: String(100 + def), plan_start_date: xTime(base, '08:00'), plan_end_date: xTime(finish - 1, '17:00'), scd_end_date: xTime(finish - 1, '17:00'), last_recalc_date: xTime(o.today != null ? o.today : base, '08:00'), def_duration_type: 'DT_FixedDrtn', def_complete_pct_type: 'CP_Phys', task_code_prefix: '' }]);
  tbl('PROJWBS', ['wbs_id', 'proj_id', 'obs_id', 'seq_num', 'proj_node_flag', 'status_code', 'wbs_short_name', 'wbs_name', 'parent_wbs_id'],
    [{ wbs_id: wbs, proj_id: pid, obs_id: '', seq_num: 0, proj_node_flag: 'Y', status_code: 'WS_Open', wbs_short_name: short, wbs_name: title, parent_wbs_id: '' }]);
  const tid = (i) => String(3000 + i);
  const tasks = p.labels.map((l, i) => {
    const s = base + p.start[i], d = p.dur[i] || 0, pg = p.prog ? p.prog[i] || 0 : 0;
    const lastDay = d > 0 ? Math.ceil(p.end[i] + base - 1e-9) - 1 : s;
    const lateStart = W[i].cal(W[i].toW(Math.ceil(s - 1e-9)) + Math.round(p.workDays?.floatW?.[i] ?? 0));
    return {
      task_id: tid(i), proj_id: pid, wbs_id: wbs, clndr_id: String(100 + tdays[i]), phys_complete_pct: r2(pg), complete_pct_type: 'CP_Phys',
      task_type: d > 0 ? 'TT_Task' : 'TT_FinMile', duration_type: 'DT_FixedDrtn', status_code: pg >= 100 ? 'TK_Complete' : pg > 0 ? 'TK_Active' : 'TK_NotStart',
      task_code: p.nos[i], task_name: l.replace(/\s*\(M\)$/, ''), total_float_hr_cnt: r2(8 * (p.workDays?.floatW?.[i] ?? p.float[i] ?? 0)),
      target_drtn_hr_cnt: r2(8 * d), remain_drtn_hr_cnt: r2(8 * d * (1 - pg / 100)), act_start_date: pg > 0 ? xTime(s, '08:00') : '', act_end_date: pg >= 100 ? xTime(lastDay, '17:00') : '',
      early_start_date: xTime(s, '08:00'), early_end_date: xTime(lastDay, '17:00'), late_start_date: xTime(lateStart, '08:00'),
      target_start_date: xTime(s, '08:00'), target_end_date: xTime(lastDay, '17:00'),
    };
  });
  tbl('TASK', Object.keys(tasks[0] || { task_id: '' }), tasks);
  const preds = [];
  p.deps.forEach((ps, i) => ps.forEach((j, q) => preds.push({ task_pred_id: String(5000 + preds.length), task_id: tid(i), pred_task_id: tid(j), proj_id: pid, pred_proj_id: pid, pred_type: 'PR_' + (p.types[i][q] || 'FS'), lag_hr_cnt: r2(8 * (p.lags[i][q] || 0)) })));
  tbl('TASKPRED', ['task_pred_id', 'task_id', 'pred_task_id', 'proj_id', 'pred_proj_id', 'pred_type', 'lag_hr_cnt'], preds);
  if (p.res) {
    const names = [...new Set(p.res.flatMap((r) => Object.keys(r)))];
    const rid = (k) => String(6000 + names.indexOf(k));
    tbl('RSRC', ['rsrc_id', 'rsrc_name', 'rsrc_short_name', 'rsrc_type', 'clndr_id', 'def_qty_per_hr', 'unit_id'], names.map((k) => ({ rsrc_id: rid(k), rsrc_name: k, rsrc_short_name: k.toUpperCase().replace(/\s+/g, '').slice(0, 20), rsrc_type: 'RT_Labor', clndr_id: String(100 + def), def_qty_per_hr: 1, unit_id: '' })));
    const as = [];
    p.res.forEach((r, i) => { for (const k in r) as.push({ taskrsrc_id: String(7000 + as.length), task_id: tid(i), proj_id: pid, rsrc_id: rid(k), target_qty_per_hr: r2(r[k]), target_qty: r2(r[k] * 8 * (p.dur[i] || 0)), remain_qty: r2(r[k] * 8 * (p.dur[i] || 0)), rsrc_type: 'RT_Labor', target_cost: 0 }); });
    tbl('TASKRSRC', ['taskrsrc_id', 'task_id', 'proj_id', 'rsrc_id', 'target_qty_per_hr', 'target_qty', 'remain_qty', 'rsrc_type', 'target_cost'], as);
  }
  if (p.value && p.value.some((v) => v > 0)) {
    tbl('PROJCOST', ['cost_item_id', 'proj_id', 'task_id', 'cost_name', 'target_cost', 'act_cost', 'remain_cost', 'qty_name', 'target_qty', 'cost_load_type'],
      p.value.map((v, i) => (v > 0 ? { cost_item_id: String(8000 + i), proj_id: pid, task_id: tid(i), cost_name: 'Nilai', target_cost: r2(v), act_cost: r2(v * (p.prog ? p.prog[i] || 0 : 0) / 100), remain_cost: r2(v * (1 - (p.prog ? p.prog[i] || 0 : 0) / 100)), qty_name: '', target_qty: 0, cost_load_type: 'CL_Uniform' } : null)).filter(Boolean));
  }
  out.push('%E');
  return out.join('\r\n') + '\r\n';
}
/** Imports XER text (opts.text) as a schedule table; opts.setCalendar (default true) takes over its project calendar. */
CMD.importXer = (opts = {}) => {
  const r = importXer(opts.text);
  if (!r || r.rows.length < 2) { toast('Bukan berkas XER Primavera yang terbaca'); return null; }
  const g = CMD.insertTable({ data: r.rows, header: true, size: opts.size || 7, commit: false });
  if (!g) return null;
  g.name = r.title ? `Jadwal — ${r.title}` : 'Jadwal (Primavera)';
  if (r.calendar && opts.setCalendar !== false) CMD.setCalendar({ ...r.calendar, commit: false });
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Impor Primavera XER'); emit('selection'); R.request(); }
  toast(`${r.tasks} aktivitas diimpor${r.skipped ? `, ${r.skipped} WBS/LOE dilewati` : ''}${r.calendar && opts.setCalendar !== false ? ` · kalender ${r.calendar.days} hari, ${r.calendar.holidays.length} libur` : ''}`);
  return g;
};
CMD.importXerDialog = async () => {
  const f = await window.bla.openTextDialog?.({ filters: [{ name: 'Primavera XER', extensions: ['xer'] }] });
  if (!f?.text) return null;
  return CMD.importXer({ text: f.text });
};
/** Exports the selected schedule table as XER (opts.path writes directly; else a save dialog). → text. */
CMD.exportXer = async (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const p = V22.planOf(srcRows(t).rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  if (!p.dateBase) toast('Jadwal tanpa tanggal — dimulai hari ini');
  const text = exportXer(p, { title: opts.title || t.name || S.name || 'BLA' });
  if (opts.textOnly) return text;
  if (opts.path) await window.bla.fs.write(opts.path, text);
  else { const r = await window.bla.exportFile({ defaultPath: `${(S.name || 'Jadwal').replace(/\.blav$/i, '')}.xer`, filters: [{ name: 'Primavera XER', extensions: ['xer'] }], data: text }); if (!r || r.canceled) return null; }
  toast(`XER diekspor: ${p.labels.length} aktivitas (belum diuji di P6)`);
  return text;
};

// ================================================================ earned schedule (0.26)
/**
 * Earned schedule at status offset t0 (start of the status day) with actual % → { es, at, spiT, pd, forecastDur,
 * forecast (offset of the forecast last day, exclusive end), slip (days vs plan) } or null. ES = the time at which the
 * plan reached the actual %; SPI(t) = ES / AT; forecast duration = PD / SPI(t).
 */
export function earnedSchedule(p, t0, actualPct, cc = V24.costCurve(p, { total: 1 })) {
  if (!cc || actualPct == null || !Number.isFinite(t0)) return null;
  const lo = cc.lo, hi = cc.hi, pd = hi - lo, at = t0 - lo;
  if (!(at > 0) || !(pd > 0)) return null;
  let tEs;
  if (actualPct <= 0) tEs = lo;
  else if (actualPct >= cc.cumAt(hi) - 1e-9) tEs = hi;
  else { let a = lo, b = hi; for (let k = 0; k < 60; k++) { const m = (a + b) / 2; if (cc.cumAt(m) >= actualPct) b = m; else a = m; } tEs = (a + b) / 2; }
  const es = tEs - lo, spiT = es / at;
  if (actualPct >= 100 - 1e-9) return { es, at, spiT, pd, forecastDur: at, forecast: t0, slip: t0 - hi };
  if (!(spiT > 1e-6)) return { es, at, spiT, pd, forecastDur: null, forecast: null, slip: null };
  const fd = pd / spiT;
  return { es, at, spiT, pd, forecastDur: fd, forecast: lo + fd, slip: fd - pd };
}

// ================================================================ weekly report
const fracAt = (p, i, t, span) => { const s = p.start[i], e = Math.max(s, p.end[i]); if (e - s < 1e-9) return t > s + 1e-9 ? 1 : 0; if (t <= s) return 0; if (t >= e) return 1; return span && span(s, e) > 1e-9 ? span(s, t) / span(s, e) : (t - s) / (e - s); };
/**
 * Weekly report figures at the status date (opts.today; default today). → { t, base, planPct, actualPct, dev, spi,
 * finish, lateCritical: [i], thisWeek: [i], nextWeek: [i], nextPeak, expected [% per task at t] }.
 */
export function weeklyFigures(p, opts = {}) {
  const base = baseOf(p);
  const tAbs = opts.today != null && opts.today !== '' ? V21.parseDate(opts.today) : Math.floor(Date.now() / DAY);
  const t = base != null && tAbs != null ? tAbs - base + 1 : +opts.today || 0;   // through the status day
  const cc = V24.costCurve(p, { total: 1 });
  const span = V23.workSpan(p, base);
  const t0 = t - 1;   // start of the status day, as the S-curve reads it
  const expected = p.labels.map((_, i) => 100 * fracAt(p, i, t0, span));
  const planPct = cc.cumAt(t0), actualPct = cc.actual;
  const lateCritical = p.labels.map((_, i) => i).filter((i) => p.critical[i] && p.prog && expected[i] - (p.prog[i] || 0) > 0.5);
  const overlap = (a, b) => p.labels.map((_, i) => i).filter((i) => p.start[i] < b - 1e-9 && Math.max(p.end[i], p.start[i] + 1e-9) > a + 1e-9 && (p.dur[i] > 0 || (p.start[i] >= a && p.start[i] < b)));
  const thisWeek = overlap(t - 7, t), nextWeek = overlap(t, t + 7);
  let nextPeak = null;
  const m = p.res ? V24.manpower(p) : null;
  if (m) nextPeak = Math.max(0, ...m.days.map((d, k) => (d >= t && d < t + 7 ? m.daily[k] : null)).filter(Boolean).map((v) => Object.values(v).reduce((a, x) => a + x, 0)));
  const es = earnedSchedule(p, t0, actualPct, cc);
  const forecast = es?.forecast != null ? (base != null ? base + Math.ceil(es.forecast - 1e-6) - 1 : es.forecast) : null;
  return { t, base, planPct, actualPct, dev: actualPct != null ? actualPct - planPct : null, spi: actualPct != null && planPct > 0 ? actualPct / planPct : null, finish: base != null ? base + p.finish - 1 : p.finish, lateCritical, thisWeek, nextWeek, nextPeak, expected, es, spiT: es?.spiT ?? null, forecast };
}
const dayTxt = (base, off) => (base != null ? dmy(base + off) : V12.fmtNum(off, 1));
const lastTxt = (p, base, i) => dayTxt(base, p.dur[i] > 0 ? Math.ceil(p.end[i] - 1e-9) - 1 : p.start[i]);
/**
 * Weekly report from the selected schedule table: a new A4 landscape artboard with the summary, this week's and next
 * week's tasks, the S-curve at the status date and the weekly crew chart, then the PDF of that page.
 * opts: { today, path (write the PDF there), bytesOnly (return the bytes), noPdf }. → { artboard, objects, bytes?, fig }.
 */
CMD.weeklyReport = async (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const { rows } = srcRows(t);
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const fig = weeklyFigures(p, opts), base = fig.base;
  const statusDay = base != null ? base + fig.t - 1 : null;
  // artboard to the right of the others
  const abs = S.doc.artboards, W = 297 * MM, H = 210 * MM;
  const x0 = Math.max(...abs.map((a) => a.x + a.w)) + 40 * MM, y0 = Math.min(...abs.map((a) => a.y));
  const name = `Laporan Mingguan ${statusDay != null ? dmy(statusDay) : ''}`.trim();
  abs.push({ id: M.uid('ab'), name, x: x0, y: y0, w: W, h: H });
  const idx = abs.length - 1;
  const made = [];
  const place = (o, x, y) => { if (!o) return null; const b = M.objBox(o); M.transformObj(o, G.tr(x0 + x * MM - b[0], y0 + y * MM - b[1])); made.push(o); return o; };
  const text = (x, y, s, o) => { const tx = M.makeText(x0 + x * MM, y0 + y * MM, s, o); M.activeLayer().children.push(tx); made.push(tx); return tx; };
  text(12, 14, 'Laporan Mingguan Proyek', { size: 18, weight: 700 });
  text(12, 21, `${(t.name && !/^tabel( ?\d+)?$/i.test(t.name) ? t.name : '') || (/^untitled/i.test(S.name || '') ? '' : (S.name || '').replace(/\.blav$/i, '')) || 'Jadwal Proyek'} · status ${statusDay != null ? V21.fmtDay(statusDay, true) : 'hari ' + fig.t}`, { size: 9, fill: '#5a6068' });
  const sum = [['Ringkasan', 'Nilai'],
    ['Rencana s.d. status', f2(fig.planPct) + '%'],
    ['Realisasi', fig.actualPct != null ? f2(fig.actualPct) + '%' : '—'],
    ['Deviasi', fig.dev != null ? (fig.dev >= 0 ? '+' : '−') + f2(Math.abs(fig.dev)) + '%' : '—'],
    ['SPI', fig.spi != null ? f2(fig.spi) : '—'],
    ['Rencana selesai', base != null ? dmy(fig.finish) : V12.fmtNum(fig.finish, 1)],
    ['Prakiraan selesai (ES)', fig.forecast != null ? (base != null ? dmy(fig.forecast) : V12.fmtNum(fig.forecast, 1)) + (fig.spiT != null ? ` · SPI(t) ${f2(fig.spiT)}` : '') : '—'],
    ['Kritis terlambat', fig.lateCritical.length ? fig.lateCritical.slice(0, 3).map((i) => p.labels[i]).join(', ') + (fig.lateCritical.length > 3 ? ` +${fig.lateCritical.length - 3}` : '') : 'tidak ada'],
    ['Puncak tenaga minggu depan', fig.nextPeak != null ? V12.fmtNum(fig.nextPeak, 1) + ' orang' : '—']];
  const gs = CMD.insertTable({ data: sum, header: true, size: 7, commit: false });
  if (gs) {
    gs.name = 'Ringkasan Mingguan';
    gs.tbl.cellStyle = { '3,1': { fill: fig.dev != null && fig.dev < -0.005 ? '#c0392b' : '#2e7d4f', weight: 700 }, '7,1': { fill: fig.lateCritical.length ? '#c0392b' : '#2e7d4f' } };
    V12.rebuildTable(gs); place(gs, 12, 27);
  }
  const taskRows = (ids, head) => [[head, 'Pekerjaan', 'Mulai', 'Selesai', 'Rencana %', 'Realisasi %'], ...ids.slice(0, 9).map((i) => [p.nos[i], p.labels[i], dayTxt(base, p.start[i]), lastTxt(p, base, i), f2(fig.expected[i]), p.prog ? f2(p.prog[i] || 0) : '—'])];
  let y = gs ? (M.objBox(gs)[3] - y0) / MM + 6 : 80;
  for (const [ids, head, title] of [[fig.thisWeek, 'No', 'Pekerjaan minggu ini'], [fig.nextWeek, 'No', 'Rencana minggu depan']]) {
    text(12, y + 3, title + (ids.length > 9 ? ` (9 dari ${ids.length})` : ''), { size: 8, weight: 700 });
    if (ids.length) {
      const g = CMD.insertTable({ data: taskRows(ids, head), header: true, size: 6, commit: false });
      if (g) {
        g.name = title;
        if (title === 'Pekerjaan minggu ini' && p.prog) { const cs = {}; ids.slice(0, 9).forEach((i, k) => { if (fig.expected[i] - (p.prog[i] || 0) > 0.5) cs[`${k + 1},5`] = { fill: '#c0392b', weight: 700 }; }); g.tbl.cellStyle = cs; }
        V12.rebuildTable(g); place(g, 12, y + 5); y = (M.objBox(g)[3] - y0) / MM + 6;
      }
    } else { text(12, y + 8, 'tidak ada', { size: 7, fill: '#5a6068' }); y += 12; }
  }
  const sc = CMD.insertSCurve({ rows, title: 'Kurva S', history: opts.history || undefined, today: statusDay != null ? dmy(statusDay) : fig.t, w: 140 * MM, h: p.res ? 88 * MM : 160 * MM, commit: false });
  place(sc, 147, 27);
  if (p.res) { const mp = CMD.insertManpower({ rows, period: 'week', title: 'Tenaga Kerja per Minggu', w: 140 * MM, h: 70 * MM, commit: false }); place(mp, 147, 27 + 88 + 6); }
  S.abIndex = idx; emit('artboards');
  S.sel = made.map((o) => o.id);
  M.commit('Laporan Mingguan'); emit('selection'); R.request();
  const res = { artboard: idx, objects: made, fig };
  if (opts.noPdf) return res;
  const bytes = await CMD.exportPdf({ artboards: [idx], bytesOnly: true });
  if (opts.bytesOnly) return { ...res, bytes };
  if (opts.path) { await window.bla.fs.write(opts.path, bytes); toast('Laporan mingguan tersimpan'); return { ...res, path: opts.path }; }
  const r = await window.bla.exportFile({ defaultPath: `${name}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }], data: bytes });
  if (r && !r.canceled) toast('Laporan mingguan (PDF) tersimpan');
  return { ...res, path: r?.path || null };
};
CMD.weeklyReportDialog = async () => {
  if (!selTables()[0]) { toast('Pilih tabel jadwal dulu'); return null; }
  const r = await modal('Laporan Mingguan (PDF)', [
    { key: 'today', label: 'Tanggal status (kosong = hari ini)', type: 'text', value: '' },
    { key: 'pdf', label: 'Simpan PDF sekarang', type: 'check', value: true },
  ], 'Buat');
  if (!r) return null;
  return CMD.weeklyReport({ today: r.today || null, noPdf: !r.pdf });
};

// ================================================================ panel
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (t) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Ratakan Tenaga…', () => CMD.levelDialog(), 'Geser tugas agar tenaga per hari tidak melebihi batas regu'),
      btn('Realisasi Biaya…', () => CMD.costActualDialog(), 'Pilih tabel jadwal + tabel opname: EV / AC / SPI / CPI'),
      btn('Laporan Mingguan…', () => CMD.weeklyReportDialog(), 'Halaman A4 + PDF: ringkasan, tugas minggu ini & depan, kurva S, tenaga'),
      btn('Ekspor XER', () => CMD.exportXer(), 'Simpan jadwal sebagai Primavera P6 XER')));
  };
}
