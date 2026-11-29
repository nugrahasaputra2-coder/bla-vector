// v0.15: tables that answer questions. Conditional formatting (rule colours, colour scales, data bars), row filters
// (the total row follows the visible rows), splitting a long table across artboards with the header repeated (and
// joining the parts back), and exporting a table to CSV or a real XLSX (formulas, number formats, merges kept).
import * as R from './render.js';
import * as M from './model.js';
import * as G from './geom.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';
import * as V13 from './v13.js';
import * as V14 from './v14.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const clone = (x) => JSON.parse(JSON.stringify(x));
const nCols = (t) => Math.max(1, ...t.rows.map((r) => r.length));
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const needTable = () => { const g = selTables()[0]; if (!g) toast('Pilih tabel dulu'); return g || null; };
const colArg = (c) => (typeof c === 'string' && /^[A-Z]{1,3}$/i.test(c) ? V13.colIndex(c) : +c | 0);
const bodyRows = (t, nR) => { const out = [], hd = t.header ?? 1; for (let r = hd; r < nR; r++) if (r !== t.totalRow) out.push(r); return out; };
const isDateCol = (t, c) => /^date/.test(t.fmt?.[c]?.kind || '');

// ================================================================ rules
export const OPS = [['>', 'lebih dari'], ['>=', 'lebih dari / sama'], ['<', 'kurang dari'], ['<=', 'kurang dari / sama'], ['=', 'sama dengan'], ['!=', 'tidak sama dengan'],
  ['between', 'di antara (nilai – nilai 2)'], ['contains', 'mengandung teks'], ['notcontains', 'tidak mengandung teks'], ['empty', 'kosong'], ['notempty', 'tidak kosong'],
  ['top', 'N terbesar'], ['bottom', 'N terkecil'], ['above', 'di atas rata-rata'], ['below', 'di bawah rata-rata']];
export const COLORS = {
  merah: { label: 'Merah', bg: '#fde2e1', ink: '#b3261e' },
  hijau: { label: 'Hijau', bg: '#ddf3e4', ink: '#1e6b3a' },
  kuning: { label: 'Kuning', bg: '#fff4c2', ink: '#7a5b00' },
  biru: { label: 'Biru', bg: '#dfeafb', ink: '#1f4f9a' },
  oranye: { label: 'Oranye', bg: '#fde6d2', ink: '#9a4a0b' },
  abu: { label: 'Abu', bg: '#ececec', ink: '#555555' },
};
export const SCALES = {
  'merah-hijau': { label: 'Merah → Kuning → Hijau', stops: ['#f4c7c3', '#fbe9a8', '#c6e8c9'] },
  'hijau-merah': { label: 'Hijau → Kuning → Merah', stops: ['#c6e8c9', '#fbe9a8', '#f4c7c3'] },
  'putih-biru': { label: 'Putih → Biru', stops: ['#ffffff', '#8db8e8'] },
  'putih-oranye': { label: 'Putih → Oranye', stops: ['#ffffff', '#f5b77d'] },
};
/** Number of a shown value (dates as serial days in date columns); NaN when it is not a number. */
function numOf(s, isDate) {
  const str = String(s ?? '').trim(); if (!str || str[0] === '#') return NaN;
  if (isDate) { const d = V14.toDate(str); if (d) return d.serial; }
  if (V12.isNum(str)) return V12.parseNum(str);
  const d = /[/-]/.test(str) ? V14.toDate(str) : null;
  return d ? d.serial : NaN;
}
/** Predicate for one rule { op, v, v2 } over the values of its column (top / bottom / average need them all). */
export function matcher(rule, colVals = [], isDate = false) {
  const op = rule.op || '>';
  const num = (s) => numOf(s, isDate), txt = (s) => String(s ?? '').trim().toLowerCase();
  const nums = colVals.map(num).filter(Number.isFinite);
  const a = num(rule.v), b = num(rule.v2);
  switch (op) {
    case 'empty': return (s) => !String(s ?? '').trim();
    case 'notempty': return (s) => !!String(s ?? '').trim();
    case 'contains': { const q = txt(rule.v); return (s) => !!q && txt(s).includes(q); }
    case 'notcontains': { const q = txt(rule.v); return (s) => !q || !txt(s).includes(q); }
    case 'top': case 'bottom': {
      if (!nums.length) return () => false;
      const n = Math.max(1, Math.round(+String(rule.v ?? '').replace(',', '.')) || 3);
      const sorted = nums.slice().sort((x, y) => (op === 'top' ? y - x : x - y)), lim = sorted[Math.min(n, sorted.length) - 1];
      return (s) => { const v = num(s); return Number.isFinite(v) && (op === 'top' ? v >= lim : v <= lim); };
    }
    case 'above': case 'below': {
      if (!nums.length) return () => false;
      const avg = nums.reduce((x, y) => x + y, 0) / nums.length;
      return (s) => { const v = num(s); return Number.isFinite(v) && (op === 'above' ? v > avg : v < avg); };
    }
    case 'between': {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      return (s) => { const v = num(s); return Number.isFinite(v) && Number.isFinite(lo) && v >= lo && v <= hi; };
    }
    case '=': case '!=': return (s) => {
      const v = num(s), eq = Number.isFinite(v) && Number.isFinite(a) ? Math.abs(v - a) < 1e-9 : txt(s) === txt(rule.v);
      return op === '=' ? eq : !eq;
    };
    default: return (s) => {
      const v = num(s); if (!Number.isFinite(v) || !Number.isFinite(a)) return false;
      return op === '>' ? v > a : op === '>=' ? v >= a : op === '<' ? v < a : op === '<=' ? v <= a : false;
    };
  }
}
const hex = (c) => { const m = String(c || '#000').replace('#', ''); const f = m.length === 3 ? m.split('').map((x) => x + x).join('') : m; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) || 0); };
const toHex = (a) => '#' + a.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
/** Colour at u ∈ [0, 1] along the stops. */
export function scaleColor(stops, u) {
  const k = Math.max(0, Math.min(1, u)) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(k)), f = k - i;
  const p = hex(stops[i]), q = hex(stops[i + 1]);
  return toHex(p.map((v, j) => v + (q[j] - v) * f));
}

// ================================================================ conditional colours + filtered rows
/** Map 'r,c' → { bg?, fill? } of the conditional formats of `t` (the first matching rule wins per property). */
export function condLooks(t, rows = t.rows) {
  const cond = t.cond; if (!Array.isArray(cond) || !cond.length) return null;
  const vals = V13.evalGrid(rows), nR = rows.length, nC = Math.max(1, ...rows.map((r) => r.length)), body = bodyRows(t, nR);
  const out = new Map();
  const set = (r, c, k, v) => { const key = `${r},${c}`; const o = out.get(key) || {}; if (!(k in o)) { o[k] = v; out.set(key, o); } };
  for (const rule of cond) {
    const c = rule.col; if (!(c >= 0 && c < nC) || rule.kind === 'bar' || rule.kind === 'icon') continue;
    const isDate = isDateCol(t, c), colVals = body.map((r) => vals[r]?.[c]);
    if (rule.kind === 'scale') {
      const stops = SCALES[rule.scale]?.stops || rule.stops || SCALES['merah-hijau'].stops;
      const ns = colVals.map((s) => numOf(s, isDate)), fin = ns.filter(Number.isFinite);
      if (!fin.length) continue;
      const lo = Math.min(...fin), hi = Math.max(...fin);
      body.forEach((r, i) => { if (Number.isFinite(ns[i])) set(r, c, 'bg', scaleColor(stops, hi > lo ? (ns[i] - lo) / (hi - lo) : 1)); });
      continue;
    }
    const m = matcher(rule, colVals, isDate);
    const col = COLORS[rule.color] || {}, bg = rule.bg ?? col.bg, ink = rule.ink ?? col.ink;
    for (const r of body) {
      if (!m(vals[r]?.[c])) continue;
      for (const cc of rule.row ? Array.from({ length: nC }, (_, i) => i) : [c]) { if (bg) set(r, cc, 'bg', bg); if (ink) set(r, cc, 'fill', ink); }
    }
  }
  return out.size ? out : null;
}
/** Body rows hidden by the filter of `t` (every filter rule must hold for a row to stay). */
export function hiddenRows(t, rows = t.rows) {
  const fl = t.filter; if (!Array.isArray(fl) || !fl.length) return null;
  const vals = V13.evalGrid(rows), nR = rows.length, body = bodyRows(t, nR), out = new Set();
  const tests = fl.filter((f) => f && f.col >= 0).map((f) => [f.col, matcher(f, body.map((r) => vals[r]?.[f.col]), isDateCol(t, f.col))]);
  for (const r of body) if (!tests.every(([c, m]) => m(vals[r]?.[c]))) out.add(r);
  return out;
}
{
  const pl = V12.tableHooks.looks; V12.tableHooks.looks = (t, rows) => { const a = pl?.(t, rows), b = condLooks(t, rows); if (!a) return b; if (b) for (const [k, v] of b) a.set(k, { ...v, ...(a.get(k) || {}) }); return a; };
  const ph = V12.tableHooks.hidden; V12.tableHooks.hidden = (t, rows) => { const a = ph?.(t, rows), b = hiddenRows(t, rows); if (!a) return b; if (b) for (const r of b) a.add(r); return a; };
  // the total row sums what is visible
  const pv = V12.tableHooks.values;
  V12.tableHooks.values = (rows, t) => {
    const vals = pv ? pv(rows, t) : rows;
    const tr = t?.totalRow; if (tr == null || !rows[tr]) return vals;
    const hid = hiddenRows(t, rows); if (!hid || !hid.size) return vals;
    const ev = V13.evalGrid(rows.map((row, r) => (hid.has(r) ? row.map(() => '') : row)));
    const out = vals.slice();
    out[tr] = rows[tr].map((raw, c) => (V13.isFormula(raw) ? V14.formatValue(ev[tr][c], t.fmt?.[c]) : vals[tr][c]));
    return out;
  };
  // data bars, drawn over the cell backgrounds and under the grid / texts
  const pd = V12.tableHooks.deco;
  V12.tableHooks.deco = (t, ctx) => {
    const kids = pd?.(t, ctx) || [];
    const bars = (t.cond || []).filter((x) => x && x.kind === 'bar');
    if (!bars.length) return kids;
    const { rows, xs, ys, colW, rowH, hid, isCovered } = ctx, vals = V13.evalGrid(rows), body = bodyRows(t, rows.length);
    for (const rule of bars) {
      const c = rule.col; if (!(c >= 0 && c < colW.length)) continue;
      const ns = body.map((r) => numOf(vals[r]?.[c], false)), mx = Math.max(0, ...ns.filter(Number.isFinite).map(Math.abs));
      if (!(mx > 0)) continue;
      body.forEach((r, i) => {
        const v = ns[i]; if (!Number.isFinite(v) || !v || hid(r) || isCovered(r, c)) return;
        const inset = Math.min(t.pad * 0.6, colW[c] * 0.1), w = (colW[c] - 2 * inset) * Math.abs(v) / mx;
        const p = M.makePath(G.rectSubs(xs[c] + inset, ys[r] + rowH[r] * 0.18, w, rowH[r] * 0.64), { fill: v < 0 ? (rule.neg || '#f2b8b5') : (rule.barColor || '#a9c9ef'), stroke: null, sw: 0 });
        p.tblDeco = true;
        kids.push(p);
      });
    }
    return kids;
  };
}
const OPTION_KEYS = ['col', 'kind', 'op', 'v', 'v2', 'color', 'bg', 'ink', 'row', 'scale', 'barColor'];
const cleanRule = (r) => { const o = {}; for (const k of OPTION_KEYS) if (r[k] !== undefined && r[k] !== null && r[k] !== '') o[k] = r[k]; o.col = colArg(r.col ?? 0); o.kind = o.kind || 'rule'; if (o.kind === 'rule') o.op = o.op || '>'; return o; };
/** Adds a conditional format to the selected tables: { col, kind: 'rule'|'scale'|'bar', op, v, v2, color | bg/ink, row, scale, barColor }. */
CMD.addCondFormat = (rule = {}) => {
  const gs = selTables(); if (!gs.length) { toast('Pilih tabel dulu'); return 0; }
  const r = cleanRule(rule);
  for (const g of gs) { if (r.col >= nCols(g.tbl)) continue; g.tbl.cond = [...(g.tbl.cond || []), clone(r)]; V12.rebuildTable(g); }
  M.commit('Format Bersyarat'); emit('selection'); R.request();
  return gs.length;
};
/** Removes the conditional formats of a column (all when col is null). */
CMD.clearCondFormat = (col = null) => {
  const gs = selTables(); if (!gs.length) { toast('Pilih tabel dulu'); return 0; }
  let n = 0;
  for (const g of gs) {
    const t = g.tbl, before = (t.cond || []).length;
    t.cond = col == null ? [] : (t.cond || []).filter((x) => x.col !== colArg(col));
    n += before - t.cond.length;
    if (!t.cond.length) delete t.cond;
    V12.rebuildTable(g);
  }
  M.commit('Hapus Format Bersyarat'); emit('selection'); R.request();
  return n;
};
const colOptions = (t) => Array.from({ length: nCols(t) }, (_, i) => [String(i), `${V13.colName(i)} · ${String(t.rows[0]?.[i] ?? '').slice(0, 24) || '(kosong)'}`]);
CMD.condFormatDialog = async () => {
  const g = needTable(); if (!g) return;
  const t = g.tbl;
  const r = await modal('Format Bersyarat', [
    { key: 'col', label: 'Kolom', type: 'select', value: String(t.cond?.[t.cond.length - 1]?.col ?? Math.min(1, nCols(t) - 1)), options: colOptions(t) },
    { key: 'kind', label: 'Jenis', type: 'select', value: 'rule', options: [['rule', 'Warnai bila memenuhi aturan'], ['scale', 'Skala warna (kecil → besar)'], ['bar', 'Batang data di sel']] },
    { key: 'op', label: 'Aturan', type: 'select', value: '>', options: OPS },
    { key: 'v', label: 'Nilai (N untuk terbesar/terkecil)', type: 'text', value: '' },
    { key: 'v2', label: 'Nilai 2 (untuk "di antara")', type: 'text', value: '' },
    { key: 'color', label: 'Warna', type: 'select', value: 'merah', options: Object.entries(COLORS).map(([k, c]) => [k, c.label]) },
    { key: 'row', label: 'Warnai seluruh baris', type: 'check', value: false },
    { key: 'scale', label: 'Skala warna', type: 'select', value: 'merah-hijau', options: Object.entries(SCALES).map(([k, s]) => [k, s.label]) },
    { key: 'clear', label: 'Hapus dulu format bersyarat kolom ini', type: 'check', value: false },
  ], 'Terapkan');
  if (!r) return;
  if (r.clear) CMD.clearCondFormat(+r.col);
  const rule = { col: +r.col, kind: r.kind };
  if (r.kind === 'rule') Object.assign(rule, { op: r.op, v: r.v, v2: r.v2, color: r.color, row: !!r.row });
  if (r.kind === 'scale') rule.scale = r.scale;
  CMD.addCondFormat(rule);
};

// ---------------------------------------------------------------- filter
/** Sets the filter of the selected table: a rule { col, op, v, v2 }, a list of them (all must hold) or null to show every row. */
CMD.setFilter = (rules = null, add = false) => {
  const g = needTable(); if (!g) return -1;
  const t = g.tbl, list = (rules == null ? [] : Array.isArray(rules) ? rules : [rules]).map((x) => { const o = cleanRule(x); delete o.kind; return o; });
  t.filter = add ? [...(t.filter || []), ...list] : list;
  if (!t.filter.length) delete t.filter;
  V12.rebuildTable(g); M.commit(t.filter ? 'Filter Baris' : 'Hapus Filter'); emit('selection'); R.request();
  const n = hiddenRows(t)?.size || 0;
  if (t.filter) toast(n ? `${n} baris disembunyikan` : 'Semua baris memenuhi filter');
  return n;
};
CMD.clearFilter = () => CMD.setFilter(null);
CMD.filterDialog = async () => {
  const g = needTable(); if (!g) return;
  const t = g.tbl, f = t.filter?.[0];
  const r = await modal('Filter Baris', [
    { key: 'col', label: 'Kolom', type: 'select', value: String(f?.col ?? 0), options: colOptions(t) },
    { key: 'op', label: 'Tampilkan baris yang', type: 'select', value: f?.op || 'contains', options: OPS },
    { key: 'v', label: 'Nilai', type: 'text', value: f?.v ?? '' },
    { key: 'v2', label: 'Nilai 2 (untuk "di antara")', type: 'text', value: f?.v2 ?? '' },
    { key: 'add', label: 'Tambahkan ke filter yang ada (semua harus terpenuhi)', type: 'check', value: false },
    { key: 'off', label: 'Hapus filter (tampilkan semua)', type: 'check', value: false },
  ], 'Terapkan');
  if (!r) return;
  if (r.off) CMD.clearFilter(); else CMD.setFilter({ col: +r.col, op: r.op, v: r.v, v2: r.v2 }, !!r.add);
};
// rules follow inserted / deleted columns
{
  const prev = V12.tableHooks.shift;
  V12.tableHooks.shift = (t, axis, at, d) => {
    prev?.(t, axis, at, d);
    if (axis !== 'c') return;
    for (const k of ['cond', 'filter']) {
      if (!Array.isArray(t[k])) continue;
      t[k] = t[k].filter((x) => !(d < 0 && x.col === at)).map((x) => ({ ...x, col: x.col >= at ? x.col + (d > 0 ? d : -1) : x.col }));
      if (!t[k].length) delete t[k];
    }
  };
}

// ================================================================ split across artboards / join
const PART_DROP = ['rows', 'cellStyle', 'merge', 'totalRow', 'filter', 'sig', 'xs', 'ys', 'w', 'h', 'sortBy', 'part', 'link'];
const abAt = (x, y) => S.doc.artboards.findIndex((a) => x >= a.x - 0.5 && x <= a.x + a.w + 0.5 && y >= a.y - 0.5 && y <= a.y + a.h + 0.5);
/**
 * Splits the selected table into parts that each repeat the header, one per artboard (auto: as many rows as fit
 * from the table's top to the artboard's bottom margin; opts.rows: a fixed number of body rows per part). Missing
 * artboards are added. Formulas become their values (a part cannot see the others); filtered-out rows are left out.
 */
CMD.splitTable = (opts = {}) => {
  const g = opts.g || needTable(); if (!g) return [];
  const t = g.tbl, hd = t.header ?? 1, nR = t.rows.length;
  const hid = hiddenRows(t) || new Set();
  const body = bodyRows(t, nR).filter((r) => !hid.has(r));
  if (body.length < 2) { if (!opts.quiet) toast('Baris terlalu sedikit untuk dipecah'); return []; }
  const ev = V13.evalGrid(t.rows);
  const totalVals = t.totalRow != null ? V13.evalGrid(t.rows.map((row, r) => (hid.has(r) ? row.map(() => '') : row)))[t.totalRow] : null;
  const m0 = V12.frameM(g), sy = Math.hypot(m0[2], m0[3]) || 1;
  const ys = Array.isArray(t.ys) && t.ys.length === nR + 1 ? t.ys : V12.buildTable(t).ys;
  const rh = (r) => (ys[r + 1] - ys[r]) * sy;
  const headH = ys[hd] * sy;
  let ab0 = abAt(m0[4], m0[5]); if (ab0 < 0) ab0 = S.abIndex || 0;
  const A0 = S.doc.artboards[ab0];
  const offX = m0[4] - A0.x, offY = m0[5] - A0.y, margin = Math.max(5 * MM, Math.min(30 * MM, offY));
  const items = [...body, ...(t.totalRow != null ? ['T'] : [])];
  const chunks = [];
  if (opts.rows > 0) {
    for (let i = 0; i < body.length; i += opts.rows) chunks.push(body.slice(i, i + opts.rows));
    if (t.totalRow != null) chunks[chunks.length - 1].push('T');
  } else {
    let cur = [], used = headH, k = 0;
    const avail = (k) => { const A = S.doc.artboards[ab0 + k] || A0; return A.h - offY - margin; };
    for (const it of items) {
      const hh = rh(it === 'T' ? t.totalRow : it);
      if (cur.length && used + hh > avail(k) + 0.01) { chunks.push(cur); cur = []; used = headH; k++; }
      cur.push(it); used += hh;
    }
    if (cur.length) chunks.push(cur);
    // a lone total row goes back with the rows it sums
    if (chunks.length > 1 && chunks[chunks.length - 1].length === 1 && chunks[chunks.length - 1][0] === 'T') { chunks.pop(); chunks[chunks.length - 1].push('T'); }
  }
  if (chunks.length < 2) { if (!opts.quiet) toast('Tabel sudah muat — tidak perlu dipecah'); return []; }
  const base = clone(t); for (const k of PART_DROP) delete base[k];
  base.colW = t.xs && t.xs.length > 1 ? t.xs.slice(1).map((x, i) => x - t.xs[i]) : V12.buildTable(t).colW;
  const pid = opts.pid || M.uid('tp'), parts = [];
  let added = 0;
  chunks.forEach((chunk, k) => {
    const rows = t.rows.slice(0, hd).map((r) => r.slice()), cs = {}, merge = [];
    for (const [key, st] of Object.entries(t.cellStyle || {})) { const [r] = key.split(',').map(Number); if (r < hd) cs[key] = clone(st); }
    for (const m of t.merge || []) if (m[2] < hd) merge.push(m.slice());
    let totalRow = null;
    for (const it of chunk) {
      const src = it === 'T' ? t.totalRow : it, ni = rows.length;
      rows.push(t.rows[src].map((raw, c) => (V13.isFormula(raw) ? String((it === 'T' ? totalVals : ev[src])[c] ?? '') : raw)));
      for (const [key, st] of Object.entries(t.cellStyle || {})) { const [r, c] = key.split(',').map(Number); if (r === src) cs[`${ni},${c}`] = clone(st); }
      for (const m of t.merge || []) if (m[0] === src && m[2] === src) merge.push([ni, m[1], ni, m[3]]);
      if (it === 'T') totalRow = ni;
    }
    const tbl = { ...clone(base), rows, cellStyle: cs, part: { id: pid, i: k, n: chunks.length } };
    if (merge.length) tbl.merge = merge;
    if (totalRow != null) tbl.totalRow = totalRow;
    let X = m0[4], Y = m0[5];
    if (k > 0) {
      while (!S.doc.artboards[ab0 + k]) {
        const last = S.doc.artboards[S.doc.artboards.length - 1];
        S.doc.artboards.push({ id: M.uid('ab'), name: `Artboard ${S.doc.artboards.length + 1}`, x: last.x + last.w + 20 * MM, y: last.y, w: A0.w, h: A0.h });
        added++;
      }
      const A = S.doc.artboards[ab0 + k]; X = A.x + offX; Y = A.y + offY;
    }
    const p = V12.newTable(tbl, [0, 0]);
    p.name = `${g.name || 'Tabel'} ${k + 1}/${chunks.length}`;
    V12.rebuildTable(p, [m0[0], m0[1], m0[2], m0[3], X, Y]);
    parts.push(p);
  });
  // 0.16: a linked table stays linked — the first part keeps the link and the whole table, so a refresh re-splits it
  if (g.link) { g.link.whole = clone(t); g.link.splitRows = opts.rows || 0; parts[0].link = g.link; }
  const loc = M.locate(g.id);
  if (loc) loc.arr.splice(loc.index, 1, ...parts); else { M.removeIds([g.id]); M.activeLayer().children.push(...parts); }
  if (opts.commit === false) return parts;
  S.sel = parts.map((p) => p.id);
  M.commit('Pecah Tabel'); if (added) emit('artboards'); emit('selection'); R.request();
  toast(`Tabel dipecah jadi ${parts.length} bagian${added ? `, ${added} artboard ditambah` : ''}`);
  return parts;
};
CMD.splitTableDialog = async () => {
  const g = needTable(); if (!g) return;
  const r = await modal('Pecah Tabel per Artboard', [
    { key: 'rows', label: 'Baris per bagian (0 = otomatis setinggi artboard)', type: 'text', value: '0' },
  ], 'Pecah');
  if (r) CMD.splitTable({ rows: Math.max(0, parseInt(r.rows, 10) || 0) });
};
/** Joins the selected tables (parts of a split, or tables with the same columns) into one, at the first one's place. */
CMD.joinTables = () => {
  let gs = selTables();
  if (gs.length < 2) { toast('Pilih dua tabel atau lebih'); return null; }
  const samePart = gs.every((g) => g.tbl.part && g.tbl.part.id === gs[0].tbl.part?.id);
  gs = gs.slice().sort((a, b) => (samePart ? a.tbl.part.i - b.tbl.part.i : V12.frameM(a)[5] - V12.frameM(b)[5] || V12.frameM(a)[4] - V12.frameM(b)[4]));
  const t0 = gs[0].tbl, hd = t0.header ?? 1;
  const rows = t0.rows.slice(0, hd).map((r) => r.slice()), cs = {}, merge = [];
  for (const [key, st] of Object.entries(t0.cellStyle || {})) if (+key.split(',')[0] < hd) cs[key] = clone(st);
  for (const m of t0.merge || []) if (m[2] < hd) merge.push(m.slice());
  let hadTotal = false;
  for (const g of gs) {
    const t = g.tbl, h0 = t.header ?? 1;
    if (t.totalRow != null) hadTotal = true;
    for (let r = h0; r < t.rows.length; r++) {
      if (r === t.totalRow) continue;
      const ni = rows.length;
      rows.push(t.rows[r].slice());
      for (const [key, st] of Object.entries(t.cellStyle || {})) { const [rr, c] = key.split(',').map(Number); if (rr === r) cs[`${ni},${c}`] = clone(st); }
      for (const m of t.merge || []) if (m[0] === r && m[2] === r) merge.push([ni, m[1], ni, m[3]]);
    }
  }
  const tbl = clone(t0); for (const k of PART_DROP) delete tbl[k];
  Object.assign(tbl, { rows, cellStyle: cs }); if (merge.length) tbl.merge = merge;
  const L = gs.map((g) => g.link).find((l) => l && l.whole);
  let tblJ = tbl; if (L) { tblJ = clone(L.whole); delete L.whole; delete L.splitRows; hadTotal = false; }
  const m0 = V12.frameM(gs[0]);
  const j = V12.newTable(tblJ, [0, 0]);
  if (L) j.link = L;
  j.name = String(gs[0].name || 'Tabel').replace(/\s+\d+\/\d+$/, '');
  V12.rebuildTable(j, m0);
  const loc = M.locate(gs[0].id);
  M.removeIds(gs.slice(1).map((g) => g.id));
  const loc2 = M.locate(gs[0].id) || loc;
  if (loc2) loc2.arr.splice(loc2.index, 1, j); else M.activeLayer().children.push(j);
  S.sel = [j.id];
  if (hadTotal) CMD.tableTotalRow(true); else { M.commit('Gabung Tabel'); emit('selection'); R.request(); }
  return j;
};

// ================================================================ export
/** CSV text of what the table shows (filtered rows left out); sep ';' by default (Excel Indonesia), UTF-8 BOM. */
export function tableToCsv(t, sep = ';') {
  const tt = V12.tableOpts(t); tt.__export = true;
  const vals = V12.shownGrid(tt.rows, tt), hid = hiddenRows(tt) || new Set();
  const q = (s) => { const str = String(s ?? ''); return /["\n\r]/.test(str) || str.includes(sep) ? '"' + str.replace(/"/g, '""') + '"' : str; };
  return '﻿' + vals.filter((_, r) => !hid.has(r)).map((row) => row.map(q).join(sep)).join('\r\n') + '\r\n';
}
const FN_X = { SUM: 'SUM', JUMLAH: 'SUM', AVERAGE: 'AVERAGE', AVG: 'AVERAGE', RATA: 'AVERAGE', RATARATA: 'AVERAGE', RATA2: 'AVERAGE', MIN: 'MIN', MAX: 'MAX', COUNT: 'COUNT', HITUNG: 'COUNT', ROUND: 'ROUND', BULATKAN: 'ROUND', ABS: 'ABS', IF: 'IF', JIKA: 'IF' };
/** Excel (English, comma-separated) formula text for one of ours, without the "="; null when it cannot be translated. */
export function toExcelFormula(f) {
  if (!V13.isFormula(f)) return null;
  const src = f.slice(1), parts = src.split('"');
  if (parts.length % 2 === 0) return null;
  const semi = parts.some((p, i) => i % 2 === 0 && p.includes(';'));
  const decComma = semi || !src.includes('(');
  let ok = true;
  for (let i = 0; i < parts.length; i += 2) {
    let p = parts[i].replace(/([A-Za-z_][A-Za-z0-9_.]*)\s*\(/g, (all, name) => { const e = FN_X[name.toUpperCase()]; if (!e) ok = false; return (e || name) + '('; });
    if (decComma) p = p.replace(/(\d),(\d)/g, '$1.$2');
    if (semi) p = p.replace(/;/g, ',');
    parts[i] = p.replace(/\$/g, '$');
  }
  return ok ? parts.join('"') : null;
}
const CRC = (() => { const tb = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; tb[n] = c >>> 0; } return tb; })();
export const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** Uncompressed ("stored") zip of [{ name, data: string | Uint8Array }]. */
export function zipStore(entries) {
  const enc = new TextEncoder(), out = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name), data = typeof e.data === 'string' ? enc.encode(e.data) : e.data, crc = crc32(data);
    const l = new DataView(new ArrayBuffer(30));
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 0, true);
    l.setUint16(10, 0, true); l.setUint16(12, 0x21, true); l.setUint32(14, crc, true); l.setUint32(18, data.length, true); l.setUint32(22, data.length, true);
    l.setUint16(26, name.length, true); l.setUint16(28, 0, true);
    out.push(new Uint8Array(l.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, 0, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, a) => s + a.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...out, ...central, new Uint8Array(end.buffer)], buf = new Uint8Array(all.reduce((s, a) => s + a.length, 0));
  let p = 0; for (const a of all) { buf.set(a, p); p += a.length; }
  return buf;
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const argb = (c) => 'FF' + toHex(hex(c)).slice(1).toUpperCase();
const zeros = (d) => (d > 0 ? '.' + '0'.repeat(d) : '');
/** Excel number format code for a column format (null = General). */
function numFmtCode(f) {
  if (!f || !f.kind || f.kind === 'auto' || f.kind === 'text') return null;
  const d = Math.max(0, Math.min(6, f.dec ?? (f.kind === 'num' ? 2 : 0)));
  if (f.kind === 'rp') return `"Rp "#,##0${zeros(d)}`;
  if (f.kind === 'num') return `#,##0${zeros(d)}`;
  if (f.kind === 'pct') return `0${zeros(d)}"%"`;
  if (f.kind === 'pct100') return `0${zeros(d)}%`;
  if (f.kind === 'date') return 'dd/mm/yyyy';
  if (f.kind === 'date2') return 'd mmmm yyyy';
  return null;
}
const sheetName = (s) => (String(s || 'Tabel').replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Tabel');
/** Shared style tables for a workbook (number formats, fonts, fills, cell formats). */
function xlsxStyles() {
  const st = { fmts: [], fonts: ['<font><sz val="11"/><name val="Calibri"/></font>'], fills: ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], xfs: ['0|0|0'] };
  const idx = (arr, x) => { let i = arr.indexOf(x); if (i < 0) { arr.push(x); i = arr.length - 1; } return i; };
  st.fmtId = (code) => (code ? 164 + idx(st.fmts, code) : 0);
  st.fontOf = (xml) => idx(st.fonts, xml);
  st.fillOf = (xml) => idx(st.fills, xml);
  st.xfOf = (nf, font, fill) => idx(st.xfs, `${nf}|${font}|${fill}`);
  return st;
}
function stylesXml(st) {
  const { fmts, fonts, fills, xfs } = st;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${fmts.length ? `<numFmts count="${fmts.length}">${fmts.map((c, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(c)}"/>`).join('')}</numFmts>` : ''}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.map((k) => { const [nf, fo, fi] = k.split('|'); return `<xf numFmtId="${nf}" fontId="${fo}" fillId="${fi}" borderId="0" xfId="0"${+nf ? ' applyNumberFormat="1"' : ''}${+fo ? ' applyFont="1"' : ''}${+fi ? ' applyFill="1"' : ''}/>`; }).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}
/** Worksheet XML of one table (styles go into the shared `st`). */
function sheetXml(tIn, st) {
  const t = V12.tableOpts(tIn), rows = t.rows, nR = rows.length, nC = nCols(t), hd = t.header ?? 1;
  const ev0 = V13.evalGrid(rows), hid = hiddenRows(t) || new Set();
  // with a filter the total row sums only what is visible: SUBTOTAL(109, …) does the same in Excel
  const evF = hid.size && t.totalRow != null ? V13.evalGrid(rows.map((row, r) => (hid.has(r) ? row.map(() => '') : row))) : null;
  const ev = evF ? ev0.map((row, r) => (r === t.totalRow ? evF[r] : row)) : ev0;
  const SUBT = { SUM: 109, AVERAGE: 101, COUNT: 102, MIN: 105, MAX: 104 };
  const { fmtId, xfOf } = st;
  const fHead = st.fontOf(`<font><b/><sz val="11"/><color rgb="${argb(t.headFill ? t.headInk || '#ffffff' : '#1d1d1f')}"/><name val="Calibri"/></font>`), fBold = st.fontOf('<font><b/><sz val="11"/><name val="Calibri"/></font>');
  const fillHead = t.headFill ? st.fillOf(`<fill><patternFill patternType="solid"><fgColor rgb="${argb(t.headFill)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
  const num = (s) => { const str = String(s ?? '').trim(); return V12.isNum(str) ? V12.parseNum(str) : NaN; };
  const xmlRows = [];
  for (let r = 0; r < nR; r++) {
    const cells = [], head = r < hd, total = r === t.totalRow;
    for (let c = 0; c < nC; c++) {
      const raw = String(rows[r][c] ?? ''); if (!raw) continue;
      const ref = V13.colName(c) + (r + 1), f = head ? null : t.fmt?.[c];
      const s = head ? xfOf(0, fHead, fillHead) : xfOf(fmtId(numFmtCode(f)), total ? fBold : 0, 0);
      const sa = s ? ` s="${s}"` : '';
      if (!head && V13.isFormula(raw)) {
        let xf = toExcelFormula(raw); const v = ev[r][c], n = num(v);
        if (xf && evF && total) xf = xf.replace(/^(SUM|AVERAGE|COUNT|MIN|MAX)\(([A-Z]+\$?\d+:\$?[A-Z]+\$?\d+)\)$/, (a, fn, rg) => `SUBTOTAL(${SUBT[fn]},${rg})`);
        if (xf) {
          if (Number.isFinite(n)) cells.push(`<c r="${ref}"${sa}><f>${esc(xf)}</f><v>${n}</v></c>`);
          else if (String(v)[0] === '#') cells.push(`<c r="${ref}"${sa}><f>${esc(xf)}</f></c>`);
          else cells.push(`<c r="${ref}"${sa} t="str"><f>${esc(xf)}</f><v>${esc(v)}</v></c>`);
          continue;
        }
        if (Number.isFinite(n)) { cells.push(`<c r="${ref}"${sa}><v>${n}</v></c>`); continue; }
        cells.push(`<c r="${ref}"${sa} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`);
        continue;
      }
      if (!head && /^date/.test(f?.kind || '')) { const d = V14.toDate(raw); if (d) { cells.push(`<c r="${ref}"${sa}><v>${d.serial}</v></c>`); continue; } }
      let n = head || f?.kind === 'text' || /^0\d/.test(raw.trim()) ? NaN : num(raw);
      if (Number.isFinite(n) && f?.kind === 'pct100' && /%/.test(raw)) n /= 100;
      if (Number.isFinite(n)) cells.push(`<c r="${ref}"${sa}><v>${n}</v></c>`);
      else cells.push(`<c r="${ref}"${sa} t="inlineStr"><is><t xml:space="preserve">${esc(raw)}</t></is></c>`);
    }
    xmlRows.push(`<row r="${r + 1}"${hid.has(r) ? ' hidden="1"' : ''}>${cells.join('')}</row>`);
  }
  const widths = t.xs && t.xs.length === nC + 1 ? t.xs.slice(1).map((x, i) => x - t.xs[i]) : V12.buildTable(t).colW;
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(6, Math.round((w / 5.25) * (11 / Math.max(6, t.size)) * 10) / 10)}" customWidth="1"/>`).join('');
  const merges = V12.mergesOf(t, nR, nC);
  const mergeXml = merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${V13.colName(m[1])}${m[0] + 1}:${V13.colName(m[3])}${m[2] + 1}"/>`).join('')}</mergeCells>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">${hd ? `<pane ySplit="${hd}" topLeftCell="A${hd + 1}" activePane="bottomLeft" state="frozen"/>` : ''}</sheetView></sheetViews><cols>${cols}</cols><sheetData>${xmlRows.join('')}</sheetData>${mergeXml}</worksheet>`;
}
/** A real .xlsx with one sheet per table: list = [{ t, name }]. Numbers stay numbers, formulas become Excel formulas. */
export function tablesToXlsx(list) {
  const st = xlsxStyles(), used = new Set();
  const sheets = list.map(({ t, name }) => {
    const base = sheetName(name); let sn = base, k = 2;
    while (used.has(sn.toLowerCase())) { const suf = ` (${k++})`; sn = base.slice(0, 31 - suf.length) + suf; }
    used.add(sn.toLowerCase());
    return { name: sn, xml: sheetXml(t, st) };
  });
  const N = sheets.length;
  const over = sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  const rels = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
  return zipStore([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + over + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((x, i) => `<sheet name="${esc(x.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels + `<Relationship Id="rId${N + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${N + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>` },
    ...sheets.map((x, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: x.xml })),
    { name: 'xl/styles.xml', data: stylesXml(st) },
    { name: 'xl/sharedStrings.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="0" uniqueCount="0"/>' },
  ]);
}
/** A real .xlsx (one sheet) of the table: numbers as numbers, formulas translated to Excel, formats, merges, widths, filtered rows hidden. */
export function tableToXlsx(tIn, name = 'Tabel') { return tablesToXlsx([{ t: tIn, name }]); }
const docBase = () => String(S.name || 'Tabel').replace(/\.[a-z]+$/i, '');
/** Saves the selected table as 'xlsx' | 'csv' (semicolon) | 'csv,' (comma) through the save dialog. */
CMD.exportTable = async (kind = 'xlsx') => {
  const g = needTable(); if (!g) return null;
  const nm = String(g.name || 'Tabel').trim() || 'Tabel';
  const xlsx = kind === 'xlsx';
  const data = xlsx ? tableToXlsx(g.tbl, nm) : new TextEncoder().encode(tableToCsv(g.tbl, kind === 'csv,' ? ',' : ';'));
  const r = await window.bla.exportFile({ defaultPath: `${docBase()}-${nm}.${xlsx ? 'xlsx' : 'csv'}`, filters: [xlsx ? { name: 'Excel', extensions: ['xlsx'] } : { name: 'CSV', extensions: ['csv'] }], data });
  if (r && r.path) toast('Tabel diekspor: ' + V13.baseName(r.path));
  return r;
};
CMD.exportTableDialog = async () => {
  const g = needTable(); if (!g) return;
  const r = await modal('Ekspor Tabel', [{ key: 'kind', label: 'Format', type: 'select', value: 'xlsx', options: [['xlsx', 'Excel (.xlsx) — rumus & format ikut'], ['csv', 'CSV titik koma (Excel Indonesia)'], ['csv,', 'CSV koma']] }], 'Ekspor…');
  if (r) await CMD.exportTable(r.kind);
};

// ================================================================ panel
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (!t) return;
    const tb = t.tbl, n = hiddenRows(tb)?.size || 0;
    const row = h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Format Bersyarat…', () => CMD.condFormatDialog(), 'Warna sel menurut nilai, skala warna, batang data'),
      btn(tb.filter ? `Filter (${n} sembunyi)…` : 'Filter…', () => CMD.filterDialog(), 'Tampilkan hanya baris yang memenuhi syarat'),
      btn('Pecah ke Artboard…', () => CMD.splitTableDialog(), 'Tabel panjang dipecah per artboard, kepala tabel berulang'),
      btn('Ekspor…', () => CMD.exportTableDialog(), 'Simpan tabel sebagai Excel (.xlsx) atau CSV'));
    if (tb.filter) row.append(btn('Hapus Filter', () => CMD.clearFilter(), 'Tampilkan semua baris'));
    if (tb.cond) row.append(btn('Hapus Format Bersyarat', () => CMD.clearCondFormat(), 'Hapus semua format bersyarat tabel ini'));
    if (tb.part) row.append(btn('Gabung Bagian', () => { S.sel = []; M.walk(S.doc, (o) => { if (V12.isTable(o) && o.tbl.part?.id === tb.part.id) { S.sel.push(o.id); return false; } }); CMD.joinTables(); }, 'Satukan lagi bagian tabel yang dipecah'));
    b.append(row);
  };
}
