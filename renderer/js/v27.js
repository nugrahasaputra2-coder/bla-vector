// BLA Vector 0.27 — project control: risk register (events with probability × impact on named tasks, fed into the
// Monte Carlo of v26 together with a correlation between task durations), 5×5 risk matrix, tornado sensitivity chart,
// multiple named baselines (save, compare table, show one on a Gantt), a one-page project dashboard and import of
// field progress (opname) tables into the schedule's Progres column and the progress history.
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
import * as V26 from './v26.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const DAY = 86400000;
const isoDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const dmy = (n) => { const d = new Date(n * DAY); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const r2 = (v) => Math.round(v * 100) / 100;
const f2 = (v) => (r2(v) + 0).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f1 = (v) => (Math.round(v * 10) / 10 + 0).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const baseOf = (p) => (p?.dateBase ? V21.parseDate(p.dateBase) : null);
const srcRows = (t) => { const key = V16.tableKey(t), gs = V16.sourceTables(key); return { key, gs: gs.length ? gs : [t], rows: V22.tableRows(gs.length ? gs : [t]) }; };
const rowsOfKey = (key) => { const gs = V16.sourceTables(key); return gs.length ? V22.tableRows(gs) : null; };
const todayAbs = (s) => (s != null && s !== '' ? V21.parseDate(s) : Math.floor(Date.now() / DAY));
const lastDay = (s, e) => (e - s > 1e-9 ? Math.ceil(e - 1e-9) - 1 : s);
const RED = '#c0392b', GREEN = '#2e7d4f', GREY = '#5a6068', INK = '#1d1d1f';
const num = (x) => { const v = V12.parseNum(x); return Number.isFinite(v) ? v : null; };
const trimRows = (rows) => (rows || []).map((r) => r.map((x) => String(x ?? '').trim())).filter((r) => r.some(Boolean));

V12.CHART_KEYS.push('rmatrix');

// ================================================================ A. risk register
const RH = { code: /^(no\.?|kode|id|#|ref)$/, prob: /peluang|prob|kemungkinan|likelihood|chance/, imp: /dampak|impact|tambahan|delay/, tasks: /pekerjaan|terdampak|tugas|task|kegiatan|aktivitas/, status: /^status/, name: /risiko|kejadian|uraian|nama|risk|event|deskripsi/ };
/** "5" → 5/5/5, "3-10" → 3/6.5/10, "2/4/8" → 2/4/8 (comma separates values). */
export function parseImpact(s) {
  const v = String(s ?? '').match(/\d+(?:\.\d+)?/g)?.map(Number);
  if (!v?.length) return null;
  if (v.length === 1) return { a: v[0], m: v[0], b: v[0] };
  if (v.length === 2) { const [a, b] = v[0] <= v[1] ? v : [v[1], v[0]]; return { a, m: (a + b) / 2, b }; }
  const [a, m, b] = v.slice(0, 3).sort((x, y) => x - y);
  return { a, m, b };
}
/** Register rows → [{ code, name, prob (0..1), impact {a,m,b}, mean, tasks [No or name], row }]; closed risks skipped. */
export function parseRisks(rows) {
  const g = trimRows(rows); if (g.length < 2) return [];
  const head = g[0].map((x) => x.toLowerCase()), used = [];
  const find = (re) => { const i = head.findIndex((x, k) => x && re.test(x) && !used.includes(k)); if (i >= 0) used.push(i); return i; };
  const cCode = find(RH.code), cProb = find(RH.prob), cImp = find(RH.imp), cTasks = find(RH.tasks), cSt = find(RH.status), cName = find(RH.name);
  if (cProb < 0 || cImp < 0) return [];
  const out = [];
  g.slice(1).forEach((r, k) => {
    if (cSt >= 0 && /tutup|closed|selesai|hilang/i.test(r[cSt])) return;
    let pr = num(String(r[cProb]).replace('%', '')); if (pr == null) return;
    if (pr > 1 || /%/.test(r[cProb])) pr /= 100;
    const im = parseImpact(r[cImp]); if (!im) return;
    const name = (cName >= 0 ? r[cName] : '') || r[cCode] || `Risiko ${k + 1}`;
    out.push({ code: (cCode >= 0 && r[cCode]) || `R${out.length + 1}`, name, prob: Math.max(0, Math.min(1, pr)), impact: im, mean: (im.a + 4 * im.m + im.b) / 6, tasks: cTasks >= 0 ? r[cTasks].split(/[,;]+/).map((x) => x.trim()).filter(Boolean) : [], row: k + 1 });
  });
  return out;
}
export const isRegister = (g) => { const r = V22.tableRows([g]); const hd = (r[0] || []).map((x) => String(x).toLowerCase()); return hd.some((x) => RH.prob.test(x)) && hd.some((x) => RH.imp.test(x)); };
export const registers = () => V16.allTables().filter(isRegister);
/** Risks of the register table with this key (all its linked parts). */
export const risksOf = (key) => { const rows = key && rowsOfKey(key); return rows ? parseRisks(rows) : []; };
export const REGISTER_SAMPLE = [
  ['Kode', 'Risiko', 'Peluang (%)', 'Dampak (hari)', 'Pekerjaan', 'Penanganan', 'Status'],
  ['R1', 'Hujan deras berhari-hari', '60', '2/4/8', '2, 3', 'Terpal + pompa, kerja lembur', 'Buka'],
  ['R2', 'Besi terlambat dikirim', '30', '3/7/14', '3, 4', 'Pesan 2 minggu lebih awal', 'Buka'],
  ['R3', 'Air tanah tinggi saat galian', '25', '2/5/10', '2', 'Siapkan dewatering', 'Buka'],
  ['R4', 'Revisi gambar utilitas', '15', '5', '5', 'Rapat koordinasi MEP', 'Buka'],
];
/** Places an editable register template next to the selected schedule table (or alone). */
CMD.riskRegisterTable = (opts = {}) => {
  const t = selTables()[0];
  const g = CMD.insertTable({ data: opts.data || REGISTER_SAMPLE, header: true, size: opts.size || 7, commit: false }); if (!g) return null;
  g.name = 'Register Risiko';
  V12.rebuildTable(g);
  if (t) { const b = M.objBox(t), tb = M.objBox(g); M.transformObj(g, G.tr(b[2] + 10 * MM - tb[0], b[1] - tb[1])); }
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Register Risiko'); emit('selection'); R.request(); }
  return g;
};

// ---------------------------------------------------------------- risk matrix 5×5
export const PROB_LBL = ['≤10%', '10–30%', '30–50%', '50–70%', '>70%'];
export const IMP_LBL = ['≤2 hr', '3–5 hr', '6–10 hr', '11–20 hr', '>20 hr'];
export const probClass = (p) => (p <= 0.1 ? 1 : p <= 0.3 ? 2 : p <= 0.5 ? 3 : p <= 0.7 ? 4 : 5);
export const impClass = (d) => (d <= 2 ? 1 : d <= 5 ? 2 : d <= 10 ? 3 : d <= 20 ? 4 : 5);
export const scoreColor = (s) => (s <= 4 ? '#a8dcb2' : s <= 9 ? '#f6e391' : s <= 14 ? '#f5b673' : '#ec8a78');
export const scoreLevel = (s) => (s <= 4 ? 'Rendah' : s <= 9 ? 'Sedang' : s <= 14 ? 'Tinggi' : 'Ekstrem');
export function matrixOf(risks) {
  const items = risks.map((r) => { const pi = probClass(r.prob), ii = impClass(r.mean); return { code: r.code, name: r.name, pi, ii, score: pi * ii }; });
  return { items };
}
const matrixChart = (risks) => ({ labels: risks.map((r) => r.code), series: [{ name: 'Skor', values: matrixOf(risks).items.map((x) => x.score) }], rmatrix: matrixOf(risks) });
V12.chartBuilders.riskmatrix = (ctx) => {
  const { c, W, fs, kids, txt, rect, top, bottom } = ctx;
  const mx = c.rmatrix || { items: [] };
  const left = fs * 7.5, right = W - fs, bot = bottom - fs * 3.2, tp = top + fs * 0.5;
  const cw = (right - left) / 5, chh = (bot - tp) / 5;
  for (let pi = 1; pi <= 5; pi++) {
    for (let ii = 1; ii <= 5; ii++) {
      const x = left + (ii - 1) * cw, y = bot - pi * chh, s = pi * ii;
      const cell = rect(x, y, cw - 0.6, chh - 0.6, scoreColor(s), 'cell'); cell.dataIndex = (pi - 1) * 5 + (ii - 1);
      const here = mx.items.filter((it) => it.pi === pi && it.ii === ii);
      if (here.length) txt(x + cw / 2, y + chh / 2 + fs * 0.35, here.map((it) => it.code).join(', '), { align: 'center', size: fs * 1.05, weight: 700, fill: INK, part: 'item' });
      else txt(x + cw - 1.5, y + fs * 1.1, String(s), { align: 'right', size: fs * 0.7, fill: '#6b7178', part: 'score' });
    }
    txt(left - 1.5, bot - (pi - 0.5) * chh + fs * 0.32, PROB_LBL[pi - 1], { align: 'right', size: fs * 0.85, fill: GREY, part: 'axis' });
  }
  for (let ii = 1; ii <= 5; ii++) txt(left + (ii - 0.5) * cw, bot + fs * 1.3, IMP_LBL[ii - 1], { align: 'center', size: fs * 0.85, fill: GREY, part: 'axis' });
  txt(left + (right - left) / 2, bot + fs * 2.7, 'Dampak (tambahan hari)', { align: 'center', size: fs * 0.9, weight: 700, fill: GREY, part: 'axisTitle' });
  txt(fs * 0.4, tp - fs * 0.2, 'Peluang', { size: fs * 0.9, weight: 700, fill: GREY, part: 'axisTitle' });
  kids.push(ctx.frame());
  return { kids, w: W, h: ctx.H };
};
V22.SCHED_KINDS.riskmatrix = (rows) => { const rs = parseRisks(rows); return rs.length ? matrixChart(rs) : null; };
CMD.insertRiskMatrix = (opts = {}) => {
  const rows = opts.rows || (Array.isArray(opts.data) ? opts.data : opts.data ? V22.textRows(opts.data) : REGISTER_SAMPLE);
  const rs = parseRisks(rows); if (!rs.length) { toast('Register tidak terbaca (kolom: Risiko, Peluang, Dampak)'); return null; }
  const m = matrixChart(rs);
  const counts = { Rendah: 0, Sedang: 0, Tinggi: 0, Ekstrem: 0 }; m.rmatrix.items.forEach((x) => counts[scoreLevel(x.score)]++);
  const o = { title: 'Matriks Risiko', legend: false, w: 120 * MM, h: 95 * MM, ...opts, type: 'riskmatrix', data: { labels: m.labels, series: m.series }, rmatrix: m.rmatrix, note: opts.note ?? Object.entries(counts).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · ') };
  delete o.rows;
  return CMD.insertChart(o);
};
/** Matrix from the selected register table, under it; follows it. */
CMD.riskMatrixFromTable = (opts = {}) => {
  const t = selTables()[0]; if (!t || !isRegister(t)) { toast('Pilih tabel register risiko dulu'); return null; }
  return V22.fromTable('riskmatrix', CMD.insertRiskMatrix, 'Matriks Risiko', { w: 120 * MM, ...opts });
};

// ---------------------------------------------------------------- Monte Carlo with register + correlation
V26.riskHook.extra = (sc) => ({ corr: +sc.corr || 0, ...(sc.register ? { risks: risksOf(sc.register) } : {}) });
{
  const prevRFT = CMD.riskFromTable;
  CMD.riskFromTable = (opts = {}) => (opts.register && !opts.risks ? prevRFT({ ...opts, risks: risksOf(opts.register) }) : prevRFT(opts));
}
/** Risk events expected delay summary rows: Kode, Risiko, Peluang, Dampak, Kejadian di simulasi, Rata-rata mundur. */
export function riskEffectRows(mc) {
  const sens = (mc.sens || []).filter((x) => x.kind === 'risk');
  return [['Kode', 'Risiko', 'Peluang (%)', 'Dampak (hr)', 'Terjadi (%)', 'Mundur rata-rata (hr)', 'Korelasi'],
    ...sens.map((x) => { const r = mc.risks[x.j]; return [r.code || '', r.name, f1(r.prob * 100), `${V12.fmtNum(r.impact.a, 1)}/${V12.fmtNum(r.impact.m, 1)}/${V12.fmtNum(r.impact.b, 1)}`, f1(x.hit), f1(x.delay), f2(x.r)]; })];
}

// ---------------------------------------------------------------- tornado
const riskOpts = (sc) => ({ n: sc.n, seed: sc.seed, dist: sc.dist, spread: sc.spread, target: sc.target, ...V26.riskHook.extra(sc) });
/** Sensitivity → hbar data: top N tasks / risk events by |correlation with the finish|. */
export function tornadoData(mc, top = 10) {
  const s = (mc.sens || []).filter((x) => Math.abs(x.r) > 0.005).slice(0, top);
  return { labels: s.map((x) => x.name), series: [{ name: 'Korelasi dengan tanggal selesai', values: s.map((x) => r2(x.r)) }], items: s };
}
const tornadoNote = (mc) => `${mc.n} simulasi${mc.corr ? ` · korelasi antar pekerjaan ${f2(mc.corr)}` : ''}${mc.risks?.length ? ` · ${mc.risks.length} risiko` : ''} · makin panjang batang, makin menentukan tanggal selesai`;
V22.SCHED_KINDS.tornado = (rows, sc = {}) => {
  const mc = V26.monteCarlo(rows, { ...riskOpts(sc), sens: true }); if (!mc || mc.error) return null;
  const d = tornadoData(mc, sc.top || 10);
  return { labels: d.labels, series: d.series, note: tornadoNote(mc) };
};
CMD.insertTornado = (opts = {}) => {
  const rows = opts.rows || (typeof opts.data === 'string' ? V22.textRows(opts.data) : opts.data);
  const mc = rows && V26.monteCarlo(rows, { ...opts, sens: true });
  if (!mc) { toast('Jadwal tidak terbaca'); return null; }
  if (mc.error) { toast(mc.error); return null; }
  const d = tornadoData(mc, opts.top || 10);
  if (!d.labels.length) { toast('Tidak ada ketidakpastian — isi kolom Optimis/Pesimis atau register risiko'); return null; }
  const o = { title: 'Tornado Sensitivitas', legend: false, values: true, colors: ['#d04a3a'], w: 150 * MM, h: Math.max(60 * MM, d.labels.length * 7 * MM + 25 * MM), ...opts, type: 'hbar', data: { labels: d.labels, series: d.series }, note: opts.note ?? tornadoNote(mc) };
  for (const k of ['rows', 'n', 'seed', 'dist', 'spread', 'target', 'corr', 'risks', 'register', 'top', 'sens']) delete o[k];
  const ch = CMD.insertChart(o);
  if (ch) ch.__mc = mc;
  return ch;
};
/** Tornado from the selected schedule table (follows it, the register too). opts: { n, seed, dist, spread, corr, register, top }. */
CMD.tornadoFromTable = (opts = {}) => {
  const o = opts.register && !opts.risks ? { ...opts, risks: risksOf(opts.register) } : opts;
  const ch = V22.fromTable('tornado', CMD.insertTornado, 'Tornado Sensitivitas', { ...o, commit: false });
  if (!ch) return null;
  if (ch.chart.sched) Object.assign(ch.chart.sched, { n: opts.n ?? 1000, seed: opts.seed ?? 1, dist: opts.dist || 'pert', spread: opts.spread ?? null, corr: opts.corr ?? 0, register: opts.register ?? null, top: opts.top || 10 });
  if (opts.commit !== false) { S.sel = [ch.id]; M.commit('Tornado Sensitivitas'); emit('selection'); R.request(); }
  return ch;
};
/** 0.27 risk dialog: register, correlation, tornado. */
CMD.riskDialog = async () => {
  const t = selTables()[0];
  const regs = registers().filter((g) => g !== t);
  const r = await modal('Analisis Risiko Jadwal (Monte Carlo / PERT)', [
    ...(t ? [] : [{ key: 'data', label: 'Jadwal (Pekerjaan, Mulai, Durasi, Optimis, Pesimis, Pendahulu)', type: 'area', rows: 8, value: V26.SAMPLE || '' }]),
    { key: 'n', label: 'Jumlah simulasi', type: 'num', value: 1000 },
    { key: 'dist', label: 'Sebaran durasi', type: 'select', value: 'pert', options: [['pert', 'Beta-PERT'], ['tri', 'Segitiga']] },
    { key: 'spread', label: 'Tanpa Optimis/Pesimis: −% / +% (mis. 10,30)', type: 'text', value: '' },
    { key: 'corr', label: 'Korelasi antar pekerjaan (0 = bebas, 1 = searah)', type: 'text', value: '0' },
    ...(t ? [{ key: 'register', label: 'Register risiko', type: 'select', value: regs[0] ? V16.tableKey(regs[0]) : '', options: [['', 'Tanpa register'], ...regs.map((g) => [V16.tableKey(g), g.name || 'Register'])] }] : []),
    { key: 'target', label: 'Tanggal target (opsional)', type: 'text', value: '' },
    { key: 'table', label: 'Buat tabel indeks kritis', type: 'check', value: true },
    { key: 'tornado', label: 'Buat grafik tornado sensitivitas', type: 'check', value: true },
  ], 'Hitung');
  if (!r) return null;
  const corr = Math.max(0, Math.min(1, num(String(r.corr).replace(',', '.')) || 0));
  const o = { n: +r.n || 1000, dist: r.dist, spread: r.spread || null, target: r.target || null, corr, register: r.register || null };
  if (!t) { const ch = CMD.riskAnalysis({ ...o, data: r.data }); if (ch && r.tornado) { const tn = CMD.insertTornado({ ...o, data: r.data, commit: false }); if (tn) { const a = M.objBox(ch), b = M.objBox(tn); M.transformObj(tn, G.tr(a[2] + 8 * MM - b[0], a[1] - b[1])); M.commit('Tornado'); R.request(); } } return ch; }
  const ch = CMD.riskFromTable({ ...o, table: r.table, commit: false });
  if (!ch) return null;
  const made = [ch];
  if (r.tornado) {
    S.sel = [t.id];
    const tn = CMD.tornadoFromTable({ ...o, commit: false });
    if (tn) { const a = M.objBox(ch), b = M.objBox(tn); M.transformObj(tn, G.tr(a[0] - b[0], a[3] + 8 * MM - b[1])); made.push(tn); }
  }
  S.sel = made.map((x) => x.id); M.commit('Analisis Risiko'); emit('selection'); R.request();
  return ch;
};

// ================================================================ B. multiple baselines
export const baselines = (key) => S.doc.baselines?.[key] || [];
/** Saves the selected schedule's current dates as a named baseline (same name → replaced). */
CMD.saveBaseline = (opts = {}) => {
  const t = opts.table || selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const { key, rows } = srcRows(t);
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const base = baseOf(p), off = base ?? 0;
  S.doc.baselines ||= {};
  const list = (S.doc.baselines[key] ||= []);
  const name = String(opts.name || `BL${list.length}`).trim();
  const tasks = {}; p.nos.forEach((no, i) => { tasks[no] = { label: p.labels[i], s: p.start[i] + off, e: p.end[i] + off }; });
  const e = { name, at: isoDay(todayAbs(opts.at)), abs: base != null, finish: p.finish + off, tasks };
  const at = list.findIndex((x) => x.name === name);
  if (at >= 0) list[at] = e; else list.push(e);
  if (opts.commit !== false) { M.commit('Simpan Baseline'); R.request(); toast(`Baseline "${name}" disimpan`); }
  return e;
};
CMD.deleteBaseline = (opts = {}) => {
  const t = opts.table || selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return 0; }
  const key = V16.tableKey(t), list = S.doc.baselines?.[key]; if (!list?.length) return 0;
  const n0 = list.length;
  S.doc.baselines[key] = opts.name ? list.filter((x) => x.name !== opts.name) : [];
  if (!S.doc.baselines[key].length) delete S.doc.baselines[key];
  const n = n0 - (S.doc.baselines[key]?.length || 0);
  if (n) { M.commit('Hapus Baseline'); R.request(); }
  return n;
};
/** Compare rows: No, Pekerjaan, finish per baseline, current start/finish, slip vs the first baseline; project row. */
export function baselineCompareRows(key, p) {
  const list = baselines(key); if (!list.length || !p) return null;
  const base = baseOf(p), off = base ?? 0;
  const txt = (abs, v) => (abs && base != null ? dmy(v) : V12.fmtNum(abs ? v - off : v, 1));
  const ref = list[0];
  const head = ['No', 'Pekerjaan', ...list.map((b) => `${b.name} Selesai`), 'Saat ini Mulai', 'Saat ini Selesai', `Geser vs ${ref.name} (hr)`];
  const rows = [head], cs = {};
  p.nos.forEach((no, i) => {
    const s = p.start[i] + off, e = p.end[i] + off, last = lastDay(s, e);
    const rt = ref.tasks[no] || Object.values(ref.tasks).find((x) => x.label === p.labels[i]);
    const slip = rt ? last - lastDay(rt.s, rt.e) : null;
    const r = rows.length;
    rows.push([no, p.labels[i], ...list.map((b) => { const x = b.tasks[no] || Object.values(b.tasks).find((y) => y.label === p.labels[i]); return x ? txt(b.abs, lastDay(x.s, x.e)) : '—'; }), txt(true, s), txt(true, last), slip == null ? 'baru' : (slip > 0 ? '+' : slip < 0 ? '−' : '') + V12.fmtNum(Math.abs(slip), 1)]);
    if (slip > 0) cs[`${r},${head.length - 1}`] = { fill: RED, weight: 700 }; else if (slip < 0) cs[`${r},${head.length - 1}`] = { fill: GREEN, weight: 700 };
  });
  const fin = p.finish + off, slipP = lastDay(0, fin) - lastDay(0, ref.finish);
  const r = rows.length;
  rows.push(['', 'Selesai proyek', ...list.map((b) => txt(b.abs, lastDay(0, b.finish))), '', txt(true, lastDay(0, fin)), (slipP > 0 ? '+' : slipP < 0 ? '−' : '') + V12.fmtNum(Math.abs(slipP), 1)]);
  cs[`${r},1`] = { weight: 700 }; cs[`${r},${head.length - 1}`] = { fill: slipP > 0 ? RED : GREEN, weight: 700 };
  return { rows, cellStyle: cs };
}
const blSig = (key, rows) => JSON.stringify([baselines(key), rows]) + V22.schedSig([]);
CMD.baselineTable = (opts = {}) => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const { key, rows } = srcRows(t);
  const cmp = baselineCompareRows(key, V22.planOf(rows)); if (!cmp) { toast('Belum ada baseline — Simpan Baseline dulu'); return null; }
  const g = CMD.insertTable({ data: cmp.rows, header: true, size: opts.size || 7, commit: false }); if (!g) return null;
  g.name = 'Perbandingan Baseline';
  g.tbl.cellStyle = cmp.cellStyle;
  g.tbl.sched = { src: key, kind: 'baselinecmp', sig: blSig(key, rows) };
  V12.rebuildTable(g);
  const b = M.objBox(t), tb = M.objBox(g); M.transformObj(g, G.tr(b[0] - tb[0], b[3] + 6 * MM - tb[1]));
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Perbandingan Baseline'); emit('selection'); R.request(); }
  return g;
};
/** Shows a named baseline (opts.name, default the first) on the Gantt charts that follow the selected table. */
CMD.showBaseline = (opts = {}) => {
  const t = opts.table || selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return 0; }
  const key = V16.tableKey(t), list = baselines(key);
  const bl = opts.name ? list.find((x) => x.name === opts.name) : list[0];
  if (!bl) { toast('Baseline tidak ditemukan'); return 0; }
  const gs = V16.allCharts().filter((g) => g.chart.type === 'gantt' && g.chart.sched?.src === key);
  if (!gs.length) { toast('Belum ada Gantt yang mengikuti tabel ini'); return 0; }
  const ts = Object.values(bl.tasks);
  for (const g of gs) {
    g.chart.baseline = { labels: ts.map((x) => x.label), start: ts.map((x) => x.s), end: ts.map((x) => x.e), abs: bl.abs, at: bl.at, name: bl.name };
    g.chart.showBaseline = true;
    V12.rebuildChart(g);
  }
  if (opts.commit !== false) { M.commit('Tampilkan Baseline'); R.request(); }
  return gs.length;
};
CMD.baselineDialog = async () => {
  const t = selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const list = baselines(V16.tableKey(t));
  const r = await modal('Baseline Jadwal', [
    { key: 'act', label: 'Aksi', type: 'select', value: 'save', options: [['save', 'Simpan baseline baru'], ...(list.length ? [['table', 'Tabel perbandingan'], ['show', 'Tampilkan di Gantt'], ['del', 'Hapus baseline']] : [])] },
    { key: 'name', label: 'Nama (simpan) ', type: 'text', value: `BL${list.length}` },
    ...(list.length ? [{ key: 'pick', label: 'Baseline (tampilkan / hapus)', type: 'select', value: list[0].name, options: list.map((b) => [b.name, `${b.name} · ${b.at}`]) }] : []),
  ], 'OK');
  if (!r) return null;
  if (r.act === 'table') return CMD.baselineTable();
  if (r.act === 'show') return CMD.showBaseline({ name: r.pick });
  if (r.act === 'del') return CMD.deleteBaseline({ name: r.pick });
  return CMD.saveBaseline({ name: r.name });
};

// ================================================================ C. field progress import (opname)
const P_COL = /progres|progress|prestasi|realisasi|capaian|%/;
const DATE_COL = /tanggal|tgl|date|minggu ke|periode/;
/**
 * Field opname → per date the cumulative progress of each schedule task. Long layout: Tanggal + No/Pekerjaan + Progres;
 * matrix layout: No/Pekerjaan + one column per date. → { layout, days, data Map(day → Map(task index → %)), unmatched }.
 */
export function parseFieldProgress(rows, p) {
  const g = trimRows(rows); if (g.length < 2 || !p) return null;
  const head = g[0].map((x) => x.toLowerCase());
  const cNo = head.findIndex((x) => /^(no\.?|nomor|#|id|kode)$/.test(x));
  const cTask = head.findIndex((x, i) => i !== cNo && /tugas|pekerjaan|uraian|kegiatan|aktivitas|task|item|nama/.test(x));
  const cDate = head.findIndex((x, i) => i !== cNo && i !== cTask && DATE_COL.test(x));
  const cProg = head.findIndex((x, i) => i !== cNo && i !== cTask && i !== cDate && P_COL.test(x));
  const unmatched = new Set();
  const lower = p.labels.map((l) => l.toLowerCase());
  const resolve = (r) => {
    if (cNo >= 0 && r[cNo]) { const i = p.nos.indexOf(r[cNo]); if (i >= 0) return i; }
    if (cTask >= 0 && r[cTask]) { const i = lower.indexOf(r[cTask].toLowerCase()); if (i >= 0) return i; }
    const nm = (cTask >= 0 && r[cTask]) || (cNo >= 0 && r[cNo]); if (nm) unmatched.add(nm);
    return -1;
  };
  const data = new Map();
  const put = (d, i, v) => { if (d == null || i < 0 || v == null) return; if (!data.has(d)) data.set(d, new Map()); data.get(d).set(i, Math.max(0, Math.min(100, v))); };
  let layout;
  if (cDate >= 0 && cProg >= 0) {
    layout = 'long';
    for (const r of g.slice(1)) put(V21.parseDate(r[cDate]), resolve(r), num(String(r[cProg]).replace('%', '')));
  } else {
    layout = 'matrix';
    const dcols = g[0].map((x, i) => [i, V21.parseDate(x)]).filter(([i, d]) => i !== cNo && i !== cTask && d != null);
    if (!dcols.length) return null;
    for (const r of g.slice(1)) { if (/total|jumlah/i.test(r[cTask] || '')) continue; const i = resolve(r); for (const [c, d] of dcols) if (r[c] !== '') put(d, i, num(String(r[c]).replace('%', ''))); }
  }
  const days = [...data.keys()].sort((a, b) => a - b);
  return { layout, days, data, unmatched: [...unmatched] };
}
const isSchedule = (t) => { const p = V22.planOf(srcRows(t).rows); return !!p && (p.cols.dur >= 0 || p.cols.start >= 0 || p.cols.end >= 0); };
/** Writes the latest values into the table's Progres column (added when missing). Only tasks named in the opname. */
function writeProgress(t, p, latest) {
  const rows = t.tbl.rows, hv = V12.tableOpts(t.tbl).header, hd = hv === true || hv == null ? 1 : Math.max(1, Math.round(+hv) || 1);
  const head = (rows[hd - 1] || rows[0]).map((x) => String(x ?? '').toLowerCase());
  const cNo = head.findIndex((x) => /^(no\.?|nomor|#|id|kode)$/.test(x));
  let cTask = head.findIndex((x, i) => i !== cNo && /tugas|pekerjaan|uraian|kegiatan|aktivitas|task|activity|item|nama/.test(x)); if (cTask < 0) cTask = cNo === 0 ? 1 : 0;
  let cP = head.findIndex((x) => /%|progres|progress|realisasi|capaian/.test(x) && !/bobot|weight|nilai|biaya/.test(x));
  if (cP < 0) {
    cP = rows[0].length;
    rows.forEach((r, k) => r.push(k === hd - 1 ? 'Progres (%)' : ''));
    delete t.tbl.colW; delete t.tbl.fmt;
  }
  let n = 0;
  for (let k = hd; k < rows.length; k++) {
    const r = rows[k], no = String(r[cNo] ?? '').trim(), lab = String(r[cTask] ?? '').trim().toLowerCase();
    let i = cNo >= 0 && no ? p.nos.indexOf(no) : -1;
    if (i < 0 && lab) i = p.labels.findIndex((l) => l.toLowerCase() === lab);
    if (i >= 0 && latest.has(i)) { r[cP] = V12.fmtNum(latest.get(i), 2); n++; }
  }
  V12.rebuildTable(t);
  return n;
}
/**
 * Imports a field opname table into the schedule: progress history per opname date (cumulative, tasks not named carry
 * their previous value) and the latest values into the Progres column. opts: { schedule, opname } tables, else the two
 * selected tables. → { days, updated, unmatched, layout }.
 */
CMD.importProgress = (opts = {}) => {
  const ts = selTables();
  const sch = opts.schedule || ts.find(isSchedule);
  const op = opts.opname || ts.find((x) => x !== sch);
  if (!sch || !op) { toast('Pilih tabel jadwal + tabel opname lapangan'); return null; }
  const { key, rows } = srcRows(sch);
  const p = V22.planOf(rows); if (!p) { toast('Jadwal tidak terbaca'); return null; }
  const fp = parseFieldProgress(V22.tableRows([op]), p);
  if (!fp || !fp.days.length) { toast('Opname tidak terbaca (Tanggal + Pekerjaan + Progres, atau kolom per tanggal)'); return null; }
  S.doc.progressLog ||= {};
  const lg = (S.doc.progressLog[key] ||= []);
  const prior = lg.filter((e) => e.day < isoDay(fp.days[0])).pop();
  const cur = p.nos.map((no, i) => (prior ? prior.tasks?.[no] ?? 0 : p.prog?.[i] ?? 0));
  const latest = new Map();
  for (const d of fp.days) {
    for (const [i, v] of fp.data.get(d)) { cur[i] = v; latest.set(i, v); }
    const pp = { ...p, prog: cur.slice() };
    const tasks = {}; p.nos.forEach((no, i) => { tasks[no] = cur[i]; });
    const e = { day: isoDay(d), pct: r2(V26.progressPct(pp)), tasks, labels: p.labels.slice() };
    const at = lg.findIndex((x) => x.day === e.day);
    if (at >= 0) lg[at] = e; else lg.push(e);
  }
  lg.sort((a, b) => (a.day < b.day ? -1 : 1));
  const updated = writeProgress(srcRows(sch).gs[0], p, latest);
  if (opts.commit !== false) {
    M.commit('Impor Progres Lapangan'); R.request();
    toast(`${fp.days.length} tanggal opname diimpor · ${updated} pekerjaan diperbarui${fp.unmatched.length ? ` · tidak cocok: ${fp.unmatched.slice(0, 3).join(', ')}` : ''}`);
  }
  return { days: fp.days.map(isoDay), updated, unmatched: fp.unmatched, layout: fp.layout };
};

// ================================================================ D. one-page project dashboard
const peakCrew = (p) => {
  if (!p.res) return null;
  const lo = Math.floor(Math.min(...p.start)), hi = Math.ceil(Math.max(...p.end));
  let pk = 0;
  for (let t = lo; t < hi; t++) { let v = 0; p.res.forEach((r, i) => { if (p.end[i] - p.start[i] > 1e-9 && t + 0.5 > p.start[i] && t + 0.5 < p.end[i]) for (const k in r) v += r[k]; }); pk = Math.max(pk, v); }
  return pk;
};
/** Dashboard KPIs of a schedule at opts.today (Monte Carlo with the register when given). */
export function dashboardFigures(rows, o = {}) {
  const p = V22.planOf(rows); if (!p) return null;
  const fig = V25.weeklyFigures(p, o), base = fig.base;
  const risks = o.register ? risksOf(o.register) : [];
  const mc = V26.monteCarlo(rows, { n: o.n || 500, seed: 1, risks, corr: o.corr || 0, keep: true });
  const d = (v) => (v == null ? '—' : base != null ? dmy(v) : V12.fmtNum(v, 1));
  const p80 = mc && !mc.error ? (base != null ? base + Math.ceil(mc.p80 - 1e-9) - 1 : mc.p80) : null;
  return {
    p, fig, mc: mc && !mc.error ? mc : null, risks,
    kpi: [
      ['Rencana s.d. status', f2(fig.planPct) + '%', null],
      ['Realisasi', fig.actualPct != null ? f2(fig.actualPct) + '%' : '—', fig.dev != null ? (fig.dev < -0.005 ? RED : GREEN) : null],
      ['SPI(t)', fig.spiT != null ? f2(fig.spiT) : '—', fig.spiT != null ? (fig.spiT < 0.995 ? RED : GREEN) : null],
      ['Rencana selesai', d(fig.finish), null],
      ['Prakiraan (ES)', fig.forecast != null ? d(fig.forecast) : '—', fig.forecast != null ? (fig.forecast > fig.finish ? RED : GREEN) : null],
      ['Selesai P80', p80 != null ? d(p80) : '—', p80 != null ? (p80 > fig.finish ? '#b9770e' : GREEN) : null],
      ['Pekerjaan kritis', p.hasDeps ? String(p.critical.filter(Boolean).length) : '—', null],
      ['Puncak tenaga', p.res ? `${V12.fmtNum(peakCrew(p), 1)} org` : '—', null],
    ],
  };
}
/**
 * One-page dashboard (A4 landscape artboard to the right): KPI tiles, S-curve with history, finish distribution,
 * top risks (register) or most influential tasks, 2-week look-ahead. opts: { today, register, corr, n }.
 */
CMD.projectDashboard = (opts = {}) => {
  const t = opts.table || selTables()[0]; if (!t) { toast('Pilih tabel jadwal dulu'); return null; }
  const { key, rows } = srcRows(t);
  const reg = opts.register !== undefined ? opts.register : (registers()[0] ? V16.tableKey(registers()[0]) : null);
  const df = dashboardFigures(rows, { ...opts, register: reg }); if (!df) { toast('Jadwal tidak terbaca'); return null; }
  const { p, fig, mc } = df, base = fig.base;
  const statusDay = base != null ? base + fig.t - 1 : null;
  const abs = S.doc.artboards, W = 297 * MM, H = 210 * MM;
  const x0 = Math.max(...abs.map((a) => a.x + a.w)) + 40 * MM, y0 = Math.min(...abs.map((a) => a.y));
  abs.push({ id: M.uid('ab'), name: `Dashboard Proyek ${statusDay != null ? dmy(statusDay) : ''}`.trim(), x: x0, y: y0, w: W, h: H });
  const idx = abs.length - 1, made = [];
  const layer = M.activeLayer();
  const place = (o, x, y) => { if (!o) return null; const b = M.objBox(o); M.transformObj(o, G.tr(x0 + x * MM - b[0], y0 + y * MM - b[1])); made.push(o); return o; };
  const text = (x, y, s, o) => { const tx = M.makeText(x0 + x * MM, y0 + y * MM, s, o); layer.children.push(tx); made.push(tx); return tx; };
  const box = (x, y, w, hh, fill, stroke) => { const r = M.makePath(G.rectSubs(x0 + x * MM, y0 + y * MM, w * MM, hh * MM, 1.5 * MM), { fill, stroke, sw: 0.5 }); layer.children.push(r); made.push(r); return r; };
  const title = (t.name && !/^tabel( ?\d+)?$/i.test(t.name) ? t.name : '') || (/^untitled/i.test(S.name || '') ? '' : (S.name || '').replace(/\.blav$/i, '')) || 'Jadwal Proyek';
  text(12, 14, 'Dashboard Proyek', { size: 18, weight: 700 });
  text(12, 21, `${title} · status ${statusDay != null ? V21.fmtDay(statusDay, true) : 'hari ' + fig.t}`, { size: 9, fill: GREY });
  // KPI tiles
  const nK = df.kpi.length, gap = 2.5, tw = (273 - gap * (nK - 1)) / nK;
  df.kpi.forEach(([lab, val, col], k) => {
    const x = 12 + k * (tw + gap);
    const tile = box(x, 25, tw, 18, '#f4f6f8', '#d5dae0'); tile.name = 'KPI ' + lab; tile.kpi = lab;
    text(x + 2.5, 30, lab, { size: 6.5, fill: GREY });
    const v = text(x + 2.5, 39.5, val, { size: val.length > 9 ? 10 : 13, weight: 700, fill: col || INK }); v.kpi = lab;
  });
  // S-curve with recorded history
  const hist = V26.progressLog(key).map((e) => [e.day, r2(e.pct)]);
  const sc = CMD.insertSCurve({ rows, title: 'Kurva S', history: hist.length ? hist : undefined, today: statusDay != null ? dmy(statusDay) : fig.t, w: 150 * MM, h: 82 * MM, commit: false });
  place(sc, 12, 47);
  // finish distribution
  if (mc) {
    const d = V26.riskChartData(mc);
    const ch = CMD.insertChart({ type: 'combo', title: 'Sebaran Tanggal Selesai', data: { labels: d.labels, series: d.series }, lineSeries: [1], axis2: true, unit: '%', unit2: '%', legend: false, size: 6, note: `P50 ${V26.finishText(mc, mc.p50)} · P80 ${V26.finishText(mc, mc.p80)} · P90 ${V26.finishText(mc, mc.p90)}`, w: 118 * MM, h: 62 * MM, commit: false });
    place(ch, 167, 47);
  }
  // top risks / influential tasks
  let y = 133;
  if (df.risks.length) {
    const top = df.risks.map((r) => ({ r, s: probClass(r.prob) * impClass(r.mean) })).sort((a, b) => b.s - a.s || b.r.prob * b.r.mean - a.r.prob * a.r.mean).slice(0, 6);
    const data = [['Kode', 'Risiko teratas', 'Peluang', 'Dampak (hr)', 'Tingkat'], ...top.map(({ r, s }) => [r.code, r.name, f1(r.prob * 100) + '%', V12.fmtNum(r.mean, 1), scoreLevel(s)])];
    const g = CMD.insertTable({ data, header: true, size: 6, commit: false });
    if (g) { g.name = 'Risiko Teratas'; const cs = {}; top.forEach(({ s }, k) => { cs[`${k + 1},4`] = { bg: scoreColor(s), weight: 700 }; }); g.tbl.cellStyle = cs; V12.rebuildTable(g); place(g, 12, y); }
  } else if (mc?.sens) {
    const s = mc.sens.filter((x) => Math.abs(x.r) > 0.005).slice(0, 6);
    const data = [['Pekerjaan paling menentukan selesai', 'Korelasi', 'Indeks kritis (%)'], ...s.map((x) => [x.name, f2(x.r), x.kind === 'task' ? f1(mc.crit[x.i]) : '—'])];
    const g = CMD.insertTable({ data, header: true, size: 6, commit: false });
    if (g) { g.name = 'Pekerjaan Berpengaruh'; V12.rebuildTable(g); place(g, 12, y); }
  }
  // look-ahead (2 weeks, at most 8 tasks)
  const la = V26.lookahead(p, { weeks: 2, today: statusDay != null ? dmy(statusDay) : null });
  const laRows = [...la.rows.slice(0, 2), ...la.rows.slice(2, 10)];
  if (la.tasks.length) {
    const cs = {}; for (const [k, v] of Object.entries(la.cellStyle)) if (+k.split(',')[0] < laRows.length) cs[k] = v;
    const g = CMD.insertTable({ data: laRows, header: 2, size: 5.5, commit: false });
    if (g) { g.name = 'Look-ahead 2 Minggu'; g.tbl.cellStyle = cs; V12.rebuildTable(g); text(167, 115, `Look-ahead 2 minggu${la.tasks.length > 8 ? ` (8 dari ${la.tasks.length})` : ''}`, { size: 7.5, weight: 700 }); place(g, 167, 117); }
  } else text(167, 118, 'Look-ahead: tidak ada pekerjaan aktif 2 minggu ke depan', { size: 7, fill: GREY });
  S.abIndex = idx; emit('artboards');
  S.sel = made.map((o) => o.id);
  if (opts.commit !== false) { M.commit('Dashboard Proyek'); emit('selection'); R.request(); }
  return { artboard: idx, objects: made, kpi: df.kpi, fig, mc };
};
CMD.projectDashboardDialog = async () => {
  if (!selTables()[0]) { toast('Pilih tabel jadwal dulu'); return null; }
  const regs = registers();
  const r = await modal('Dashboard Proyek (1 halaman)', [
    { key: 'today', label: 'Tanggal status (kosong = hari ini)', type: 'text', value: '' },
    { key: 'register', label: 'Register risiko', type: 'select', value: regs[0] ? V16.tableKey(regs[0]) : '', options: [['', 'Tanpa register'], ...regs.map((g) => [V16.tableKey(g), g.name || 'Register'])] },
  ], 'Buat');
  return r ? CMD.projectDashboard({ today: r.today || null, register: r.register || null }) : null;
};

// ================================================================ linked tables + register-driven charts
const setRows = (g, rows, cs) => {
  if (JSON.stringify(rows) === JSON.stringify(g.tbl.rows) && JSON.stringify(cs) === JSON.stringify(g.tbl.cellStyle || {})) return false;
  if (rows[0].length !== g.tbl.rows[0]?.length) { delete g.tbl.colW; delete g.tbl.fmt; }
  g.tbl.rows = rows; g.tbl.cellStyle = cs; V12.rebuildTable(g);
  return true;
};
export function updateTables27() {
  let tables = null;
  for (const g of V16.allTables()) {
    const sc = g.tbl.sched; if (sc?.kind !== 'baselinecmp') continue;
    tables ||= V16.allTables();
    try {
      const gs = V16.sourceTables(sc.src, tables).filter((x) => x !== g); if (!gs.length) continue;
      const rows = V22.tableRows(gs), sig = blSig(sc.src, rows);
      if (sig === sc.sig) continue;
      sc.sig = sig;
      const cmp = baselineCompareRows(sc.src, V22.planOf(rows)); if (cmp) setRows(g, cmp.rows, cmp.cellStyle);
    } catch (e) { console.error(e); }
  }
}
{
  const prev = M.hooks.preCommit;
  M.hooks.preCommit = () => {
    // a changed register → risk / tornado charts that use it recompute (before v22's schedule sync)
    for (const g of V16.allCharts()) {
      const sc = g.chart.sched; if (!sc?.register || (sc.kind !== 'risk' && sc.kind !== 'tornado')) continue;
      const rs = JSON.stringify(rowsOfKey(sc.register));
      if (rs !== sc.rsig) { if (sc.rsig !== undefined) sc.sig = null; sc.rsig = rs; }
    }
    prev?.();
    updateTables27();
  };
}

// ================================================================ panel
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (t && isRegister(t)) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Matriks Risiko', () => CMD.riskMatrixFromTable(), 'Matriks 5×5 peluang × dampak dari register ini')));
    else if (t) b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Baseline…', () => CMD.baselineDialog(), 'Simpan / bandingkan / tampilkan beberapa baseline'),
      btn('Dashboard…', () => CMD.projectDashboardDialog(), 'Halaman A4: KPI, kurva S, sebaran selesai, risiko, look-ahead'),
      btn('Register Risiko', () => CMD.riskRegisterTable(), 'Tabel register risiko (peluang, dampak, pekerjaan)'),
      ...(selTables().length === 2 ? [btn('Impor Opname', () => CMD.importProgress(), 'Progres lapangan → kolom Progres + riwayat')] : [])));
  };
}
