// v0.24: the schedule as a site manager and a finance person use it. A work calendar (5 / 6 work days a week plus
// holidays) that the CPM counts in (durations and lags in work days, dates skip days off — the maths lives in v22
// planOf / workIndex), the people each task needs and the manpower histogram that follows, the cost S-curve in
// rupiah and the contractor's cash flow by payment stage (termin: down payment, progress stages, retention), and a
// schedule brought in from MS Project (XML) as a schedule table with its calendar.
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

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const DAY = 86400000;
const isoDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const dmy = (n) => { const d = new Date(n * DAY); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const r2 = (v) => Math.round(v * 100) / 100;
const rp = (v) => Math.round(v).toLocaleString('id-ID');
const f2 = (v) => (r2(v) + 0).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const periodShort = (p) => (p === 'month' ? 'Bln' : p === '2week' ? 'P' : p === 'day' ? 'H' : 'Mg');
const baseOf = (p) => (p?.dateBase ? V21.parseDate(p.dateBase) : null);
const rowsOf = (opts) => opts.rows || (typeof opts.data === 'string' ? V22.textRows(opts.data) : Array.isArray(opts.data) ? opts.data : null);

// ================================================================ work calendar
export const WEEK_OPTS = [['5', '5 hari kerja (Senin–Jumat)'], ['6', '6 hari kerja (Senin–Sabtu)'], ['7', '7 hari (tanpa libur mingguan)']];
const DATE_RE = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})|\d{1,2}\s+[a-z]{3,}\.?\s+\d{4})/i;
/**
 * Holiday text → [{ date: 'yyyy-mm-dd', name }], sorted, one per day. One per line (or ';'), the date first in any
 * form the schedule reads (2026-12-25, 25/12/2026, 25 Des 2026), an optional range ("24/12/2026 - 26/12/2026" or
 * "s.d."), then the name.
 */
export function parseHolidays(src) {
  if (Array.isArray(src)) src = src.map((x) => (typeof x === 'string' ? x : `${x.date} ${x.name || ''}`)).join('\n');
  const out = new Map();
  for (const line of String(src ?? '').split(/\r?\n|;/).map((x) => x.trim()).filter(Boolean)) {
    const a = DATE_RE.exec(line); if (!a) continue;
    const d0 = V21.parseDate(a[1]); if (d0 == null) continue;
    let rest = line.slice(a[0].length).trim(), d1 = d0;
    const rg = /^(?:-|–|s\.?\s?d\.?|sampai|hingga)\s*/i.exec(rest);
    if (rg) { const b = DATE_RE.exec(rest.slice(rg[0].length)); const e = b && V21.parseDate(b[1]); if (e != null && e >= d0 && e - d0 < 60) { d1 = e; rest = rest.slice(rg[0].length + b[0].length).trim(); } }
    const name = rest.replace(/^[,:\-–]\s*/, '');
    for (let n = d0; n <= d1; n++) if (!out.has(n)) out.set(n, name);
  }
  return [...out.keys()].sort((x, y) => x - y).map((n) => ({ date: isoDay(n), name: out.get(n) }));
}
const holidayText = (hs) => (hs || []).map((x) => `${dmy(V21.parseDate(x.date))}${x.name ? ' ' + x.name : ''}`).join('\n');
/** The document's work calendar for the CPM: { days, holidays: [iso] } or null (every day is a work day). */
export function calOf(doc = S.doc) {
  const c = doc?.calendar; if (!c) return null;
  const days = [5, 6, 7].includes(+c.days) ? +c.days : 7;
  const holidays = (c.holidays || []).map((x) => (typeof x === 'string' ? x : x?.date)).filter(Boolean);
  if (days === 7 && !holidays.length) return null;
  return { days, holidays };
}
V22.calHook.get = () => calOf();
/** Work days from date a to date b inclusive under a calendar (default the document's). */
export function workDaysBetween(a, b, cal = calOf()) {
  const x = typeof a === 'number' ? a : V21.parseDate(a), y = typeof b === 'number' ? b : V21.parseDate(b);
  if (x == null || y == null || y < x) return 0;
  const wc = V22.workCal(cal); if (!wc) return y - x + 1;
  return V22.workIndex(wc, x).count(x, y);
}
/** Sets the document's work calendar: { days: 5|6|7, holidays: text or list, add: true to keep the old holidays }. */
CMD.setCalendar = (opts = {}) => {
  const old = S.doc.calendar || {};
  const days = [5, 6, 7].includes(+opts.days) ? +opts.days : [5, 6, 7].includes(+old.days) ? +old.days : 7;
  let hol = opts.holidays !== undefined ? parseHolidays(opts.holidays) : old.holidays || [];
  if (opts.add && opts.holidays !== undefined) hol = parseHolidays([...(old.holidays || []), ...hol]);
  S.doc.calendar = { days, holidays: hol };
  if (opts.commit !== false) { M.commit('Kalender Kerja'); emit('selection'); R.request(); toast(`Kalender: ${days} hari kerja/minggu, ${hol.length} hari libur`); }
  return S.doc.calendar;
};
CMD.clearCalendar = () => { if (!S.doc.calendar) return false; delete S.doc.calendar; M.commit('Hapus Kalender Kerja'); R.request(); toast('Kalender kerja dihapus — semua hari dihitung'); return true; };
/** Holidays from the selected table: every row with a date (the first other text is the name). */
CMD.holidaysFromTable = (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel daftar libur dulu'); return null; }
  const rows = V22.tableRows([t]);
  const lines = [];
  for (const r of rows) {
    const cells = r.map((x) => String(x ?? '').trim());
    const di = cells.findIndex((x) => DATE_RE.test(x) && V21.parseDate(DATE_RE.exec(x)[1]) != null); if (di < 0) continue;
    const name = cells.find((x, i) => i !== di && x && !DATE_RE.test(x) && !V12.isNum(x)) || '';
    lines.push(`${cells[di]} ${name}`);
  }
  if (!lines.length) { toast('Tidak ada tanggal di tabel ini'); return null; }
  return CMD.setCalendar({ holidays: lines.join('\n'), add: opts.add !== false, commit: opts.commit });
};
CMD.calendarDialog = async () => {
  const c = S.doc.calendar || {};
  const r = await modal('Kalender Kerja (jadwal)', [
    { key: 'days', label: 'Hari kerja per minggu', type: 'select', value: String(c.days || 6), options: WEEK_OPTS },
    { key: 'holidays', label: 'Hari libur — satu per baris: tanggal [s.d. tanggal] nama (mis. 25/12/2026 Natal)', type: 'area', rows: 9, value: holidayText(c.holidays) },
  ], 'Terapkan');
  if (!r) return null;
  return CMD.setCalendar({ days: +r.days, holidays: r.holidays });
};

// ================================================================ resources → manpower histogram
export const MP_PERIODS = [['day', 'Harian'], ['week', 'Mingguan'], ['2week', 'Dua mingguan'], ['month', 'Bulanan']];
/**
 * People per day from the plan's resource column (V22.planOf → p.res [{ type: n }]), counted on work days only.
 * o: { period: 'day'|'week'|'2week'|'month', agg: 'max'|'avg' (per period) }.
 * → { labels, types, series: [{ name, values }], total: [per label], peak, peakDay (offset), peakDate, manDays, avg, days, daily }.
 */
export function manpower(p, o = {}) {
  if (!p?.res) return null;
  const base = baseOf(p), period = o.period || 'day', agg = o.agg === 'avg' ? 'avg' : 'max';
  const wc = p.workDays ? V22.workCal(p.workDays.cal) : null;
  const types = [...new Set(p.res.flatMap((r) => Object.keys(r)))];
  if (!types.length) return null;
  const lo = Math.floor(Math.min(...p.start)), hi = Math.ceil(Math.max(lo + 1, ...p.end));
  const wcs = p.workDays?.cals && base != null ? p.workDays.cals.map((d) => V22.workCal({ days: d, holidays: p.workDays.cal.holidays })) : null;
  const workT = (i, t) => (wcs ? !wcs[i] || wcs[i].isWork(base + t) : true);
  const work = (t) => (wcs ? wcs.some((w) => !w || w.isWork(base + t)) : !wc || base == null || wc.isWork(base + t));
  const days = []; for (let t = lo; t < hi; t++) days.push(t);
  const daily = days.map((t) => {
    const v = Object.fromEntries(types.map((k) => [k, 0]));
    if (work(t)) p.res.forEach((r, i) => { if (workT(i, t) &&p.end[i] - p.start[i] > 1e-9 && t + 0.5 > p.start[i] && t + 0.5 < p.end[i]) for (const k in r) v[k] += r[k]; });
    return v;
  });
  const tot = daily.map((v) => types.reduce((a, k) => a + v[k], 0));
  const manDays = tot.reduce((a, v) => a + v, 0);
  const nWork = days.filter(work).length || 1;
  const peak = Math.max(0, ...tot), pi = tot.indexOf(peak);
  let labels, series, total;
  if (period === 'day') {
    labels = days.map((t) => (base != null ? V21.fmtDay(base + t) : `H${t + 1}`));
    series = types.map((k) => ({ name: k, values: daily.map((v) => v[k]) }));
    total = tot;
  } else {
    const b = V23.periodBounds(lo, hi, base, period);
    const groups = b.slice(0, -1).map((b0, j) => days.map((t, i) => [t, i]).filter(([t]) => t >= b0 && t < b[j + 1] && work(t)).map(([, i]) => i));
    const red = (vals) => (vals.length ? (agg === 'avg' ? r2(vals.reduce((a, v) => a + v, 0) / vals.length) : Math.max(...vals)) : 0);
    labels = groups.map((_, j) => `${periodShort(period)} ${j + 1}`);
    series = types.map((k) => ({ name: k, values: groups.map((ix) => red(ix.map((i) => daily[i][k]))) }));
    total = groups.map((ix) => red(ix.map((i) => tot[i])));
  }
  return { labels, types, series, total, peak, peakDay: days[pi], peakDate: base != null ? isoDay(base + days[pi]) : null, manDays, avg: r2(manDays / nWork), days, daily };
}
const mpNote = (m, base) => `Puncak ${V12.fmtNum(m.peak, 2)} orang${m.peakDate ? ' (' + V21.fmtDay(V21.parseDate(m.peakDate), true) + ')' : ''} · ${V12.fmtNum(m.manDays, 1)} orang-hari · rata-rata ${V12.fmtNum(m.avg, 1)} orang/hari kerja`;
const mpChart = (m) => ({ labels: m.labels, series: m.series, type: m.series.length > 1 ? 'stack' : 'bar', note: mpNote(m), legend: m.series.length > 1 });
V22.SCHED_KINDS.manpower = (rows, sc = {}) => { const m = manpower(V22.planOf(rows), sc); return m && mpChart(m); };
/** Manpower histogram from schedule rows (opts.rows / opts.data) with a resource column (Tenaga / Pekerja / Tukang…). */
CMD.insertManpower = (opts = {}) => {
  const rows = rowsOf(opts);
  const p = rows && V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const m = manpower(p, opts); if (!m) { toast('Tidak ada kolom tenaga kerja (Tenaga / Pekerja / Tukang / Sumber daya)'); return null; }
  const d = mpChart(m);
  const o = { title: 'Histogram Tenaga Kerja', yTitle: 'Orang', w: Math.max(150 * MM, Math.min(400 * MM, m.labels.length * 5 * MM + 40 * MM)), h: 80 * MM, ...opts, type: d.type, data: { labels: d.labels, series: d.series }, note: opts.note ?? d.note, legend: opts.legend ?? d.legend };
  delete o.rows;
  return CMD.insertChart(o);
};
CMD.manpowerFromTable = (opts = {}) => {
  const ch = V22.fromTable('manpower', CMD.insertManpower, 'Histogram Tenaga Kerja', { ...opts, commit: false });
  if (!ch) return null;
  if (ch.chart.sched) Object.assign(ch.chart.sched, { period: opts.period || 'day', agg: opts.agg || 'max' });
  if (opts.commit !== false) { S.sel = [ch.id]; M.commit('Histogram Tenaga Kerja'); emit('selection'); R.request(); }
  return ch;
};
CMD.manpowerDialog = async () => {
  const t = selTables()[0];
  const r = await modal('Histogram Tenaga Kerja', [
    ...(t ? [] : [{ key: 'data', label: 'Jadwal (No, Pekerjaan, Mulai, Durasi, Pendahulu, Tenaga — angka atau "Tukang 2, Kenek 4")', type: 'area', rows: 8, value: SAMPLE }]),
    { key: 'period', label: 'Per', type: 'select', value: 'day', options: MP_PERIODS },
    { key: 'agg', label: 'Nilai per minggu / bulan', type: 'select', value: 'max', options: [['max', 'Puncak (hari tersibuk)'], ['avg', 'Rata-rata hari kerja']] },
    ...(t ? [{ key: 'link', label: 'Ikuti tabel', type: 'check', value: true }] : []),
  ], 'Buat');
  if (!r) return null;
  const o = { period: r.period, agg: r.agg };
  return t ? CMD.manpowerFromTable({ ...o, link: r.link }) : CMD.insertManpower({ ...o, data: r.data });
};

// ================================================================ cost S-curve + cash flow by termin
export const DEFAULT_TERMIN = 'Uang Muka 0%: 20; Termin 1 30%: 30; Termin 2 60%: 30; Termin 3 100%: 35; Retensi +90: 5';
/**
 * Payment stages: "Uang Muka 0%: 20; Termin 1 30%: 25; …; Retensi +90: 5" → [{ label, at (progress %) | after (days
 * after the planned finish), pay (% of the contract) }]. "label X%: Y" pays Y % when the plan reaches X %.
 */
export function parseTermin(src) {
  const out = [];
  for (const part of String(src ?? '').split(/[;\n]/).map((x) => x.trim()).filter(Boolean)) {
    const k = /^(.*?)\s*(?:(\d+(?:[.,]\d+)?)\s*%|\+\s*(\d+)\s*(?:hr|hari|d)?)\s*[:=]\s*(\d+(?:[.,]\d+)?)\s*%?$/i.exec(part);
    if (!k) continue;
    const pay = +k[4].replace(',', '.');
    out.push(k[3] != null ? { label: k[1] || 'Retensi', after: +k[3], pay } : { label: k[1] || `Termin ${out.length + 1}`, at: +k[2].replace(',', '.'), pay });
  }
  return out;
}
/**
 * Money over time from the plan: o.total (contract value; default the sum of the Nilai column, or Bobot × total).
 * → { total, lo, hi, base, cumAt(t) → planned % done at day offset t, actual % (or null), status % at o.today }.
 */
export function costCurve(p, o = {}) {
  if (!p) return null;
  const val = p.value && p.value.some((v) => v > 0) ? p.value : null;
  const total = +o.total > 0 ? +o.total : val ? val.reduce((a, v) => a + v, 0) : 0;
  if (!(total > 0)) return null;
  const w = val || (p.weight && p.weight.some((v) => v > 0) ? p.weight : p.start.map((s, i) => Math.max(1, p.end[i] - s)));
  const W = w.reduce((a, v) => a + v, 0) || 1;
  const base = baseOf(p), span = V23.workSpan(p, base);
  const fr = (s, e, t) => (e - s < 1e-9 ? (t > s + 1e-9 ? 1 : 0) : t <= s ? 0 : t >= e ? 1 : span ? (span(s, e) > 1e-9 ? span(s, t) / span(s, e) : (t - s) / (e - s)) : (t - s) / (e - s));
  const cumAt = (t) => (100 * p.start.reduce((a, s, i) => a + w[i] * fr(s, Math.max(s, p.end[i]), t), 0)) / W;
  const lo = Math.min(...p.start), hi = Math.max(lo + 1, ...p.end);
  const actual = p.prog ? (100 * p.prog.reduce((a, v, i) => a + w[i] * (v || 0) / 100, 0)) / W : null;
  const today = o.today == null || o.today === '' ? NaN : base != null ? (V21.parseDate(o.today) ?? NaN) - base : +o.today;
  return { total, lo, hi, base, cumAt, actual, today, planToday: Number.isFinite(today) ? cumAt(today) : null };
}
/** First day offset where the plan reaches pct % (bisection on the S-curve). */
function dayAtPct(cc, pct) {
  if (pct <= 0) return cc.lo;
  if (cc.cumAt(cc.hi + 1) < pct - 1e-6) return cc.hi;
  let a = cc.lo, b = cc.hi + 1;
  for (let n = 0; n < 60; n++) { const m = (a + b) / 2; if (cc.cumAt(m) >= pct - 1e-6) b = m; else a = m; }
  return Math.ceil(b - 1e-6);
}
const periodSums = (bounds, events, nP) => bounds.slice(0, -1).map((b0, k) => events.filter((e) => e.day >= b0 - 1e-9 && (e.day < bounds[k + 1] - 1e-9 || (k === nP - 1 && e.day <= bounds[k + 1] + 1e-9))).reduce((a, e) => a + e.amount, 0));
/**
 * Cost per period and the contractor's cash flow. o: { period, total, termin (text), delay (days from reaching a stage
 * to the money arriving, default 14), costPct (cost as % of the contract, default 100), dpReturn (down payment
 * deducted from the progress stages in proportion, default true), today }.
 * → { total, cost, labels, dates, bounds, plan [% per period], cum [%], out, inn, cumOut, cumIn, saldo, need, needIdx,
 *     events [{ label, day, date, amount }], payTotal, statusIdx, actualRp }.
 */
export function cashFlow(p, o = {}) {
  const cc = costCurve(p, o); if (!cc) return null;
  const period = o.period || 'week', delay = Number.isFinite(+o.delay) && o.delay !== '' && o.delay != null ? +o.delay : 14;
  const costPct = +o.costPct > 0 ? +o.costPct : 100, cost = (cc.total * costPct) / 100;
  const st = parseTermin(o.termin ?? DEFAULT_TERMIN);
  const dp = st.find((x) => x.at != null && x.at <= 0 && /uang muka|\bdp\b|down|muka/i.test(x.label)) || null;
  const prog = st.filter((x) => x.at != null && x.at > 0), progPay = prog.reduce((a, x) => a + x.pay, 0);
  const finish = Math.max(...p.end);
  const events = st.map((x) => {
    const day = x.after != null ? finish + x.after : x.at <= 0 ? cc.lo : dayAtPct(cc, x.at) + delay;
    let amount = (x.pay * cc.total) / 100;
    if (dp && o.dpReturn !== false && x.at != null && x.at > 0 && progPay > 0) amount -= (dp.pay * cc.total / 100) * (x.pay / progPay);
    return { label: x.label, day, date: cc.base != null ? isoDay(cc.base + day) : null, amount, at: x.at ?? null, after: x.after ?? null, pay: x.pay };
  });
  const last = Math.max(cc.hi, ...events.map((e) => e.day + 1));
  const bounds = V23.periodBounds(cc.lo, last, cc.base, period), nP = bounds.length - 1;
  const cumPct = bounds.map((b, k) => (k === nP && b >= cc.hi - 1e-9 ? 100 : Math.min(100, cc.cumAt(b))));
  const plan = cumPct.slice(1).map((v, k) => v - cumPct[k]);
  const cum = cumPct.slice(1);
  const out = plan.map((v) => (v * cost) / 100);
  const inn = periodSums(bounds, events, nP);
  const cumOut = [], cumIn = [], saldo = [];
  out.forEach((v, k) => { cumOut[k] = (cumOut[k - 1] || 0) + v; cumIn[k] = (cumIn[k - 1] || 0) + inn[k]; saldo[k] = cumIn[k] - cumOut[k]; });
  const minS = Math.min(0, ...saldo), needIdx = minS < 0 ? saldo.indexOf(minS) : -1;
  let statusIdx = -1;
  if (Number.isFinite(cc.today)) { statusIdx = bounds.findIndex((b0, k) => k < nP && cc.today >= b0 - 1e-9 && cc.today < bounds[k + 1] - 1e-9); if (statusIdx < 0) statusIdx = cc.today < cc.lo ? 0 : nP - 1; }
  return {
    total: cc.total, cost, period, bounds, labels: plan.map((_, k) => `${periodShort(period)} ${k + 1}`),
    dates: cc.base != null ? bounds.slice(0, -1).map((b) => isoDay(cc.base + b)) : null,
    plan, cum, out, inn, cumOut, cumIn, saldo, need: -minS, needIdx, events, payTotal: st.reduce((a, x) => a + (x === dp && o.dpReturn !== false ? 0 : x.pay), 0),
    statusIdx, actualRp: cc.actual != null ? (cc.actual * cc.total) / 100 : null, actualPct: cc.actual, planTodayPct: cc.planToday,
  };
}
/** Chart unit for rupiah: millions (" jt") from Rp 10 juta, thousands (" rb") from 10 ribu. */
export const rpScale = (v) => (v >= 1e7 ? [1e6, ' jt'] : v >= 1e4 ? [1e3, ' rb'] : [1, '']);
const costChart = (cf) => {
  const [k, u] = rpScale(cf.cost);
  const series = [{ name: 'Biaya per periode', values: cf.out.map((v) => r2(v / k)) }, { name: 'Kumulatif rencana', values: cf.cumOut.map((v) => r2(v / k)) }];
  if (cf.actualRp != null && cf.statusIdx >= 0) {
    const vals = cf.labels.map(() => 0); vals[cf.statusIdx] = r2((cf.actualRp * cf.cost / cf.total) / k);
    series.push({ name: 'Realisasi', values: vals, miss: cf.labels.map((_, i) => i).filter((i) => i !== cf.statusIdx) });
  }
  const note = `Total Rp ${rp(cf.cost)}` + (cf.actualPct != null && cf.statusIdx >= 0 ? ` · realisasi ${f2(cf.actualPct)}% vs rencana ${f2(cf.planTodayPct ?? 0)}%` : '');
  return { labels: cf.labels, series, type: 'combo', lineSeries: series.length > 2 ? [1, 2] : [1], axis2: true, unit: u, unit2: u, note };
};
const cashChart = (cf) => {
  const [k, u] = rpScale(Math.max(cf.cost, cf.total));
  const s = (name, v) => ({ name, values: v.map((x) => r2(x / k)) });
  const note = cf.need > 0 ? `Modal kerja maks. Rp ${rp(cf.need)} (${cf.labels[cf.needIdx]})` : 'Arus kas tidak pernah negatif';
  return { labels: cf.labels, series: [s('Biaya keluar', cf.out), s('Termin masuk', cf.inn), s('Kumulatif keluar', cf.cumOut), s('Kumulatif masuk', cf.cumIn)], type: 'combo', lineSeries: [2, 3], axis2: true, unit: u, unit2: u, note };
};
const cfOpts = (o) => ({ period: o.period, total: o.total, termin: o.termin, delay: o.delay, costPct: o.costPct, dpReturn: o.dpReturn, today: o.today });
V22.SCHED_KINDS.costcurve = (rows, sc = {}) => { const cf = cashFlow(V22.planOf(rows), { ...sc, termin: '' }); return cf && costChart(cf); };
V22.SCHED_KINDS.cashflow = (rows, sc = {}) => { const cf = cashFlow(V22.planOf(rows), sc); return cf && cashChart(cf); };
const NO_RP = 'Perlu kolom Nilai (Rp) atau nilai kontrak';
function insertMoney(kind, opts) {
  const rows = rowsOf(opts);
  const p = rows && V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const cf = cashFlow(p, kind === 'costcurve' ? { ...opts, termin: '' } : opts); if (!cf) { toast(NO_RP); return null; }
  if (kind === 'cashflow' && Math.abs(cf.payTotal - 100) > 0.01) toast(`Jumlah termin ${V12.fmtNum(cf.payTotal, 2)}% (bukan 100%)`);
  const d = kind === 'cashflow' ? cashChart(cf) : costChart(cf);
  const o = { title: kind === 'cashflow' ? 'Arus Kas per Termin' : 'Kurva S Biaya', w: Math.max(150 * MM, Math.min(380 * MM, cf.labels.length * 9 * MM + 50 * MM)), h: 85 * MM, ...opts, type: 'combo', data: { labels: d.labels, series: d.series }, lineSeries: d.lineSeries, axis2: true, unit: d.unit, unit2: d.unit2, note: opts.note ?? d.note };
  for (const k of ['rows', 'total', 'termin', 'delay', 'costPct', 'dpReturn', 'today', 'period']) delete o[k];
  return CMD.insertChart(o);
}
CMD.insertCostCurve = (opts = {}) => insertMoney('costcurve', opts);
CMD.insertCashFlow = (opts = {}) => insertMoney('cashflow', opts);
const moneyFromTable = (kind, insert, label) => (opts = {}) => {
  const ch = V22.fromTable(kind, insert, label, { ...opts, commit: false });
  if (!ch) return null;
  if (ch.chart.sched) { Object.assign(ch.chart.sched, cfOpts(opts)); ch.chart.sched.sig = null; }
  if (opts.commit !== false) { S.sel = [ch.id]; M.commit(label); emit('selection'); R.request(); }
  return ch;
};
CMD.costCurveFromTable = moneyFromTable('costcurve', CMD.insertCostCurve, 'Kurva S Biaya');
CMD.cashFlowFromTable = moneyFromTable('cashflow', CMD.insertCashFlow, 'Arus Kas Termin');

/** Cash-flow table rows: one row per period + total, then the payment stages. → { rows, cellStyle, cf }. */
export function cashTable(p, o = {}) {
  const cf = cashFlow(p, o); if (!cf) return null;
  const rows = [['Periode', 'Tanggal', 'Rencana (%)', 'Kumulatif (%)', 'Biaya Keluar (Rp)', 'Termin Masuk (Rp)', 'Kum. Keluar (Rp)', 'Kum. Masuk (Rp)', 'Saldo (Rp)']];
  const cs = {};
  cf.labels.forEach((l, k) => {
    const r = rows.length;
    rows.push([l, cf.dates ? dmy(V21.parseDate(cf.dates[k])) : '', f2(cf.plan[k]), f2(cf.cum[k]), rp(cf.out[k]), cf.inn[k] ? rp(cf.inn[k]) : '', rp(cf.cumOut[k]), rp(cf.cumIn[k]), rp(cf.saldo[k])]);
    if (cf.saldo[k] < -0.5) cs[`${r},8`] = { fill: '#c0392b' };
    if (k === cf.needIdx) cs[`${r},8`] = { fill: '#c0392b', weight: 700 };
  });
  const tr = rows.length;
  rows.push(['Jumlah', '', f2(100), '', rp(cf.cumOut.at(-1) || 0), rp(cf.cumIn.at(-1) || 0), '', '', '']);
  for (let c = 0; c < 9; c++) cs[`${tr},${c}`] = { weight: 700 };
  rows.push(['', '', '', '', '', '', '', '', '']);
  const hr = rows.length;
  rows.push(['Termin', 'Tanggal', 'Syarat', 'Porsi (%)', 'Diterima (Rp)', '', '', '', '']);
  for (let c = 0; c < 5; c++) cs[`${hr},${c}`] = { weight: 700 };
  for (const e of cf.events) rows.push([e.label, e.date ? dmy(V21.parseDate(e.date)) : `hari ${V12.fmtNum(e.day, 1)}`, e.after != null ? `+${e.after} hr setelah selesai` : e.at <= 0 ? 'awal' : `progres ${V12.fmtNum(e.at, 2)}%`, f2(e.pay), rp(e.amount), '', '', '', '']);
  const nr = rows.length;
  rows.push([cf.need > 0 ? 'Modal kerja maks.' : 'Saldo selalu positif', cf.need > 0 ? cf.labels[cf.needIdx] : '', '', '', cf.need > 0 ? rp(cf.need) : '', '', '', '', '']);
  cs[`${nr},0`] = { weight: 700 }; cs[`${nr},4`] = { weight: 700, fill: cf.need > 0 ? '#c0392b' : '#2e7d4f' };
  return { rows, cellStyle: cs, cf };
}
/** Cash-flow table under the selected schedule table; follows it (tbl.sched kind 'cashtable'). */
CMD.cashTableFromTable = (opts = {}) => {
  const src = selTables()[0]; if (!src) { toast('Pilih tabel jadwal dulu'); return null; }
  const key = V16.tableKey(src), gs = V16.sourceTables(key), rows = V22.tableRows(gs.length ? gs : [src]);
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const ct = cashTable(p, opts); if (!ct) { toast(NO_RP); return null; }
  const g = CMD.insertTable({ data: ct.rows, header: true, size: opts.size || 7, commit: false }); if (!g) return null;
  g.name = 'Arus Kas Termin'; g.tbl.cellStyle = ct.cellStyle;
  if (opts.link !== false) g.tbl.sched = { src: key, kind: 'cashtable', ...cfOpts(opts), sig: null };
  V12.rebuildTable(g);
  const b = M.objBox(src), tb = M.objBox(g);
  M.transformObj(g, G.tr(b[0] - tb[0], b[3] + 6 * MM - tb[1]));
  if (g.tbl.sched) g.tbl.sched.sig = JSON.stringify(rows) + V22.schedSig([]);
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Tabel Arus Kas'); emit('selection'); R.request(); }
  return g;
};
export function syncCashTable(g, tables) {
  const sc = g.tbl.sched; if (!sc || sc.kind !== 'cashtable') return false;
  const gs = V16.sourceTables(sc.src, tables).filter((x) => x !== g); if (!gs.length) return false;
  const rows = V22.tableRows(gs), sig = JSON.stringify(rows) + V22.schedSig([]) + JSON.stringify(cfOpts(sc));
  if (sig === sc.sig) return false;
  sc.sig = sig;
  const ct = cashTable(V22.planOf(rows), sc); if (!ct) return false;
  if (JSON.stringify(ct.rows) === JSON.stringify(g.tbl.rows)) return false;
  g.tbl.rows = ct.rows; g.tbl.cellStyle = ct.cellStyle;
  V12.rebuildTable(g);
  return true;
}
{
  const prev = M.hooks.preCommit;
  M.hooks.preCommit = () => {
    prev?.();
    let tables = null;
    for (const g of V16.allTables()) if (g.tbl.sched?.kind === 'cashtable') { tables ||= V16.allTables(); try { syncCashTable(g, tables); } catch (e) { console.error(e); } }
  };
}
CMD.cashFlowDialog = async () => {
  const t = selTables()[0];
  const r = await modal('Kurva S Biaya & Arus Kas Termin', [
    ...(t ? [] : [{ key: 'data', label: 'Jadwal (No, Pekerjaan, Mulai, Durasi, Pendahulu, Nilai (Rp), Progres %)', type: 'area', rows: 8, value: SAMPLE }]),
    { key: 'as', label: 'Buat', type: 'select', value: 'cash', options: [['cost', 'Kurva S biaya (Rp)'], ['cash', 'Grafik arus kas per termin'], ['table', 'Tabel arus kas (bisa diekspor)'], ['all', 'Ketiganya']] },
    { key: 'period', label: 'Per', type: 'select', value: 'week', options: V23.PERIODS },
    { key: 'termin', label: 'Termin — nama progres%: porsi%; retensi +hari: porsi%', type: 'text', value: DEFAULT_TERMIN },
    { key: 'delay', label: 'Pembayaran cair (hari setelah progres tercapai)', type: 'text', value: '14' },
    { key: 'dpReturn', label: 'Uang muka dipotong dari tiap termin (proporsional)', type: 'check', value: true },
    { key: 'costPct', label: 'Biaya pelaksanaan (% dari nilai kontrak)', type: 'text', value: '100' },
    { key: 'total', label: 'Nilai kontrak Rp (kosong = jumlah kolom Nilai)', type: 'text', value: '' },
    { key: 'today', label: 'Tanggal status (kosong = tanpa realisasi)', type: 'text', value: '' },
    ...(t ? [{ key: 'link', label: 'Ikuti tabel', type: 'check', value: true }] : []),
  ], 'Buat');
  if (!r) return null;
  const o = { period: r.period, termin: r.termin, delay: r.delay === '' ? 14 : V12.parseNum(r.delay), dpReturn: !!r.dpReturn, costPct: V12.parseNum(r.costPct) || 100, total: r.total ? V12.parseNum(r.total) : null, today: r.today || null };
  if (!t) return r.as === 'cost' ? CMD.insertCostCurve({ ...o, data: r.data }) : CMD.insertCashFlow({ ...o, data: r.data });
  const made = [];
  const below = (g) => { if (made.length && g) { const a = M.objBox(made.at(-1)), b = M.objBox(g); M.transformObj(g, G.tr(a[0] - b[0], a[3] + 6 * MM - b[1])); } if (g) made.push(g); };
  if (r.as === 'cost' || r.as === 'all') { S.sel = [t.id]; below(CMD.costCurveFromTable({ ...o, link: r.link, commit: false })); }
  if (r.as === 'cash' || r.as === 'all') { S.sel = [t.id]; below(CMD.cashFlowFromTable({ ...o, link: r.link, commit: false })); }
  if (r.as === 'table' || r.as === 'all') { S.sel = [t.id]; below(CMD.cashTableFromTable({ ...o, link: r.link, commit: false })); }
  if (made.length) { S.sel = made.map((g) => g.id); M.commit('Biaya & Arus Kas'); emit('selection'); R.request(); }
  return made[0] || null;
};

// ================================================================ MS Project XML import
const kid = (el, name) => { for (const c of el?.children || []) if (c.localName === name) return c; return null; };
const kids = (el, name) => [...(el?.children || [])].filter((c) => c.localName === name);
const tx = (el, name) => (kid(el, name)?.textContent ?? '').trim();
/** ISO 8601 duration (PT40H0M0S, P2DT4H…) → hours. */
export function isoHours(s) {
  const k = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(String(s || '').trim());
  if (!k) return null;
  return (+k[1] || 0) * 24 + (+k[2] || 0) + (+k[3] || 0) / 60 + (+k[4] || 0) / 3600;
}
const LINK_TYPES = { 0: 'FF', 1: 'FS', 2: 'SF', 3: 'SS' };
/**
 * MS Project XML (File → Save As → XML) → { rows (schedule table: No, Uraian Pekerjaan, Mulai, Selesai, Durasi (hari),
 * Pendahulu, Progres (%) [, Nilai (Rp)] [, Tenaga]), calendar { days, holidays } | null, title, tasks, summaries }.
 * Summary tasks are left out (their work is in their subtasks); No = the task ID; durations and lags in work days.
 */
export function parseMsProject(xml) {
  let doc;
  try { doc = new DOMParser().parseFromString(String(xml || ''), 'application/xml'); } catch { return null; }
  const P = doc.documentElement;
  if (!P || P.localName !== 'Project' || doc.getElementsByTagName('parsererror').length) return null;
  const mpd = +tx(P, 'MinutesPerDay') || 480, hpd = mpd / 60;
  const all = kids(kid(P, 'Tasks'), 'Task').filter((t) => tx(t, 'IsNull') !== '1' && tx(t, 'UID') !== '0' && tx(t, 'Name'));
  const summary = (t) => tx(t, 'Summary') === '1';
  const tasks = all.filter((t) => !summary(t));
  const idOf = new Map(all.map((t) => [tx(t, 'UID'), tx(t, 'ID') || tx(t, 'UID')]));
  const leafUid = new Set(tasks.map((t) => tx(t, 'UID')));
  // resources per task from the assignments (Units 1 = one person full time)
  const resName = new Map(kids(kid(P, 'Resources'), 'Resource').map((r) => [tx(r, 'UID'), tx(r, 'Name')]));
  const resOf = new Map();
  for (const a of kids(kid(P, 'Assignments'), 'Assignment')) {
    const nm = resName.get(tx(a, 'ResourceUID')); if (!nm) continue;
    const u = +tx(a, 'Units') || 1, k = tx(a, 'TaskUID');
    if (!resOf.has(k)) resOf.set(k, []);
    resOf.get(k).push(`${nm} ${r2(u)}`);
  }
  const cost = (t) => +tx(t, 'Cost') || +tx(t, 'FixedCost') || 0;
  const hasCost = tasks.some((t) => cost(t) > 0), hasRes = tasks.some((t) => resOf.has(tx(t, 'UID')));
  const head = ['No', 'Uraian Pekerjaan', 'Mulai', 'Selesai', 'Durasi (hari)', 'Pendahulu', 'Progres (%)', ...(hasCost ? ['Nilai (Rp)'] : []), ...(hasRes ? ['Tenaga'] : [])];
  const day = (s) => { const k = /^(\d{4}-\d{2}-\d{2})/.exec(s || ''); return k ? V21.parseDate(k[1]) : null; };
  const rows = [head];
  for (const t of tasks) {
    const s = day(tx(t, 'Start')), f = day(tx(t, 'Finish'));
    const hrs = isoHours(tx(t, 'Duration'));
    const ms = tx(t, 'Milestone') === '1' || hrs === 0;
    const dur = ms ? 0 : hrs != null ? r2(hrs / hpd) : s != null && f != null ? f - s + 1 : '';
    const preds = kids(t, 'PredecessorLink').filter((l) => leafUid.has(tx(l, 'PredecessorUID'))).map((l) => {
      const lagDays = r2((+tx(l, 'LinkLag') || 0) / 10 / mpd);
      return V22.depText(idOf.get(tx(l, 'PredecessorUID')), LINK_TYPES[tx(l, 'Type') || '1'] || 'FS', lagDays);
    });
    rows.push([idOf.get(tx(t, 'UID')), tx(t, 'Name') + (ms && !/milestone|tonggak|\(m\)/i.test(tx(t, 'Name')) ? ' (M)' : ''), s != null ? dmy(s) : '', f != null ? dmy(f) : '', String(dur), preds.join(', '), tx(t, 'PercentComplete') || '0',
      ...(hasCost ? [cost(t) ? rp(cost(t)) : ''] : []), ...(hasRes ? [(resOf.get(tx(t, 'UID')) || []).join(', ')] : [])]);
  }
  // project calendar: work week + exceptions (holidays)
  let calendar = null;
  const cals = kids(kid(P, 'Calendars'), 'Calendar');
  const cal = cals.find((c) => tx(c, 'UID') === tx(P, 'CalendarUID')) || cals.find((c) => tx(c, 'IsBaseCalendar') === '1') || cals[0];
  if (cal) {
    const wd = kids(kid(cal, 'WeekDays'), 'WeekDay');
    const working = new Set(wd.filter((w) => +tx(w, 'DayType') >= 1 && tx(w, 'DayWorking') === '1').map((w) => +tx(w, 'DayType')));   // 1 = Sunday … 7 = Saturday
    const off = new Set(wd.filter((w) => +tx(w, 'DayType') >= 1 && tx(w, 'DayWorking') === '0').map((w) => +tx(w, 'DayType')));
    const isW = (d) => (working.size ? working.has(d) : !off.has(d));
    const mf = [2, 3, 4, 5, 6].every(isW);
    const days = mf && isW(7) && isW(1) ? 7 : mf && isW(7) ? 6 : mf ? 5 : 7;
    const hol = [];
    const addRange = (a, b, name) => { const x = day(a), y = day(b) ?? x; if (x == null) return; for (let n = x; n <= y && n - x < 60; n++) hol.push(`${isoDay(n)} ${name || ''}`.trim()); };
    for (const e of kids(kid(cal, 'Exceptions'), 'Exception')) if (tx(e, 'DayWorking') !== '1') { const tp = kid(e, 'TimePeriod'); addRange(tx(tp, 'FromDate'), tx(tp, 'ToDate'), tx(e, 'Name')); }
    for (const w of wd) if (tx(w, 'DayType') === '0' && tx(w, 'DayWorking') === '0') { const tp = kid(w, 'TimePeriod'); addRange(tx(tp, 'FromDate'), tx(tp, 'ToDate'), ''); }
    const hs = parseHolidays(hol.join('\n'));
    if (days !== 7 || hs.length) calendar = { days, holidays: hs };
  }
  return { rows, calendar, title: tx(P, 'Title') || tx(P, 'Name') || '', tasks: tasks.length, summaries: all.length - tasks.length };
}
/** Imports MS Project XML (opts.text) as a schedule table; opts.setCalendar (default true) takes over its calendar. */
CMD.importMsProject = (opts = {}) => {
  const r = parseMsProject(opts.text);
  if (!r || r.rows.length < 2) { toast('Bukan XML MS Project yang terbaca (simpan dari MS Project: File → Save As → XML)'); return null; }
  const g = CMD.insertTable({ data: r.rows, header: true, size: opts.size || 7, commit: false });
  if (!g) return null;
  g.name = r.title ? `Jadwal — ${r.title}` : 'Jadwal (MS Project)';
  if (r.calendar && opts.setCalendar !== false) CMD.setCalendar({ ...r.calendar, commit: false });
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Impor MS Project'); emit('selection'); R.request(); }
  toast(`${r.tasks} tugas diimpor${r.summaries ? `, ${r.summaries} ringkasan dilewati` : ''}${r.calendar && opts.setCalendar !== false ? ` · kalender ${r.calendar.days} hari, ${r.calendar.holidays.length} libur` : ''}`);
  return g;
};
CMD.importMsProjectDialog = async () => {
  const f = await window.bla.openTextDialog?.({ filters: [{ name: 'MS Project XML', extensions: ['xml'] }] });
  if (!f?.text) return null;
  return CMD.importMsProject({ text: f.text });
};

// ================================================================ sample + panel
export const SAMPLE = [
  'No\tUraian Pekerjaan\tMulai\tDurasi\tPendahulu\tNilai (Rp)\tTenaga\tProgres %',
  '1\tPersiapan\t07/12/2026\t5\t\t15.000.000\tPekerja 4\t100',
  '2\tGalian & Urug\t\t8\t1\t40.000.000\tPekerja 8, Mandor 1\t60',
  '3\tPondasi\t\t12\t2SS+4\t120.000.000\tTukang 4, Pekerja 6\t20',
  '4\tSloof & Kolom\t\t10\t3\t160.000.000\tTukang 6, Pekerja 6\t0',
  '5\tDinding\t\t12\t4\t90.000.000\tTukang 5, Pekerja 5\t0',
  '6\tAtap\t\t8\t4FF+6\t110.000.000\tTukang 4, Pekerja 2\t0',
].join('\n');
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (t) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Tenaga Kerja…', () => CMD.manpowerDialog(), 'Histogram tenaga kerja dari kolom Tenaga / Pekerja'),
      btn('Biaya & Arus Kas…', () => CMD.cashFlowDialog(), 'Kurva S biaya (Rp) dan arus kas per termin'),
      btn('Kalender…', () => CMD.calendarDialog(), 'Hari kerja per minggu dan hari libur untuk jadwal')));
  };
}
