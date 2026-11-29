// v0.12: tables and data charts made of plain vector objects (so render / SVG / PDF / DXF export just work).
// A table or chart is a group with its data (g.tbl / g.chart) and an invisible frame child: the frame's corners give
// the group's current transform, so a moved / scaled / rotated table rebuilds in place.
// Tables: double-click a cell to type (empty cells too), columns fit their text, numbers align right, header / zebra /
// grid styles, per-cell colours survive rebuilds, add / delete rows and columns, paste from Excel, CSV import.
// Charts: bar, horizontal bar, stacked, line, area, pie, donut from pasted data (or from a selected table),
// nice axis ticks, legend, value labels, Indonesian number format.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, addPanel, modal } from './ui.js';
import { measure } from './text.js';
import { TOOLS, startTextEdit } from './tools.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const clone = (x) => JSON.parse(JSON.stringify(x));
const font = () => S.settings?.font || 'Segoe UI';
export const PALETTE = ['#1f6fd1', '#f08a24', '#2ea862', '#d64545', '#8a5cd1', '#20a7b5', '#c9a227', '#7a7f87', '#e377c2', '#5b8c3a'];

// ================================================================ data parsing / formatting
/** Number from Indonesian or English notation: "1.234.567", "1.234,5", "12,5", "1,234.5", "Rp 2.500", "35%". NaN if none. */
export function parseNum(s) {
  if (typeof s === 'number') return s;
  let t = String(s ?? '').trim().replace(/^rp\.?\s*/i, '').replace(/[%\s ]/g, '');
  if (!t) return NaN;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  const dot = t.lastIndexOf('.'), com = t.lastIndexOf(',');
  if (dot >= 0 && com >= 0) t = dot > com ? t.replace(/,/g, '') : t.replace(/\./g, '').replace(',', '.');
  else if (com >= 0) t = /^-?\d{1,3}(,\d{3})+$/.test(t) && t.split(',').length > 2 ? t.replace(/,/g, '') : t.replace(',', '.');
  else if (dot >= 0 && /^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  if (!/^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(t)) return NaN;
  const v = Number(t);
  return neg ? -v : v;
}
export const isNum = (s) => Number.isFinite(parseNum(s));
/** Indonesian number format with up to `dec` decimals. */
export function fmtNum(v, dec = 2) {
  if (!Number.isFinite(v)) return '';
  return v.toLocaleString('id-ID', { maximumFractionDigits: dec, minimumFractionDigits: 0 });
}
/** Grid of strings from pasted text: rows by line (or ';' on one line), cells by tab / ';' / '|' / ',' (CSV quotes ok). */
export function parseGrid(text) {
  if (Array.isArray(text)) return text.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : [String(r ?? '')]));
  let src = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!src.trim()) return [];
  let lines = src.split('\n');
  let delim = null;
  const has = (d) => lines.some((l) => l.includes(d));
  if (has('\t')) delim = '\t';
  else if (lines.length === 1 && src.includes(';')) { lines = src.split(';').map((l) => l.trim()); delim = has('|') ? '|' : has('\t') ? '\t' : ','; }
  else if (has(';')) delim = ';';
  else if (has('|')) delim = '|';
  else if (has(',')) delim = ',';
  const splitLine = (l) => {
    if (!delim) return [l.trim()];
    if (delim !== ',' && delim !== ';') return l.split(delim).map((c) => c.trim());
    const out = []; let cur = '', q = false;
    for (let i = 0; i < l.length; i++) {
      const ch = l[i];
      if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"' && !cur.trim()) q = true;
      else if (ch === delim) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  // "a, b" where ',' is a decimal comma inside numbers is ambiguous: a ',' grid whose rows all split into the same count wins
  const rows = lines.map(splitLine);
  const n = Math.max(...rows.map((r) => r.length));
  return rows.map((r) => { while (r.length < n) r.push(''); return r; });
}
export const gridText = (rows) => rows.map((r) => r.join('\t')).join('\n');

/** Nice axis: { min, max, step, ticks } covering [lo, hi] with about n intervals, always including 0. */
export function niceTicks(lo, hi, n = 5, zero = true) {
  if (zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (hi - lo < 1e-12) hi = lo + 1;
  const raw = (hi - lo) / Math.max(1, n), mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
  const min = Math.floor(lo / step + 1e-9) * step, max = Math.ceil(hi / step - 1e-9) * step;
  const ticks = []; for (let v = min; v <= max + step * 1e-6; v += step) ticks.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12));
  return { min, max, step, ticks };
}
const decOf = (step) => (step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));

// ================================================================ frame / transform
function frameObj(w, hh) { const f = M.makePath(G.rectSubs(0, 0, w, hh), { fill: null, stroke: null, sw: 0 }); f.dataFrame = true; return f; }
/** Current transform of a table / chart group (local data units → document). */
export function frameM(g) {
  const f = g.children.find((c) => c.dataFrame);
  const D = g.tbl || g.chart;
  if (!f || !D) return G.I();
  const n = f.subs[0].nodes, w = D.w || 1, hh = D.h || 1;
  return [(n[1].x - n[0].x) / w, (n[1].y - n[0].y) / w, (n[3].x - n[0].x) / hh, (n[3].y - n[0].y) / hh, n[0].x, n[0].y];
}
const place = (kids, m) => { for (const k of kids) M.transformObj(k, m); return kids; };
export const isTable = (o) => !!(o && o.type === 'group' && o.tbl);
export const isChart = (o) => !!(o && o.type === 'group' && o.chart);
const selOf = (test) => S.sel.map(M.get).filter(test);
function centreM(w, hh, at) {
  let c = at;
  if (!c) { const ab = S.doc.artboards[S.abIndex || 0]; c = ab ? [ab.x + ab.w / 2, ab.y + ab.h / 2] : [0, 0]; }
  return G.tr(c[0] - w / 2, c[1] - hh / 2);
}

// ================================================================ table
/** Extension points (0.13 formulas): values(rows) → displayed grid; shift(t, axis, at, d) after row / column insert-delete. */
export const tableHooks = { values: null, shift: null, panel: null, looks: null, hidden: null, deco: null };
// 0.15: looks(t, rows) → Map 'r,c' → { bg?, fill? } (conditional colours, below explicit cell styles);
// hidden(t, rows) → Set of filtered-out rows; deco(t, ctx) → extra shapes drawn over the cell backgrounds (data bars)
const lookAt = (t, r, c) => t.__look?.get(`${r},${c}`);
const effBg = (t, r, c) => { const l = lookAt(t, r, c); return l && 'bg' in l ? l.bg : defBg(t, r); };
const effInk = (t, r, c) => lookAt(t, r, c)?.fill || defInk(t, r);
const shownGrid = (rows, t) => (tableHooks.values ? tableHooks.values(rows, t) : rows);
/** Merged spans [r0, c0, r1, c1] clipped to the grid (overlaps dropped). */
export function mergesOf(t, nR, nC) {
  const out = [], used = new Set();
  for (const m of t.merge || []) {
    if (!Array.isArray(m) || m.length < 4) continue;
    const r0 = Math.max(0, Math.min(m[0], m[2])), c0 = Math.max(0, Math.min(m[1], m[3]));
    const r1 = Math.min(nR - 1, Math.max(m[0], m[2])), c1 = Math.min(nC - 1, Math.max(m[1], m[3]));
    if (r1 < r0 || c1 < c0 || (r1 === r0 && c1 === c0)) continue;
    let clash = false;
    for (let r = r0; r <= r1 && !clash; r++) for (let c = c0; c <= c1; c++) if (used.has(r * 10000 + c)) { clash = true; break; }
    if (clash) continue;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) used.add(r * 10000 + c);
    out.push([r0, c0, r1, c1]);
  }
  return out;
}
/** Span of the merge holding [r, c] (or the cell itself). */
export function spanOf(t, r, c) {
  const nR = t.rows.length, nC = Math.max(1, ...t.rows.map((x) => x.length));
  return mergesOf(t, nR, nC).find((m) => r >= m[0] && r <= m[2] && c >= m[1] && c <= m[3]) || [r, c, r, c];
}
// metrics of one (possibly merged) cell, shaped like the per-column / per-row arrays cellText reads
const spanBox = (sp, xs, ys) => ({ xs: { [sp[1]]: xs[sp[1]] }, ys: { [sp[0]]: ys[sp[0]] }, colW: { [sp[1]]: xs[sp[3] + 1] - xs[sp[1]] }, rowH: { [sp[0]]: ys[sp[2] + 1] - ys[sp[0]] } });
export const TABLE_DEFAULTS = { header: 1, size: 9, pad: 3.5, zebra: true, border: 'grid', headFill: '#2b3a4a', headInk: '#ffffff', zebraFill: '#f1f4f8', ink: '#1d1d1f', line: '#aeb7c1', sw: 0.5, colW: [], align: [], cellStyle: {} };
const tdef = (t) => ({ ...TABLE_DEFAULTS, ...t });
function cellKind(t, r) { return r < t.header ? 'head' : t.zebra && (r - t.header) % 2 === 1 ? 'zebra' : 'body'; }
const defBg = (t, r) => { const k = cellKind(t, r); return k === 'head' ? t.headFill : k === 'zebra' ? t.zebraFill : t.bodyFill || null; };
const defInk = (t, r) => (r < t.header ? t.headInk : t.ink);
const defWeight = (t, r) => (r < t.header ? 700 : 400);
function colAlign(t, c) {
  const a = t.align[c];
  if (a && a !== 'auto') return a;
  const fk = t.fmt?.[c]?.kind; if (fk) return fk === 'text' ? 'left' : fk.startsWith('date') ? 'center' : 'right';
  const body = (t.__vals || shownGrid(t.rows, t)).slice(t.header).map((r) => r[c]).filter((s) => String(s ?? '').trim());
  return body.length && body.every(isNum) ? 'right' : 'left';
}
/** Builds the children of a table in local units: [bg rects…, grid, texts…, frame]. Returns { kids, w, h, colW, rowH }. */
export function buildTable(tIn) {
  const t = tdef(tIn);
  const rows = t.rows.length ? t.rows : [['']];
  const nC = Math.max(1, ...rows.map((r) => r.length)), nR = rows.length;
  const vals = shownGrid(rows, t); t.__vals = vals;
  t.__look = tableHooks.looks ? tableHooks.looks(t, rows) : null;
  t.__hid = tableHooks.hidden ? tableHooks.hidden(t, rows) : null;
  const hid = (r) => !!t.__hid?.has(r);
  const merges = mergesOf(t, nR, nC), cover = new Map();
  for (const m of merges) for (let r = m[0]; r <= m[2]; r++) for (let c = m[1]; c <= m[3]; c++) cover.set(r * 10000 + c, m);
  const spanAt = (r, c) => cover.get(r * 10000 + c);
  const wideC = (r, c) => { const m = spanAt(r, c); return m && m[3] > m[1]; };
  const tallR = (r, c) => { const m = spanAt(r, c); return m && m[2] > m[0]; };
  const isCovered = (r, c) => { const m = spanAt(r, c); return m && (m[0] !== r || m[1] !== c); };
  const lead = t.size * 1.2, f = font();
  const tw = (s, r, c) => { const cs = t.cellStyle[`${r},${c}`] || {}; const o = { size: t.size, font: f, weight: cs.weight || defWeight(t, r), italic: !!cs.italic }; return Math.max(0, ...String(s ?? '').split('\n').map((l) => measure(o, l))); };
  const colW = [];
  for (let c = 0; c < nC; c++) {
    const fixed = t.colW[c];
    colW.push(fixed > 0 ? fixed : Math.max(t.size * 2.5, ...vals.map((r, ri) => (wideC(ri, c) ? 0 : tw(r[c], ri, c) + 2 * t.pad))));
  }
  const rowH = vals.map((r, ri) => hid(ri) ? 0 : Math.max(1, ...r.map((s, ci) => (tallR(ri, ci) ? 1 : String(s ?? '').split('\n').length))) * lead + 2 * t.pad);
  const xs = [0]; colW.forEach((w) => xs.push(xs[xs.length - 1] + w));
  const ys = [0]; rowH.forEach((hh) => ys.push(ys[ys.length - 1] + hh));
  const W = xs[nC], H = ys[nR];
  const kids = [];
  for (let r = 0; r < nR; r++) for (let c = 0; c < nC; c++) {
    const cs = t.cellStyle[`${r},${c}`] || {};
    const bg = cs.bg !== undefined ? cs.bg : effBg(t, r, c);
    if (isCovered(r, c) || hid(r)) continue;
    const sp = spanAt(r, c) || [r, c, r, c];
    const p = M.makePath(G.rectSubs(xs[c], ys[r], xs[sp[3] + 1] - xs[c], ys[sp[2] + 1] - ys[r]), { fill: bg, stroke: null, sw: 0 });
    p.cellRC = [r, c]; p.cellBg = true;
    kids.push(p);
  }
  if (tableHooks.deco) { try { kids.push(...(tableHooks.deco(t, { rows, vals, xs, ys, colW, rowH, hid, isCovered }) || [])); } catch (e) { console.error(e); } }
  const subs = [], line = (x1, y1, x2, y2) => subs.push({ closed: false, nodes: [G.N(x1, y1), G.N(x2, y2)] });
  const same = (a, b) => a && a === b;
  const hLine = (i) => { // horizontal line at ys[i], broken where a merge spans rows i-1 and i
    if (i < nR && hid(i)) return;   // a hidden row's top edge coincides with the next row's
    if (!merges.length || i === 0 || i === nR) { line(0, ys[i], W, ys[i]); return; }
    let s0 = null;
    for (let c = 0; c <= nC; c++) {
      const on = c < nC && !same(spanAt(i - 1, c), spanAt(i, c));
      if (on && s0 == null) s0 = xs[c];
      if (!on && s0 != null) { line(s0, ys[i], xs[c], ys[i]); s0 = null; }
    }
  };
  const vLine = (j) => {
    if (!merges.length || j === 0 || j === nC) { line(xs[j], 0, xs[j], H); return; }
    let s0 = null;
    for (let r = 0; r <= nR; r++) {
      const on = r < nR && !same(spanAt(r, j - 1), spanAt(r, j));
      if (on && s0 == null) s0 = ys[r];
      if (!on && s0 != null) { line(xs[j], s0, xs[j], ys[r]); s0 = null; }
    }
  };
  if (t.border === 'grid') {
    for (let i = 0; i <= nR; i++) hLine(i);
    for (let j = 0; j <= nC; j++) vLine(j);
  } else if (t.border === 'rows') {
    for (let i = 0; i <= nR; i++) hLine(i);
  } else if (t.border === 'outer') {
    line(0, 0, W, 0); line(0, H, W, H); line(0, 0, 0, H); line(W, 0, W, H);
    if (t.header && t.header < nR) line(0, ys[t.header], W, ys[t.header]);
  }
  if (subs.length) { const g = M.makePath(subs, { fill: null, stroke: t.line, sw: t.sw }); g.tblGrid = true; kids.push(g); }
  for (let r = 0; r < nR; r++) for (let c = 0; c < nC; c++) {
    const raw = String(rows[r][c] ?? ''), s = String(vals[r]?.[c] ?? '');
    if (!raw || isCovered(r, c) || hid(r)) continue;
    const sp = spanAt(r, c);
    const o = sp ? (() => { const b = spanBox(sp, xs, ys); return cellText(t, r, c, s, b.xs, b.ys, b.colW, b.rowH, sp[3] > sp[1]); })() : cellText(t, r, c, s, xs, ys, colW, rowH);
    if (raw !== s) { o.formula = raw; o.shown = s; }
    kids.push(o);
  }
  kids.push(frameObj(W, H));
  return { kids, w: W, h: H, colW, rowH, xs, ys };
}
function cellText(t, r, c, s, xs, ys, colW, rowH, wide = false) {
  const cs = t.cellStyle[`${r},${c}`] || {};
  const al = wide && (!t.align[c] || t.align[c] === 'auto') ? 'center' : colAlign(t, c);
  const lines = String(s).split('\n').length, lead = t.size * 1.2;
  const x = al === 'right' ? xs[c] + colW[c] - t.pad : al === 'center' ? xs[c] + colW[c] / 2 : xs[c] + t.pad;
  const y = ys[r] + (rowH[r] - lines * lead) / 2 + t.size * 0.92;
  const o = M.makeText(x, y, s, { size: t.size, align: al, fill: cs.fill || effInk(t, r, c), stroke: null, weight: cs.weight || defWeight(t, r) });
  o.font = font(); if (cs.italic) o.italic = true;
  o.cellRC = [r, c];
  return o;
}
const tableSig = (t) => JSON.stringify([t.rows, t.cellStyle || {}, t.merge || [], t.fmt || [], t.cond || [], t.filter || [], t.heat || null]);
function rebuildTable(g, m = frameM(g)) {
  const b = buildTable(g.tbl);
  g.tbl.w = b.w; g.tbl.h = b.h; g.tbl.sig = tableSig(g.tbl); g.tbl.xs = b.xs; g.tbl.ys = b.ys;
  g.children = place(b.kids, m);
}
function newTable(t, at) {
  const tbl = { ...clone(TABLE_DEFAULTS), ...t };
  const b = buildTable(tbl);
  tbl.w = b.w; tbl.h = b.h; tbl.sig = tableSig(tbl); tbl.xs = b.xs; tbl.ys = b.ys;
  const g = M.makeGroup(place(b.kids, centreM(b.w, b.h, at)), { name: 'Tabel', tbl });
  return g;
}
/** Inserts a table. opts: data (text / rows), or rows + cols for an empty one; at (centre), header, size, zebra, border. */
CMD.insertTable = (opts = {}) => {
  let rows = opts.data != null ? parseGrid(opts.data) : null;
  if (!rows || !rows.length) {
    const nR = Math.max(1, opts.rows || 4), nC = Math.max(1, opts.cols || 3);
    rows = Array.from({ length: nR }, (_, r) => Array.from({ length: nC }, (_, c) => (r === 0 && (opts.header ?? 1) ? `Kolom ${c + 1}` : '')));
  }
  const t = { rows };
  for (const k of ['header', 'size', 'pad', 'zebra', 'border', 'headFill', 'headInk', 'zebraFill', 'line', 'ink']) if (opts[k] !== undefined) t[k] = opts[k];
  const g = newTable(t, opts.at);
  M.activeLayer().children.push(g);
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Tabel'); emit('selection'); R.request(); }
  return g;
};
/** Reads the cell texts back into the data (typing, deleting, recolouring a cell) and rebuilds what changed. */
export function syncTable(g) {
  const t = g.tbl;
  const rows = t.rows.map((r) => r.map(() => ''));
  const cs = {};
  const nt = tdef(t);
  nt.__look = tableHooks.looks ? tableHooks.looks(nt, t.rows) : null;
  const hidden = tableHooks.hidden ? tableHooks.hidden(nt, t.rows) : null;
  for (const k of g.children) {
    if (!k.cellRC) continue;
    const [r, c] = k.cellRC;
    if (!rows[r] || c >= rows[r].length) continue;
    const key = `${r},${c}`;
    if (k.type === 'text') {
      rows[r][c] = k.formula != null && k.text === k.shown ? k.formula : k.text;
      const s = {};
      if (k.fill && k.fill !== effInk(nt, r, c)) s.fill = k.fill;
      if ((k.weight || 400) !== defWeight(nt, r)) s.weight = k.weight;
      if (k.italic) s.italic = true;
      if (Object.keys(s).length) cs[key] = { ...(cs[key] || {}), ...s };
    } else if (k.cellBg) {
      const d = effBg(nt, r, c);
      if ((k.fill || null) !== (d || null)) cs[key] = { ...(cs[key] || {}), bg: k.fill || null };
    }
  }
  // styles of cells that are empty right now are kept (an empty cell has no text to carry them)
  for (const [key, s] of Object.entries(t.cellStyle || {})) {
    const [r, c] = key.split(',').map(Number);
    if (!rows[r] || rows[r][c]) continue;
    const keep = {}; for (const k of ['fill', 'weight', 'italic']) if (s[k] !== undefined) keep[k] = s[k];
    if (Object.keys(keep).length) cs[key] = { ...keep, ...(cs[key] || {}) };
  }
  if (hidden && hidden.size) for (const r of hidden) {
    if (!rows[r] || !t.rows[r]) continue;
    rows[r] = t.rows[r].slice();
    for (const [key, st] of Object.entries(t.cellStyle || {})) if (+key.split(',')[0] === r) cs[key] = st;
  }
  t.rows = rows; t.cellStyle = cs;
  if (tableSig(t) !== t.sig) { rebuildTable(g); return true; }
  return false;
}
function allData(test) {
  const out = [];
  M.walk(S.doc, (o) => { if (test(o)) { out.push(o); return false; } });
  return out;
}
export function updateTables() {
  for (const g of allData(isTable)) {
    if (S.editingText && g.children.some((c) => c.id === S.editingText)) continue;
    try { syncTable(g); } catch (e) { console.error(e); }
  }
}
const prevPre = M.hooks.preCommit;
M.hooks.preCommit = () => { updateTables(); prevPre?.(); };

/** Cell [r, c] under a document point (null outside). */
export function cellAt(g, p) {
  const m = frameM(g), q = G.ap(G.inv(m), p[0], p[1]);
  const t = g.tbl; if (q[0] < 0 || q[1] < 0 || q[0] > t.w || q[1] > t.h) return null;
  const b = buildTableMetrics(g);
  let r = b.ys.findIndex((y, i) => i < b.ys.length - 1 && b.ys[i + 1] > y && q[1] >= y && q[1] <= b.ys[i + 1]);
  let c = b.xs.findIndex((x, i) => i < b.xs.length - 1 && q[0] >= x && q[0] <= b.xs[i + 1]);
  if (r < 0 || c < 0) return null;
  const sp = spanOf(t, r, c);
  return [sp[0], sp[1]];
}
function buildTableMetrics(g) {
  // the background rects carry the layout in local units once inverted
  const t = g.tbl, nR = t.rows.length, nC = Math.max(1, ...t.rows.map((r) => r.length));
  if (Array.isArray(t.xs) && t.xs.length === nC + 1 && Array.isArray(t.ys) && t.ys.length === nR + 1) return { xs: t.xs, ys: t.ys };
  const m = G.inv(frameM(g));
  const xs = new Array(nC + 1).fill(null), ys = new Array(nR + 1).fill(null);
  for (const k of g.children) {
    if (!k.cellBg) continue;
    const [r, c] = k.cellRC, n = k.subs[0].nodes.map((p) => G.ap(m, p.x, p.y));
    const bx = G.boxOfPoints(n);
    if (r === 0) { xs[c] = bx[0]; xs[c + 1] = bx[2]; }
    if (c === 0) { ys[r] = bx[1]; ys[r + 1] = bx[3]; }
  }
  return { xs, ys };
}
/** Starts typing in a cell (creates the text for an empty cell). */
export function editCell(g, r, c) {
  let txt = g.children.find((k) => k.type === 'text' && k.cellRC && k.cellRC[0] === r && k.cellRC[1] === c);
  if (!txt) {
    const t = tdef(g.tbl), b = buildTableMetrics(g), sp = spanOf(t, r, c);
    [r, c] = [sp[0], sp[1]];
    txt = g.children.find((k) => k.type === 'text' && k.cellRC && k.cellRC[0] === r && k.cellRC[1] === c);
    if (!txt) {
      const q = spanBox(sp, b.xs, b.ys);
      txt = cellText(t, r, c, '', q.xs, q.ys, q.colW, q.rowH, sp[3] > sp[1]);
      M.transformObj(txt, frameM(g));
      g.children.splice(g.children.length - 1, 0, txt);
    }
  }
  if (txt.formula != null) { txt.text = txt.formula; txt.shown = undefined; }
  S.sel = [g.id]; emit('selection');
  startTextEdit(txt);
  return txt;
}
// double-click on a table cell types into it (also empty cells)
{
  const sel = TOOLS.select, prevDbl = sel.dbl;
  sel.dbl = function (e, p, sp) {
    const tables = allData(isTable).reverse();
    for (const g of tables) {
      const rc = cellAt(g, p);
      if (rc) { editCell(g, rc[0], rc[1]); return; }
    }
    return prevDbl.call(this, e, p, sp);
  };
}
const selTable = () => selOf(isTable)[0] || null;
const needTable = () => { const g = selTable(); if (!g) toast('Pilih tabel dulu'); return g; };
/** Row operations on the selected table: kind 'add' | 'del', at = index (default: end / last). */
CMD.tableRow = (kind = 'add', at = null) => {
  const g = needTable(); if (!g) return false;
  const t = g.tbl, nC = Math.max(1, ...t.rows.map((r) => r.length));
  if (kind === 'add') { const i = at == null ? t.rows.length : Math.max(0, Math.min(t.rows.length, at)); t.rows.splice(i, 0, new Array(nC).fill('')); shiftStyles(t, 'r', i, 1); }
  else { if (t.rows.length <= 1) return false; const i = at == null ? t.rows.length - 1 : at; t.rows.splice(i, 1); shiftStyles(t, 'r', i, -1); if (t.header > t.rows.length) t.header = t.rows.length; }
  rebuildTable(g); M.commit(kind === 'add' ? 'Tambah Baris' : 'Hapus Baris'); R.request();
  return true;
};
CMD.tableCol = (kind = 'add', at = null) => {
  const g = needTable(); if (!g) return false;
  const t = g.tbl, nC = Math.max(1, ...t.rows.map((r) => r.length));
  if (kind === 'add') {
    const i = at == null ? nC : Math.max(0, Math.min(nC, at));
    t.rows.forEach((r, ri) => r.splice(i, 0, ri < t.header ? `Kolom ${nC + 1}` : ''));
    t.colW.splice(i, 0, null); t.align.splice(i, 0, 'auto'); shiftStyles(t, 'c', i, 1);
  } else {
    if (nC <= 1) return false;
    const i = at == null ? nC - 1 : at;
    t.rows.forEach((r) => r.splice(i, 1)); t.colW.splice(i, 1); t.align.splice(i, 1); shiftStyles(t, 'c', i, -1);
  }
  rebuildTable(g); M.commit(kind === 'add' ? 'Tambah Kolom' : 'Hapus Kolom'); R.request();
  return true;
};
function shiftStyles(t, axis, at, d) {
  const out = {};
  for (const [k, s] of Object.entries(t.cellStyle || {})) {
    let [r, c] = k.split(',').map(Number);
    let v = axis === 'r' ? r : c;
    if (d < 0 && v === at) continue;
    if (v >= at) v += d;
    if (axis === 'r') r = v; else c = v;
    out[`${r},${c}`] = s;
  }
  t.cellStyle = out;
  tableHooks.shift?.(t, axis, at, d);
  if (axis === 'r' && d > 0 && at < t.header) t.header += 0;
}
/** Changes options / data of the selected tables: { data, header, zebra, border, size, colW: [mm|null], align: [] }. */
CMD.setTable = (opts = {}) => {
  const gs = selOf(isTable); if (!gs.length) { toast('Pilih tabel dulu'); return 0; }
  for (const g of gs) {
    const t = g.tbl;
    if (opts.data != null) { const rows = parseGrid(opts.data); if (rows.length) { t.rows = rows; t.cellStyle = Object.fromEntries(Object.entries(t.cellStyle || {}).filter(([k]) => { const [r, c] = k.split(',').map(Number); return r < rows.length && c < rows[0].length; })); } }
    for (const k of ['header', 'zebra', 'border', 'size', 'pad', 'headFill', 'headInk', 'zebraFill', 'line', 'ink', 'colW', 'align']) if (opts[k] !== undefined) t[k] = clone(opts[k]);
    if (opts.resetStyles) t.cellStyle = {};
    rebuildTable(g);
  }
  M.commit('Ubah Tabel'); emit('selection'); R.request();
  return gs.length;
};
const BORDERS = [['grid', 'Garis penuh'], ['rows', 'Garis baris'], ['outer', 'Tepi + bawah kepala'], ['none', 'Tanpa garis']];
CMD.tableDialog = async () => {
  const r = await modal('Tabel Baru', [
    { key: 'data', label: 'Data (tempel dari Excel, atau kosong)', type: 'area', value: '' },
    { key: 'rows', label: 'Baris (bila data kosong)', type: 'num', value: 4 },
    { key: 'cols', label: 'Kolom (bila data kosong)', type: 'num', value: 3 },
    { key: 'header', label: 'Baris kepala', type: 'num', value: 1 },
    { key: 'size', label: 'Ukuran huruf (pt)', type: 'num', value: 9 },
    { key: 'border', label: 'Garis', type: 'select', value: 'grid', options: BORDERS },
    { key: 'zebra', label: 'Baris belang', type: 'check', value: true },
  ], 'Buat');
  if (r) CMD.insertTable({ data: r.data.trim() ? r.data : null, rows: r.rows, cols: r.cols, header: Math.max(0, r.header | 0), size: +r.size || 9, border: r.border, zebra: r.zebra });
};
CMD.editTableDialog = async () => {
  const g = needTable(); if (!g) return;
  const t = tdef(g.tbl);
  const r = await modal('Ubah Tabel', [
    { key: 'data', label: 'Data (Tab antar kolom)', type: 'area', value: gridText(t.rows) },
    { key: 'header', label: 'Baris kepala', type: 'num', value: t.header },
    { key: 'size', label: 'Ukuran huruf (pt)', type: 'num', value: t.size },
    { key: 'border', label: 'Garis', type: 'select', value: t.border, options: BORDERS },
    { key: 'zebra', label: 'Baris belang', type: 'check', value: t.zebra },
    { key: 'headFill', label: 'Warna kepala', type: 'text', value: t.headFill || '' },
    { key: 'colW', label: 'Lebar kolom mm (koma; kosong = otomatis)', type: 'text', value: t.colW.map((w) => (w > 0 ? +(w / MM).toFixed(1) : '')).join(', ') },
    { key: 'resetStyles', label: 'Hapus warna sel manual', type: 'check', value: false },
  ]);
  if (!r) return;
  const colW = String(r.colW || '').split(/[,;]/).map((s) => { const v = parseNum(s); return v > 0 ? v * MM : null; });
  CMD.setTable({ data: r.data, header: Math.max(0, r.header | 0), size: +r.size || t.size, border: r.border, zebra: r.zebra, headFill: r.headFill || null, colW, resetStyles: r.resetStyles });
};
CMD.importCsvDialog = async () => {
  const f = await window.bla.openTextDialog?.({ filters: [{ name: 'Data (CSV / TSV / TXT)', extensions: ['csv', 'tsv', 'txt'] }] });
  if (f?.text) { const g = CMD.insertTable({ data: f.text }); if (g) g.name = 'Tabel ' + f.path.split(/[\\/]/).pop(); }
};
CMD.pasteAsTable = async () => {
  let txt = '';
  try { txt = await navigator.clipboard.readText(); } catch { /* */ }
  if (!txt.trim()) { toast('Clipboard kosong — salin sel dari Excel / Sheets dulu'); return null; }
  return CMD.insertTable({ data: txt });
};

// ================================================================ chart
export const CHART_TYPES = [['bar', 'Batang'], ['hbar', 'Batang mendatar'], ['stack', 'Batang bertumpuk'], ['line', 'Garis'], ['area', 'Area'], ['pie', 'Pai'], ['donut', 'Donat'], ['combo', 'Kombinasi'], ['scatter', 'Sebar (XY)'], ['bubble', 'Gelembung']];
/** Least-squares line y = a + b·x: { a, b, r2 } (null when x has no spread). */
export function linReg(xs, ys) {
  const n = Math.min(xs.length, ys.length); if (n < 2) return null;
  let sx = 0, sy = 0; for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n; let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  if (sxx < 1e-12) return null;
  const b = sxy / sxx, a = my - b * mx;
  return { a, b, r2: syy < 1e-12 ? 1 : (sxy * sxy) / (sxx * syy) };
}
export const CHART_DEFAULTS = { type: 'bar', w: 120 * MM, h: 75 * MM, size: 8, title: '', legend: true, values: false, unit: '', colors: null, ink: '#1d1d1f', grid: '#e1e5ea', axis: '#8a939c' };
/** { labels, series: [{ name, values }] } from a grid / text: first row = series names (if not numeric), first column = labels. */
export function gridToData(src) {
  const rows = parseGrid(src).filter((r) => r.some((c) => String(c).trim()));
  if (!rows.length) return { labels: [], series: [] };
  const nC = rows[0].length;
  if (nC === 1) {
    const vals = rows.filter((r) => isNum(r[0])), nm = !isNum(rows[0][0]) && String(rows[0][0]).trim() ? String(rows[0][0]).trim() : 'Data';
    return { labels: vals.map((_, i) => String(i + 1)), series: [{ name: nm, values: vals.map((r) => parseNum(r[0])) }] };
  }
  const head = !rows[0].slice(1).some(isNum);
  const body = head ? rows.slice(1) : rows;
  const names = head ? rows[0].slice(1) : rows[0].slice(1).map((_, i) => `Seri ${i + 1}`);
  return {
    labels: body.map((r) => r[0]),
    series: names.map((n, i) => { const o = { name: n || `Seri ${i + 1}`, values: body.map((r) => { const v = parseNum(r[i + 1]); return Number.isFinite(v) ? v : 0; }) }; const m = missOf(body.map((r) => r[i + 1])); if (m) o.miss = m; return o; }),
  };
}
export const dataToGrid = (d) => [['', ...d.series.map((s) => s.name)], ...d.labels.map((l, i) => [l, ...d.series.map((s) => (s.miss?.includes(i) ? '' : fmtNum(s.values[i], 6)))])];
/** 0.20: indices of cells that hold no number (blank / text) — undefined when every cell is a number. */
export function missOf(cells) { const m = []; cells.forEach((c, i) => { if (!isNum(c)) m.push(i); }); return m.length ? m : undefined; }
/** 0.20: the real numbers of a series (blank cells left out). */
export const seriesNums = (s) => (s?.values || []).filter((v, i) => Number.isFinite(v) && !s.miss?.includes(i));
/** 0.20: extra chart kinds: type → (ctx) => { kids, w, h }. ctx has c, W, H, fs, kids, txt, rect, lineP, mw, labels, series, unit, top, bottom, col, frame(). */
export const chartBuilders = {};
/** 0.20: chart options copied by insertChart / setChart (modules may push more). */
export const CHART_KEYS = ['type', 'w', 'h', 'title', 'values', 'legend', 'unit', 'size', 'colors', 'lineSeries', 'axis2', 'unit2', 'xTitle', 'yTitle', 'note', 'trend', 'pointLabels', 'ink', 'grid', 'axis'];
/** 0.20: extra dialog fields: { fields(c) → [...], read(r, out) }. */
export const chartFormHooks = [];

function arcSubs(cx, cy, r0, r1, a0, a1) {
  // ring / pie sector from angle a0 to a1 (radians, clockwise in screen space); r0 = 0 → pie slice
  const segs = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2)));
  const arc = (r, from, to) => {
    const out = [], da = (to - from) / segs, k = (4 / 3) * Math.tan(da / 4) * r;
    for (let i = 0; i <= segs; i++) {
      const a = from + da * i, x = cx + r * Math.cos(a), y = cy + r * Math.sin(a), tx = -Math.sin(a), ty = Math.cos(a);
      out.push(G.N(x, y, i ? x - tx * k : x, i ? y - ty * k : y, i < segs ? x + tx * k : x, i < segs ? y + ty * k : y));
    }
    return out;
  };
  if (Math.abs(a1 - a0) >= Math.PI * 2 - 1e-9) {
    const subs = G.ellipseSubs(cx, cy, r1, r1);
    if (r0 > 0) { const inner = G.ellipseSubs(cx, cy, r0, r0)[0]; inner.nodes.reverse().forEach((n) => { [n.ix, n.ox] = [n.ox, n.ix]; [n.iy, n.oy] = [n.oy, n.iy]; }); subs.push(inner); }
    return subs;
  }
  const outer = arc(r1, a0, a1);
  if (r0 <= 0) return [{ closed: true, nodes: [G.N(cx, cy), ...outer] }];
  const inner = arc(r0, a1, a0);
  return [{ closed: true, nodes: [...outer, ...inner] }];
}
/** Builds a chart's children in local units [0, 0, w, h] (+ frame). */
export function buildChart(cIn) {
  const c = { ...CHART_DEFAULTS, ...cIn };
  const W = c.w, H = c.h, fs = c.size, f = font(), kids = [];
  const col = (i) => (c.colors && c.colors[i]) || PALETTE[i % PALETTE.length];
  const pcol = (si, i) => c.pointColors?.[si]?.[i] || col(si);   // 0.16: colours that follow the source table
  const txt = (x, y, s, o = {}) => { const t = M.makeText(x, y, s, { size: fs, align: 'left', fill: c.ink, stroke: null, ...o }); t.font = f; t.chartPart = o.part || 'text'; kids.push(t); return t; };
  const rect = (x, y, w, hh, fill, part) => { const p = M.makePath(G.rectSubs(x, y, w, hh), { fill, stroke: null, sw: 0 }); p.chartPart = part; kids.push(p); return p; };
  const lineP = (pts, stroke, sw, part, closed = false, fill = null) => { const p = M.makePath([{ closed, nodes: pts.map(([x, y]) => G.N(x, y)) }], { fill, stroke, sw, join: 'round', cap: 'round' }); p.chartPart = part; kids.push(p); return p; };
  const mw = (s, o = {}) => measure({ size: o.size || fs, font: f, weight: o.weight || 400 }, String(s));
  const labels = c.labels || [], series = (c.series || []).filter((s) => s && Array.isArray(s.values));
  const n = labels.length;
  const unit = c.unit || '';
  let top = 2, bottom = H - 2;
  if (c.title) { txt(W / 2, top + fs * 1.35, c.title, { size: fs * 1.4, weight: 700, align: 'center', part: 'title' }); top += fs * 2.3; }
  // 0.25: a one-line note under the title (schedule summaries: peak, working capital, realisation)
  if (c.note) { txt(W / 2, top + fs * 0.5, c.note, { size: fs * 0.9, align: 'center', fill: '#5a6068', part: 'note' }); top += fs * 1.5; }
  if (chartBuilders[c.type]) return chartBuilders[c.type]({ c, W, H, fs, kids, txt, rect, lineP, mw, labels, series, unit, top, bottom, col, frame: () => frameObj(W, H) });
  const pie = c.type === 'pie' || c.type === 'donut', scat = c.type === 'scatter' || c.type === 'bubble';
  // legend
  const comboLine = (i) => c.type === 'combo' && series.length > 1 && (Array.isArray(c.lineSeries) && c.lineSeries.length ? c.lineSeries.includes(i) : i === series.length - 1);
  const legItems = pie ? labels.map((l, i) => [l, c.pointColors?.[0]?.[i] || col(i)]) : scat ? (c.type === 'bubble' ? [] : series.slice(1).map((s, i) => [s.name, col(i)])) : series.map((s, i) => [s.name, col(i), comboLine(i)]);
  if (c.legend && (pie || (scat ? legItems.length > 1 : series.length > 1)) && legItems.length) {
    const sw = fs * 0.8, gap = fs * 1.2, rowsL = [[]];
    let x = 0;
    for (const it of legItems) { const w = sw + 3 + mw(it[0]) + gap; if (x + w > W && rowsL[rowsL.length - 1].length) { rowsL.push([]); x = 0; } rowsL[rowsL.length - 1].push([it, w]); x += w; }
    let y = bottom - rowsL.length * fs * 1.5 + fs * 0.4;
    for (const row of rowsL) {
      const tw = row.reduce((s, [, w]) => s + w, 0) - gap; let lx = (W - tw) / 2;
      for (const [[name, cc, isLn], w] of row) { if (isLn) lineP([[lx, y + sw / 2], [lx + sw, y + sw / 2]], cc, 1.4, 'legend'); else rect(lx, y, sw, sw, cc, 'legend'); txt(lx + sw + 3, y + sw * 0.9, name, { part: 'legend' }); lx += w; }
      y += fs * 1.5;
    }
    bottom -= rowsL.length * fs * 1.5 + fs * 0.4;
  }
  if (pie) {
    const vals = (series[0]?.values || []).map((v) => Math.max(0, v || 0)), sum = vals.reduce((a, b) => a + b, 0);
    const cx = W / 2, cy = (top + bottom) / 2, r1 = Math.max(4, Math.min(W, bottom - top) / 2 - 2), r0 = c.type === 'donut' ? r1 * 0.56 : 0;
    let a = -Math.PI / 2;
    vals.forEach((v, i) => {
      if (!sum || v <= 0) return;
      const da = (v / sum) * Math.PI * 2;
      const p = M.makePath(arcSubs(cx, cy, r0, r1, a, a + da), { fill: c.pointColors?.[0]?.[i] || col(i), stroke: '#ffffff', sw: 0.75, join: 'round' }); p.chartPart = 'slice'; p.dataIndex = i; kids.push(p);
      const pct = v / sum;
      if (pct >= 0.05) {
        const am = a + da / 2, rr = r0 ? (r0 + r1) / 2 : r1 * 0.62;
        const lab = c.values ? fmtNum(v, 2) + unit : fmtNum(pct * 100, pct < 0.1 ? 1 : 0) + '%';
        txt(cx + rr * Math.cos(am), cy + rr * Math.sin(am) + fs * 0.35, lab, { align: 'center', fill: '#ffffff', weight: 700, part: 'value' });
      }
      a += da;
    });
    if (c.type === 'donut' && sum) txt(cx, cy + fs * 0.45, fmtNum(sum, 2) + unit, { size: fs * 1.3, weight: 700, align: 'center', part: 'total' });
    kids.push(frameObj(W, H));
    return { kids, w: W, h: H };
  }
  // 0.19 scatter / bubble: series[0] = X, the rest = Y (bubble: series[1] = Y, series[2] = size); labels name the points
  if (scat) {
    const bub = c.type === 'bubble', X = series[0]?.values || [], Ys = bub ? series.slice(1, 2) : series.slice(1), SZ = bub ? series[2]?.values || [] : null;
    const pts = [];
    Ys.forEach((s, j) => s.values.forEach((y, i) => { const x = X[i]; if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y, i, j }); }));
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const pad = (a, b) => (b - a < 1e-12 ? [a - 1, b + 1] : [a, b]);
    const [xl, xh] = pad(xs.length ? Math.min(...xs) : 0, xs.length ? Math.max(...xs) : 1), [yl, yh] = pad(ys.length ? Math.min(...ys) : 0, ys.length ? Math.max(...ys) : 1);
    const axX = niceTicks(xl, xh, 5, c.zero === true), axY = niceTicks(yl, yh, 5, c.zero === true), dx = decOf(axX.step), dy = decOf(axY.step);
    const xTitle = c.xTitle || series[0]?.name || '', yTitle = c.yTitle || (Ys.length === 1 ? Ys[0].name : '') || '';
    const yLab = (v) => fmtNum(v, dy) + unit, xLab = (v) => fmtNum(v, dx) + (c.unitX || '');
    const left = Math.max(...axY.ticks.map((v) => mw(yLab(v)))) + 6, right = W - 6;
    if (yTitle) txt(2, top + fs * 0.9, yTitle, { weight: 700, part: 'axisTitle' });
    const plotTop = top + fs * (yTitle ? 1.9 : 0.6), plotBottom = bottom - fs * 1.8 - (xTitle ? fs * 1.4 : 0);
    const PX = (v) => left + ((v - axX.min) / (axX.max - axX.min)) * (right - left), PY = (v) => plotBottom - ((v - axY.min) / (axY.max - axY.min)) * (plotBottom - plotTop);
    for (const v of axY.ticks) { const p = PY(v); lineP([[left, p], [right, p]], c.grid, 0.4, 'grid'); txt(left - 4, p + fs * 0.35, yLab(v), { align: 'right', fill: '#5a6068', part: 'tick' }); }
    for (const v of axX.ticks) { const p = PX(v); lineP([[p, plotTop], [p, plotBottom]], c.grid, 0.4, 'grid'); txt(p, plotBottom + fs * 1.25, xLab(v), { align: 'center', fill: '#5a6068', part: 'tick' }); }
    lineP([[left, plotTop], [left, plotBottom], [right, plotBottom]], c.axis, 0.6, 'axis');
    if (xTitle) txt((left + right) / 2, bottom - fs * 0.3, xTitle, { align: 'center', weight: 700, part: 'axisTitle' });
    const maxS = bub ? Math.max(1e-12, ...SZ.filter(Number.isFinite).map(Math.abs)) : 1, rMax = Math.min(right - left, plotBottom - plotTop) * 0.09, rMin = Math.max(1.5, rMax * 0.12);
    const order = bub ? pts.slice().sort((a, b) => Math.abs(SZ[b.i] || 0) - Math.abs(SZ[a.i] || 0)) : pts;   // big bubbles behind
    for (const p of order) {
      const x = PX(p.x), y = PY(p.y), cc = bub ? c.pointColors?.[1]?.[p.i] || col(0) : c.pointColors?.[p.j + 1]?.[p.i] || col(p.j);
      const r = bub ? rMin + Math.sqrt(Math.abs(SZ[p.i] || 0) / maxS) * (rMax - rMin) : 2.2;
      const d = M.makePath(G.ellipseSubs(x, y, r, r), { fill: cc, stroke: '#ffffff', sw: bub ? 0.6 : 0.5 }); d.chartPart = bub ? 'bubble' : 'point'; d.dataIndex = p.i; d.seriesIndex = p.j + 1;
      if (bub) d.opacity = 0.78;
      kids.push(d);
      const lab = [c.pointLabels ? labels[p.i] : '', c.values ? fmtNum(p.y, 2) + unit : ''].filter(Boolean).join(' · ');
      if (lab) txt(x + r + 2, y + fs * 0.32, lab, { size: fs * 0.85, part: 'pointLabel' });
    }
    if (c.trend) Ys.forEach((s, j) => {
      const P = pts.filter((p) => p.j === j); if (P.length < 2) return;
      const L = linReg(P.map((p) => p.x), P.map((p) => p.y)); if (!L) return;
      const clipY = (x) => Math.max(axY.min, Math.min(axY.max, L.a + L.b * x));
      const ln = lineP([[PX(axX.min), PY(clipY(axX.min))], [PX(axX.max), PY(clipY(axX.max))]], bub ? '#5a6068' : col(j), 0.9, 'trend'); ln.dash = [3, 2]; ln.seriesIndex = j + 1;
      txt(right - 2, plotTop + fs * (1 + j * 1.3), `${Ys.length > 1 ? s.name + ': ' : ''}R² = ${fmtNum(L.r2, 3)}`, { align: 'right', size: fs * 0.85, fill: bub ? '#5a6068' : col(j), part: 'r2' });
    });
    kids.push(frameObj(W, H));
    return { kids, w: W, h: H };
  }
  const horiz = c.type === 'hbar', stack = c.type === 'stack';
  // 0.18 combo: bars + line series (c.lineSeries = indices, default the last), optional second value axis (c.axis2)
  const combo = c.type === 'combo' && series.length > 1;
  const lineSet = new Set(combo ? (Array.isArray(c.lineSeries) && c.lineSeries.length ? c.lineSeries : [series.length - 1]).filter((i) => i >= 0 && i < series.length) : []);
  if (combo && lineSet.size >= series.length) lineSet.delete(0);
  const two = combo && !!c.axis2 && lineSet.size > 0;
  let lo = 0, hi = 0, lo2 = 0, hi2 = 0;
  if (stack) for (let i = 0; i < n; i++) { let p = 0, q = 0; for (const s of series) { const v = s.values[i] || 0; if (v >= 0) p += v; else q += v; } hi = Math.max(hi, p); lo = Math.min(lo, q); }
  else series.forEach((s, si) => { for (const v of s.values) { if (!Number.isFinite(v)) continue; if (two && lineSet.has(si)) { hi2 = Math.max(hi2, v); lo2 = Math.min(lo2, v); } else { hi = Math.max(hi, v); lo = Math.min(lo, v); } } });
  const ax = niceTicks(lo, hi, horiz ? 4 : 5), dec = decOf(ax.step);
  const tickLab = (v) => fmtNum(v, dec) + unit;
  const ax2 = two ? niceTicks(lo2, hi2, 5) : null, dec2 = ax2 ? decOf(ax2.step) : 0;
  const unit2 = c.unit2 != null ? c.unit2 : unit;
  const tickLab2 = (v) => fmtNum(v, dec2) + unit2;
  const catW = Math.max(0, ...labels.map((l) => mw(l)));
  let left = horiz ? Math.min(W * 0.35, catW + 6) : Math.max(...ax.ticks.map((v) => mw(tickLab(v)))) + 6;
  let right = ax2 ? W - Math.max(...ax2.ticks.map((v) => mw(tickLab2(v)))) - 6 : W - 4;
  let plotBottom = bottom - fs * 1.8;
  const plotTop = top + (c.values ? fs * 1.2 : fs * 0.6);
  // long category labels on a vertical chart get a smaller font to fit the band
  const band = horiz ? (plotBottom - plotTop) / Math.max(1, n) : (right - left) / Math.max(1, n);
  const catSize = horiz ? Math.min(fs, band * 0.8) : Math.max(4, Math.min(fs, fs * (band * 0.95) / Math.max(1, catW)));
  const V = (v) => (horiz ? left + ((v - ax.min) / (ax.max - ax.min)) * (right - left) : plotBottom - ((v - ax.min) / (ax.max - ax.min)) * (plotBottom - plotTop));
  // grid + value axis labels
  for (const v of ax.ticks) {
    const p = V(v);
    if (horiz) { lineP([[p, plotTop], [p, plotBottom]], v === 0 ? c.axis : c.grid, v === 0 ? 0.6 : 0.4, v === 0 ? 'axis' : 'grid'); txt(p, plotBottom + fs * 1.25, tickLab(v), { align: 'center', fill: '#5a6068', part: 'tick' }); }
    else { lineP([[left, p], [right, p]], v === 0 ? c.axis : c.grid, v === 0 ? 0.6 : 0.4, v === 0 ? 'axis' : 'grid'); txt(left - 4, p + fs * 0.35, tickLab(v), { align: 'right', fill: '#5a6068', part: 'tick' }); }
  }
  if (horiz) lineP([[left, plotTop], [left, plotBottom]], c.axis, 0.6, 'axis');
  // category labels
  labels.forEach((l, i) => {
    const m = i * band + band / 2;
    if (horiz) txt(left - 4, plotTop + m + catSize * 0.35, l, { align: 'right', size: catSize, part: 'cat' });
    else txt(left + m, plotBottom + fs * 1.3, l, { align: 'center', size: catSize, part: 'cat' });
  });
  const valLab = (v, x, y, o = {}) => { if (c.values) txt(x, y, fmtNum(v, 2) + unit, { align: 'center', size: fs * 0.9, part: 'value', ...o }); };
  const z = V(Math.max(ax.min, Math.min(ax.max, 0)));
  if (combo) {
    const V2 = ax2 ? (v) => plotBottom - ((v - ax2.min) / (ax2.max - ax2.min)) * (plotBottom - plotTop) : V;
    if (ax2) { for (const v of ax2.ticks) txt(right + 4, V2(v) + fs * 0.35, tickLab2(v), { align: 'left', fill: '#5a6068', part: 'tick2' }); lineP([[right, plotTop], [right, plotBottom]], c.axis, 0.6, 'axis2'); }
    const bars = series.map((s, si) => si).filter((si) => !lineSet.has(si));
    const inner = band * 0.72, bw = inner / Math.max(1, bars.length);
    bars.forEach((si, k) => series[si].values.forEach((v, i) => {
      if (!Number.isFinite(v) || i >= n) return;
      const o = i * band + (band - inner) / 2 + k * bw, p = V(v);
      const r = rect(left + o, Math.min(z, p), bw * 0.92, Math.abs(p - z), pcol(si, i), 'bar'); r.dataIndex = i; r.seriesIndex = si; valLab(v, left + o + bw * 0.46, v >= 0 ? p - 2.5 : p + fs);
    }));
    for (const si of lineSet) {
      const s = series[si];
      const pts = s.values.slice(0, n).map((v, i) => [left + i * band + band / 2, V2(Number.isFinite(v) ? v : 0)]);
      if (!pts.length) continue;
      // 0.24: blank cells (s.miss) break the line instead of dropping to zero
      const gap = (i) => !!s.miss?.includes(i);
      const runs = []; let run = [];
      pts.forEach((pt, i) => { if (gap(i)) { if (run.length) runs.push(run); run = []; } else run.push(pt); });
      if (run.length) runs.push(run);
      runs.forEach((rn) => { if (rn.length > 1) { const ln = lineP(rn, col(si), 1.6, 'line'); ln.seriesIndex = si; } });
      pts.forEach(([x, y], i) => {
        if (gap(i)) return;
        const d = M.makePath(G.ellipseSubs(x, y, 1.8, 1.8), { fill: '#ffffff', stroke: col(si), sw: 1.1 }); d.chartPart = 'marker'; d.dataIndex = i; d.seriesIndex = si; kids.push(d);
        if (c.values) txt(x, y - 3.5, fmtNum(s.values[i], 2) + (ax2 ? unit2 : unit), { align: 'center', size: fs * 0.9, part: 'value', fill: col(si) });
      });
    }
  } else if (c.type === 'bar' || horiz || c.type === 'combo') {
    const inner = band * 0.72, bw = inner / Math.max(1, series.length);
    series.forEach((s, si) => s.values.forEach((v, i) => {
      if (!Number.isFinite(v) || i >= n) return;
      const o = i * band + (band - inner) / 2 + si * bw, p = V(v);
      if (horiz) { const r = rect(Math.min(z, p), plotTop + o, Math.abs(p - z), bw * 0.92, pcol(si, i), 'bar'); r.dataIndex = i; valLab(v, p + (v >= 0 ? 3 : -3), plotTop + o + bw * 0.46 + fs * 0.32, { align: v >= 0 ? 'left' : 'right' }); }
      else { const r = rect(left + o, Math.min(z, p), bw * 0.92, Math.abs(p - z), pcol(si, i), 'bar'); r.dataIndex = i; valLab(v, left + o + bw * 0.46, v >= 0 ? p - 2.5 : p + fs); }
    }));
  } else if (stack) {
    const bw = band * 0.62;
    for (let i = 0; i < n; i++) {
      let pos = 0, neg = 0;
      series.forEach((s, si) => {
        const v = s.values[i] || 0; if (!v) return;
        const from = v >= 0 ? pos : neg, to = from + v;
        if (v >= 0) pos = to; else neg = to;
        const a = V(from), b = V(to);
        const r = rect(left + i * band + (band - bw) / 2, Math.min(a, b), bw, Math.abs(a - b), pcol(si, i), 'bar'); r.dataIndex = i;
        if (c.values && Math.abs(a - b) > fs * 1.1) txt(left + i * band + band / 2, (a + b) / 2 + fs * 0.32, fmtNum(v, 2) + unit, { align: 'center', size: fs * 0.85, fill: '#ffffff', part: 'value' });
      });
      if (c.values) txt(left + i * band + band / 2, V(pos) - 2.5, fmtNum(pos, 2) + unit, { align: 'center', size: fs * 0.9, weight: 700, part: 'value' });
    }
  } else {
    // line / area
    series.forEach((s, si) => {
      const pts = s.values.slice(0, n).map((v, i) => [left + i * band + band / 2, V(Number.isFinite(v) ? v : 0)]);
      if (!pts.length) return;
      if (c.type === 'area') { const a = lineP([[pts[0][0], z], ...pts, [pts[pts.length - 1][0], z]], null, 0, 'area', true, col(si)); a.opacity = 0.28; }
      lineP(pts, col(si), 1.4, 'line');
      pts.forEach(([x, y], i) => {
        const d = M.makePath(G.ellipseSubs(x, y, 1.7, 1.7), { fill: '#ffffff', stroke: col(si), sw: 1 }); d.chartPart = 'marker'; d.dataIndex = i; kids.push(d);
        valLab(s.values[i], x, y - 3.5);
      });
    });
  }
  kids.push(frameObj(W, H));
  return { kids, w: W, h: H };
}
function chartData(src) { return typeof src === 'string' || Array.isArray(src) ? gridToData(src) : clone(src || { labels: [], series: [] }); }
function rebuildChart(g, m = frameM(g)) {
  const b = buildChart(g.chart);
  g.children = place(b.kids, m);
}
/** Inserts a chart. opts: type, data (text / grid / { labels, series }), w, h (pt), at, title, values, legend, unit, size. */
CMD.insertChart = (opts = {}) => {
  const d = chartData(opts.data ?? 'Kategori\tNilai\nA\t30\nB\t45\nC\t25');
  const chart = { ...clone(CHART_DEFAULTS), labels: d.labels, series: d.series };
  for (const k of CHART_KEYS) if (opts[k] !== undefined) chart[k] = clone(opts[k]);
  const b = buildChart(chart);
  const g = M.makeGroup(place(b.kids, centreM(chart.w, chart.h, opts.at)), { name: 'Grafik ' + (CHART_TYPES.find(([k]) => k === chart.type)?.[1] || ''), chart });
  M.activeLayer().children.push(g);
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Grafik'); emit('selection'); R.request(); }
  return g;
};
/** Changes the selected charts: { type, data, title, values, legend, unit, size, colors, w, h }. */
CMD.setChart = (opts = {}) => {
  const gs = selOf(isChart); if (!gs.length) { toast('Pilih grafik dulu'); return 0; }
  for (const g of gs) {
    const m = frameM(g);
    if (opts.data != null) { const d = chartData(opts.data); g.chart.labels = d.labels; g.chart.series = d.series; }
    for (const k of CHART_KEYS) if (opts[k] !== undefined) g.chart[k] = clone(opts[k]);
    rebuildChart(g, m);
    if (opts.type) g.name = 'Grafik ' + (CHART_TYPES.find(([k]) => k === g.chart.type)?.[1] || '');
  }
  M.commit('Ubah Grafik'); emit('selection'); R.request();
  return gs.length;
};
CMD.setChartType = (type) => CMD.setChart({ type });
/** Chart from the selected table, placed to its right. */
CMD.chartFromTable = (opts = {}) => {
  const t = needTable(); if (!t) return null;
  const b = M.objBox(t);
  const h0 = opts.h ?? Math.max(60 * MM, b[3] - b[1]);
  return CMD.insertChart({ type: 'bar', ...opts, data: shownGrid(t.tbl.rows), h: h0, at: opts.at || [b[2] + 8 * MM + (opts.w ?? CHART_DEFAULTS.w) / 2, (b[1] + b[3]) / 2] });
};
/** Table from the selected chart's data, placed below it. */
CMD.tableFromChart = () => {
  const g = selOf(isChart)[0]; if (!g) { toast('Pilih grafik dulu'); return null; }
  const b = M.objBox(g), rows = dataToGrid(g.chart);
  const t = CMD.insertTable({ data: rows, commit: false });
  const tb = M.objBox(t); M.transformObj(t, G.tr(b[0] - tb[0], b[3] + 6 * MM - tb[1]));
  S.sel = [t.id]; M.commit('Tabel'); emit('selection'); R.request();
  return t;
};
const chartFields = (c, withData = true) => [
  ...(withData ? [{ key: 'data', label: 'Data (baris 1 = nama seri, kolom 1 = kategori)', type: 'area', value: gridText(dataToGrid(c)) }] : []),
  { key: 'type', label: 'Jenis', type: 'select', value: c.type, options: CHART_TYPES },
  { key: 'title', label: 'Judul', type: 'text', value: c.title || '' },
  { key: 'unit', label: 'Satuan di belakang angka (mis. %, jt)', type: 'text', value: c.unit || '' },
  { key: 'w', label: 'Lebar (mm)', type: 'num', value: +(c.w / MM).toFixed(1) },
  { key: 'h', label: 'Tinggi (mm)', type: 'num', value: +(c.h / MM).toFixed(1) },
  { key: 'size', label: 'Ukuran huruf (pt)', type: 'num', value: c.size },
  { key: 'values', label: 'Tampilkan angka', type: 'check', value: !!c.values },
  { key: 'legend', label: 'Legenda', type: 'check', value: c.legend !== false },
  { key: 'lineSeries', label: 'Kombinasi: seri garis (nomor, mis. 2,3; kosong = terakhir)', type: 'text', value: (c.lineSeries || []).map((i) => i + 1).join(',') },
  { key: 'axis2', label: 'Kombinasi: sumbu kedua (kanan) untuk garis', type: 'check', value: !!c.axis2 },
  { key: 'unit2', label: 'Satuan sumbu kedua', type: 'text', value: c.unit2 || '' },
  { key: 'xTitle', label: 'Sebar/gelembung: judul sumbu X (kosong = nama kolom)', type: 'text', value: c.xTitle || '' },
  { key: 'yTitle', label: 'Sebar/gelembung: judul sumbu Y', type: 'text', value: c.yTitle || '' },
  { key: 'trend', label: 'Sebar/gelembung: garis tren + R²', type: 'check', value: !!c.trend },
  { key: 'pointLabels', label: 'Sebar/gelembung: nama titik', type: 'check', value: !!c.pointLabels },
  ...chartFormHooks.flatMap((hk) => hk.fields(c) || []),
];
const chartOpts = (r) => { const o = chartOpts0(r); for (const hk of chartFormHooks) hk.read?.(r, o); return o; };
const chartOpts0 = (r) => ({ data: r.data, type: r.type, title: r.title, unit: r.unit, w: (+r.w || 120) * MM, h: (+r.h || 75) * MM, size: +r.size || 8, values: r.values, legend: r.legend, lineSeries: String(r.lineSeries || '').split(/[ ,;]+/).map((x) => parseInt(x, 10) - 1).filter((x) => x >= 0), axis2: !!r.axis2, unit2: r.unit2 || null, xTitle: r.xTitle || null, yTitle: r.yTitle || null, trend: !!r.trend, pointLabels: !!r.pointLabels });
CMD.chartDialog = async () => {
  const c = { ...CHART_DEFAULTS, labels: ['Jan', 'Feb', 'Mar', 'Apr'], series: [{ name: 'Rencana', values: [20, 45, 70, 100] }, { name: 'Realisasi', values: [15, 40, 62, 88] }] };
  const r = await modal('Grafik Baru', chartFields(c), 'Buat');
  if (r) CMD.insertChart(chartOpts(r));
};
CMD.editChartDialog = async () => {
  const g = selOf(isChart)[0]; if (!g) { toast('Pilih grafik dulu'); return; }
  const r = await modal('Ubah Grafik', chartFields({ ...CHART_DEFAULTS, ...g.chart }));
  if (r) CMD.setChart(chartOpts(r));
};
/** Edit whichever data object is selected. */
CMD.editDataDialog = () => (selOf(isChart).length ? CMD.editChartDialog() : selOf(isTable).length ? CMD.editTableDialog() : toast('Pilih tabel atau grafik'));

// ================================================================ panel
addPanel({ id: 'data', title: 'Tabel & Grafik', events: ['selection', 'doc'], closed: true, render(b) {
  const t = selOf(isTable)[0], c = selOf(isChart)[0];
  const btn = (label, fn, title) => h('button', { class: 'btn', title: title || label, onclick: fn }, label);
  if (c) {
    b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, `Grafik · ${c.chart.labels.length} kategori × ${c.chart.series.length} seri`));
    const row = h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } });
    for (const [k, n] of CHART_TYPES) row.append(h('button', { class: 'btn' + (c.chart.type === k ? ' primary' : ''), onclick: () => CMD.setChartType(k) }, n));
    b.append(row, h('div', { class: 'row' }, btn('Data…', () => CMD.editChartDialog()), btn('→ Tabel', () => CMD.tableFromChart(), 'Buat tabel dari data grafik')));
  } else if (t) {
    b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, `Tabel · ${t.tbl.rows.length} baris × ${Math.max(...t.tbl.rows.map((r) => r.length))} kolom — klik ganda sel untuk mengetik`));
    b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } },
      btn('+ Baris', () => CMD.tableRow('add')), btn('− Baris', () => CMD.tableRow('del')), btn('+ Kolom', () => CMD.tableCol('add')), btn('− Kolom', () => CMD.tableCol('del'))));
    b.append(h('div', { class: 'row' }, btn('Ubah…', () => CMD.editTableDialog()), btn('→ Grafik', () => CMD.chartFromTable(), 'Grafik dari data tabel')));
  } else {
    b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Pilih tabel / grafik untuk mengubahnya.'));
  }
  try { tableHooks.panel?.(b, t, c, btn); } catch (e) { console.error(e); }
  b.append(h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } }, btn('Tabel Baru…', () => CMD.tableDialog()), btn('Tempel Tabel', () => CMD.pasteAsTable(), 'Tabel dari clipboard (Excel / Sheets)'), btn('Grafik Baru…', () => CMD.chartDialog())));
} });

export { rebuildTable, rebuildChart, tdef as tableOpts, shownGrid, selTable, needTable, cellKind, newTable, shiftStyles };
