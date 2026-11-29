// v0.22: schedules that think. A Gantt can follow its table (edit the table → the chart redraws), tasks can depend on
// each other (predecessor column, lag in days) and the critical path is drawn in red; an S-curve (kurva S) comes from
// the task weights with plan / actual / deviation at the status date; bullet and gauge charts for targets; table and
// chart styles go to / come from one .blastyle file so the whole team can share them.
import * as M from './model.js';
import * as G from './geom.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';
import * as V16 from './v16.js';
import * as V20 from './v20.js';
import * as V21 from './v21.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const clone = (x) => JSON.parse(JSON.stringify(x ?? null));
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const selCharts = () => S.sel.map(M.get).filter(V12.isChart);
const persist = (patch) => { if (S.settings) Object.assign(S.settings, patch); if (!S.test) { try { window.bla.saveSettings(patch); } catch { /* */ } } };
const DAY = 86400000;
const isoDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const RED = '#d04a3a', GREEN = '#3a9a5b', ORANGE = '#e07b2a';
const decOf = (step) => (step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));
const pct = (v, d = 1) => V12.fmtNum(v, d) + '%';

// ================================================================ schedule with dependencies (CPM)
const H_NO = /^(no\.?|nomor|#|id|kode)$/;
const H_TASK = /tugas|pekerjaan|uraian|kegiatan|aktivitas|task|activity|item|nama/;
const H_START = /mulai|start|awal/;
const H_END = /selesai|akhir|end|finish/;
const H_DUR = /dur|lama|hari|minggu|days?\b/;
const H_DEP = /pendahulu|predecessor|setelah|syarat|depend|ketergantungan|^dep/;
const H_W = /bobot|weight/;
const H_P = /%|progres|progress|realisasi|capaian/;

const H_VAL = /\brp\b|nilai|harga|biaya|anggaran|\bcost\b|\bvalue\b|amount/;
const H_RES = /tenaga|^(jml\.? |jumlah )?pekerja$|orang|tukang|manpower|\bman\b|sumber ?daya|resource|\bsdm\b|\bregu\b|crew/;
const H_CAL = /^kal(ender)?\b|calendar|hari kerja ?(\/|per) ?m/;
const H_OPT = /optimis|optimistic|tercepat|^min(imum)?\b|^o$/;
const H_PES = /pesimis|pessimistic|terlambat|^max(imum)?\b|^p$/;
export const DEP_TYPES = ['FS', 'SS', 'FF', 'SF'];
/** Resource cell → { type: count }: "6" → { Pekerja: 6 }; "Tukang 2, Kenek 4" / "2 tukang + 4 kenek" → { Tukang: 2, Kenek: 4 }. */
export function parseRes(s) {
  const t = String(s ?? '').trim(); if (!t) return null;
  if (V12.isNum(t)) { const v = V12.parseNum(t); return v > 0 ? { Pekerja: v } : null; }
  const out = {};
  for (const part of t.split(/[,;+&]|\bdan\b/i).map((x) => x.trim()).filter(Boolean)) {
    const k = /^(\d+(?:[.,]\d+)?)\s*(?:org|orang|x)?\s*(.*)$/i.exec(part) || /^(.*?)\s*[:=x]?\s*(\d+(?:[.,]\d+)?)\s*(?:org|orang)?$/i.exec(part);
    if (!k) continue;
    const numFirst = /^\d/.test(part);
    const n = +(numFirst ? k[1] : k[2]).replace(',', '.'); let name = (numFirst ? k[2] : k[1]).trim();
    if (!(n > 0)) continue;
    name = name ? name[0].toUpperCase() + name.slice(1).toLowerCase() : 'Pekerja';
    out[name] = (out[name] || 0) + n;
  }
  return Object.keys(out).length ? out : null;
}
/**
 * One predecessor cell → [{ ref, lag, type }]. "2, 3+2, Galian-1, 4SS, 5 FF+2, Atap SF" — type FS (finish-to-start,
 * default), SS (start-to-start), FF (finish-to-finish), SF (start-to-finish); lag in days / units.
 * The type must follow a digit or a space, so a name such as "Kelas" is not read as "Kela" + SS.
 */
export function parseDeps(s) {
  return String(s ?? '').split(/[,;]/).map((x) => x.trim()).filter(Boolean).map((tok) => {
    const k = /^(.*?)(?:\s*(?<=[\d\s])(FS|SS|FF|SF))?\s*(?:([+-])\s*(\d+(?:[.,]\d+)?)\s*(?:hr|hari|d)?)?$/i.exec(tok);
    const ref = (k?.[1] || tok).trim();
    const type = k?.[2] ? k[2].toUpperCase() : 'FS';
    const lag = k?.[3] ? (k[3] === '-' ? -1 : 1) * +k[4].replace(',', '.') : 0;
    return { ref, lag, type };
  }).filter((d) => d.ref);
}
/** Back to the cell text: ref + type (when not FS) + lag. */
export const depText = (ref, type = 'FS', lag = 0) => `${ref}${type && type !== 'FS' ? type : ''}${lag ? (lag > 0 ? '+' : '-') + V12.fmtNum(Math.abs(lag), 2) : ''}`;

/**
 * Schedule rows (first row = header) → plan:
 * { labels, start, end, prog, weight, deps: [[j]], lags: [[d]], critical: [bool], float: [n], hasDeps, cycle, missing, dateBase }.
 * Columns are found from the header (No, Tugas/Pekerjaan, Mulai, Selesai or Durasi, Pendahulu, Bobot, Progres %).
 * A task with predecessors starts after them (finish-to-start + lag), never before its own start date; the critical
 * path is every task with zero float (CPM forward / backward pass). Start may be blank when predecessors are given.
 */
// ================================================================ work calendar (0.24)
/** Where planOf gets the document's work calendar (v24 sets it); null → every day is a work day. */
export const calHook = { get: () => null };
const calSig = () => { const c = calHook.get(); return c ? '|cal' + JSON.stringify(c) : ''; };
/** Change signature of a schedule table: its rows plus the calendar, so charts follow calendar edits too. */
export const schedSig = (rows) => JSON.stringify(rows) + calSig();
/** cal { days: 5|6|7, holidays: [date] } → { days, hol: Set, isWork(dayNumber) } or null when nothing is off. */
export function workCal(cal) {
  if (!cal) return null;
  const days = [5, 6, 7].includes(+cal.days) ? +cal.days : 7;
  const hol = new Set((cal.holidays || []).map((x) => (typeof x === 'number' ? x : V21.parseDate(x))).filter((v) => v != null));
  if (days === 7 && !hol.size) return null;
  const isWork = (n) => { if (hol.has(n)) return false; if (days === 7) return true; const wd = new Date(n * DAY).getUTCDay(); return wd !== 0 && (days === 6 || wd !== 6); };
  return { days, hol, isWork };
}
/** Work-day index ↔ calendar day around origin day O (any day; index 0 = first work day ≥ O). */
export function workIndex(wc, O) {
  const fw = []; let last = O - 1;
  const grow = (k) => { while (fw.length <= k) { do last++; while (!wc.isWork(last)); fw.push(last); } };
  const fromW = (k) => {
    if (k >= 0) { grow(k); return fw[k]; }
    let n = O, c = 0; while (c > k) { n--; if (wc.isWork(n)) c--; } return n;
  };
  const toW = (day) => {   // number of work days in [O, day)
    if (day <= O) { let c = 0; for (let n = day; n < O; n++) if (wc.isWork(n)) c--; return c; }
    while (!fw.length || fw[fw.length - 1] < day) grow(fw.length);
    let lo = 0, hi = fw.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (fw[m] >= day) hi = m; else lo = m + 1; }
    return lo;
  };
  const cal = (k) => { const f = Math.floor(k + 1e-9); return fromW(f) + (k - f); };
  const endCal = (e) => { const f = Math.ceil(e - 1e-9) - 1; return fromW(f) + (e - f); };
  const count = (s, e) => toW(e + 1) - toW(s);
  return { fromW, toW, cal, endCal, count };
}

export function planOf(rows, calendar = calHook.get()) {
  const g = (rows || []).map((r) => r.map((x) => String(x ?? '').trim())).filter((r) => r.some(Boolean));
  if (g.length < 2) return null;
  const head = g[0].map((x) => x.toLowerCase());
  const find = (re, not) => head.findIndex((x, i) => x && re.test(x) && !not.includes(i));
  const cNo = find(H_NO, []);
  let cTask = find(H_TASK, [cNo]); if (cTask < 0) cTask = cNo === 0 ? 1 : 0;
  const used = [cNo, cTask];
  const cCal = find(H_CAL, used); used.push(cCal);
  const cDep = find(H_DEP, used); used.push(cDep);
  const cW = find(H_W, used); used.push(cW);
  const cV = head.findIndex((x, i) => x && H_VAL.test(x) && !H_W.test(x) && !H_P.test(x) && !used.includes(i)); used.push(cV);
  const cR = find(H_RES, used); used.push(cR);
  // 0.26: three-point estimates (Optimis / Pesimis) are never the duration column
  const cOpt = find(H_OPT, used); used.push(cOpt);
  const cPes = find(H_PES, used); used.push(cPes);
  let cStart = find(H_START, used); used.push(cStart);
  let cEnd = find(H_END, used); used.push(cEnd);
  let cDur = find(H_DUR, used); used.push(cDur);
  const cP = find(H_P, used);
  if (cStart < 0) { cStart = cTask + 1; while (used.includes(cStart)) cStart++; }
  if (cEnd < 0 && cDur < 0) { const n = cStart + 1; if (H_DUR.test(head[n] || '')) cDur = n; else cEnd = n; }
  const body = g.slice(1).filter((r) => r[cTask]);
  const anyDate = body.some((r) => V21.parseDate(r[cStart]) != null || (cEnd >= 0 && V21.parseDate(r[cEnd]) != null));
  const conv = (x) => (!String(x ?? '').trim() ? null : anyDate ? V21.parseDate(x) : V12.isNum(x) ? V12.parseNum(x) : null);
  const num = (x) => { const v = V12.parseNum(x); return Number.isFinite(v) ? v : null; };
  const items = [];
  body.forEach((r, row) => {
    const s = conv(r[cStart]);
    let d = null;
    if (cDur >= 0) { const v = num(r[cDur]); if (v != null) d = Math.max(0, v); }
    let fromEnd = null;
    if (d == null && cEnd >= 0) { const e = conv(r[cEnd]); if (e != null && s != null) { d = Math.max(0, e + 1 - s); fromEnd = e; } }
    const deps = cDep >= 0 ? parseDeps(r[cDep]) : [];
    if (d != null && cDur < 0 && s != null && (!r[cEnd] || conv(r[cEnd]) === s) && /milestone|tonggak|\(m\)/i.test(r[cTask])) d = 0;
    if (d == null && /milestone|tonggak|\(m\)/i.test(r[cTask])) d = 0;
    if (d == null || (s == null && !deps.length && cDep < 0)) return;
    const p = cP >= 0 ? num(r[cP]) : null, w = cW >= 0 ? num(r[cW]) : null, v = cV >= 0 ? num(r[cV]) : null;
    items.push({ row: row + 1, no: cNo >= 0 ? r[cNo] : null, label: r[cTask], s, d, e: d ? fromEnd : null, deps, p: p == null ? null : Math.max(0, Math.min(100, p)), w: w == null ? null : Math.max(0, w), v: v == null ? null : Math.max(0, v), res: cR >= 0 ? parseRes(r[cR]) : null, cal: cCal >= 0 ? calDays(r[cCal]) : null });
  });
  if (!items.length) return null;
  const given = items.map((x) => x.s).filter((v) => v != null);
  const base = given.length ? Math.min(...given) : 0;
  // work calendar: durations, lags and dates count work days only (only when the table has real dates)
  const wc = anyDate ? workCal(calendar) : null;
  const W = wc ? workIndex(wc, base) : null;
  if (W) for (const it of items) if (it.e != null && it.s != null) it.d = Math.max(0, W.count(it.s, it.e));
  const sOf = (it) => (W ? W.toW(it.s) : it.s - base);
  // resolve references: the No column, else row number (1-based), else the task name
  const missing = [];
  const byNo = new Map(), byRow = new Map(), byName = new Map();
  items.forEach((it, i) => { if (it.no) byNo.set(String(it.no).toLowerCase(), i); byRow.set(it.row, i); byName.set(it.label.toLowerCase(), i); });
  const deps = items.map(() => []), lags = items.map(() => []), types = items.map(() => []);
  items.forEach((it, i) => {
    for (const dp of it.deps) {
      const k = dp.ref.toLowerCase();
      let j = byNo.get(k);
      if (j == null && cNo < 0 && /^\d+$/.test(k)) j = byRow.get(+k);
      if (j == null) j = byName.get(k);
      if (j == null || j === i) { missing.push(dp.ref); continue; }
      deps[i].push(j); lags[i].push(dp.lag); types[i].push(dp.type || 'FS');
    }
  });
  const n = items.length, hasDeps = deps.some((x) => x.length);
  // topological order (Kahn); a loop → dependencies ignored
  const succ = items.map(() => []), indeg = deps.map((x) => x.length);
  deps.forEach((ps, i) => ps.forEach((j, k) => succ[j].push([i, lags[i][k], types[i][k]])));
  const order = [], q = indeg.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  while (q.length) { const i = q.shift(); order.push(i); for (const [k] of succ[i]) if (--indeg[k] === 0) q.push(k); }
  const cycle = order.length < n;
  const useDeps = hasDeps && !cycle;
  // 0.25: a calendar per task (Kalender column) → every task counts in its own work days
  const defDays = calendar && [5, 6, 7].includes(+calendar.days) ? +calendar.days : 7;
  if (anyDate && items.some((it) => it.cal != null && it.cal !== defDays)) {
    const mp = mixedPass({ items, order, useDeps, deps, lags, types, succ, base, holidays: calendar?.holidays || [], defDays });
    const fin = mp.EF.map((v) => v - base);
    return {
      labels: items.map((x) => x.label), start: mp.ES.map((v) => v - base), end: fin,
      float: items.map((it, i) => Math.max(0, it.d > 0 ? mp.LF[i] - mp.EF[i] : mp.LS[i] - mp.ES[i])),
      critical: useDeps ? mp.floatW.map((f) => f < 1e-6) : items.map(() => false),
      prog: items.some((x) => x.p != null) ? items.map((x) => x.p ?? 0) : null,
      weight: items.some((x) => x.w != null) ? items.map((x) => x.w ?? 0) : items.some((x) => x.v != null) ? items.map((x) => x.v ?? 0) : null,
      weightFrom: items.some((x) => x.w != null) ? 'bobot' : items.some((x) => x.v != null) ? 'nilai' : null,
      value: items.some((x) => x.v != null) ? items.map((x) => x.v ?? 0) : null,
      nos: items.map((x) => x.no || String(x.row)), refByNo: cNo >= 0, dur: items.map((x) => x.d),
      types: useDeps ? types : items.map(() => []),
      deps: useDeps ? deps : items.map(() => []), lags: useDeps ? lags : items.map(() => []),
      hasDeps: useDeps, cycle, missing, dateBase: isoDay(base), finish: Math.max(...fin),
      res: items.some((x) => x.res) ? items.map((x) => x.res || {}) : null,
      workDays: { days: defDays, holidays: (calendar?.holidays || []).length, floatW: mp.floatW, cal: { days: defDays, holidays: calendar?.holidays || [] }, cals: items.map((it) => it.cal ?? defDays), mixed: true },
      rows: items.map((x) => x.row), cols: { start: cStart, end: cEnd, dur: cDur, dep: cDep, cal: cCal, task: cTask, no: cNo, opt: cOpt, pes: cPes, res: cR },
    };
  }
  const ES = new Array(n), EF = new Array(n);
  for (const i of useDeps ? order : items.map((_, i) => i)) {
    const it = items[i];
    let es = it.s != null ? sOf(it) : (useDeps && deps[i].length ? -Infinity : 0);
    if (useDeps) deps[i].forEach((j, k) => {
      const L = lags[i][k], t = types[i][k];
      es = Math.max(es, t === 'SS' ? ES[j] + L : t === 'FF' ? EF[j] + L - it.d : t === 'SF' ? ES[j] + L - it.d : EF[j] + L);
    });
    if (!Number.isFinite(es)) es = 0;
    if (useDeps && deps[i].length && it.s == null) es = Math.max(0, es);   // nothing starts before the project
    ES[i] = es; EF[i] = es + it.d;
  }
  const end = Math.max(...EF);
  const LF = new Array(n).fill(end), LS = new Array(n);
  if (useDeps) for (let x = order.length - 1; x >= 0; x--) { const i = order[x]; for (const [k, lag, t] of succ[i]) { const d = items[i].d; LF[i] = Math.min(LF[i], t === 'SS' ? LS[k] - lag + d : t === 'FF' ? LF[k] - lag : t === 'SF' ? LF[k] - lag + d : LS[k] - lag); } LS[i] = LF[i] - items[i].d; }
  else for (let i = 0; i < n; i++) LS[i] = LF[i] - items[i].d;
  const floatW = items.map((_, i) => Math.max(0, LS[i] - ES[i]));
  let start = ES, fin = EF, float = floatW, finish = end;
  if (W) {
    start = ES.map((v) => W.cal(v) - base);
    fin = EF.map((v, i) => (items[i].d > 0 ? W.endCal(v) - base : start[i]));
    float = items.map((it, i) => Math.max(0, it.d > 0 ? W.endCal(LF[i]) - W.endCal(EF[i]) : W.cal(LS[i]) - W.cal(ES[i])));
    finish = Math.max(...fin);
  }
  return {
    labels: items.map((x) => x.label), start, end: fin, float,
    critical: useDeps ? floatW.map((f) => f < 1e-6) : items.map(() => false),
    prog: items.some((x) => x.p != null) ? items.map((x) => x.p ?? 0) : null,
    weight: items.some((x) => x.w != null) ? items.map((x) => x.w ?? 0) : items.some((x) => x.v != null) ? items.map((x) => x.v ?? 0) : null,
    weightFrom: items.some((x) => x.w != null) ? 'bobot' : items.some((x) => x.v != null) ? 'nilai' : null,
    value: items.some((x) => x.v != null) ? items.map((x) => x.v ?? 0) : null,
    nos: items.map((x) => x.no || String(x.row)), refByNo: cNo >= 0, dur: items.map((x) => x.d),
    types: useDeps ? types : items.map(() => []),
    deps: useDeps ? deps : items.map(() => []), lags: useDeps ? lags : items.map(() => []),
    hasDeps: useDeps, cycle, missing, dateBase: anyDate ? isoDay(base) : null, finish,
    res: items.some((x) => x.res) ? items.map((x) => x.res || {}) : null,
    workDays: W ? { days: wc.days, holidays: wc.hol.size, floatW, cal: { days: wc.days, holidays: [...wc.hol] } } : null,
    rows: items.map((x) => x.row), cols: { start: cStart, end: cEnd, dur: cDur, dep: cDep, cal: cCal, task: cTask, no: cNo, opt: cOpt, pes: cPes, res: cR },
  };
}
/** Calendar cell → work days a week (5 / 6 / 7) or null: "5", "6 hari", "7 hari (lembur)", "penuh", "Senin–Sabtu". */
export function calDays(s) {
  const t = String(s ?? '').trim().toLowerCase(); if (!t) return null;
  const k = /\b([567])\b/.exec(t); if (k) return +k[1];
  if (/penuh|full|tanpa libur|setiap hari|minggu juga|lembur/.test(t)) return 7;
  if (/sabtu|sat/.test(t)) return 6;
  if (/jumat|fri|kantor|office|standar/.test(t)) return 5;
  return null;
}
/**
 * CPM with a calendar per task (absolute day numbers; finishes exclusive). Durations count in the task's own work
 * days, a lag in the successor's work days. → { ES, EF, LS, LF, floatW (own work days) }.
 */
function mixedPass({ items, order, useDeps, deps, lags, types, succ, base, holidays, defDays }) {
  const cache = new Map();
  const ID = { toW: (d) => d - base, cal: (k) => base + k, endCal: (e) => base + e };
  const Wof = (days) => { if (!cache.has(days)) { const wc = workCal({ days, holidays }); cache.set(days, wc ? workIndex(wc, base) : ID); } return cache.get(days); };
  const Wi = items.map((it) => Wof(it.cal ?? defDays));
  const ix = (w, day) => w.toW(Math.ceil(day - 1e-9));
  const n = items.length, ES = new Array(n), EF = new Array(n), KS = new Array(n), KF = new Array(n);
  for (const i of useDeps ? order : items.map((_, i) => i)) {
    const it = items[i], w = Wi[i], d = it.d;
    let k = it.s != null ? ix(w, it.s) : (useDeps && deps[i].length ? -Infinity : 0);
    if (useDeps) deps[i].forEach((j, q) => {
      const L = lags[i][q], t = types[i][q];
      k = Math.max(k, t === 'SS' ? ix(w, ES[j]) + L : t === 'FF' ? ix(w, EF[j]) + L - d : t === 'SF' ? ix(w, ES[j]) + L - d : ix(w, EF[j]) + L);
    });
    if (!Number.isFinite(k)) k = 0;
    if (useDeps && deps[i].length && it.s == null) k = Math.max(0, k);
    KS[i] = k; KF[i] = k + d;
    ES[i] = w.cal(k); EF[i] = d > 0 ? w.endCal(k + d) : ES[i];
  }
  const end = Math.max(...EF);
  const LS = new Array(n), LF = new Array(n), floatW = new Array(n);
  const seq = useDeps ? [...order].reverse() : items.map((_, i) => i);
  const LSi = new Array(n), LFi = new Array(n);
  for (const i of seq) {
    const w = Wi[i], d = items[i].d;
    let lf = w.toW(Math.ceil(end - 1e-9));
    if (useDeps) for (const [k, lag, t] of succ[i]) {
      const wk = Wi[k];
      const ref = t === 'FF' || t === 'SF' ? LFi[k] : LSi[k];
      const X = wk.cal(ref - lag);
      lf = Math.min(lf, t === 'FS' || t === 'FF' ? w.toW(Math.floor(X + 1e-9)) : w.toW(Math.floor(X + 1e-9) + 1) - 1 + d);
    }
    LFi[i] = lf; LSi[i] = lf - d;
    LS[i] = w.cal(LSi[i]); LF[i] = d > 0 ? w.endCal(lf) : LS[i];
    floatW[i] = Math.max(0, LSi[i] - KS[i]);
  }
  return { ES, EF, LS, LF, floatW };
}
/** Gantt plan: planOf when tasks have predecessors (or weights), else the 0.21 reading (positional columns). */
export function schedule(rows) {
  const p = planOf(rows);
  if (p && p.hasDeps) return p;
  const gr = V21.ganttRows(rows);
  if (!gr) return p;
  return { ...gr, deps: gr.labels.map(() => []), lags: gr.labels.map(() => []), critical: gr.labels.map(() => false), hasDeps: false, cycle: !!p?.cycle, missing: p?.missing || [], weight: p && p.labels.length === gr.labels.length ? p.weight : null };
}

// ================================================================ Gantt: dependency arrows + critical path
V12.CHART_KEYS.push('deps', 'lags', 'dtypes', 'crit', 'critical', 'gMin', 'gMax', 'bands', 'status');
const prevGantt = V12.chartBuilders.gantt;
V12.chartBuilders.gantt = (ctx) => {
  const c = ctx.c, crit = c.critical !== false && Array.isArray(c.crit) && c.crit.some(Boolean) ? c.crit : null;
  if (crit) {   // critical tasks drawn red through the point colours the base builder already reads
    const pc = clone(c.pointColors) || []; pc[0] = (pc[0] || []).slice();
    crit.forEach((x, i) => { if (x) pc[0][i] = RED; });
    c.pointColors = pc;
  }
  const out = prevGantt(ctx);
  const deps = Array.isArray(c.deps) ? c.deps : null;
  if (!deps?.some((d) => d?.length) && !crit) return out;
  const { kids, fs, txt, lineP, rect } = ctx;
  const frame = kids.pop();
  const box = new Map();
  for (const k of kids) if ((k.chartPart === 'bar' || k.chartPart === 'milestone') && k.dataIndex != null) box.set(k.dataIndex, M.objBox(k));
  if (deps) deps.forEach((ps, i) => (ps || []).forEach((j, kk) => {
    const a = box.get(j), b = box.get(i); if (!a || !b) return;
    const yj = (a[1] + a[3]) / 2, yi = (b[1] + b[3]) / 2, hd = Math.max(1.2, fs * 0.22);
    const lag = c.lags?.[i]?.[kk] || 0, type = c.dtypes?.[i]?.[kk] || 'FS';
    const S0 = c.series?.[0]?.values || [], E0 = c.series?.[1]?.values || [];
    // driving link: the successor sits exactly where this relation puts it
    const drv = type === 'SS' ? S0[i] - (S0[j] + lag) : type === 'FF' ? E0[i] - (E0[j] + lag) : type === 'SF' ? E0[i] - (S0[j] + lag) : S0[i] - (E0[j] + lag);
    const onPath = crit && crit[i] && crit[j] && Math.abs(drv) < 1e-6;
    const cc = onPath ? RED : '#6a7480';
    const ym = (yi + yj) / 2;
    const fromStart = type === 'SS' || type === 'SF', toEnd = type === 'FF' || type === 'SF';
    const xa = fromStart ? a[0] : a[2], xb = toEnd ? b[2] : b[0];
    const out1 = fromStart ? -1.2 : 1.2;              // first leg leaves the bar outward
    const tip = toEnd ? xb + hd : xb - hd;            // arrow enters the bar from outside
    let pts;
    if (!fromStart && !toEnd) pts = tip >= xa + 1.2 ? [[xa, yj], [xa + 1.2, yj], [xa + 1.2, yi], [tip, yi]] : [[xa, yj], [xa + 1.2, yj], [xa + 1.2, ym], [tip - 1.5, ym], [tip - 1.5, yi], [tip, yi]];
    else if (fromStart && !toEnd) { const x = Math.min(xa - 1.2, tip - 1.5); pts = [[xa, yj], [x, yj], [x, yi], [tip, yi]]; }
    else if (!fromStart && toEnd) { const x = Math.max(xa + 1.2, tip + 1.5); pts = [[xa, yj], [x, yj], [x, yi], [tip, yi]]; }
    else pts = [[xa, yj], [xa + out1, yj], [xa + out1, ym], [tip + 1.5, ym], [tip + 1.5, yi], [tip, yi]];
    const ln = lineP(pts, cc, 0.5, 'dep'); ln.dataIndex = i; ln.from = j; ln.depType = type; ln.join = 'miter'; ln.cap = 'butt';
    const ah = lineP([[xb, yi], [tip, yi - hd * 0.6], [tip, yi + hd * 0.6]], null, 0, 'depHead', true, cc); ah.dataIndex = i; ah.depType = type;
  }));
  if (crit) {
    const y = ctx.top + fs * 1.6 - fs * 0.45;
    rect(2, y - fs * 0.62, fs * 0.62, fs * 0.62, RED, 'legend');
    txt(2 + fs * 0.9, y, 'Jalur kritis', { size: fs * 0.82, fill: '#5a6068', part: 'legend' });
  }
  kids.push(frame);
  return out;
};
export const ganttSeries = (p) => [{ name: 'Mulai', values: p.start }, { name: 'Selesai', values: p.end }, ...(p.prog ? [{ name: 'Progres', values: p.prog }] : [])];
export const planChartKeys = (p) => ({ dateBase: p.dateBase || null, deps: p.hasDeps ? p.deps : null, lags: p.hasDeps ? p.lags : null, dtypes: p.hasDeps && p.types?.some((t) => t.some((x) => x !== 'FS')) ? p.types : null, crit: p.hasDeps ? p.critical : null });
export function warnPlan(p) {
  if (p.cycle) toast('Pendahulu membentuk lingkaran — dependensi diabaikan');
  else if (p.missing?.length) toast('Pendahulu tak dikenal: ' + [...new Set(p.missing)].slice(0, 4).join(', '));
}
export const textRows = (data) => String(data).split(/\r?\n/).map((l) => l.split(/\t|;/));
/** Gantt from a schedule (data text / rows). With a predecessor column: dependency arrows and the critical path. */
const prevInsertGantt = CMD.insertGantt;
CMD.insertGantt = (opts = {}) => {
  const rows = opts.rows || (typeof opts.data === 'string' ? textRows(opts.data) : null);
  const p = rows && planOf(rows);
  if (!p || !p.hasDeps) { if (p) warnPlan(p); return prevInsertGantt(opts); }
  warnPlan(p);
  const o = { ...opts, type: 'gantt', data: { labels: p.labels, series: ganttSeries(p) }, ...planChartKeys(p) };
  delete o.rows;
  if (o.h === undefined) o.h = Math.max(45 * MM, (p.labels.length * 7 + 22) * MM * 0.9);
  if (o.legend === undefined) o.legend = false;
  return CMD.insertChart(o);
};

// ================================================================ charts that follow a schedule table
/** Rows of a table (all parts of a split table): shown values, header once, total row left out. */
export function tableRows(gs) {
  const out = [];
  gs.forEach((g, gi) => {
    const t = V12.tableOpts(g.tbl), vals = V12.shownGrid(t.rows, t), hd = t.header ?? 1;
    vals.forEach((r, ri) => { if (ri === t.totalRow) return; if (gi > 0 && ri < hd) return; out.push(r.map((x) => String(x ?? ''))); });
  });
  return out;
}
export const SCHED_KINDS = {
  gantt: (rows) => { const p = schedule(rows); return p && { labels: p.labels, series: ganttSeries(p), ...planChartKeys(p) }; },
  scurve: (rows) => { const p = planOf(rows); return p && { labels: p.labels, series: scurveSeries(p), dateBase: p.dateBase || null }; },
};
/** Brings one schedule chart up to date with its table; true when it changed. */
export function syncSchedule(g, tables) {
  const sc = g.chart.sched; if (!sc) return false;
  const gs = V16.sourceTables(sc.src, tables); if (!gs.length) return false;
  const rows = tableRows(gs), sig = schedSig(rows);
  if (sig === sc.sig) return false;
  const d = SCHED_KINDS[sc.kind || g.chart.type]?.(rows, sc);
  sc.sig = sig;
  if (!d) return false;
  Object.assign(g.chart, d);
  V12.rebuildChart(g);
  return true;
}
export function updateSchedules() {
  let tables = null;
  for (const g of V16.allCharts()) {
    if (!g.chart.sched) continue;
    tables ||= V16.allTables();
    try { syncSchedule(g, tables); } catch (e) { console.error(e); }
  }
}
{
  const prev = M.hooks.preCommit;
  M.hooks.preCommit = () => { prev?.(); updateSchedules(); };
}
export function fromTable(kind, insert, label, opts) {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const key = V16.tableKey(t), gs = V16.sourceTables(key), src = gs.length ? gs : [t];
  const rows = tableRows(src);
  const b = M.objBox(t);
  const { link, commit, ...rest } = opts;
  const ch = insert({ ...rest, rows, w: opts.w || Math.max(120 * MM, b[2] - b[0]), commit: false });
  if (!ch) return null;
  const cb = M.objBox(ch); M.transformObj(ch, G.tr(b[0] - cb[0], b[3] + 6 * MM - cb[1]));
  if (link !== false) ch.chart.sched = { src: key, kind, sig: schedSig(rows) };
  if (commit !== false) { S.sel = [ch.id]; M.commit(label); emit('selection'); R.request(); }
  return ch;
}
/** Gantt from the selected table, placed under it; follows the table unless opts.link === false. */
CMD.ganttFromTable = (opts = {}) => fromTable('gantt', CMD.insertGantt, 'Gantt dari Tabel', { title: 'Jadwal', ...opts });
/** The selected charts stop following their table (data kept). */
CMD.unlinkSchedule = () => {
  const gs = selCharts().filter((g) => g.chart.sched); if (!gs.length) { toast('Grafik ini tidak tertaut ke tabel jadwal'); return 0; }
  for (const g of gs) delete g.chart.sched;
  M.commit('Lepas Tautan Jadwal'); emit('selection'); return gs.length;
};
/** Re-reads the source table now (normally automatic on every change). */
CMD.refreshSchedules = () => { let n = 0; const tables = V16.allTables(); for (const g of V16.allCharts()) if (g.chart.sched) { g.chart.sched.sig = null; if (syncSchedule(g, tables)) n++; } if (n) { M.commit('Perbarui Jadwal'); R.request(); } return n; };

// ================================================================ time axis (shared by the S-curve)
function timeTicks(lo, hi, base) {
  if (base == null) { const ax = V12.niceTicks(lo, hi, 8, true); return ax.ticks.filter((v) => v <= hi + 1e-9).map((v) => [v, V12.fmtNum(v, decOf(ax.step))]); }
  const span = hi - lo, step = [1, 2, 7, 14, 28, 56, 91, 182].find((s) => span / s <= 10) || 365;
  const shift = step >= 7 && step < 28 ? ((4 + base) % 7 + 6) % 7 : 0;
  const out = [];
  for (let v = Math.ceil(lo / step) * step - shift; v <= hi + 1e-9; v += step) if (v >= lo - 1e-9) out.push([v, V21.fmtDay(base + v)]);
  if (!out.length) out.push([lo, V21.fmtDay(base + lo)]);
  return out;
}

// ================================================================ S-curve
export const scurveSeries = (p) => {
  const w = p.weight && p.weight.some((v) => v > 0) ? p.weight : p.start.map((s, i) => Math.max(1, p.end[i] - s));
  return [{ name: 'Mulai', values: p.start }, { name: 'Selesai', values: p.end }, { name: 'Bobot', values: w }, ...(p.prog ? [{ name: 'Progres', values: p.prog }] : [])];
};
/** Tasks → { pts: [[t, plan %]], at(t), actual (% or null), lo, hi }. Weight spread evenly over each task's duration. */
export function scurvePlan(start, end, weight, prog = null) {
  const it = start.map((s, i) => ({ s, e: Math.max(s, end[i]), w: Math.max(0, weight?.[i] || 0), p: prog ? prog[i] : null })).filter((x) => Number.isFinite(x.s) && Number.isFinite(x.e));
  let tot = it.reduce((a, x) => a + x.w, 0);
  if (!(tot > 0)) { it.forEach((x) => { x.w = Math.max(1, x.e - x.s); }); tot = it.reduce((a, x) => a + x.w, 0); }
  const at = (t) => (100 * it.reduce((a, x) => a + x.w * (x.e - x.s < 1e-9 ? (t >= x.s ? 1 : 0) : Math.max(0, Math.min(1, (t - x.s) / (x.e - x.s)))), 0)) / tot;
  const lo = Math.min(...it.map((x) => x.s)), hi = Math.max(lo + 1, ...it.map((x) => x.e));
  const ts = [...new Set(it.flatMap((x) => [x.s, x.e]).concat([lo, hi]))].sort((a, b) => a - b);
  const pts = ts.map((t) => [t, at(t)]);
  const actual = prog ? (100 * it.reduce((a, x) => a + x.w * (x.p || 0) / 100, 0)) / tot : null;
  return { pts, at, actual, lo, hi, total: tot };
}
V12.chartBuilders.scurve = (ctx) => {
  const { c, W, fs, kids, txt, lineP, rect, mw, series, col } = ctx;
  const sp = scurvePlan(series[0]?.values || [], series[1]?.values || [], series[2]?.values || [], series[3]?.values || null);
  const base = c.dateBase ? V21.parseDate(c.dateBase) : null;
  const today = c.today == null || c.today === '' ? null : base != null ? (V21.parseDate(c.today) ?? NaN) - base : +c.today;
  const hasNow = Number.isFinite(today) && sp.actual != null;
  // 0.26: recorded progress history [[date or day, %], …] → the realisation line
  const hist = (Array.isArray(c.history) ? c.history : []).map(([d, v]) => [base != null ? (typeof d === 'number' ? d : (V21.parseDate(d) ?? NaN) - base) : +d, +v]).filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v)).sort((a, b) => a[0] - b[0]);
  // legend
  let bottom = ctx.bottom;
  const leg = [['Rencana', col(0)], ...(sp.actual != null || hist.length ? [['Realisasi', ORANGE]] : [])];
  if (c.legend !== false && leg.length > 1) {
    const sw = fs * 0.8, gap = fs * 1.2, tw = leg.reduce((s, [n]) => s + sw + 3 + mw(n) + gap, 0) - gap;
    let x = Math.max(0, (W - tw) / 2); const y = bottom - fs * 1.1;
    for (const [n, cc] of leg) { rect(x, y, sw, sw, cc, 'legend'); txt(x + sw + 3, y + sw * 0.9, n, { part: 'legend' }); x += sw + 3 + mw(n) + gap; }
    bottom -= fs * 1.9;
  }
  const left = mw('100%') + 5, right = W - 6 - mw('100%') * 0.6, plotTop = ctx.top + fs * 0.6, plotBottom = bottom - fs * 1.6;
  const lo = Math.min(sp.lo, hasNow ? today : sp.lo, ...hist.map(([t]) => t)), hi = Math.max(sp.hi, hasNow ? today : sp.hi, ...hist.map(([t]) => t));
  const X = (t) => left + ((t - lo) / (hi - lo)) * (right - left), Y = (v) => plotBottom - (v / 100) * (plotBottom - plotTop);
  for (const v of [0, 25, 50, 75, 100]) { lineP([[left, Y(v)], [right, Y(v)]], c.grid, 0.4, 'grid'); txt(left - 3, Y(v) + fs * 0.33, v + '%', { align: 'right', size: fs * 0.85, fill: '#5a6068', part: 'tick' }); }
  const ticks = timeTicks(lo, hi, base);
  for (const [v, s] of ticks) txt(X(v), plotBottom + fs * 1.15, s, { align: 'center', size: fs * 0.82, fill: '#5a6068', part: 'tick2' });
  // per-period increments as pale bars
  const bounds = [lo, ...ticks.map(([v]) => v).filter((v) => v > lo + 1e-9 && v < hi - 1e-9), hi];
  for (let i = 1; i < bounds.length; i++) {
    const inc = sp.at(bounds[i]) - sp.at(bounds[i - 1]); if (inc <= 1e-9) continue;
    const x0 = X(bounds[i - 1]), x1 = X(bounds[i]), wd = (x1 - x0) * 0.62;
    const b = rect(x0 + (x1 - x0 - wd) / 2, Y(inc), wd, plotBottom - Y(inc), V20.mix(col(0), 0.7), 'period'); b.dataIndex = i - 1;
  }
  const pl = lineP(sp.pts.map(([t, v]) => [X(t), Y(v)]), col(0), 1.4, 'plan'); pl.seriesIndex = 0;
  txt(X(sp.pts[sp.pts.length - 1][0]) + 2, Y(100) + fs * 0.33, '100%', { size: fs * 0.8, fill: col(0), part: 'value' });
  lineP([[left, plotTop], [left, plotBottom], [right, plotBottom]], c.axis, 0.6, 'axis');
  if (hist.length) {
    const hp = (hist[0][0] > sp.lo + 1e-9 ? [[sp.lo, 0]] : []).concat(hist);
    if (hasNow && today > hp[hp.length - 1][0] + 1e-9) hp.push([today, sp.actual]);
    const hl = lineP(hp.map(([t, v]) => [X(t), Y(Math.max(0, Math.min(100, v)))]), ORANGE, 1.2, 'history'); hl.seriesIndex = 1;
    for (const [t, v] of hist) { const d = M.makePath(G.ellipseSubs(X(t), Y(Math.max(0, Math.min(100, v))), 1, 1), { fill: ORANGE, stroke: '#ffffff', sw: 0.3 }); d.chartPart = 'historyPt'; kids.push(d); }
  }
  const lines = [];
  if (hasNow) {
    const ln = lineP([[X(today), plotTop], [X(today), plotBottom]], RED, 0.8, 'today'); ln.dash = [2, 1.5];
    const planNow = sp.at(today), dev = sp.actual - planNow;
    const d1 = M.makePath(G.ellipseSubs(X(today), Y(planNow), 1.5, 1.5), { fill: col(0), stroke: '#ffffff', sw: 0.4 }); d1.chartPart = 'planNow'; kids.push(d1);
    const d2 = M.makePath(G.ellipseSubs(X(today), Y(sp.actual), 1.8, 1.8), { fill: ORANGE, stroke: '#ffffff', sw: 0.4 }); d2.chartPart = 'actual'; kids.push(d2);
    lines.push([`Status ${base != null ? V21.fmtDay(base + today, true) : V12.fmtNum(today, 1)}`, '#5a6068'], [`Rencana ${pct(planNow)}`, col(0)], [`Realisasi ${pct(sp.actual)}`, ORANGE], [`Deviasi ${dev >= 0 ? '+' : '−'}${pct(Math.abs(dev))}`, dev >= -1e-9 ? GREEN : RED]);
  } else if (sp.actual != null) lines.push([`Realisasi ${pct(sp.actual)}`, ORANGE]);
  lines.forEach(([s, cc], i) => txt(left + 4, plotTop + fs * (1.1 + i * 1.2), s, { size: fs * 0.9, fill: cc, weight: i === lines.length - 1 && hasNow ? 700 : 400, part: 'status' }));
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};
/** S-curve from a schedule with weights (Bobot); progress % gives the actual, `today` the status date. */
CMD.insertSCurve = (opts = {}) => {
  const rows = opts.rows || (typeof opts.data === 'string' ? textRows(opts.data) : null);
  const p = rows && planOf(rows);
  if (!p) { toast('Jadwal tidak terbaca (kolom: pekerjaan, mulai, selesai/durasi, bobot, progres)'); return null; }
  warnPlan(p);
  const o = { title: 'Kurva S', ...opts, type: 'scurve', data: { labels: p.labels, series: scurveSeries(p) }, dateBase: p.dateBase || null };
  delete o.rows;
  if (o.h === undefined) o.h = 80 * MM;
  return CMD.insertChart(o);
};
CMD.scurveFromTable = (opts = {}) => fromTable('scurve', CMD.insertSCurve, 'Kurva S dari Tabel', opts);
const SAMPLE = 'No\tPekerjaan\tMulai\tDurasi\tPendahulu\tBobot\tProgres\n1\tPersiapan\t01/12/2026\t5\t\t5\t100\n2\tGalian\t\t10\t1\t15\t60\n3\tPondasi\t\t14\t2\t30\t10\n4\tSloof\t\t7\t3\t20\t0\n5\tUtilitas\t\t6\t2+3\t10\t0\n6\tSerah terima (m)\t\t0\t4,5\t0\t0';
CMD.scurveDialog = async () => {
  const t = selTables()[0];
  const r = await modal('Kurva S dari Jadwal', [
    ...(t ? [] : [{ key: 'data', label: 'Jadwal (Pekerjaan, Mulai, Selesai/Durasi, Pendahulu, Bobot, Progres %)', type: 'area', rows: 8, value: SAMPLE }]),
    { key: 'title', label: 'Judul', type: 'text', value: 'Kurva S' },
    { key: 'today', label: 'Tanggal status (kosong = tanpa deviasi)', type: 'text', value: '' },
    ...(t ? [{ key: 'link', label: 'Ikuti tabel (berubah bila tabel diubah)', type: 'check', value: true }] : []),
  ], 'Buat');
  if (!r) return;
  if (t) CMD.scurveFromTable({ title: r.title, today: r.today || null, link: r.link });
  else CMD.insertSCurve({ data: r.data, title: r.title, today: r.today || null });
};
CMD.ganttDialog = async () => {
  const t = selTables()[0];
  const r = await modal('Gantt dari Jadwal', [
    ...(t ? [] : [{ key: 'data', label: 'Jadwal (tempel dari Excel: No, Pekerjaan, Mulai, Selesai/Durasi, Pendahulu, Progres %)', type: 'area', rows: 8, value: SAMPLE }]),
    { key: 'title', label: 'Judul', type: 'text', value: 'Jadwal Pekerjaan' },
    { key: 'today', label: 'Garis hari ini (tanggal; kosong = tidak ada)', type: 'text', value: '' },
    { key: 'values', label: 'Tampilkan durasi / progres', type: 'check', value: true },
    { key: 'critical', label: 'Tandai jalur kritis (bila ada kolom Pendahulu)', type: 'check', value: true },
    ...(t ? [{ key: 'link', label: 'Ikuti tabel (berubah bila tabel diubah)', type: 'check', value: true }] : []),
  ], 'Buat');
  if (!r) return;
  const o = { title: r.title, today: r.today || null, values: r.values, critical: r.critical ? undefined : false };
  if (t) CMD.ganttFromTable({ ...o, link: r.link });
  else CMD.insertGantt({ ...o, data: r.data });
};

// ================================================================ bullet
V12.chartBuilders.bullet = (ctx) => {
  const { c, W, fs, kids, txt, rect, lineP, mw, labels, series, col } = ctx;
  const val = series[0]?.values || [], tgt = series[1]?.values || null, bands = series.slice(2).map((s) => s.values);
  const n = labels.length;
  if (!n) { kids.push(ctx.frame()); return { kids, w: W, h: ctx.H }; }
  // one shared axis when the rows are of a similar size, else every row on its own scale (own small ticks)
  const rowVals = labels.map((_, i) => [val[i], tgt?.[i], ...bands.map((b) => b[i])].filter(Number.isFinite));
  const rowMax = rowVals.map((v) => Math.max(1e-9, ...v));
  const shared = c.shared === true || (c.shared !== false && Math.max(...rowMax) / Math.min(...rowMax) <= 2.5);
  const axAll = V12.niceTicks(Math.min(0, ...rowVals.flat()), Math.max(...rowMax), 5, true);
  const axes = labels.map((_, i) => (shared ? axAll : V12.niceTicks(Math.min(0, ...rowVals[i]), rowMax[i], 4, true)));
  const unit = c.unit || '';
  const fmt = (v, ax) => V12.fmtNum(v, Math.max(decOf(ax.step), Math.abs(v) % 1 ? 1 : 0)) + (unit ? ' ' + unit : '');
  const lw = Math.min(W * 0.35, Math.max(...labels.map((l) => mw(String(l)))) + 6);
  const vw = c.values !== false ? Math.max(...axes.map((ax, i) => mw(fmt(Number.isFinite(val[i]) ? val[i] : ax.max, ax)))) + 5 : 0;
  const left = lw, right = W - 4 - vw, top = ctx.top + 2, bottom = ctx.bottom - (shared ? fs * 1.6 : 0);
  const rowH = Math.min(fs * (shared ? 3.2 : 3.8), (bottom - top) / n), bh = rowH * (shared ? 0.62 : 0.5);
  const shades = ['#c3c9d1', '#d6dbe1', '#e6e9ed', '#f0f2f4'];
  for (let i = 0; i < n; i++) {
    const ax = axes[i], X = (v) => left + ((v - ax.min) / (ax.max - ax.min)) * (right - left);
    const cy = top + rowH * (shared ? i + 0.5 : i + 0.38), y0 = cy - bh / 2;
    const bs = bands.map((b) => b[i]).filter(Number.isFinite).sort((a, b) => a - b);
    const lim = bs.length ? bs : [ax.max];
    for (let k = lim.length - 1; k >= 0; k--) { const r = rect(X(ax.min), y0, Math.max(0.3, X(lim[k]) - X(ax.min)), bh, lim.length === 1 ? '#e6e9ed' : shades[Math.max(0, shades.length - lim.length + k)] || shades[0], 'band'); r.dataIndex = i; r.band = k; }
    txt(lw - 4, cy + fs * 0.35, String(labels[i]), { align: 'right', part: 'cat' });
    const v = val[i];
    if (Number.isFinite(v)) {
      const mh = bh * 0.36, x0 = X(Math.max(ax.min, 0)), x1 = X(v);
      const m = rect(Math.min(x0, x1), cy - mh / 2, Math.max(0.3, Math.abs(x1 - x0)), mh, c.pointColors?.[0]?.[i] || col(0), 'measure'); m.dataIndex = i;
      if (c.values !== false) txt(right + 3, cy + fs * 0.33, fmt(v, ax), { size: fs * 0.88, part: 'value' });
    }
    if (tgt && Number.isFinite(tgt[i])) { const tl = lineP([[X(tgt[i]), cy - bh * 0.38], [X(tgt[i]), cy + bh * 0.38]], c.ink, 1.4, 'target'); tl.dataIndex = i; tl.cap = 'butt'; }
    if (!shared) {
      const ay = y0 + bh + 0.6;
      for (const t of ax.ticks) { lineP([[X(t), ay], [X(t), ay + 1]], c.axis, 0.4, 'axis'); txt(X(t), ay + fs * 0.85, V12.fmtNum(t, decOf(ax.step)), { align: 'center', size: fs * 0.66, fill: '#5a6068', part: 'tick' }); }
    }
  }
  if (shared) {
    const ax = axAll, X = (v) => left + ((v - ax.min) / (ax.max - ax.min)) * (right - left);
    const ay = top + rowH * n + 1;
    for (const t of ax.ticks) { lineP([[X(t), ay], [X(t), ay + 1.5]], c.axis, 0.5, 'axis'); txt(X(t), ay + fs * 1.15, V12.fmtNum(t, decOf(ax.step)), { align: 'center', size: fs * 0.82, fill: '#5a6068', part: 'tick' }); }
    lineP([[X(ax.min), ay], [X(ax.max), ay]], c.axis, 0.5, 'axis');
  }
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};

// ================================================================ gauge
/** "60:#d04a3a; 85:#e8a33a; 100:#3a9a5b" or [[60, '#..'], …] → sorted [[upTo, colour]]. */
export function parseBands(b) {
  if (!b) return [];
  const arr = Array.isArray(b) ? b : String(b).split(/[;\n]/).map((x) => x.split(':').map((y) => y.trim()));
  return arr.map(([v, cc]) => [V12.parseNum(String(v)), cc || '#8a939c']).filter(([v]) => Number.isFinite(v)).sort((a, b2) => a[0] - b2[0]);
}
export const TRAFFIC_BANDS = 'pct:60:#d04a3a;pct:85:#e8a33a;pct:100:#3a9a5b';
V12.chartBuilders.gauge = (ctx) => {
  const { c, W, fs, kids, txt, lineP, mw, labels, series, col } = ctx;
  const val = series[0]?.values || [], tgt = series[1]?.values || null;
  const n = Math.min(6, Math.max(1, labels.length));
  const unit = c.unit || '';
  const top = ctx.top, bottom = ctx.bottom, cw = W / n;
  const sector = (cx, cy, r0, r1, a0, a1) => {
    const k = Math.max(2, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 36))), o = [], ii = [];
    for (let j = 0; j <= k; j++) { const a = a0 + ((a1 - a0) * j) / k; o.push([cx + r1 * Math.cos(a), cy + r1 * Math.sin(a)]); ii.push([cx + r0 * Math.cos(a), cy + r0 * Math.sin(a)]); }
    return [...o, ...ii.reverse()];
  };
  for (let i = 0; i < n; i++) {
    const v = val[i], lo = Number.isFinite(+c.gMin) && c.gMin !== null && c.gMin !== '' ? +c.gMin : 0;
    const hiData = Math.max(Number.isFinite(v) ? v : 0, tgt && Number.isFinite(tgt[i]) ? tgt[i] : 0);
    const hi = Number.isFinite(+c.gMax) && c.gMax !== null && c.gMax !== '' ? +c.gMax : unit === '%' || (hiData <= 100 && hiData >= 0 && lo >= 0) ? 100 : V12.niceTicks(lo, hiData, 4).max;
    const span = Math.max(1e-9, hi - lo);
    const A = (x) => -Math.PI + Math.max(0, Math.min(1, (x - lo) / span)) * Math.PI;
    const nb = !!c.bands, r = Math.max(6, Math.min(cw / 2 - 4, bottom - top - fs * (nb ? 5.4 : 3.6))), cx = cw * (i + 0.5), cy = top + r + fs * 0.4, th = r * 0.26;
    const bands = parseBands(typeof c.bands === 'string' ? c.bands.replace(/pct:([\d.,]+)/g, (_, p) => String(lo + (span * V12.parseNum(p)) / 100)) : c.bands);
    if (bands.length) {
      let from = lo;
      for (const [to, cc] of bands) { if (to <= from) continue; const s = lineP(sector(cx, cy, r - th, r, A(from), A(Math.min(to, hi))), null, 0, 'band', true, cc); s.dataIndex = i; from = to; if (from >= hi) break; }
      if (from < hi) lineP(sector(cx, cy, r - th, r, A(from), A(hi)), null, 0, 'track', true, '#e6e9ed');
      if (Number.isFinite(v)) {
        const a = A(v), nl = r - th * 0.4;
        const nd = lineP([[cx + Math.cos(a + Math.PI / 2) * th * 0.18, cy + Math.sin(a + Math.PI / 2) * th * 0.18], [cx + Math.cos(a) * nl, cy + Math.sin(a) * nl], [cx + Math.cos(a - Math.PI / 2) * th * 0.18, cy + Math.sin(a - Math.PI / 2) * th * 0.18]], null, 0, 'needle', true, c.ink); nd.dataIndex = i;
        const hb = M.makePath(G.ellipseSubs(cx, cy, th * 0.3, th * 0.3), { fill: c.ink, stroke: null, sw: 0 }); hb.chartPart = 'hub'; kids.push(hb);
      }
    } else {
      lineP(sector(cx, cy, r - th, r, -Math.PI, 0), null, 0, 'track', true, '#e6e9ed');
      if (Number.isFinite(v) && v > lo) { const s = lineP(sector(cx, cy, r - th, r, -Math.PI, A(v)), null, 0, 'arc', true, c.pointColors?.[0]?.[i] || col(0)); s.dataIndex = i; }
    }
    if (tgt && Number.isFinite(tgt[i])) { const a = A(tgt[i]); const tl = lineP([[cx + Math.cos(a) * (r - th - 1.2), cy + Math.sin(a) * (r - th - 1.2)], [cx + Math.cos(a) * (r + 1.2), cy + Math.sin(a) * (r + 1.2)]], c.ink, 1.2, 'target'); tl.dataIndex = i; tl.cap = 'butt'; }
    const vs = Number.isFinite(v) ? V12.fmtNum(v, Math.abs(v) < 10 && v % 1 ? 1 : 0) + (unit === '%' ? '%' : '') : '–';
    // with a needle the value sits under the hub (the needle would cross it); without, inside the arc
    const nd0 = bands.length > 0;
    const big = nd0 ? Math.min(fs * 1.8, ((r - th) * 1.2 * fs) / Math.max(1, mw(vs))) : Math.min(fs * 2.4, (r - th) * 0.9, ((r - th) * 1.6 * fs) / Math.max(1, mw(vs)));
    const vy = nd0 ? cy + th * 0.3 + big * 0.9 : cy - r * 0.08;
    txt(cx, vy, vs, { align: 'center', size: big, weight: 700, part: 'value' });
    const uy = nd0 ? vy + fs * 0.95 : cy + fs * 0.65;
    if (unit && unit !== '%') txt(cx, uy, unit, { align: 'center', size: fs * 0.8, fill: '#5a6068', part: 'unit' });
    txt(cx - r + th / 2, cy + fs * 1.05, V12.fmtNum(lo, 0), { align: 'center', size: fs * 0.78, fill: '#8a939c', part: 'min' });
    txt(cx + r - th / 2, cy + fs * 1.05, V12.fmtNum(hi, 0), { align: 'center', size: fs * 0.78, fill: '#8a939c', part: 'max' });
    if (labels[i] != null && String(labels[i])) txt(cx, nd0 ? (unit && unit !== '%' ? uy : vy) + fs * 1.25 : cy + fs * 2.3, String(labels[i]), { align: 'center', size: Math.min(fs, (fs * cw * 0.92) / Math.max(1, mw(String(labels[i])))), part: 'cat' });
  }
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};
V12.CHART_TYPES.push(['scurve', 'Kurva S'], ['bullet', 'Peluru (target)'], ['gauge', 'Gauge (meter)']);
V12.chartFormHooks.push({
  fields: (c) => [
    { key: 'gMin', label: 'Gauge: nilai minimum (kosong = 0)', type: 'text', value: c.gMin ?? '' },
    { key: 'gMax', label: 'Gauge: nilai maksimum (kosong = otomatis)', type: 'text', value: c.gMax ?? '' },
    { key: 'bands', label: 'Gauge: pita warna (batas:warna; …, "pct:" = % rentang)', type: 'text', value: typeof c.bands === 'string' ? c.bands : '' },
    { key: 'critical', label: 'Gantt: tandai jalur kritis', type: 'check', value: c.critical !== false },
  ],
  read: (r, o) => {
    const nm = (x) => { const s = String(x ?? '').trim(); return s === '' ? null : Number.isFinite(V12.parseNum(s)) ? V12.parseNum(s) : null; };
    o.gMin = nm(r.gMin); o.gMax = nm(r.gMax); o.bands = String(r.bands ?? '').trim() || null; o.critical = r.critical !== false;
  },
});
/** Bullet chart: rows = label, nilai, target, optional band limits. */
CMD.insertBullet = (opts = {}) => CMD.insertChart({ type: 'bullet', legend: false, values: true, data: opts.data ?? 'Indikator\tNilai\tTarget\tBuruk\tCukup\tBaik\nPendapatan\t270\t250\t150\t225\t300\nLaba\t22\t26\t15\t20\t30\nPelanggan baru\t1650\t1800\t1000\t1500\t2000', h: opts.h ?? 60 * MM, ...opts });
/** Gauge: one row per meter (label, nilai[, target]). */
CMD.insertGauge = (opts = {}) => CMD.insertChart({ type: 'gauge', legend: false, bands: TRAFFIC_BANDS, data: opts.data ?? 'Indikator\tNilai\nProgres fisik\t72', w: opts.w ?? 80 * MM, h: opts.h ?? 55 * MM, ...opts });

// ================================================================ styles to / from a file
const STYLE_FILE = { name: 'Gaya BLA Vector', extensions: ['blastyle', 'json'] };
const TSTYLE_KEYS = ['label', 'headFill', 'headInk', 'zebraFill', 'bodyFill', 'ink', 'line', 'border', 'zebra', 'totalFill', 'totalInk', 'size', 'pad'];
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const isColor = (s) => s == null || /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(s)) || s === 'none';
/** Everything you saved, as one object (what the .blastyle file holds). */
export function stylesBundle(only = null) {
  const ts = clone(S.settings?.tableStyles || {}), cs = clone(S.settings?.chartStyles || {});
  return {
    app: 'BLA Vector', kind: 'styles', version: 1, saved: new Date().toISOString(),
    tableStyles: only === 'chart' ? {} : ts, chartStyles: only === 'table' ? {} : cs,
    tableStyleDefault: S.settings?.tableStyleDefault || null, chartStyleDefault: S.settings?.chartStyleDefault || null,
  };
}
function cleanTableStyle(st) {
  if (!isObj(st)) return null;
  const o = {};
  for (const k of TSTYLE_KEYS) if (st[k] !== undefined) o[k] = st[k];
  for (const k of ['headFill', 'headInk', 'zebraFill', 'bodyFill', 'ink', 'line', 'totalFill', 'totalInk']) if (o[k] !== undefined && !isColor(o[k])) delete o[k];
  return Object.keys(o).length ? o : null;
}
function cleanChartStyle(st) {
  if (!isObj(st)) return null;
  const o = {};
  for (const k of V20.STYLE_KEYS) if (st[k] !== undefined) o[k] = clone(st[k]);
  if (o.colors && (!Array.isArray(o.colors) || !o.colors.every((x) => isColor(x)))) delete o.colors;
  return Object.keys(o).length ? o : null;
}
/**
 * Merges a style bundle into your saved styles. opts.replace: drop your own first; opts.keep: on a name clash keep
 * yours. Built-in names are never overwritten. → { table: { added, updated, skipped }, chart: {…} } or null.
 */
export function mergeStyles(b, opts = {}) {
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return null; } }
  if (!isObj(b) || (!isObj(b.tableStyles) && !isObj(b.chartStyles))) return null;
  const res = { table: { added: 0, updated: 0, skipped: 0 }, chart: { added: 0, updated: 0, skipped: 0 } };
  const builtinChart = new Set(V20.listChartStyles().filter((s) => s.builtin).map((s) => s.name));
  const ts = opts.replace ? {} : { ...(S.settings?.tableStyles || {}) };
  for (const [k0, st] of Object.entries(b.tableStyles || {})) {
    const k = String(k0).trim().toLowerCase(), c = cleanTableStyle(st);
    if (!k || !c || V21.BUILTIN_TABLE_STYLES.has(k) || (opts.keep && ts[k])) { res.table.skipped++; continue; }
    res.table[ts[k] ? 'updated' : 'added']++; ts[k] = c;
  }
  const cs = opts.replace ? {} : { ...(S.settings?.chartStyles || {}) };
  for (const [k0, st] of Object.entries(b.chartStyles || {})) {
    const k = String(k0).trim(), c = cleanChartStyle(st);
    if (!k || !c || builtinChart.has(k) || (opts.keep && cs[k])) { res.chart.skipped++; continue; }
    res.chart[cs[k] ? 'updated' : 'added']++; cs[k] = c;
  }
  const patch = { tableStyles: ts, chartStyles: cs };
  if (opts.defaults && b.tableStyleDefault && ts[b.tableStyleDefault]) patch.tableStyleDefault = b.tableStyleDefault;
  if (opts.defaults && b.chartStyleDefault && cs[b.chartStyleDefault]) patch.chartStyleDefault = b.chartStyleDefault;
  persist(patch);
  V21.syncTableStyles(); emit('chartstyles');
  return res;
}
const countOf = (b) => ({ table: Object.keys(b.tableStyles).length, chart: Object.keys(b.chartStyles).length });
/** Writes your styles to a .blastyle file (path given, else a save dialog). opts.only: 'table' | 'chart'. */
CMD.exportStyles = async (path = null, opts = {}) => {
  const b = stylesBundle(opts.only || null), n = countOf(b);
  if (!n.table && !n.chart) { toast('Belum ada gaya tersimpan untuk diekspor'); return null; }
  const json = JSON.stringify(b, null, 2);
  let out = path;
  if (path) await window.bla.fs.write(path, json);
  else { const r = await window.bla.exportFile({ defaultPath: 'Gaya BLA Vector.blastyle', filters: [STYLE_FILE], data: json }); if (!r || r.canceled) return null; out = r.path; }
  toast(`Gaya diekspor: ${n.table} tabel, ${n.chart} grafik`);
  return { path: out, ...n };
};
/** Reads a .blastyle file (path, bundle object, or an open dialog) and merges it (see mergeStyles). */
CMD.importStyles = async (src = null, opts = {}) => {
  let b = src;
  if (typeof src === 'string' && !/^\s*\{/.test(src)) { const u8 = await window.bla.fs.read(src); if (!u8) { toast('Berkas gaya tidak terbaca'); return null; } b = new TextDecoder().decode(u8); }
  else if (src == null) { const r = await window.bla.openTextDialog({ filters: [STYLE_FILE] }); if (!r) return null; b = r.text; }
  const res = mergeStyles(b, opts);
  if (!res) { toast('Bukan berkas gaya BLA Vector'); return null; }
  toast(`Gaya diimpor: tabel +${res.table.added} / ↻${res.table.updated}, grafik +${res.chart.added} / ↻${res.chart.updated}`);
  return res;
};
CMD.stylesShareDialog = async () => {
  const b = stylesBundle(), n = countOf(b);
  const r = await modal('Bagikan Gaya (tabel & grafik)', [
    { key: 'info', label: `Gaya tersimpan: ${n.table} tabel, ${n.chart} grafik. Ekspor ke berkas .blastyle (mis. di Google Drive tim), lalu impor di PC lain.`, type: 'select', value: 'export', options: [['export', 'Ekspor semua gaya ke berkas…'], ['import', 'Impor dari berkas… (gabung)'], ['importKeep', 'Impor, pertahankan gaya saya bila nama sama'], ['replace', 'Impor dan ganti semua gaya saya']] },
    { key: 'defaults', label: 'Ikut pakai gaya default dari berkas (saat impor)', type: 'check', value: false },
  ], 'Lanjut');
  if (!r) return null;
  if (r.info === 'export') return CMD.exportStyles();
  return CMD.importStyles(null, { keep: r.info === 'importKeep', replace: r.info === 'replace', defaults: !!r.defaults });
};

// ================================================================ panel buttons
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (t) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Kurva S…', () => CMD.scurveDialog(), 'Kurva S dari bobot pekerjaan (tabel jadwal ini)'),
      btn('Bagikan Gaya…', () => CMD.stylesShareDialog(), 'Ekspor / impor gaya tabel & grafik ke berkas')));
  };
}
