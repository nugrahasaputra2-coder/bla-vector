// v0.14: table finishing. Column formats (Rp, %, fixed decimals, dates — also dates from Excel styles), ready-made
// table styles, merged cells (one background / text across the span, inner lines skipped) and row sorting whose
// formula refs follow the moved rows.
import * as R from './render.js';
import * as M from './model.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';
import * as V13 from './v13.js';

const toast = (m) => emit('toast', m);
const nCols = (t) => Math.max(1, ...t.rows.map((r) => r.length));
const selTables = () => S.sel.map(M.get).filter(V12.isTable);
const needTable = () => { const g = selTables()[0]; if (!g) toast('Pilih tabel dulu'); return g || null; };
const colArg = (c) => (typeof c === 'string' && /^[A-Z]{1,3}$/i.test(c) ? V13.colIndex(c) : +c | 0);

// ================================================================ formats
export const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
export const FORMATS = [['auto', 'Otomatis'], ['num', 'Angka, desimal tetap'], ['rp', 'Rupiah (Rp 1.500.000)'], ['pct', 'Persen (12 → 12%)'], ['pct100', 'Persen ×100 (0,12 → 12%)'], ['date', 'Tanggal 05/01/2026'], ['date2', 'Tanggal 5 Januari 2026'], ['text', 'Teks (rata kiri)']];
const EPOCH = Date.UTC(1899, 11, 30);
/** { d, m, y, serial } from dd/mm/yyyy, yyyy-mm-dd or an Excel serial day; null when it is not a date. */
export function toDate(s) {
  const str = String(s ?? '').trim(); if (!str) return null;
  let d, m, y, q;
  if ((q = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) [y, m, d] = [+q[1], +q[2], +q[3]];
  else if ((q = str.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) [d, m, y] = [+q[1], +q[2], q[3].length === 2 ? 2000 + +q[3] : +q[3]];
  else if (V12.isNum(str)) {
    const n = V12.parseNum(str); if (!(n >= 1 && n < 2958466)) return null;
    const dt = new Date(EPOCH + Math.round(n) * 86400000);
    return { d: dt.getUTCDate(), m: dt.getUTCMonth() + 1, y: dt.getUTCFullYear(), serial: Math.round(n) };
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { d, m, y, serial: Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 86400000) };
}
const fixed = (n, dec) => n.toLocaleString('id-ID', { minimumFractionDigits: dec, maximumFractionDigits: dec });
/** One shown value in a column format { kind, dec }. Errors, blanks and non-numbers stay as they are. */
export function formatValue(s, f) {
  const str = String(s ?? '');
  if (!f || !f.kind || f.kind === 'auto' || f.kind === 'text' || !str.trim() || str[0] === '#') return str;
  if (f.kind === 'date' || f.kind === 'date2') {
    const d = toDate(str); if (!d) return str;
    const p = (x) => String(x).padStart(2, '0');
    return f.kind === 'date' ? `${p(d.d)}/${p(d.m)}/${d.y}` : `${d.d} ${MONTHS[d.m - 1]} ${d.y}`;
  }
  if (!V12.isNum(str)) return str;
  let n = V12.parseNum(str);
  const dec = Math.max(0, Math.min(6, f.dec ?? (f.kind === 'num' ? 2 : 0)));
  if (f.kind === 'num') return fixed(n, dec);
  if (f.kind === 'rp') return (n < 0 ? '-' : '') + 'Rp ' + fixed(Math.abs(n), dec);
  if (f.kind === 'pct') return fixed(n, dec) + '%';
  if (f.kind === 'pct100') { if (/%/.test(str)) n /= 100; return fixed(n * 100, dec) + '%'; }
  return str;
}
/** Applies the column formats of table `t` to a shown grid (body rows only). */
export function formatGrid(vals, t) {
  const fmt = t?.fmt; if (!Array.isArray(fmt) || !fmt.some((f) => f && f.kind && f.kind !== 'auto')) return vals;
  const hd = t.header ?? 1;
  return vals.map((row, r) => (r < hd ? row : row.map((s, c) => formatValue(s, fmt[c]))));
}
{
  const prev = V12.tableHooks.values;
  V12.tableHooks.values = (rows, t) => formatGrid(prev ? prev(rows, t) : rows, t);
}
/** Sets the format of one column (index or letter) of the selected tables: fmt = 'rp' | { kind, dec }. */
CMD.setColFormat = (col, fmt) => {
  const gs = selTables(); if (!gs.length) { toast('Pilih tabel dulu'); return 0; }
  const c = colArg(col), f = typeof fmt === 'string' ? { kind: fmt } : { ...(fmt || {}) };
  for (const g of gs) {
    const t = g.tbl, n = nCols(t);
    if (c < 0 || c >= n) continue;
    t.fmt = Array.from({ length: n }, (_, i) => t.fmt?.[i] ?? null);
    t.fmt[c] = !f.kind || f.kind === 'auto' ? null : { kind: f.kind, ...(f.dec != null && f.dec !== '' ? { dec: +f.dec } : {}) };
    if (!t.fmt.some(Boolean)) delete t.fmt;
    V12.rebuildTable(g);
  }
  M.commit('Format Kolom'); emit('selection'); R.request();
  return gs.length;
};
const colOptions = (t) => Array.from({ length: nCols(t) }, (_, i) => [String(i), `${V13.colName(i)} · ${String(t.rows[0]?.[i] ?? '').slice(0, 24) || '(kosong)'}`]);
CMD.colFormatDialog = async () => {
  const g = needTable(); if (!g) return;
  const t = g.tbl;
  const r = await modal('Format Kolom', [
    { key: 'col', label: 'Kolom', type: 'select', value: '0', options: colOptions(t) },
    { key: 'kind', label: 'Format', type: 'select', value: t.fmt?.[0]?.kind || 'auto', options: FORMATS },
    { key: 'dec', label: 'Desimal (kosong = bawaan)', type: 'text', value: '' },
  ], 'Terapkan');
  if (r) CMD.setColFormat(+r.col, { kind: r.kind, dec: String(r.dec).trim() === '' ? null : +r.dec });
};

// ================================================================ ready-made styles
export const TABLE_STYLES = {
  biru: { label: 'Biru', headFill: '#2b3a4a', headInk: '#ffffff', zebraFill: '#f1f4f8', bodyFill: null, ink: '#1d1d1f', line: '#aeb7c1', border: 'grid', zebra: true, totalFill: '#e3e9f0' },
  abu: { label: 'Abu', headFill: '#5f6670', headInk: '#ffffff', zebraFill: '#f3f3f4', bodyFill: null, ink: '#1d1d1f', line: '#c6c8cc', border: 'grid', zebra: true, totalFill: '#e4e5e8' },
  hijau: { label: 'Hijau', headFill: '#2f7d4f', headInk: '#ffffff', zebraFill: '#eaf5ee', bodyFill: null, ink: '#1d1d1f', line: '#a9cdb6', border: 'rows', zebra: true, totalFill: '#d3eadb' },
  oranye: { label: 'Oranye', headFill: '#d9772b', headInk: '#ffffff', zebraFill: '#fdf1e6', bodyFill: null, ink: '#1d1d1f', line: '#e8c3a2', border: 'rows', zebra: true, totalFill: '#fadcc0' },
  gelap: { label: 'Gelap', headFill: '#0f1720', headInk: '#ffd166', zebraFill: '#27323d', bodyFill: '#1f2933', ink: '#e6e9ee', line: '#3a4754', border: 'grid', zebra: true, totalFill: '#0f1720', totalInk: '#ffd166' },
  minimal: { label: 'Minimal', headFill: null, headInk: '#1d1d1f', zebraFill: '#f5f5f5', bodyFill: null, ink: '#1d1d1f', line: '#1d1d1f', border: 'outer', zebra: false, totalFill: '#f0f0f0' },
  garis: { label: 'Garis', headFill: null, headInk: '#1d1d1f', zebraFill: '#f5f5f5', bodyFill: null, ink: '#1d1d1f', line: '#aeb7c1', border: 'rows', zebra: false, totalFill: null },
};
const STYLE_KEYS = ['headFill', 'headInk', 'zebraFill', 'bodyFill', 'ink', 'line', 'border', 'zebra', 'totalFill', 'totalInk'];
/** Applies a ready-made style (TABLE_STYLES key) to the selected tables; the total row follows it. */
CMD.tableStyle = (name = 'biru') => {
  const st = TABLE_STYLES[String(name).toLowerCase()]; if (!st) { toast('Gaya tidak dikenal'); return 0; }
  const gs = selTables(); if (!gs.length) { toast('Pilih tabel dulu'); return 0; }
  for (const g of gs) {
    const t = g.tbl;
    for (const k of STYLE_KEYS) t[k] = st[k] ?? null;
    t.style = String(name).toLowerCase();
    if (t.totalRow != null) for (const [k, s] of Object.entries(t.cellStyle || {})) if (+k.split(',')[0] === t.totalRow) { if (st.totalFill) s.bg = st.totalFill; else delete s.bg; if (st.totalInk) s.fill = st.totalInk; else delete s.fill; }
    V12.rebuildTable(g);
  }
  M.commit('Gaya Tabel'); emit('selection'); R.request();
  return gs.length;
};
CMD.tableStyleDialog = async () => {
  const g = needTable(); if (!g) return;
  const r = await modal('Gaya Tabel', [{ key: 'name', label: 'Gaya', type: 'select', value: g.tbl.style || 'biru', options: Object.entries(TABLE_STYLES).map(([k, s]) => [k, s.label]) }], 'Terapkan');
  if (r) CMD.tableStyle(r.name);
};

// ================================================================ merged cells
/** [r0, c0, r1, c1] from 'A1:C2', 'B3' or an array. */
export function rangeOf(x) {
  if (Array.isArray(x)) return x.length >= 4 ? x.slice(0, 4).map(Number) : null;
  const [a, b] = String(x || '').toUpperCase().replace(/\$/g, '').split(':');
  const p = V13.parseRef(a.trim()), q = b ? V13.parseRef(b.trim()) : p;
  if (!p || !q) return null;
  return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
}
const hits = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
/** Merges a range of the selected table; the first non-empty value becomes the merged cell's text. */
CMD.mergeCells = (range) => {
  const g = needTable(); if (!g) return false;
  const t = g.tbl, nR = t.rows.length, nC = nCols(t), m = rangeOf(range);
  if (!m) { toast('Rentang tidak valid — contoh A1:C1'); return false; }
  m[2] = Math.min(m[2], nR - 1); m[3] = Math.min(m[3], nC - 1);
  if (m[0] > m[2] || m[1] > m[3] || (m[0] === m[2] && m[1] === m[3])) { toast('Pilih lebih dari satu sel'); return false; }
  t.merge = (t.merge || []).filter((x) => !hits(x, m));
  let keep = '';
  for (let r = m[0]; r <= m[2] && !keep; r++) for (let c = m[1]; c <= m[3]; c++) if (String(t.rows[r]?.[c] ?? '').trim()) { keep = t.rows[r][c]; break; }
  for (let r = m[0]; r <= m[2]; r++) for (let c = m[1]; c <= m[3]; c++) {
    if (r === m[0] && c === m[1]) continue;
    if (t.rows[r]) t.rows[r][c] = '';
    delete t.cellStyle?.[`${r},${c}`];
  }
  t.rows[m[0]][m[1]] = keep;
  t.merge.push(m);
  V12.rebuildTable(g); M.commit('Gabung Sel'); emit('selection'); R.request();
  return true;
};
/** Splits the merges touching `range` (all of them when empty). */
CMD.unmergeCells = (range = null) => {
  const g = needTable(); if (!g) return 0;
  const t = g.tbl, m = range ? rangeOf(range) : null, before = (t.merge || []).length;
  t.merge = m ? (t.merge || []).filter((x) => !hits(x, m)) : [];
  const n = before - t.merge.length;
  if (!t.merge.length) delete t.merge;
  V12.rebuildTable(g); M.commit('Lepas Gabung Sel'); emit('selection'); R.request();
  return n;
};
CMD.mergeDialog = async () => {
  const g = needTable(); if (!g) return;
  const t = g.tbl;
  const r = await modal('Gabung Sel', [
    { key: 'range', label: 'Rentang (mis. A1:C1)', type: 'text', value: `A1:${V13.colName(nCols(t) - 1)}1` },
    { key: 'split', label: 'Lepas gabungan di rentang ini', type: 'check', value: false },
  ], 'OK');
  if (!r) return;
  if (r.split) CMD.unmergeCells(r.range); else CMD.mergeCells(r.range);
};
// merges and formats follow inserted / deleted rows and columns
{
  const prev = V12.tableHooks.shift;
  V12.tableHooks.shift = (t, axis, at, d) => {
    prev?.(t, axis, at, d);
    if (t.merge) {
      const out = [];
      for (const m of t.merge) {
        const [i0, i1] = axis === 'r' ? [0, 2] : [1, 3];
        let s = m[i0], e = m[i1];
        if (d > 0) { if (s >= at) s += d; if (e >= at) e += d; }
        else { if (s === at && e === at) continue; if (e >= at) e -= 1; if (s > at) s -= 1; }
        const n = m.slice(); n[i0] = s; n[i1] = e;
        if (n[0] === n[2] && n[1] === n[3]) continue;
        out.push(n);
      }
      t.merge = out;
    }
    if (axis === 'c' && Array.isArray(t.fmt)) { if (d > 0) t.fmt.splice(at, 0, null); else t.fmt.splice(at, 1); }
  };
}

// ================================================================ sorting
const REF_RX = /(?<![\w$"])(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![\w(])/gi;
/** Single-cell refs to a moved row follow it (map: old row → new row); ranges stay. */
export function remapRows(f, map) {
  if (!V13.isFormula(f)) return f;
  const parts = f.split('"');
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(REF_RX, (all, d1, c1, d2, r1, d3, c2) => {
      if (c2 != null) return all;
      const r = +r1 - 1;
      return map.has(r) ? d1 + c1 + d2 + (map.get(r) + 1) : all;
    });
  }
  return parts.join('"');
}
/** Sorts the body rows of the selected table by a column (header and total row stay). */
CMD.tableSort = (col = 0, desc = false) => {
  const g = needTable(); if (!g) return false;
  const t = g.tbl, c = colArg(col), hd = t.header ?? 1;
  const slots = []; for (let r = hd; r < t.rows.length; r++) if (r !== t.totalRow) slots.push(r);
  if (slots.length < 2) return false;
  const inBody = new Set(slots);
  if ((t.merge || []).some((m) => m[2] > m[0] && [...Array(m[2] - m[0] + 1)].some((_, i) => inBody.has(m[0] + i)))) { toast('Lepas gabung sel yang melintang baris dulu'); return false; }
  const vals = V13.evalGrid(t.rows), isDate = /^date/.test(t.fmt?.[c]?.kind || '');
  const key = (r) => {
    const s = String(vals[r]?.[c] ?? '').trim();
    if (!s) return { e: 1 };
    if (isDate) { const d = toDate(s); if (d) return { n: d.serial }; }
    if (V12.isNum(s)) return { n: V12.parseNum(s) };
    const d = toDate(s); if (d && /[/-]/.test(s)) return { n: d.serial };
    return { s };
  };
  const cmp = (a, b) => {
    if (a.e || b.e) return (a.e ? 1 : 0) - (b.e ? 1 : 0);
    if (a.n != null && b.n != null) return a.n - b.n;
    if (a.n != null) return -1; if (b.n != null) return 1;
    return a.s.localeCompare(b.s, 'id', { numeric: true, sensitivity: 'base' });
  };
  const keyed = slots.map((r) => ({ r, k: key(r) }));
  keyed.sort((a, b) => { const e = a.k.e || b.k.e; const v = cmp(a.k, b.k); return (desc && !e ? -v : v) || a.r - b.r; });
  const map = new Map(); keyed.forEach((x, i) => map.set(x.r, slots[i]));
  const rows = t.rows.slice();
  for (const [o, n] of map) rows[n] = t.rows[o];
  t.rows = rows.map((row) => row.map((s) => remapRows(s, map)));
  const cs = {};
  for (const [k, s] of Object.entries(t.cellStyle || {})) { const [r, cc] = k.split(',').map(Number); cs[`${map.has(r) ? map.get(r) : r},${cc}`] = s; }
  t.cellStyle = cs;
  if (t.merge) t.merge = t.merge.map((m) => (map.has(m[0]) ? [map.get(m[0]), m[1], map.get(m[0]), m[3]] : m));
  t.sortBy = { col: c, desc: !!desc };
  V12.rebuildTable(g); M.commit('Urutkan Baris'); emit('selection'); R.request();
  return true;
};
CMD.sortDialog = async () => {
  const g = needTable(); if (!g) return;
  const t = g.tbl;
  const r = await modal('Urutkan Baris', [
    { key: 'col', label: 'Menurut kolom', type: 'select', value: String(t.sortBy?.col ?? 0), options: colOptions(t) },
    { key: 'desc', label: 'Besar → kecil (Z → A)', type: 'check', value: !!t.sortBy?.desc },
  ], 'Urutkan');
  if (r) CMD.tableSort(+r.col, r.desc);
};

// ================================================================ panel
{
  const prev = V12.tableHooks.panel;
  V12.tableHooks.panel = (b, t, c, btn) => {
    prev?.(b, t, c, btn);
    if (!t) return;
    const sw = h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px', alignItems: 'center' } }, h('span', { class: 'muted', style: { fontSize: '11px' } }, 'Gaya'));
    for (const [k, st] of Object.entries(TABLE_STYLES)) {
      const e = btn('', () => CMD.tableStyle(k), st.label);
      Object.assign(e.style, { width: '22px', height: '16px', padding: '0', background: `linear-gradient(${st.headFill || '#ffffff'} 0 40%, ${st.bodyFill || st.zebraFill || '#ffffff'} 40%)`, border: `1px solid ${st.line}`, outline: t.tbl.style === k ? '2px solid #2f6fdd' : 'none' });
      sw.append(e);
    }
    b.append(sw, h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('Format Kolom…', () => CMD.colFormatDialog(), 'Rp, %, desimal tetap, tanggal'),
      btn('Gabung Sel…', () => CMD.mergeDialog(), 'Gabungkan rentang sel, mis. A1:C1'),
      btn('Urutkan…', () => CMD.sortDialog(), 'Urutkan baris badan tabel; rumus ikut')));
  };
}
