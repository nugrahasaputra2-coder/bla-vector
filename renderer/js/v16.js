// v0.16: tables and charts that stay in step. A chart made from a table follows it (edits, filter, conditional
// colours), cells get icons from rules (arrows, lights, checks, flags — drawn as vectors), a linked table that was
// split across artboards keeps refreshing from its file, and several tables export into one .xlsx (a sheet each).
import * as R from './render.js';
import * as M from './model.js';
import * as G from './geom.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';
import * as V13 from './v13.js';
import * as V15 from './v15.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const clone = (x) => JSON.parse(JSON.stringify(x));
const selOf = (test) => S.sel.map(M.get).filter(test);
const nCols = (t) => Math.max(1, ...t.rows.map((r) => r.length));
const bodyRows = (t, nR) => { const out = [], hd = t.header ?? 1; for (let r = hd; r < nR; r++) if (r !== t.totalRow) out.push(r); return out; };
const colArg = (c) => (typeof c === 'string' && /^[A-Z]{1,3}$/i.test(c) ? V13.colIndex(c) : +c | 0);
const isDateCol = (t, c) => /^date/.test(t.fmt?.[c]?.kind || '');
const blank = (s) => !String(s ?? '').trim();
function collect(test) { const out = []; M.walk(S.doc, (o) => { if (test(o)) { out.push(o); return false; } }); return out; }
export const allTables = () => collect(V12.isTable);
export const allCharts = () => collect(V12.isChart);

// colours
const hex = (c) => { const m = String(c || '#000').replace('#', ''); const f = m.length === 3 ? m.split('').map((x) => x + x).join('') : m; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) || 0); };
const toHex = (a) => '#' + a.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
export const mix = (a, b, u) => { const x = hex(a), y = hex(b); return toHex(x.map((v, i) => v + (y[i] - v) * u)); };
/** A bar colour from a cell look: the pale rule background deepened toward its ink (or simply darkened). */
export function strongOf(look) {
  if (!look || !look.bg) return null;
  if (look.fill) return mix(look.bg, look.fill, 0.45);
  // pale scale colour → same hue, richer and darker, so the bar reads like the cell
  const [r, g, b] = hex(look.bg).map((v) => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hh = 0; if (d) hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const l0 = (mx + mn) / 2, s0 = d ? d / (1 - Math.abs(2 * l0 - 1)) : 0;
  const s = d ? Math.max(s0, 0.6) : 0, l = Math.max(0.35, Math.min(0.78, 0.4 + (l0 - 0.8) * 1.8));   // paler cell → paler bar
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((hh % 2 + 2) % 2 - 1)), m = l - c / 2;
  const k = Math.floor(((hh % 6) + 6) % 6), rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][k];
  return toHex(rgb.map((v) => (v + m) * 255));
}

// ================================================================ charts that follow their table
/** Stable key of a table (kept through split / join / link refresh), given to it on first use. */
export function tableKey(g) {
  const pid = g.tbl.part?.id, sib = pid ? allTables().filter((o) => o.tbl.part?.id === pid) : [g];
  const key = g.tbl.key || sib.map((o) => o.tbl.key).find(Boolean) || M.uid('tk');
  for (const o of sib) { o.tbl.key = key; if (o.link?.whole) o.link.whole.key = key; }
  return key;
}
/** The table(s) a chart reads: one table, or all parts of a split table in order. */
export function sourceTables(key, tables = allTables()) {
  const hits = tables.filter((g) => g.tbl.key === key);
  if (!hits.length) return [];
  const pid = hits[0].tbl.part?.id;
  if (!pid) return [hits[0]];
  return hits.filter((g) => g.tbl.part?.id === pid).sort((a, b) => a.tbl.part.i - b.tbl.part.i);
}
/**
 * Chart data from table(s): visible body rows (filter respected unless opts.all; header and total row left out),
 * first column = categories, every column holding numbers = a series. pointColors[si][i] = the cell's rule colour.
 */
export function sourceData(gs, opts = {}) {
  const t0 = V12.tableOpts(gs[0].tbl), hd = t0.header ?? 1;
  const ev0 = V13.evalGrid(t0.rows);
  const head = hd ? (ev0[hd - 1] || []).map((v) => String(v ?? '')) : null;
  const body = [], looks = [];
  for (const g of gs) {
    const t = V12.tableOpts(g.tbl), ev = g === gs[0] ? ev0 : V13.evalGrid(t.rows);
    const hid = opts.all ? null : V15.hiddenRows(t, t.rows);
    const lk = V12.tableHooks.looks ? V12.tableHooks.looks(t, t.rows) : null;
    for (const r of bodyRows(t, t.rows.length)) {
      if (hid?.has(r)) continue;
      const row = (ev[r] || []).map((v) => String(v ?? ''));
      if (row.every(blank)) continue;
      body.push(row);
      looks.push((c) => { const cs = t.cellStyle?.[`${r},${c}`]; if (cs?.bg) return { bg: cs.bg, fill: cs.fill }; return lk?.get(`${r},${c}`) || null; });
    }
  }
  const nC = Math.max(1, head?.length || 0, ...body.map((r) => r.length));
  const num = (s) => { const v = V12.parseNum(s); return Number.isFinite(v) ? v : 0; };
  let labels, series, cols;
  if (nC === 1) {
    cols = [0];
    labels = body.map((_, i) => String(i + 1));
    series = [{ name: head?.[0] || 'Data', values: body.map((r) => num(r[0])) }];
    { const m = V12.missOf(body.map((r) => r[0])); if (m) series[0].miss = m; }
  } else {
    cols = [];
    for (let c = 1; c < nC; c++) if (body.some((r) => V12.isNum(r[c]))) cols.push(c);
    labels = body.map((r) => r[0] ?? '');
    series = cols.map((c, j) => { const o = { name: (head && head[c]) || `Seri ${j + 1}`, values: body.map((r) => num(r[c])) }; const m = V12.missOf(body.map((r) => r[c])); if (m) o.miss = m; return o; });
  }
  let any = false;
  const pointColors = cols.map((c) => body.map((_, i) => { const x = strongOf(looks[i](c)); if (x) any = true; return x; }));
  return { labels, series, pointColors: any ? pointColors : null };
}
/** Brings one chart up to date with its source; true when it changed. */
export function syncChart(g, gs = sourceTables(g.chart.src)) {
  if (!gs.length) return false;
  const d = sourceData(gs, { all: !!g.chart.allRows });
  const pc = g.chart.useCond === false ? null : d.pointColors;
  const sig = JSON.stringify([d.labels, d.series, pc]);
  if (sig === g.chart.srcSig) return false;
  g.chart.labels = d.labels; g.chart.series = d.series; g.chart.srcSig = sig;
  if (pc) g.chart.pointColors = pc; else delete g.chart.pointColors;
  V12.rebuildChart(g);
  return true;
}
/** Every chart with a source table catches up (runs before each snapshot, after the tables themselves). */
export function updateCharts() {
  let tables = null;
  for (const g of allCharts()) {
    if (!g.chart.src) continue;
    tables ||= allTables();
    try { syncChart(g, sourceTables(g.chart.src, tables)); } catch (e) { console.error(e); }
  }
}
{
  const prev = M.hooks.preCommit;
  M.hooks.preCommit = () => { prev?.(); updateCharts(); };
}
/** Chart from the selected table that keeps following it. opts as insertChart, plus cond (rule colours, default on), all (ignore the filter). */
CMD.chartFromTable = (opts = {}) => {
  const t = selOf(V12.isTable)[0]; if (!t) { toast('Pilih tabel dulu'); return null; }
  const key = tableKey(t), gs = sourceTables(key);
  const src = gs.length ? gs : [t];
  const d = sourceData(src, { all: !!opts.all });
  const b = M.objBox(t);
  const h0 = opts.h ?? Math.max(60 * MM, b[3] - b[1]), w0 = opts.w ?? V12.CHART_DEFAULTS.w;
  const { cond, all, commit, ...rest } = opts;
  const g = CMD.insertChart({ type: 'bar', ...rest, data: { labels: d.labels, series: d.series }, h: h0, at: opts.at || [b[2] + 8 * MM + w0 / 2, (b[1] + b[3]) / 2], commit: false });
  g.chart.src = key;
  if (cond === false) g.chart.useCond = false;
  if (all) g.chart.allRows = true;
  syncChart(g, src);
  if (commit !== false) { S.sel = [g.id]; M.commit('Grafik dari Tabel'); emit('selection'); R.request(); }
  return g;
};
/** Options of the selected linked charts: { cond: rule colours on/off, all: include filtered-out rows }. */
CMD.chartSource = (opts = {}) => {
  const gs = selOf((o) => V12.isChart(o) && o.chart.src); if (!gs.length) { toast('Pilih grafik yang mengikuti tabel'); return 0; }
  for (const g of gs) {
    if (opts.cond !== undefined) { if (opts.cond) delete g.chart.useCond; else g.chart.useCond = false; }
    if (opts.all !== undefined) { if (opts.all) g.chart.allRows = true; else delete g.chart.allRows; }
    delete g.chart.srcSig; syncChart(g);
  }
  M.commit('Grafik ikut Tabel'); emit('selection'); R.request();
  return gs.length;
};
/** The selected charts stop following their table (current data and colours stay). */
CMD.unlinkChart = () => {
  const gs = selOf((o) => V12.isChart(o) && o.chart.src); if (!gs.length) { toast('Pilih grafik yang mengikuti tabel'); return 0; }
  for (const g of gs) { delete g.chart.src; delete g.chart.srcSig; }
  M.commit('Lepas Grafik dari Tabel'); emit('selection'); R.request(); toast('Grafik dilepas dari tabel');
  return gs.length;
};
/** Selects the source table(s) of the selected chart. */
CMD.selectChartSource = () => {
  const g = selOf((o) => V12.isChart(o) && o.chart.src)[0]; if (!g) { toast('Pilih grafik yang mengikuti tabel'); return 0; }
  const gs = sourceTables(g.chart.src); if (!gs.length) { toast('Tabel sumber sudah tidak ada'); return 0; }
  S.sel = gs.map((x) => x.id); emit('selection'); R.request();
  return gs.length;
};
// typing other data into a linked chart lets it go
{
  const prevSet = CMD.setChart;
  CMD.setChart = (opts = {}) => {
    if (opts.data != null) {
      const d = typeof opts.data === 'string' || Array.isArray(opts.data) ? V12.gridToData(opts.data) : opts.data;
      const r6 = (x) => JSON.stringify([x.labels.map(String), x.series.map((s) => [String(s.name), s.values.map((v) => Math.round((+v || 0) * 1e6) / 1e6)])]);
      let freed = 0;
      for (const g of selOf((o) => V12.isChart(o) && o.chart.src)) if (r6(d) !== r6(g.chart)) { delete g.chart.src; delete g.chart.srcSig; delete g.chart.pointColors; freed++; }
      if (freed) toast('Data diubah manual — grafik tidak lagi mengikuti tabel');
    }
    return prevSet(opts);
  };
}

// ================================================================ icon rules
export const ICON_SETS = [['panah', 'Panah ▲ ► ▼ (naik / tengah / turun)'], ['bulat', 'Lampu ● hijau / kuning / merah'], ['cek', 'Cek ✓ / ✗ (memenuhi syarat atau tidak)'], ['bendera', 'Bendera ⚑ (hanya yang memenuhi syarat)']];
export const ICON_BY = [['rentang', 'Sepertiga rentang nilai (atas / tengah / bawah)'], ['tanda', 'Tanda nilai (positif / nol / negatif)'], ['batas', 'Batas sendiri (≤ nilai = bawah, ≥ nilai 2 = atas)']];
export const ICON_COLORS = { good: '#1e8e3e', mid: '#e3a008', bad: '#d93025' };
/** Map 'r,c' → { shape, color } for the icon rules of `t` (first rule per cell wins). */
export function iconCells(t, rows = t.rows) {
  const rules = (t.cond || []).filter((x) => x && x.kind === 'icon'); if (!rules.length) return null;
  const vals = V13.evalGrid(rows), body = bodyRows(t, rows.length), nC = Math.max(1, ...rows.map((r) => r.length)), out = new Map();
  for (const rule of rules) {
    const c = rule.col; if (!(c >= 0 && c < nC)) continue;
    const colVals = body.map((r) => vals[r]?.[c]);
    const good = rule.reverse ? ICON_COLORS.bad : ICON_COLORS.good, bad = rule.reverse ? ICON_COLORS.good : ICON_COLORS.bad;
    const set = rule.set || 'panah';
    if (set === 'cek' || set === 'bendera') {
      const m = V15.matcher({ op: '>', v: 0, ...rule }, colVals, isDateCol(t, c));
      body.forEach((r, i) => {
        const k = `${r},${c}`; if (out.has(k) || blank(colVals[i])) return;
        const ok = m(colVals[i]);
        if (set === 'cek') out.set(k, ok ? { shape: 'check', color: good } : { shape: 'cross', color: bad });
        else if (ok) out.set(k, { shape: 'flag', color: rule.reverse ? ICON_COLORS.good : ICON_COLORS.bad });
      });
      continue;
    }
    const ns = colVals.map((s) => (blank(s) ? NaN : V12.parseNum(s))), fin = ns.filter(Number.isFinite);
    if (!fin.length) continue;
    const lo = Math.min(...fin), hi = Math.max(...fin), a = V12.parseNum(rule.v), b = V12.parseNum(rule.v2);
    body.forEach((r, i) => {
      const v = ns[i], k = `${r},${c}`; if (!Number.isFinite(v) || out.has(k)) return;
      let lvl;
      if (rule.by === 'tanda') lvl = v > 0 ? 2 : v < 0 ? 0 : 1;
      else if (rule.by === 'batas' && Number.isFinite(a) && Number.isFinite(b)) lvl = v >= Math.max(a, b) ? 2 : v <= Math.min(a, b) ? 0 : 1;
      else { const u = hi > lo ? (v - lo) / (hi - lo) : 0.5; lvl = u >= 2 / 3 - 1e-9 ? 2 : u < 1 / 3 - 1e-9 ? 0 : 1; }
      out.set(k, { shape: set === 'bulat' ? 'dot' : ['down', 'right', 'up'][lvl], color: lvl === 2 ? good : lvl === 0 ? bad : ICON_COLORS.mid });
    });
  }
  return out.size ? out : null;
}
/** Vector shapes of one icon centred at (cx, cy), s = icon size. */
export function iconShapes(shape, cx, cy, s, color) {
  const N = G.N, P = (subs, st) => { const p = M.makePath(subs, { fill: null, stroke: null, sw: 0, ...st }); p.tblDeco = true; p.tblIcon = shape; return p; };
  const poly = (pts, closed = true) => ({ closed, nodes: pts.map(([x, y]) => N(cx + x * s, cy + y * s)) });
  const lw = s * 0.17, stroke = { stroke: color, sw: lw, cap: 'round', join: 'round' };
  switch (shape) {
    case 'up': return [P([poly([[0, -0.46], [0.5, 0.4], [-0.5, 0.4]])], { fill: color })];
    case 'down': return [P([poly([[-0.5, -0.4], [0.5, -0.4], [0, 0.46]])], { fill: color })];
    case 'right': return [P([poly([[-0.4, -0.48], [0.46, 0], [-0.4, 0.48]])], { fill: color })];
    case 'dot': return [P(G.ellipseSubs(cx, cy, s * 0.44, s * 0.44), { fill: color })];
    case 'check': return [P([poly([[-0.42, 0.02], [-0.12, 0.34], [0.44, -0.36]], false)], stroke)];
    case 'cross': return [P([poly([[-0.34, -0.34], [0.34, 0.34]], false), poly([[0.34, -0.34], [-0.34, 0.34]], false)], stroke)];
    case 'flag': return [P([poly([[-0.34, -0.5], [-0.34, 0.5]], false)], { ...stroke, sw: lw * 0.8 }), P([poly([[-0.3, -0.5], [0.48, -0.26], [-0.3, -0.02]])], { fill: color })];
    default: return [];
  }
}
const iconSize = (t) => t.size * 0.8;
const iconOnly = (t) => new Set((t.cond || []).filter((x) => x && x.kind === 'icon' && x.only).map((x) => x.col));
function alignOf(t, c, vals) {
  const a = t.align?.[c]; if (a && a !== 'auto') return a;
  const fk = t.fmt?.[c]?.kind; if (fk) return fk === 'text' ? 'left' : fk.startsWith('date') ? 'center' : 'right';
  const body = vals.slice(t.header ?? 1).map((r) => r[c]).filter((s) => !blank(s));
  return body.length && body.every(V12.isNum) ? 'right' : 'left';
}
{
  // text makes room for the icon (left / centred cells) or gives way to it ("icon only")
  const pv = V12.tableHooks.values;
  V12.tableHooks.values = (rows, t) => {
    const vals = pv ? pv(rows, t) : rows;
    if (!t || t.__export || !(t.cond || []).some((x) => x && x.kind === 'icon')) return vals;
    const ic = iconCells(t, rows); if (!ic) return vals;
    const only = iconOnly(t), out = vals.map((r) => r.slice()), al = new Map();
    for (const k of ic.keys()) {
      const [r, c] = k.split(',').map(Number);
      if (only.has(c)) { out[r][c] = ''; continue; }
      if (!al.has(c)) al.set(c, alignOf(t, c, vals));
      if (al.get(c) !== 'right') out[r][c] = '  ' + String(out[r][c] ?? '');
    }
    return out;
  };
  const pd = V12.tableHooks.deco;
  V12.tableHooks.deco = (t, ctx) => {
    const kids = pd?.(t, ctx) || [];
    const ic = iconCells(t, ctx.rows); if (!ic) return kids;
    const only = iconOnly(t), s = iconSize(t);
    for (const [k, v] of ic) {
      const [r, c] = k.split(',').map(Number);
      if (ctx.hid(r) || ctx.isCovered(r, c) || !(ctx.rowH[r] > 0) || c >= ctx.colW.length) continue;
      const cx = only.has(c) ? ctx.xs[c] + ctx.colW[c] / 2 : ctx.xs[c] + Math.min(t.pad, ctx.colW[c] * 0.15) + s / 2;
      kids.push(...iconShapes(v.shape, cx, ctx.ys[r] + ctx.rowH[r] / 2, s, v.color));
    }
    return kids;
  };
}
/** Adds an icon rule to the selected table: { col, set: panah|bulat|cek|bendera, by: rentang|tanda|batas, op, v, v2, reverse, only }. Replaces the column's earlier icon rule. */
CMD.addIconRule = (rule = {}) => {
  const g = selOf(V12.isTable)[0]; if (!g) { toast('Pilih tabel dulu'); return null; }
  const r = { kind: 'icon', col: colArg(rule.col ?? 1), set: ICON_SETS.some(([k]) => k === rule.set) ? rule.set : 'panah' };
  for (const k of ['by', 'op', 'v', 'v2']) if (rule[k] !== undefined && rule[k] !== null && rule[k] !== '') r[k] = rule[k];
  if (rule.reverse) r.reverse = true;
  if (rule.only) r.only = true;
  g.tbl.cond = [...(g.tbl.cond || []).filter((x) => !(x && x.kind === 'icon' && x.col === r.col)), r];
  V12.rebuildTable(g); M.commit('Ikon Sel'); emit('selection'); R.request();
  return r;
};
/** Removes icon rules (of one column, or all) from the selected table. */
CMD.clearIcons = (col = null) => {
  const g = selOf(V12.isTable)[0]; if (!g) { toast('Pilih tabel dulu'); return 0; }
  const c = col == null ? null : colArg(col), before = (g.tbl.cond || []).length;
  const rest = (g.tbl.cond || []).filter((x) => !(x && x.kind === 'icon' && (c == null || x.col === c)));
  if (rest.length) g.tbl.cond = rest; else delete g.tbl.cond;
  const n = before - rest.length;
  if (n) { V12.rebuildTable(g); M.commit('Hapus Ikon Sel'); emit('selection'); R.request(); }
  return n;
};
const colOptions = (t) => Array.from({ length: nCols(t) }, (_, i) => [String(i), `${V13.colName(i)} · ${String(t.rows[0]?.[i] ?? '').slice(0, 24) || '(kosong)'}`]);
CMD.iconDialog = async () => {
  const g = selOf(V12.isTable)[0]; if (!g) { toast('Pilih tabel dulu'); return; }
  const t = g.tbl, nC = nCols(t);
  let col = nC > 1 ? nC - 1 : 0;
  for (let c = nC - 1; c >= 1; c--) if (bodyRows(t, t.rows.length).some((r) => V12.isNum(V13.evalGrid(t.rows)[r]?.[c]))) { col = c; break; }
  const r = await modal('Ikon Sel', [
    { key: 'col', label: 'Kolom', type: 'select', value: String(col), options: colOptions(t) },
    { key: 'set', label: 'Jenis ikon', type: 'select', value: 'panah', options: ICON_SETS },
    { key: 'by', label: 'Panah / lampu menurut', type: 'select', value: 'rentang', options: ICON_BY },
    { key: 'op', label: 'Cek / bendera: syarat', type: 'select', value: '>', options: V15.OPS },
    { key: 'v', label: 'Nilai (syarat, atau batas bawah)', type: 'text', value: '' },
    { key: 'v2', label: 'Nilai 2 (batas atas / di antara)', type: 'text', value: '' },
    { key: 'reverse', label: 'Makin kecil makin baik (warna dibalik)', type: 'check', value: false },
    { key: 'only', label: 'Hanya ikon (sembunyikan angka)', type: 'check', value: false },
  ], 'Terapkan');
  if (r) CMD.addIconRule({ ...r, col: +r.col, v: r.v === '' ? (r.set === 'cek' || r.set === 'bendera' ? '0' : '') : r.v });
};

// ================================================================ split linked tables keep refreshing
V13.linkHooks.apply = (g, rows, apply) => {
  const L = g.link; if (!g.tbl?.part || !L?.whole) return false;
  const pid = g.tbl.part.id;
  const parts = allTables().filter((o) => o.tbl.part?.id === pid).sort((a, b) => a.tbl.part.i - b.tbl.part.i);
  const first = parts[0] || g;
  const w = V12.newTable(clone(L.whole), [0, 0]);
  w.name = String(first.name || 'Tabel').replace(/\s+\d+\/\d+$/, '');
  V12.rebuildTable(w, V12.frameM(first));
  w.link = L;
  const key = parts.map((p) => p.tbl.key).find(Boolean); if (key) w.tbl.key = L.whole.key = key;
  apply(w, rows);   // the whole table gets the fresh rows (total row re-added when linked with one)
  M.removeIds(parts.filter((p) => p !== first).map((p) => p.id));
  const loc = M.locate(first.id);
  if (loc) loc.arr.splice(loc.index, 1, w); else M.activeLayer().children.push(w);
  const np = CMD.splitTable({ g: w, rows: L.splitRows || 0, pid, commit: false, quiet: true });
  if (!np.length) { delete L.whole; delete L.splitRows; }   // it fits on one artboard now: the whole table stays, linked
  S.sel = S.sel.filter((id) => !!M.get(id));
  return true;
};

// ================================================================ several tables → one workbook
/** One table definition from the parts of a split table (header once, body rows in order, the last total row). */
export function joinedParts(parts) {
  const L = parts.map((g) => g.link).find((l) => l && l.whole);
  if (L) return clone(L.whole);
  const t0 = parts[0].tbl, hd = t0.header ?? 1;
  const rows = t0.rows.slice(0, hd).map((r) => r.slice()), cs = {}, merge = [];
  for (const [key, st] of Object.entries(t0.cellStyle || {})) if (+key.split(',')[0] < hd) cs[key] = clone(st);
  for (const m of t0.merge || []) if (m[2] < hd) merge.push(m.slice());
  let totalRow = null;
  const add = (t, r) => {
    const ni = rows.length; rows.push(t.rows[r].slice());
    for (const [key, st] of Object.entries(t.cellStyle || {})) { const [rr, c] = key.split(',').map(Number); if (rr === r) cs[`${ni},${c}`] = clone(st); }
    for (const m of t.merge || []) if (m[0] === r && m[2] === r) merge.push([ni, m[1], ni, m[3]]);
    return ni;
  };
  for (const g of parts) { const t = g.tbl; for (let r = t.header ?? 1; r < t.rows.length; r++) if (r !== t.totalRow) add(t, r); }
  const last = parts[parts.length - 1].tbl;
  if (last.totalRow != null) {
    totalRow = add(last, last.totalRow);
    // split froze the total to a number: give Excel its SUM back where the number is that sum
    const tr = rows[totalRow];
    for (let c = 0; c < tr.length; c++) {
      const v = V12.parseNum(tr[c]); if (!Number.isFinite(v) || V13.isFormula(tr[c])) continue;
      let s = 0, n = 0;
      for (let r = hd; r < totalRow; r++) { const x = V12.parseNum(rows[r][c]); if (Number.isFinite(x)) { s += x; n++; } }
      if (n && Math.abs(s - v) < 1e-6 * Math.max(1, Math.abs(v))) tr[c] = `=SUM(${V13.colName(c)}${hd + 1}:${V13.colName(c)}${totalRow})`;
    }
  }
  const out = { ...clone(t0), rows, cellStyle: cs };
  delete out.part; delete out.xs; delete out.ys; delete out.merge; delete out.totalRow;
  if (merge.length) out.merge = merge;
  if (totalRow != null) out.totalRow = totalRow;
  return out;
}
const abOf = (g) => { const b = M.objBox(g), x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2, i = S.doc.artboards.findIndex((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h); return i < 0 ? 1e9 : i; };
/** [{ t, name }] for the given table groups: split parts become one sheet; ordered by artboard, then top to bottom. */
export function exportList(gs) {
  const seen = new Set(), out = [];
  const order = gs.slice().sort((a, b) => abOf(a) - abOf(b) || M.objBox(a)[1] - M.objBox(b)[1] || M.objBox(a)[0] - M.objBox(b)[0]);
  for (const g of order) {
    const pid = g.tbl.part?.id;
    if (pid) {
      if (seen.has(pid)) continue; seen.add(pid);
      const parts = allTables().filter((o) => o.tbl.part?.id === pid).sort((a, b) => a.tbl.part.i - b.tbl.part.i);
      out.push({ t: joinedParts(parts.length ? parts : [g]), name: String(g.name || 'Tabel').replace(/\s+\d+\/\d+$/, '') });
    } else out.push({ t: g.tbl, name: String(g.name || 'Tabel') });
  }
  return out;
}
const docBase = () => String(S.name || 'Tabel').replace(/\.[a-z]+$/i, '');
/** Saves several tables into one .xlsx, one sheet each. opts.all: every table (default: the selected ones, or all if none). */
CMD.exportTables = async (opts = {}) => {
  let gs = opts.all ? allTables() : selOf(V12.isTable);
  if (!gs.length) gs = allTables();
  if (!gs.length) { toast('Tidak ada tabel'); return null; }
  const list = exportList(gs);
  const data = V15.tablesToXlsx(list);
  if (opts.noSave) return { data, names: list.map((x) => x.name), defaultPath: `${docBase()}-tabel.xlsx` };
  const r = await window.bla.exportFile({ defaultPath: `${docBase()}-tabel.xlsx`, filters: [{ name: 'Excel', extensions: ['xlsx'] }], data });
  if (r && r.path) toast(`${list.length} tabel diekspor ke ${V13.baseName(r.path)}`);
  return r;
};
CMD.exportTablesDialog = async () => {
  const nSel = selOf(V12.isTable).length, nAll = allTables().length;
  if (!nAll) { toast('Tidak ada tabel'); return; }
  const r = await modal('Ekspor Banyak Tabel ke Excel', [
    { key: 'which', label: 'Tabel', type: 'select', value: nSel > 1 ? 'sel' : 'all', options: [['all', `Semua tabel di dokumen (${nAll})`], ...(nSel ? [['sel', `Tabel terpilih (${nSel})`]] : [])] },
  ], 'Ekspor…');
  if (r) await CMD.exportTables({ all: r.which === 'all' });
};

// ================================================================ panel
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (c && c.chart.src) {
      const gs = sourceTables(c.chart.src);
      b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, gs.length ? `Mengikuti tabel${gs.length > 1 ? ` (${gs.length} bagian)` : ''}${c.chart.allRows ? ' · semua baris' : ' · ikut filter'}` : 'Tabel sumber sudah tidak ada'));
      b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
        btn(c.chart.useCond === false ? 'Warna dari Tabel' : 'Warna Seri Biasa', () => CMD.chartSource({ cond: c.chart.useCond === false }), 'Batang diwarnai seperti format bersyarat tabel'),
        btn(c.chart.allRows ? 'Ikut Filter' : 'Semua Baris', () => CMD.chartSource({ all: !c.chart.allRows }), 'Baris yang disaring ikut / tidak ikut digambar'),
        btn('Pilih Tabel', () => CMD.selectChartSource()),
        btn('Lepas dari Tabel', () => CMD.unlinkChart(), 'Grafik tidak lagi berubah mengikuti tabel')));
    }
    if (t) {
      const row = h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
        btn('Ikon Sel…', () => CMD.iconDialog(), 'Panah, lampu, cek atau bendera menurut nilai sel'));
      if ((t.tbl.cond || []).some((x) => x && x.kind === 'icon')) row.append(btn('Hapus Ikon', () => CMD.clearIcons()));
      if (allTables().length > 1) row.append(btn('Ekspor Semua…', () => CMD.exportTablesDialog(), 'Beberapa tabel ke satu .xlsx, satu sheet per tabel'));
      b.append(row);
    }
  };
}
