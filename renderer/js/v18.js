// v0.18: seeing the print and summing the data. On-screen separation and overprint preview (plates on/off, one
// plate in black, total-ink warning), pivot / summary tables that follow their source, sparklines in table cells,
// and importing every sheet of an Excel workbook at once (one linked table per sheet).
// The combo bar + line chart with a second axis lives in v12.js (type 'combo', lineSeries, axis2, unit2).
import * as R from './render.js';
import * as M from './model.js';
import * as G from './geom.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal, addPanel } from './ui.js';
import { INKS, cmykToHex, hexToRgb, rgbToHex } from './paint.js';
import * as V12 from './v12.js';
import * as V13 from './v13.js';
import * as V15 from './v15.js';
import * as V16 from './v16.js';
import * as V17 from './v17.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const selOf = (test) => S.sel.map(M.get).filter(test);
const nCols = (t) => Math.max(1, ...t.rows.map((r) => r.length));
const bodyRows = (t, nR) => { const out = [], hd = t.header ?? 1; for (let r = hd; r < nR; r++) if (r !== t.totalRow) out.push(r); return out; };
const blank = (s) => !String(s ?? '').trim();
const c01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ================================================================ separation / overprint preview
export const PROCESS = [['c', 'Cyan'], ['m', 'Magenta'], ['y', 'Yellow'], ['k', 'Black']];
export function sepState() {
  S.sepView ||= { on: false, op: false, off: [], mono: false, tac: false, always: false };
  return S.sepView;
}
/** Plates of the document: process C, M, Y, K and every spot swatch. [{ id, name, rgb, spot }] */
export function platesOf(doc = S.doc) {
  const out = PROCESS.map(([id, name]) => ({ id, name, rgb: INKS[id], spot: false }));
  const seen = new Set();
  for (const s of doc.swatches || []) {
    if (!s.spot || s.reg) continue;
    const name = s.name || 'Spot'; if (seen.has(name)) continue; seen.add(name);
    out.push({ id: 'spot:' + name, name, rgb: hexToRgb(s.cmyk ? cmykToHex(s.cmyk) : s.color), spot: true });
  }
  return out;
}
const active = () => { const v = S.sepView; return !!(v && (v.on || v.op) && (v.always || R.onScreen())); };
const plateOn = (id) => !(S.sepView?.off || []).includes(id);
const BLACK = INKS.k;
/** Coverage list [[rgb, amount 0–1], …] of an ink with the enabled plates (all plates when the preview is overprint only). */
function layersOf(ink, sepOn) {
  const mono = sepOn && S.sepView.mono, on = (id) => !sepOn || plateOn(id), L = [];
  if (ink.cs === 'cmyk') PROCESS.forEach(([id], i) => { if (ink.v[i] > 0 && on(id)) L.push([mono ? BLACK : INKS[id], ink.v[i]]); });
  else if (ink.cs === 'sep') {
    if (ink.reg) PROCESS.forEach(([id]) => { if (on(id)) L.push([mono ? BLACK : INKS[id], ink.t]); });
    else {
      const id = 'spot:' + ink.name;
      if (on(id)) { const pl = platesOf().find((p) => p.id === id); L.push([mono ? BLACK : pl?.rgb || hexToRgb(cmykToHex(ink.alt.map((x) => x * 100))), ink.t]); }
    }
  }
  return L;
}
const simLayers = (L) => { const out = [1, 1, 1]; for (const [rgb, a] of L) for (let i = 0; i < 3; i++) out[i] *= 1 - a * (1 - rgb[i] / 255); return rgbToHex(out[0] * 255, out[1] * 255, out[2] * 255); };
export const TAC_COLOR = '#39ff14';
/** Total ink of a print ink in percent (spots count their tint). */
export const inkTotal = (ink) => (!ink ? 0 : ink.cs === 'cmyk' ? ink.v.reduce((a, b) => a + b, 0) * 100 : ink.reg ? 400 * ink.t : ink.t * 100);
/** Screen colour of a paint under the current plates (sep preview), or null to leave it as is. */
export function simColor(p, doc = S.doc) {
  const v = sepState(), ink = V17.inkOf(p, doc); if (!ink) return null;
  if (ink.grad) {
    const g = ink.grad;
    const stops = g.stops.map((st, i) => ({ ...st, c: simLayers(layersOf({ cs: 'cmyk', v: ink.stops[i].v }, true)) }));
    return { ...g, stops };
  }
  if (v.tac && inkTotal(ink) > V17.printOf(doc).tac + 0.01) return TAC_COLOR;
  return simLayers(layersOf(ink, true));
}
R.setHook('paint', (p, doc, o, kind) => {
  if (!p || !active() || !S.sepView.on) return M.resolvePaint(p, doc);
  try { const r = simColor(p, doc); return r ?? M.resolvePaint(p, doc); } catch (e) { console.error(e); return M.resolvePaint(p, doc); }
});
/** Does this fill / stroke overprint (its own flag, or 100 % K with "overprint black" on)? */
export function overprints(o, kind, doc = S.doc) {
  if (!o) return false;
  if (kind === 'fill' ? o.opFill : o.opStroke) return true;
  if (!V17.printOf(doc).overprintBlack) return false;
  const ink = V17.inkOf(kind === 'fill' ? o.fill : o.stroke, doc);
  return !!(ink && ink.cs === 'cmyk' && ink.v[3] >= 0.999 && ink.v[0] + ink.v[1] + ink.v[2] < 0.001);
}
R.setHook('comp', (o, kind) => (active() && S.sepView.op && overprints(o, kind) ? 'multiply' : null));
// images: pixels are split into C, M, Y, K (simple GCR) and rebuilt from the enabled plates
const imgCache = new Map();
export function imageKey() { const v = S.sepView || {}; return (v.off || []).filter((x) => /^[cmyk]$/.test(x)).sort().join('') + (v.mono ? '|m' : ''); }
export function sepImage(im, o) {
  if (!active() || !S.sepView.on) return null;
  const pk = imageKey(); if (!pk) return null;
  const key = o.key + '#' + pk;
  if (imgCache.has(key)) return imgCache.get(key);
  if (!im.complete || !im.naturalWidth) return null;
  const k = Math.min(1, 1024 / Math.max(im.naturalWidth, im.naturalHeight));
  const w = Math.max(1, Math.round(im.naturalWidth * k)), hh = Math.max(1, Math.round(im.naturalHeight * k));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = hh;
  const cx = cv.getContext('2d'); cx.drawImage(im, 0, 0, w, hh);
  const d = cx.getImageData(0, 0, w, hh), px = d.data, mono = S.sepView.mono;
  const on = PROCESS.map(([id]) => plateOn(id)), ink = PROCESS.map(([id]) => (mono ? BLACK : INKS[id]));
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255, K = 1 - Math.max(r, g, b);
    const cmyk = K >= 0.999 ? [0, 0, 0, 1] : [(1 - r - K) / (1 - K), (1 - g - K) / (1 - K), (1 - b - K) / (1 - K), K];
    let o0 = 1, o1 = 1, o2 = 1;
    for (let j = 0; j < 4; j++) { if (!on[j] || cmyk[j] <= 0) continue; const a = cmyk[j], q = ink[j]; o0 *= 1 - a * (1 - q[0] / 255); o1 *= 1 - a * (1 - q[1] / 255); o2 *= 1 - a * (1 - q[2] / 255); }
    px[i] = o0 * 255; px[i + 1] = o1 * 255; px[i + 2] = o2 * 255;
  }
  cx.putImageData(d, 0, 0);
  if (imgCache.size > 60) imgCache.clear();
  imgCache.set(key, cv);
  return cv;
}
R.setHook('image', sepImage);
const redraw = () => { emit('sepview'); R.request(); };
/** Overprint preview on / off (toggle when `on` is null). */
CMD.toggleOverprintPreview = (on = null) => { const v = sepState(); v.op = on == null ? !v.op : !!on; redraw(); toast(v.op ? 'Pratinjau overprint aktif' : 'Pratinjau overprint mati'); return v.op; };
/** Separation preview on / off (toggle when `on` is null). */
CMD.toggleSepPreview = (on = null) => { const v = sepState(); v.on = on == null ? !v.on : !!on; redraw(); return v.on; };
/** Plates and options: { off: [plate ids], show: [plate ids] (only these), only: id, mono, tac, on, op }. */
CMD.setSepPlates = (opts = {}) => {
  const v = sepState(), ids = platesOf().map((p) => p.id);
  if (Array.isArray(opts.off)) v.off = opts.off.filter((x) => ids.includes(x));
  if (Array.isArray(opts.show)) v.off = ids.filter((x) => !opts.show.includes(x));
  if (opts.only) v.off = ids.filter((x) => x !== opts.only);
  for (const k of ['mono', 'tac', 'on', 'op', 'always']) if (opts[k] !== undefined) v[k] = !!opts[k];
  if (opts.on === undefined && (opts.off || opts.show || opts.only || opts.tac)) v.on = true;
  redraw();
  return { ...v, off: v.off.slice() };
};
CMD.togglePlate = (id) => { const v = sepState(); v.off = plateOn(id) ? [...v.off, id] : v.off.filter((x) => x !== id); v.on = true; redraw(); return plateOn(id); };
/** Ink of the selected objects' fill and stroke: [{ name, kind, plates: { id: % }, total, overprint }]. */
export function inkReport(objs = M.leaves(M.selected())) {
  const out = [];
  for (const o of objs.slice(0, 12)) for (const kind of ['fill', 'stroke']) {
    const ink = V17.inkOf(o[kind]); if (!ink) continue;
    const plates = {};
    if (ink.grad) { ink.stops.forEach((st) => PROCESS.forEach(([id], i) => { plates[id] = Math.max(plates[id] || 0, Math.round(st.v[i] * 100)); })); }
    else if (ink.cs === 'cmyk') PROCESS.forEach(([id], i) => { if (ink.v[i] > 0) plates[id] = Math.round(ink.v[i] * 100); });
    else if (ink.reg) PROCESS.forEach(([id]) => { plates[id] = Math.round(ink.t * 100); });
    else plates['spot:' + ink.name] = Math.round(ink.t * 100);
    out.push({ name: o.name || (o.type === 'text' ? 'Teks' : o.type === 'image' ? 'Gambar' : 'Objek'), kind, plates, total: Math.round(Object.values(plates).reduce((a, b) => a + b, 0)), overprint: overprints(o, kind), grad: !!ink.grad });
  }
  return out;
}
addPanel({ id: 'sep', title: 'Separasi', events: ['sepview', 'selection', 'swatches', 'doc'], closed: true, render(b) {
  const v = sepState(), plates = platesOf();
  const chk = (label, val, fn, title) => h('label', { class: 'row', style: { gap: '6px', fontSize: '11.5px' }, title: title || '' },
    h('input', { type: 'checkbox', checked: !!val, onchange: (e) => fn(e.target.checked) }), label);
  b.append(chk('Pratinjau separasi', v.on, (x) => CMD.toggleSepPreview(x)));
  b.append(chk('Pratinjau overprint', v.op, (x) => CMD.toggleOverprintPreview(x), 'Objek overprint dicampur (multiply) seperti di mesin cetak'));
  const list = h('div', { style: { margin: '4px 0', display: 'grid', gap: '2px' } });
  for (const p of plates) {
    const sw = h('span', { style: { display: 'inline-block', width: '12px', height: '12px', border: '1px solid #0004', background: rgbToHex(...p.rgb) } });
    list.append(h('label', { class: 'row', style: { gap: '6px', fontSize: '11.5px' } },
      h('input', { type: 'checkbox', checked: plateOn(p.id), onchange: () => CMD.togglePlate(p.id) }), sw, p.name + (p.spot ? ' (spot)' : ''),
      h('button', { class: 'ibtn', title: 'Hanya plat ini', style: { marginLeft: 'auto', fontSize: '10px', padding: '0 4px' }, onclick: () => CMD.setSepPlates({ only: p.id }) }, '1')));
  }
  b.append(list);
  b.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => CMD.setSepPlates({ off: [] }) }, 'Semua plat'),
    chk('Hitam-putih', v.mono, (x) => CMD.setSepPlates({ mono: x }), 'Tampilkan plat dalam hitam, seperti film')));
  b.append(chk(`Tandai tinta > ${V17.printOf().tac} %`, v.tac, (x) => CMD.setSepPlates({ tac: x }), 'Area melebihi batas tinta total diberi warna hijau terang'));
  const rep = inkReport();
  if (rep.length) {
    const names = Object.fromEntries(plates.map((p) => [p.id, p.name]));
    const tbl = h('div', { style: { fontSize: '10.5px', marginTop: '6px', display: 'grid', gap: '2px' } });
    for (const r of rep) {
      const parts = Object.entries(r.plates).map(([id, pc]) => `${(names[id] || id.replace('spot:', ''))[0] === '[' ? id : (names[id] || id.replace('spot:', ''))} ${pc}%`).join(' · ');
      tbl.append(h('div', { style: { color: r.total > V17.printOf().tac ? '#d93025' : '' } }, `${r.name} ${r.kind === 'fill' ? 'isi' : 'garis'}: ${parts || '—'} = ${r.total}%${r.overprint ? ' · overprint' : ''}${r.grad ? ' (maks gradasi)' : ''}`));
    }
    b.append(tbl);
  } else b.append(h('div', { class: 'muted', style: { fontSize: '10.5px', marginTop: '6px' } }, 'Pilih objek untuk melihat tintanya per plat.'));
} });

// ================================================================ pivot / summary tables
export const AGGS = [['sum', 'Jumlah'], ['count', 'Banyak'], ['avg', 'Rata-rata'], ['min', 'Minimum'], ['max', 'Maksimum']];
const aggName = (a) => (AGGS.find((x) => x[0] === a) || AGGS[0])[1];
function aggregate(list, agg) {
  const nums = list.filter(Number.isFinite);
  if (agg === 'count') return list.length;
  if (!nums.length) return NaN;
  if (agg === 'avg') return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (agg === 'min') return Math.min(...nums);
  if (agg === 'max') return Math.max(...nums);
  return nums.reduce((a, b) => a + b, 0);
}
/** Column given as index, letter ("B") or header text → index (or -1). */
function colOf(t, c) {
  if (c == null || c === '') return -1;
  if (typeof c === 'number') return c;
  const s = String(c).trim();
  const byHead = (t.rows[0] || []).findIndex((x) => String(x ?? '').trim().toLowerCase() === s.toLowerCase());
  if (byHead >= 0) return byHead;
  if (/^\d+$/.test(s)) return +s;
  if (/^[A-Z]{1,3}$/i.test(s)) return V13.colIndex(s);
  return -1;
}
/** Records of the source: { head: [names], label(r, c), num(r, c), rows: [[part, r]], fmt } over visible body rows. */
function sourceRecords(gs, all) {
  const t0 = V12.tableOpts(gs[0].tbl), head = (t0.rows[0] || []).map((x) => String(x ?? ''));
  const recs = [];
  for (const g of gs) {
    const t = V12.tableOpts(g.tbl), vals = V13.evalGrid(t.rows), shown = V12.shownGrid(t.rows, { ...t, __export: true });
    const hid = all ? null : V15.hiddenRows(t, t.rows);
    for (const r of bodyRows(t, t.rows.length)) {
      if (hid?.has(r)) continue;
      recs.push({ label: (c) => String(shown[r]?.[c] ?? vals[r]?.[c] ?? '').trim(), num: (c) => V12.parseNum(vals[r]?.[c]) });
    }
  }
  return { head, recs, fmt: t0.fmt || {} };
}
const numText = (v) => (Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6).replace('.', ',') : '');
/** The pivot's rows (header, groups, total) and column formats from the source table(s). */
export function pivotRows(gs, pv) {
  const t0 = gs[0].tbl, { head, recs, fmt } = sourceRecords(gs, pv.all);
  const by = colOf(t0, pv.by), across = colOf(t0, pv.across), agg = pv.agg || 'sum';
  let by2 = colOf(t0, pv.by2); if (by2 === by) by2 = -1;
  let vals = (pv.vals || []).map((c) => colOf(t0, c)).filter((c) => c >= 0 && c !== by && c !== by2);
  if (!vals.length) {
    const nC = nCols(t0);
    for (let c = 0; c < nC; c++) if (c !== by && c !== by2 && c !== across && recs.length && recs.filter((r) => Number.isFinite(r.num(c))).length >= recs.length * 0.6) vals.push(c);
  }
  if (agg !== 'count' && !vals.length) return null;
  if (!vals.length) vals = [by];
  const keys = [], groups = new Map();
  for (const r of recs) { const k = r.label(by) || '(kosong)'; if (!groups.has(k)) { groups.set(k, []); keys.push(k); } groups.get(k).push(r); }
  const cols = [];   // [{ name, val, acrossKey|null }]
  let acrossKeys = null;
  if (across >= 0 && across !== by) {
    acrossKeys = []; for (const r of recs) { const k = r.label(across) || '(kosong)'; if (!acrossKeys.includes(k)) acrossKeys.push(k); }
    for (const k of acrossKeys) cols.push({ name: k, val: vals[0], ak: k });
    cols.push({ name: 'Total', val: vals[0], ak: null });
  } else for (const c of vals) cols.push({ name: agg === 'count' ? `${aggName(agg)} ${head[c] || V13.colName(c)}` : `${aggName(agg)} ${head[c] || V13.colName(c)}`, val: c, ak: null });
  const cell = (list, col) => {
    const sub = col.ak == null ? list : list.filter((r) => (r.label(across) || '(kosong)') === col.ak);
    return aggregate(sub.map((r) => r.num(col.val)), agg);
  };
  let body = keys.map((k) => ({ k, v: cols.map((col) => cell(groups.get(k), col)) }));
  const ord = pv.order || 'none';
  const sortB = (list) => { if (ord === 'asc' || ord === 'desc') list.sort((a, b) => ((a.v[0] || 0) - (b.v[0] || 0)) * (ord === 'asc' ? 1 : -1)); else if (ord === 'label') list.sort((a, b) => a.k.localeCompare(b.k, 'id', { numeric: true })); return list; };
  sortB(body);
  if (by2 >= 0) for (const b of body) {   // 0.19: second level — sub-groups inside each group, then a subtotal row
    const sk = [], sg = new Map();
    for (const r of groups.get(b.k)) { const k2 = r.label(by2) || '(kosong)'; if (!sg.has(k2)) { sg.set(k2, []); sk.push(k2); } sg.get(k2).push(r); }
    b.subs = sortB(sk.map((k2) => ({ k: k2, v: cols.map((col) => cell(sg.get(k2), col)) })));
  }
  const total = cols.map((col) => cell(recs, col));
  const useFmt = agg !== 'count' && fmt[vals[0]];
  const ints = agg === 'count' || [...body.flatMap((b) => [...b.v, ...(b.subs || []).flatMap((x) => x.v)]), ...total].every((x) => !Number.isFinite(x) || Math.abs(x - Math.round(x)) < 1e-9);
  const txt = (x) => (useFmt ? numText(x) : V12.fmtNum(x, ints ? 0 : 2));
  const lead = by2 >= 0 ? 2 : 1, sub = [];
  const rows = [[head[by] || V13.colName(by), ...(by2 >= 0 ? [head[by2] || V13.colName(by2)] : []), ...cols.map((c) => c.name)]];
  if (by2 < 0) rows.push(...body.map((b) => [b.k, ...b.v.map(txt)]));
  else for (const b of body) {
    b.subs.forEach((x, i) => rows.push([i ? '' : b.k, x.k, ...x.v.map(txt)]));
    if (pv.subtotal !== false) { sub.push(rows.length); rows.push(['Subtotal ' + b.k, '', ...b.v.map(txt)]); }
  }
  if (pv.total !== false) rows.push(['Total', ...(by2 >= 0 ? [''] : []), ...total.map(txt)]);
  const outFmt = {};
  if (useFmt) cols.forEach((col, i) => { if (fmt[col.val]) outFmt[i + lead] = { ...fmt[col.val] }; });
  return { rows, fmt: outFmt, groups: keys.length, sub };
}
function applyPivot(g, res) {
  const t = g.tbl;
  t.rows = res.rows; t.header = 1;
  if (Object.keys(res.fmt).length) t.fmt = res.fmt; else delete t.fmt;
  t.cellStyle = {};
  if (t.pivot.total !== false) {
    t.totalRow = res.rows.length - 1;
    for (let c = 0; c < res.rows[0].length; c++) t.cellStyle[`${t.totalRow},${c}`] = { weight: 700, bg: '#e3e9f0' };
  } else delete t.totalRow;
  for (const r of res.sub || []) for (let c = 0; c < res.rows[0].length; c++) t.cellStyle[`${r},${c}`] = { weight: 700, bg: '#f1f4f8' };
  t.colW = []; t.align = [];
}
/**
 * Pivot of the selected table: { by (group column), across (optional column spread), vals: [columns], agg: sum|count|avg|min|max,
 * order: none|asc|desc|label, all (ignore the filter), total (default on) }. The pivot follows its source on every change.
 */
CMD.pivotTable = (opts = {}) => {
  const src = selOf((o) => V12.isTable(o) && !o.tbl.pivot)[0] || selOf(V12.isTable)[0];
  if (!src) { toast('Pilih tabel sumber dulu'); return null; }
  const key = V16.tableKey(src), gs = V16.sourceTables(key);
  const pv = { src: key, by: opts.by ?? 0, agg: AGGS.some((a) => a[0] === opts.agg) ? opts.agg : 'sum', order: opts.order || 'none' };
  if (opts.across != null && opts.across !== '') pv.across = opts.across;
  if (opts.vals?.length) pv.vals = opts.vals;
  if (opts.by2 != null && opts.by2 !== '') pv.by2 = opts.by2;
  if (opts.subtotal === false) pv.subtotal = false;
  if (opts.all) pv.all = true;
  if (opts.total === false) pv.total = false;
  const res = pivotRows(gs, pv);
  if (!res) { toast('Tidak ada kolom angka untuk diringkas'); return null; }
  const g = CMD.insertTable({ data: res.rows, commit: false });
  g.tbl.pivot = pv; applyPivot(g, res); g.name = `Pivot ${String(res.rows[0][0] || '').slice(0, 20)}`;
  V12.rebuildTable(g);
  const sb = M.objBox(src), nb = M.objBox(g);
  M.transformObj(g, G.tr(sb[2] + 8 * MM - nb[0], sb[1] - nb[1]));
  g.tbl.pivotSig = JSON.stringify([res.rows, res.fmt]);
  S.sel = [g.id]; M.commit('Tabel Pivot'); emit('selection'); R.request();
  toast(`Pivot: ${res.groups} kelompok`);
  return g;
};
/** Re-computes every pivot from its source (runs before each commit). Returns the number changed. */
export function updatePivots() {
  let n = 0, tables = null;
  M.walk(S.doc, (o) => {
    if (!(V12.isTable(o) && o.tbl.pivot)) return;
    tables ||= V16.allTables();
    const gs = V16.sourceTables(o.tbl.pivot.src, tables).filter((x) => x !== o);
    if (!gs.length) return false;
    let res; try { res = pivotRows(gs, o.tbl.pivot); } catch (e) { console.error(e); return false; }
    if (!res) return false;
    const sig = JSON.stringify([res.rows, res.fmt]);
    if (sig === o.tbl.pivotSig) return false;
    applyPivot(o, res); o.tbl.pivotSig = sig; V12.rebuildTable(o); n++;
    return false;
  });
  return n;
}
{
  const prev = M.hooks.preCommit;
  M.hooks.preCommit = () => { prev?.(); if (updatePivots()) V16.updateCharts(); };
}
CMD.refreshPivots = () => { const n = updatePivots(); if (n) { M.commit('Perbarui Pivot'); R.request(); } toast(n ? `${n} pivot diperbarui` : 'Pivot sudah terbaru'); return n; };
/** The selected pivot becomes a plain table (stops following). */
CMD.unlinkPivot = () => { const gs = selOf((o) => V12.isTable(o) && o.tbl.pivot); for (const g of gs) { delete g.tbl.pivot; delete g.tbl.pivotSig; } if (gs.length) M.commit('Lepas Pivot'); return gs.length; };
const colOptions = (t) => Array.from({ length: nCols(t) }, (_, i) => [String(i), `${V13.colName(i)} · ${String(t.rows[0]?.[i] ?? '').slice(0, 24) || '(kosong)'}`]);
CMD.pivotDialog = async () => {
  const g = selOf(V12.isTable)[0]; if (!g) { toast('Pilih tabel sumber dulu'); return null; }
  const t = g.tbl, opts = colOptions(t);
  const r = await modal('Tabel Pivot', [
    { key: 'by', label: 'Kelompokkan menurut', type: 'select', value: '0', options: opts },
    { key: 'by2', label: 'Lalu kelompokkan menurut (tingkat 2, opsional)', type: 'select', value: '', options: [['', '— tidak —'], ...opts] },
    { key: 'across', label: 'Sebar ke kolom menurut (opsional)', type: 'select', value: '', options: [['', '— tidak —'], ...opts] },
    { key: 'vals', label: 'Kolom nilai (huruf, pisah koma; kosong = semua kolom angka)', type: 'text', value: '' },
    { key: 'agg', label: 'Ringkasan', type: 'select', value: 'sum', options: AGGS },
    { key: 'order', label: 'Urutan', type: 'select', value: 'none', options: [['none', 'Seperti sumber'], ['desc', 'Nilai terbesar dulu'], ['asc', 'Nilai terkecil dulu'], ['label', 'Abjad']] },
    { key: 'all', label: 'Abaikan filter (semua baris)', type: 'check', value: false },
  ], 'Buat Pivot');
  if (!r) return null;
  const vals = String(r.vals || '').split(/[,;\s]+/).filter(Boolean);
  return CMD.pivotTable({ by: +r.by, by2: r.by2 === '' ? null : +r.by2, across: r.across === '' ? null : +r.across, vals, agg: r.agg, order: r.order, all: !!r.all });
};

// ================================================================ sparklines
export const SPARK_KINDS = [['line', 'Garis'], ['bar', 'Batang'], ['winloss', 'Naik / turun']];
const SPARK_NEG = '#d93025';
function sparkShapes(kind, nums, x, y, w, hh, color, marks) {
  const N = G.N, P = (subs, st) => { const p = M.makePath(subs, { fill: null, stroke: null, sw: 0, ...st }); p.tblDeco = true; p.spark = kind; return p; };
  const pts = nums.map((v, i) => [i, v]).filter(([, v]) => Number.isFinite(v));
  if (!pts.length) return [];
  const n = nums.length, step = n > 1 ? w / (n - 1) : 0, out = [];
  if (kind === 'line') {
    const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1])), span = hi - lo || 1;
    const X = (i) => x + (n > 1 ? i * step : w / 2), Y = (v) => y + hh - ((v - lo) / span) * hh;
    out.push(P([{ closed: false, nodes: pts.map(([i, v]) => N(X(i), hi === lo ? y + hh / 2 : Y(v))) }], { stroke: color, sw: Math.max(0.5, hh * 0.09), join: 'round', cap: 'round' }));
    if (marks !== false) {
      const r = Math.max(0.6, hh * 0.1), dot = (i, v, c) => out.push(P(G.ellipseSubs(X(i), hi === lo ? y + hh / 2 : Y(v), r, r), { fill: c }));
      const [li, lv] = pts[pts.length - 1];
      if (pts.length > 2) { const mx = pts.reduce((a, b) => (b[1] > a[1] ? b : a)), mn = pts.reduce((a, b) => (b[1] < a[1] ? b : a)); dot(mx[0], mx[1], '#1e8e3e'); dot(mn[0], mn[1], SPARK_NEG); }
      dot(li, lv, color);
    }
    return out;
  }
  const bw = (w / n) * 0.72, gap = (w / n) * 0.28;
  if (kind === 'winloss') {
    const mid = y + hh / 2;
    for (const [i, v] of pts) { if (!v) continue; const bx = x + i * (w / n) + gap / 2; out.push(P(G.rectSubs(bx, v > 0 ? y + hh * 0.05 : mid + hh * 0.05, bw, hh * 0.4), { fill: v > 0 ? color : SPARK_NEG })); }
    return out;
  }
  const lo = Math.min(0, ...pts.map((p) => p[1])), hi = Math.max(0, ...pts.map((p) => p[1])), span = hi - lo || 1, Y = (v) => y + hh - ((v - lo) / span) * hh;
  for (const [i, v] of pts) { const bx = x + i * (w / n) + gap / 2, y0 = Y(0), y1 = Y(v); out.push(P(G.rectSubs(bx, Math.min(y0, y1), bw, Math.max(0.3, Math.abs(y1 - y0))), { fill: v < 0 ? SPARK_NEG : color })); }
  return out;
}
{
  const pd = V12.tableHooks.deco;
  V12.tableHooks.deco = (t, ctx) => {
    const kids = pd?.(t, ctx) || [];
    if (!Array.isArray(t.spark) || !t.spark.length) return kids;
    const vals = V13.evalGrid(ctx.rows), nR = ctx.rows.length;
    for (const sp of t.spark) {
      const c = sp.col; if (!(c >= 0 && c < ctx.colW.length)) continue;
      for (const r of bodyRows(t, nR)) {
        if (ctx.hid(r) || ctx.isCovered(r, c) || !(ctx.rowH[r] > 0)) continue;
        const nums = []; for (let k = sp.from; k <= sp.to; k++) nums.push(V12.parseNum(vals[r]?.[k]));
        const px = Math.min(t.pad, ctx.colW[c] * 0.12), py = Math.min(t.pad, ctx.rowH[r] * 0.2) + ctx.rowH[r] * 0.08;
        kids.push(...sparkShapes(sp.kind || 'line', nums, ctx.xs[c] + px, ctx.ys[r] + py, ctx.colW[c] - 2 * px, ctx.rowH[r] - 2 * py, sp.color || '#1a73e8', sp.marks));
      }
    }
    return kids;
  };
  const ps = V12.tableHooks.shift;
  V12.tableHooks.shift = (t, axis, at, d) => {
    ps?.(t, axis, at, d);
    if (axis !== 'c' || !Array.isArray(t.spark)) return;
    const mv = (c) => (c >= at ? c + (d > 0 ? d : -1) : c);
    t.spark = t.spark.filter((s) => !(d < 0 && s.col === at)).map((s) => {
      const n = { ...s, col: mv(s.col) };
      if (d < 0 && s.from === at && s.to === at) return null;
      n.from = d < 0 && s.from > at ? s.from - 1 : d > 0 && s.from >= at ? s.from + d : s.from;
      n.to = d < 0 && s.to >= at ? s.to - 1 : d > 0 && s.to >= at ? s.to + d : s.to;
      return n.to >= n.from ? n : null;
    }).filter(Boolean);
    if (!t.spark.length) delete t.spark;
  };
}
/** Numeric columns of a table (body rows ≥ 60 % numbers), first column left out. */
function numCols(t) {
  const vals = V13.evalGrid(t.rows), body = bodyRows(t, t.rows.length), out = [];
  for (let c = 1; c < nCols(t); c++) { const v = body.map((r) => vals[r]?.[c]).filter((s) => !blank(s)); if (v.length && v.filter(V12.isNum).length >= v.length * 0.6) out.push(c); }
  return out;
}
/**
 * Sparklines in the selected table: { from, to (value columns, default: the numeric ones), kind: line|bar|winloss, color,
 * col (existing column to draw in; default: a new "Tren" column at the end), width (mm), marks }.
 */
CMD.addSparkline = (opts = {}) => {
  const g = selOf(V12.isTable)[0]; if (!g) { toast('Pilih tabel dulu'); return null; }
  const t = g.tbl, nums = numCols(t), ci = (c) => (c == null ? null : colOf(t, c));
  const from = ci(opts.from) ?? nums[0], to = ci(opts.to) ?? nums[nums.length - 1];
  if (from == null || to == null || to < from) { toast('Tidak ada kolom angka untuk sparkline'); return null; }
  let col = ci(opts.col), added = false;
  if (col == null || col < 0) {
    col = nCols(t);
    t.rows.forEach((r, ri) => { while (r.length < col) r.push(''); r.push(ri < (t.header ?? 1) ? (opts.title ?? 'Tren') : ''); });
    t.colW = t.colW || []; t.align = t.align || [];
    while (t.colW.length < col) t.colW.push(null);
    while (t.align.length < col) t.align.push('auto');
    t.colW[col] = (opts.width || 24) * MM; t.align[col] = 'center';
    added = true;
  }
  const sp = { col, from, to, kind: SPARK_KINDS.some((k) => k[0] === opts.kind) ? opts.kind : 'line', color: opts.color || '#1a73e8' };
  if (added) sp.added = true;
  if (opts.marks === false) sp.marks = false;
  t.spark = [...(t.spark || []).filter((s) => s.col !== col), sp];
  V12.rebuildTable(g); M.commit('Sparkline'); emit('selection'); R.request();
  return sp;
};
/** Removes the sparklines of the selected table (and the columns that were added for them). */
CMD.clearSparklines = () => {
  const g = selOf((o) => V12.isTable(o) && o.tbl.spark)[0]; if (!g) { toast('Pilih tabel yang punya sparkline'); return 0; }
  const t = g.tbl, list = t.spark.slice(), n = list.length;
  delete t.spark;
  for (const c of list.filter((s) => s.added).map((s) => s.col).sort((a, b) => b - a)) {
    t.rows.forEach((r) => r.splice(c, 1)); t.colW?.splice(c, 1); t.align?.splice(c, 1); V12.shiftStyles(t, 'c', c, -1);
  }
  V12.rebuildTable(g); M.commit('Hapus Sparkline'); emit('selection'); R.request();
  return n;
};
CMD.sparklineDialog = async () => {
  const g = selOf(V12.isTable)[0]; if (!g) { toast('Pilih tabel dulu'); return null; }
  const t = g.tbl, nums = numCols(t); if (!nums.length) { toast('Tidak ada kolom angka'); return null; }
  const opts = colOptions(t);
  const r = await modal('Sparkline', [
    { key: 'from', label: 'Dari kolom', type: 'select', value: String(nums[0]), options: opts },
    { key: 'to', label: 'Sampai kolom', type: 'select', value: String(nums[nums.length - 1]), options: opts },
    { key: 'kind', label: 'Jenis', type: 'select', value: 'line', options: SPARK_KINDS },
    { key: 'color', label: 'Warna', type: 'text', value: '#1a73e8' },
    { key: 'width', label: 'Lebar kolom Tren (mm)', type: 'num', value: 24 },
  ], 'Tambah');
  if (!r) return null;
  return CMD.addSparkline({ from: +r.from, to: +r.to, kind: r.kind, color: r.color, width: +r.width || 24 });
};

// ================================================================ multi-sheet workbook import
/**
 * Imports sheets of a workbook as linked tables: { sheets: [names] (default all non-empty), layout: 'artboards' (one new
 * artboard per sheet) | 'stack' (below each other on the current artboard), link (default on), total, title (default on) }.
 * Returns the table groups.
 */
CMD.importWorkbook = async (path, opts = {}) => {
  if (!path) return [];
  let first;
  try { first = await V13.readGrid(path); } catch (e) { toast('Tidak bisa membaca: ' + e.message); return []; }
  const names = (opts.sheets?.length ? opts.sheets : first.sheets.length ? first.sheets : [null]).filter((n) => n == null || first.sheets.includes(n));
  const layout = opts.layout === 'stack' ? 'stack' : 'artboards', out = [];
  const ab0 = S.doc.artboards[S.abIndex || 0] || S.doc.artboards[0];
  let cursorY = ab0.y + 15 * MM;
  if (layout === 'stack') { const objs = M.activeLayer().children.map((o) => M.objBox(o)).filter((b) => G.boxOk(b) && b[1] < ab0.y + ab0.h && b[3] > ab0.y); if (objs.length) cursorY = Math.max(cursorY, Math.max(...objs.map((b) => b[3])) + 8 * MM); }
  for (const name of names) {
    let r;
    try { r = name === first.sheet || name == null ? first : await V13.readGrid(path, { sheet: name }); } catch (e) { console.error(e); continue; }
    if (!r.rows.length || r.rows.every((row) => row.every(blank))) continue;
    const g = CMD.insertTable({ data: r.rows, commit: false });
    g.name = r.sheet ? `Tabel ${r.sheet}` : 'Tabel';
    if (opts.link !== false) g.link = V13.makeLink(path, r, { total: !!opts.total });
    if (opts.total) { V13.addTotal(g.tbl); V12.rebuildTable(g); }
    const b = M.objBox(g), w = b[2] - b[0], hh = b[3] - b[1];
    const titleH = opts.title === false ? 0 : 8 * MM;
    let x0, y0;
    if (layout === 'artboards') {
      const last = S.doc.artboards[S.doc.artboards.length - 1];
      const aw = Math.max(ab0.w, w + 30 * MM), ah = Math.max(ab0.h, hh + titleH + 30 * MM);
      const ab = { id: M.uid('ab'), name: r.sheet || 'Sheet', x: last.x + last.w + 20 * MM, y: last.y, w: aw, h: ah };
      S.doc.artboards.push(ab);
      x0 = ab.x + 15 * MM; y0 = ab.y + 15 * MM;
    } else { x0 = ab0.x + 15 * MM; y0 = cursorY; }
    if (titleH) {
      const tx = M.makeText(x0, y0 + 4.5 * MM, r.sheet || V13.baseName(path), { size: 12, weight: 700 });
      tx.name = 'Judul ' + (r.sheet || ''); M.activeLayer().children.push(tx);
    }
    M.transformObj(g, G.tr(x0 - b[0], y0 + titleH - b[1]));
    cursorY = y0 + titleH + hh + 8 * MM;
    out.push(g);
  }
  if (!out.length) { toast('Tidak ada sheet berisi data'); return out; }
  S.sel = out.map((g) => g.id); M.commit('Impor Workbook'); emit('artboards'); emit('selection'); R.request();
  toast(`${out.length} sheet diimpor dari ${V13.baseName(path)}`);
  return out;
};
CMD.importWorkbookDialog = async () => {
  const path = await window.bla.openDataDialog(); if (!path) return null;
  let r;
  try { r = await V13.readGrid(path); } catch (e) { toast('Tidak bisa membaca: ' + e.message); return null; }
  if (!r.sheets.length) return CMD.linkData(path);
  const fields = r.sheets.map((s, i) => ({ key: 's' + i, label: `Sheet: ${s}`, type: 'check', value: true }));
  fields.push({ key: 'layout', label: 'Penempatan', type: 'select', value: 'artboards', options: [['artboards', 'Satu artboard per sheet'], ['stack', 'Bertumpuk di artboard ini']] });
  fields.push({ key: 'link', label: 'Tetap tertaut ke file (bisa diperbarui)', type: 'check', value: true });
  fields.push({ key: 'total', label: 'Baris total', type: 'check', value: false });
  const v = await modal(`Impor Workbook — ${V13.baseName(path)} (${r.sheets.length} sheet)`, fields, 'Impor');
  if (!v) return null;
  const sheets = r.sheets.filter((_, i) => v['s' + i]);
  if (!sheets.length) return null;
  return CMD.importWorkbook(path, { sheets, layout: v.layout, link: !!v.link, total: !!v.total });
};

export { sparkShapes, colOf };
