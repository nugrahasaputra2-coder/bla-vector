// v0.17: print preparation. CMYK colours ({ cmyk: [c,m,y,k] }), process / spot / registration swatches with tints
// ({ sw, tint }), document print settings (bleed, printer's marks, PDF/X standard + output condition), a bleed guide on
// the canvas, Extend to Bleed, Create Trim Marks, a preflight check, and a native print PDF writer: DeviceCMYK +
// Separation colours, TrimBox/BleedBox, overprint, printer's marks, PDF/X-1a:2001 or PDF/X-4 markers + output intent.
// The writer builds the PDF itself (pdf-lib only as the object/xref layer) so colours are never routed through RGB.
import * as R from './render.js';
import * as M from './model.js';
import * as G from './geom.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import { arrowsFor, gradGeom, cmykToHex, hexToCmyk, hexToRgb, normHex, INKS } from './paint.js';
import { pdfLib } from './importers.js';
import * as V3 from './v03.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const clone = (x) => JSON.parse(JSON.stringify(x));
const done = (label) => { M.commit(label); emit('selection'); emit('swatches'); R.request(); };
const f = (v) => { const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };
const c01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const ICC_DIR = 'C:\\Windows\\System32\\spool\\drivers\\color\\';
export const CONDITIONS = {
  FOGRA39: { id: 'FOGRA39', file: 'CoatedFOGRA39.icc', info: 'Coated FOGRA39 (ISO 12647-2:2004)', label: 'Coated FOGRA39 (Eropa / umum, kertas coated)' },
  FOGRA29: { id: 'FOGRA29', file: 'UncoatedFOGRA29.icc', info: 'Uncoated FOGRA29 (ISO 12647-2:2004)', label: 'Uncoated FOGRA29 (kertas HVS / uncoated)' },
  JC200103: { id: 'JC200103', file: 'JapanColor2001Coated.icc', info: 'Japan Color 2001 Coated', label: 'Japan Color 2001 Coated (Asia)' },
  'CGATS TR 006': { id: 'CGATS TR 006', file: 'CoatedGRACoL2006.icc', info: 'GRACoL 2006 Coated', label: 'GRACoL 2006 Coated (AS)' },
  'CGATS TR 001': { id: 'CGATS TR 001', file: 'USWebCoatedSWOP.icc', info: 'U.S. Web Coated (SWOP) v2', label: 'U.S. Web Coated SWOP (majalah)' },
};
export const STANDARDS = { x1a: 'PDF/X-1a:2001', x4: 'PDF/X-4', none: 'Tanpa standar (CMYK)' };

// ================================================================ print settings
export function printOf(doc = S.doc) {
  const p = doc.print || {};
  return {
    bleed: Array.isArray(p.bleed) ? p.bleed.slice(0, 4).map((v) => Math.max(0, +v || 0)) : [3, 3, 3, 3],
    marks: { crop: true, reg: true, colorBars: true, pageInfo: true, ...(p.marks || {}) },
    standard: STANDARDS[p.standard] ? p.standard : 'x1a',
    condition: CONDITIONS[p.condition] ? p.condition : 'FOGRA39',
    overprintBlack: p.overprintBlack !== false,
    tac: p.tac || 300,
  };
}
CMD.printSettings = (patch = {}, opts = {}) => {
  const cur = printOf();
  const nx = { ...cur, ...patch, marks: { ...cur.marks, ...(patch.marks || {}) } };
  if (typeof nx.bleed === 'number') nx.bleed = [nx.bleed, nx.bleed, nx.bleed, nx.bleed];
  S.doc.print = nx;
  if (opts.commit !== false) done('Pengaturan cetak');
  return nx;
};
CMD.printSettingsDialog = async () => {
  const p = printOf();
  const r = await modal('Pengaturan Cetak', [
    { key: 'bleed', label: 'Bleed (mm, semua sisi)', type: 'num', value: p.bleed[0] },
    { key: 'standard', label: 'Standar PDF', type: 'select', value: p.standard, options: Object.entries(STANDARDS).map(([v, l]) => [v, l]) },
    { key: 'condition', label: 'Kondisi cetak (output intent)', type: 'select', value: p.condition, options: Object.values(CONDITIONS).map((c) => [c.id, c.label]) },
    { key: 'crop', label: 'Tanda potong (crop marks)', type: 'check', value: p.marks.crop },
    { key: 'reg', label: 'Tanda registrasi', type: 'check', value: p.marks.reg },
    { key: 'colorBars', label: 'Bar warna', type: 'check', value: p.marks.colorBars },
    { key: 'pageInfo', label: 'Info halaman', type: 'check', value: p.marks.pageInfo },
    { key: 'overprintBlack', label: 'Overprint hitam 100% K', type: 'check', value: p.overprintBlack },
  ]);
  if (!r) return null;
  return CMD.printSettings({ bleed: +r.bleed || 0, standard: r.standard, condition: r.condition, overprintBlack: !!r.overprintBlack, marks: { crop: !!r.crop, reg: !!r.reg, colorBars: !!r.colorBars, pageInfo: !!r.pageInfo } });
};
const bleedPt = (doc = S.doc) => printOf(doc).bleed.map((v) => v * MM);   // [t, r, b, l]

// ================================================================ colours
export const isRegistration = (s) => !!(s && s.reg);
/** The document's [Registration] swatch (created on demand). */
export function regSwatch(doc = S.doc) {
  let s = doc.swatches.find(isRegistration);
  if (!s) { s = { id: M.uid('sw'), name: '[Registration]', color: '#000000', cmyk: [100, 100, 100, 100], reg: true }; doc.swatches.unshift(s); }
  return s;
}
const swOf = (id, doc) => doc.swatches.find((x) => x.id === id) || null;
const scale4 = (v, t) => v.map((x) => x * t);
/** Print ink for a paint: { cs: 'cmyk', v: [0–1 ×4], rgb? } | { cs: 'sep', name, alt: [0–1 ×4], t } | { grad, stops } | null. */
export function inkOf(p, doc = S.doc) {
  if (!p) return null;
  if (typeof p === 'string') { const hx = normHex(p); if (!hx) return null; return { cs: 'cmyk', v: hexToCmyk(hx).map((x) => x / 100), rgb: true, hex: hx }; }
  if (p.cmyk) return { cs: 'cmyk', v: p.cmyk.map((x) => c01((+x || 0) / 100)) };
  if (p.sw) {
    const s = swOf(p.sw, doc); if (!s) return null;
    if (s.grad) return inkOf(s.grad, doc);
    const t = p.tint == null ? 1 : c01(p.tint / 100);
    if (s.reg) return { cs: 'sep', name: 'All', alt: [1, 1, 1, 1], t, reg: true };
    const base = s.cmyk ? s.cmyk.map((x) => c01(x / 100)) : hexToCmyk(s.color).map((x) => x / 100);
    if (s.spot) return { cs: 'sep', name: s.name || 'Spot', alt: base, t, sw: s.id };
    return { cs: 'cmyk', v: scale4(base, t), rgb: !s.cmyk, hex: s.color };
  }
  if (p.g) return { grad: p, stops: p.stops.map((st) => ({ o: c01(st.o), v: stopCmyk(st), a: st.a })) };
  return null;
}
export const stopCmyk = (st) => (st.cmyk && (!st.cmykOf || st.cmykOf === st.c) ? st.cmyk : hexToCmyk(st.c)).map((x) => c01(x / 100));
const isRichBlack = (v) => v && v[3] >= 0.999 && v[0] + v[1] + v[2] < 0.001;

const PAINT_KEYS = ['fill', 'stroke'];
const leafSel = () => M.leaves(M.selected());
function setPaint(which, paint, label) {
  const objs = leafSel();
  if (!objs.length) { S.style[which] = paint; emit('style'); return []; }
  for (const o of objs) { o[which] = clone(paint); if (which === 'stroke' && paint && !o.sw) o.sw = 1; }
  done(label);
  return objs;
}
CMD.setCmyk = (v, which) => {
  which = which || (S.focusStroke ? 'stroke' : 'fill');
  const arr = Array.isArray(v) ? v : [v.c, v.m, v.y, v.k];
  return setPaint(which, { cmyk: arr.map((x) => Math.max(0, Math.min(100, Math.round((+x || 0) * 10) / 10))) }, 'Warna CMYK');
};
CMD.cmykDialog = async () => {
  const which = S.focusStroke ? 'stroke' : 'fill';
  const o = leafSel()[0];
  const cur = o ? o[which] : S.style[which];
  const ink = inkOf(cur);
  const v = ink && ink.cs === 'cmyk' ? ink.v.map((x) => Math.round(x * 100)) : ink && ink.cs === 'sep' ? ink.alt.map((x) => Math.round(x * 100)) : [0, 0, 0, 100];
  const r = await modal('Warna CMYK', [
    { key: 'which', label: 'Untuk', type: 'select', value: which, options: [['fill', 'Isi'], ['stroke', 'Garis']] },
    { key: 'c', label: 'C (cyan) %', type: 'num', value: v[0] }, { key: 'm', label: 'M (magenta) %', type: 'num', value: v[1] },
    { key: 'y', label: 'Y (kuning) %', type: 'num', value: v[2] }, { key: 'k', label: 'K (hitam) %', type: 'num', value: v[3] },
  ]);
  if (!r) return null;
  return CMD.setCmyk([r.c, r.m, r.y, r.k], r.which);
};
function addSwatch(sw, apply) {
  S.doc.swatches.push(sw);
  if (apply) { const which = S.focusStroke ? 'stroke' : 'fill'; for (const o of leafSel()) o[which] = { sw: sw.id }; }
  done(sw.spot ? 'Swatch spot' : 'Swatch CMYK');
  return sw;
}
/** New spot colour (e.g. a Pantone the printer mixes): name + CMYK look-alike. */
CMD.newSpotSwatch = ({ name = 'Spot 1', cmyk, apply = false } = {}) => {
  const v = (cmyk || hexToCmyk(M.resolvePaint(S.style.fill) || '#000000')).map((x) => +x || 0);
  return addSwatch({ id: M.uid('sw'), name: String(name).trim() || 'Spot', cmyk: v, color: cmykToHex(v), spot: true }, apply);
};
CMD.newProcessSwatch = ({ name, cmyk, apply = false } = {}) => {
  const v = (cmyk || [0, 0, 0, 100]).map((x) => +x || 0);
  return addSwatch({ id: M.uid('sw'), name: name || `C${v[0]} M${v[1]} Y${v[2]} K${v[3]}`, cmyk: v, color: cmykToHex(v) }, apply);
};
const parseCmyk = (s) => { const a = String(s || '').split(/[\s,;/]+/).filter(Boolean).map(Number); return a.length === 4 && a.every((x) => x >= 0 && x <= 100) ? a : null; };
CMD.spotSwatchDialog = async (spot = true) => {
  const o = leafSel()[0]; const ink = inkOf(o ? o.fill : S.style.fill);
  const v = ink && ink.v ? ink.v.map((x) => Math.round(x * 100)) : [0, 0, 0, 100];
  const r = await modal(spot ? 'Swatch Spot Baru' : 'Swatch CMYK Baru', [
    { key: 'name', label: 'Nama', type: 'text', value: spot ? 'PANTONE ' : '' },
    { key: 'cmyk', label: 'C M Y K (%, pisah spasi)', type: 'text', value: v.join(' ') },
    { key: 'apply', label: 'Pakai ke objek terpilih', type: 'check', value: true },
  ]);
  if (!r) return null;
  const c = parseCmyk(r.cmyk); if (!c) { toast('Isi 4 angka 0–100, mis. "0 91 76 6"'); return null; }
  return spot ? CMD.newSpotSwatch({ name: r.name, cmyk: c, apply: r.apply }) : CMD.newProcessSwatch({ name: r.name || undefined, cmyk: c, apply: r.apply });
};
/** Apply a swatch (by id or name) at a tint. */
CMD.applySwatch = (idOrName, { which, tint } = {}) => {
  const s = S.doc.swatches.find((x) => x.id === idOrName || x.name === idOrName); if (!s) return [];
  which = which || (S.focusStroke ? 'stroke' : 'fill');
  return setPaint(which, s.grad ? clone(s.grad) : tint != null && tint < 100 ? { sw: s.id, tint: +tint } : { sw: s.id }, 'Swatch');
};
/** Tint of the swatch colour on the selection (a plain colour first becomes a process swatch). */
CMD.setTint = (tint, which) => {
  which = which || (S.focusStroke ? 'stroke' : 'fill');
  tint = Math.max(0, Math.min(100, +tint || 0));
  const objs = leafSel(); let n = 0;
  for (const o of objs) {
    let p = o[which]; if (!p) continue;
    if (typeof p === 'string' || p.cmyk) {
      const v = p.cmyk || hexToCmyk(p);
      let s = S.doc.swatches.find((x) => x.cmyk && !x.spot && !x.reg && x.cmyk.join() === v.join());
      if (!s) { s = { id: M.uid('sw'), name: `C${v[0]} M${v[1]} Y${v[2]} K${v[3]}`, cmyk: v, color: cmykToHex(v) }; S.doc.swatches.push(s); }
      p = { sw: s.id };
    }
    if (!p.sw) continue;
    o[which] = tint >= 100 ? { sw: p.sw } : { sw: p.sw, tint };
    n++;
  }
  if (n) done('Tint'); else toast('Pilih objek dengan warna swatch / CMYK');
  return n;
};
CMD.tintDialog = async () => {
  const o = leafSel()[0]; const which = S.focusStroke ? 'stroke' : 'fill';
  const r = await modal('Tint', [{ key: 't', label: 'Tint (%)', type: 'num', value: o?.[which]?.tint ?? 50 }, { key: 'which', label: 'Untuk', type: 'select', value: which, options: [['fill', 'Isi'], ['stroke', 'Garis']] }]);
  return r ? CMD.setTint(r.t, r.which) : null;
};
/** Plain (RGB hex) colours → CMYK values, for the selection or the whole document (swatches included). */
CMD.convertToCmyk = ({ scope = 'sel', commit = true } = {}) => {
  let n = 0;
  const conv = (p) => {
    if (typeof p === 'string') { const hx = normHex(p); if (!hx) return p; n++; return { cmyk: hexToCmyk(hx) }; }
    if (p && p.g) { for (const st of p.stops) if (!(st.cmyk && st.cmykOf === st.c)) { st.cmyk = hexToCmyk(st.c); st.cmykOf = st.c; n++; } }
    return p;
  };
  const doObj = (o) => {
    for (const k of PAINT_KEYS) if (o[k]) o[k] = conv(o[k]);
    for (const e of o.extra || []) if (e.paint) e.paint = conv(e.paint);
  };
  if (scope === 'doc') {
    M.walk(S.doc, (o) => { doObj(o); });
    for (const s of S.doc.symbols || []) { const rec = (arr) => arr.forEach((o) => { doObj(o); if (o.children) rec(o.children); }); rec(s.children); }
    for (const s of S.doc.swatches) {
      if (s.grad) conv(s.grad);
      else if (!s.cmyk && s.color && !s.reg) { s.cmyk = hexToCmyk(s.color); n++; }
    }
  } else {
    const sel = M.selected(); if (!sel.length) { toast('Pilih objek dulu (atau Konversi Dokumen)'); return 0; }
    for (const o of M.leaves(sel)) doObj(o);
  }
  if (commit) { if (n) done('Konversi ke CMYK'); toast(n ? `${n} warna dikonversi ke CMYK` : 'Semua warna sudah CMYK'); }
  return n;
};
/** Overprint for fill / stroke of the selection (toggle, or force with on). */
CMD.toggleOverprint = (which = 'fill', on) => {
  const objs = leafSel(); if (!objs.length) { toast('Pilih objek dulu'); return null; }
  const key = which === 'stroke' ? 'opStroke' : 'opFill';
  const val = on == null ? !objs.every((o) => o[key]) : !!on;
  for (const o of objs) { if (val) o[key] = true; else delete o[key]; }
  done('Overprint'); toast(`Overprint ${which === 'stroke' ? 'garis' : 'isi'}: ${val ? 'aktif' : 'mati'}`);
  return val;
};

// ================================================================ bleed guide, extend to bleed, trim marks
R.setHook('afterArt', (c) => {
  if (S.ui.showBleed === false || !S.doc) return;
  const b = bleedPt(); if (!b.some((v) => v > 0)) return;
  const z = S.view.z || 1;
  c.save(); c.strokeStyle = 'rgba(230,40,40,0.9)'; c.lineWidth = 1 / z;
  for (const ab of S.doc.artboards) c.strokeRect(ab.x - b[3], ab.y - b[0], ab.w + b[1] + b[3], ab.h + b[0] + b[2]);
  c.restore();
});
CMD.toggleBleed = () => { S.ui.showBleed = S.ui.showBleed === false; emit('ui'); R.request(); return S.ui.showBleed; };

const abOfBox = (bx) => {
  const cx = (bx[0] + bx[2]) / 2, cy = (bx[1] + bx[3]) / 2;
  return S.doc.artboards.find((a) => cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h) || S.doc.artboards[S.abIndex || 0];
};
/** Edges of objects that sit on the trim are pushed out to the bleed edge (paths: nodes; images: stretched). */
CMD.extendToBleed = ({ tol = 1, commit = true } = {}) => {
  const objs = leafSel(); if (!objs.length) { toast('Pilih objek yang menyentuh tepi artboard'); return 0; }
  const b = bleedPt(); let n = 0;
  for (const o of objs) {
    const bx = M.objBox(o); if (!G.boxOk(bx)) continue;
    const ab = abOfBox(bx); if (!ab) continue;
    const L = ab.x, T = ab.y, Rr = ab.x + ab.w, B = ab.y + ab.h;
    const dx = (x) => (Math.abs(x - L) <= tol ? -(x - L) - b[3] : Math.abs(x - Rr) <= tol ? Rr - x + b[1] : 0);
    const dy = (y) => (Math.abs(y - T) <= tol ? -(y - T) - b[0] : Math.abs(y - B) <= tol ? B - y + b[2] : 0);
    if (o.type === 'path') {
      let moved = false;
      for (const s of o.subs) for (const nd of s.nodes) {
        const mx = dx(nd.x), my = dy(nd.y);
        if (mx || my) { nd.x += mx; nd.ix += mx; nd.ox += mx; nd.y += my; nd.iy += my; nd.oy += my; moved = true; }
      }
      if (moved) n++;
    } else if (o.type === 'image') {
      const nb = [bx[0] + dx(bx[0]), bx[1] + dy(bx[1]), bx[2] + dx(bx[2]), bx[3] + dy(bx[3])];
      if (nb.join() === bx.join()) continue;
      const sx = (nb[2] - nb[0]) / (bx[2] - bx[0]), sy = (nb[3] - nb[1]) / (bx[3] - bx[1]);
      o.m = G.mul([sx, 0, 0, sy, nb[0] - bx[0] * sx, nb[1] - bx[1] * sy], o.m); n++;
    }
  }
  if (commit) { if (n) done('Perluas ke bleed'); toast(n ? `${n} objek diperluas sampai bleed` : 'Tidak ada tepi objek yang menempel di garis potong'); }
  return n;
};
/** Crop marks around the selection (or the active artboard), in Registration colour. */
CMD.makeCropMarks = ({ commit = true, box } = {}) => {
  const sb = box || M.selBox(M.selected(), false);
  const ab = S.doc.artboards[S.abIndex || 0];
  const bx = sb || [ab.x, ab.y, ab.x + ab.w, ab.y + ab.h];
  const reg = regSwatch();
  const off = Math.max(3 * MM, Math.max(...bleedPt())), len = 5 * MM;
  const st = { stroke: { sw: reg.id }, fill: null, sw: 0.3 };
  const ln = (x0, y0, x1, y1) => M.makePath(G.lineSubs(x0, y0, x1, y1), st);
  const [x0, y0, x1, y1] = bx; const kids = [];
  for (const [x, sx] of [[x0, -1], [x1, 1]]) for (const [y, sy] of [[y0, -1], [y1, 1]]) {
    kids.push(ln(x + sx * off, y, x + sx * (off + len), y), ln(x, y + sy * off, x, y + sy * (off + len)));
  }
  const g = M.makeGroup(kids, { name: 'Tanda Potong', cropMarks: true });
  M.activeLayer().children.push(g);
  if (commit) { S.sel = [g.id]; done('Tanda potong'); }
  return g;
};

// ================================================================ fonts
async function fontIssue(o) {
  const font = await V3.loadFont(o.font || 'Segoe UI', o.weight || 400, !!o.italic);
  if (!font) return 'tidak terbaca';
  const fam = (font.names?.fontFamily?.en || font.names?.preferredFamily?.en || '').toLowerCase();
  const want = String(o.font || 'Segoe UI').toLowerCase();
  return fam && (fam.includes(want) || want.includes(fam)) ? null : `diganti ${font.names?.fontFamily?.en || '?'}`;
}

// ================================================================ preflight
/** Checks the document for print. Returns { errors, warnings, info } of { msg, ids }. */
CMD.preflight = async ({ artboards, standard } = {}) => {
  const doc = S.doc, P = printOf(doc), std = standard || P.standard;
  await R.preloadImages(doc);
  const out = { errors: [], warnings: [], info: [] };
  const bag = new Map();
  const add = (lvl, key, msg, id) => { const k = lvl + key; let e = bag.get(k); if (!e) { e = { lvl, msg, ids: [] }; bag.set(k, e); } if (id && !e.ids.includes(id)) e.ids.push(id); };
  const idx = artboards || doc.artboards.map((_, i) => i);
  const abs = idx.map((i) => doc.artboards[i]).filter(Boolean);
  const b = bleedPt(doc);
  const inks = new Set();
  const checkInk = (o, p, what) => {
    const k = inkOf(p, doc); if (!k) return;
    const each = k.grad ? k.stops.map((s) => ({ cs: 'cmyk', v: s.v, a: s.a })) : [k];
    if (k.grad && k.stops.some((s) => s.a != null && s.a < 1)) add(std === 'x1a' ? 'errors' : 'warnings', 'galpha', 'Gradien dengan transparansi stop', o.id);
    if (typeof p === 'string' || k.rgb || (k.grad && k.grad.stops.some((s) => !(s.cmyk && (!s.cmykOf || s.cmykOf === s.c))))) add('warnings', 'rgb', 'Warna RGB — dikonversi otomatis ke CMYK saat ekspor (cek hasilnya, atau Konversi ke CMYK dulu)', o.id);
    for (const e of each) {
      if (e.cs === 'sep') { inks.add(e.reg ? '[Registration]' : e.name); continue; }
      const v = e.v; ['C', 'M', 'Y', 'K'].forEach((n, i) => { if (v[i] > 0.001) inks.add(n); });
      const tac = (v[0] + v[1] + v[2] + v[3]) * 100;
      if (tac > P.tac + 0.5) add('warnings', 'tac', `Total tinta > ${P.tac}% (mis. ${Math.round(tac)}%) — bisa basah / set-off`, o.id);
      if (o.type === 'text' && what === 'fill' && o.size < 9 && v.filter((x) => x > 0.05).length >= 2) add('warnings', 'smalltxt', 'Teks kecil (< 9 pt) dengan 2 tinta atau lebih — rawan meleset registrasi; pakai 100% K atau satu tinta', o.id);
    }
  };
  const vis = (bx) => abs.some((a) => bx[2] > a.x - b[3] && bx[0] < a.x + a.w + b[1] && bx[3] > a.y - b[0] && bx[1] < a.y + a.h + b[2]);
  const texts = [];
  const visit = (o, mtx) => {
    if (o.hidden) return;
    let bx = M.objBox(o, doc, true); if (mtx) bx = G.boxTransform(bx, mtx);
    if (!G.boxOk(bx) || !vis(bx)) return;
    if (o.opacity != null && o.opacity < 1 || (o.blend && o.blend !== 'normal')) add(std === 'x1a' ? 'errors' : 'info', 'transp', std === 'x1a' ? 'Transparansi / blend tidak diizinkan di PDF/X-1a — pakai PDF/X-4 (atau buang transparansinya)' : 'Ada transparansi (didukung PDF/X-4)', o.id);
    const rfx = (o.effects || []).filter((e) => !e.off && ['shadow', 'glow', 'feather'].includes(e.type));
    if (rfx.length) add(std === 'x1a' ? 'errors' : 'warnings', 'rfx', std === 'x1a' ? 'Efek bayangan / glow / feather butuh transparansi — tidak bisa di PDF/X-1a' : 'Efek bayangan / glow / feather dirasterisasi 300 ppi', o.id);
    if (o.type === 'group') { for (const ch of o.children) visit(ch, mtx); return; }
    if (o.type === 'symbol') { const d = M.symbolDef(o.sym, doc); if (d) for (const ch of d.children) visit(ch, mtx ? G.mul(mtx, o.m) : o.m); return; }
    for (const k of PAINT_KEYS) if (o[k] && (k === 'fill' || o.sw > 0)) checkInk(o, o[k], k);
    for (const e of o.extra || []) if (!e.off && e.paint) checkInk(o, e.paint, e.kind);
    if (o.stroke && o.sw > 0) {
      const k = G.matScale(mtx || [1, 0, 0, 1, 0, 0]) || 1;
      if (o.sw * k < 0.25 - 1e-6) add('warnings', 'thin', 'Garis lebih tipis dari 0,25 pt — bisa hilang saat dicetak', o.id);
    }
    if (o.type === 'text' && String(o.text || '').trim()) texts.push(o);
    if (o.type === 'image') {
      const im = R.imageFor(o.key, doc);
      if (im) {
        const m = mtx ? G.mul(mtx, o.m) : o.m;
        const wIn = Math.hypot(m[0], m[1]) * o.w / 72, hIn = Math.hypot(m[2], m[3]) * o.h / 72;
        const ppi = Math.min(im.naturalWidth / wIn, im.naturalHeight / hIn);
        if (ppi < 150) add('errors', 'ppi150', `Gambar resolusi rendah (< 150 ppi, mis. ${Math.round(ppi)} ppi) — akan pecah`, o.id);
        else if (ppi < 250) add('warnings', 'ppi250', `Gambar < 250 ppi (mis. ${Math.round(ppi)} ppi) — kurang tajam untuk cetak offset`, o.id);
      }
      if (std === 'x1a') add('info', 'imgcmyk', 'Gambar RGB dikonversi ke CMYK (X-1a)', o.id);
    }
    // touches the trim but stops there (no bleed)
    if (!mtx) for (const a of abs) {
      const e = 0.6, sides = [];
      if (Math.abs(bx[0] - a.x) < e && b[3] > 0) sides.push('kiri');
      if (Math.abs(bx[2] - (a.x + a.w)) < e && b[1] > 0) sides.push('kanan');
      if (Math.abs(bx[1] - a.y) < e && b[0] > 0) sides.push('atas');
      if (Math.abs(bx[3] - (a.y + a.h)) < e && b[2] > 0) sides.push('bawah');
      if (sides.length && (o.fill || o.type === 'image')) add('warnings', 'nobleed', 'Objek berhenti tepat di garis potong (tanpa bleed) — pakai Perluas ke Bleed', o.id);
    }
  };
  for (const l of doc.layers) { if (!l.visible || l.template) continue; for (const o of l.children) visit(o, null); }
  for (const o of texts) { const why = await fontIssue(o); if (why) add('warnings', 'font' + o.font, `Font "${o.font}" ${why} — teks dijadikan outline dengan font pengganti`, o.id); }
  if (std === 'x1a' || std === 'x4') {
    const cond = CONDITIONS[P.condition];
    const has = await window.bla.fs.exists(ICC_DIR + cond.file).catch(() => false);
    if (!has) add(std === 'x4' ? 'errors' : 'info', 'icc', `Profil ICC ${cond.file} tidak ada di PC ini — ${std === 'x4' ? 'PDF/X-4 butuh profil tertanam' : 'output intent ditulis tanpa profil (boleh untuk X-1a)'}`);
  }
  for (const e of bag.values()) out[e.lvl].push({ msg: e.msg, ids: e.ids });
  out.info.push({ msg: 'Tinta: ' + (['C', 'M', 'Y', 'K'].filter((x) => inks.has(x)).concat([...inks].filter((x) => x.length > 1).sort())).join(', '), ids: [] });
  for (const a of abs) out.info.push({ msg: `${a.name}: ${f(a.w / MM)} × ${f(a.h / MM)} mm, bleed ${printOf(doc).bleed.map(f).join('/')} mm`, ids: [] });
  out.inks = [...inks];
  out.ok = !out.errors.length;
  return out;
};
export function preflightText(r) {
  const L = [];
  const sec = (t, a, mark) => { if (!a.length) return; L.push(t); for (const e of a) L.push(`  ${mark} ${e.msg}${e.ids.length ? ` (${e.ids.length} objek)` : ''}`); };
  sec('GALAT', r.errors, '✗'); sec('PERINGATAN', r.warnings, '!'); sec('INFO', r.info, '·');
  if (!r.errors.length && !r.warnings.length) L.unshift('Tidak ada masalah ditemukan.');
  return L.join('\n');
}
CMD.preflightDialog = async () => {
  const r = await CMD.preflight();
  const ids = [...new Set([...r.errors, ...r.warnings].flatMap((e) => e.ids))];
  const ans = await modal(`Preflight — ${r.errors.length} galat, ${r.warnings.length} peringatan`, [
    { key: 'rep', label: 'Hasil', type: 'area', value: preflightText(r) },
    ...(ids.length ? [{ key: 'sel', label: 'Pilih objek bermasalah', type: 'check', value: false }] : []),
  ]);
  if (ans && ans.sel) { S.sel = ids.filter((id) => M.get(id)); emit('selection'); R.request(); }
  return r;
};

// ================================================================ print PDF writer
const BM = (b) => b.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join('');
const rnd16 = () => Array.from(crypto.getRandomValues(new Uint8Array(16))).map((x) => x.toString(16).padStart(2, '0')).join('');
const uuid = () => { const x = rnd16(); return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`; };

function subsOps(subs) {
  const o = [];
  for (const s of subs) {
    const ns = s.nodes; if (ns.length < 1) continue;
    o.push(`${f(ns[0].x)} ${f(ns[0].y)} m`);
    const seg = (a, b) => {
      const line = a.ox === a.x && a.oy === a.y && b.ix === b.x && b.iy === b.y;
      o.push(line ? `${f(b.x)} ${f(b.y)} l` : `${f(a.ox)} ${f(a.oy)} ${f(b.ix)} ${f(b.iy)} ${f(b.x)} ${f(b.y)} c`);
    };
    for (let i = 1; i < ns.length; i++) seg(ns[i - 1], ns[i]);
    if (s.closed && ns.length > 1) { seg(ns[ns.length - 1], ns[0]); o.push('h'); }
  }
  return o.join('\n');
}
const rgbToCmykFast = (r, g, b) => { const k = 1 - Math.max(r, g, b); if (k >= 0.999) return [0, 0, 0, 1]; return [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k]; };

class PrintWriter {
  constructor(L, pdf, doc, opts) {
    Object.assign(this, { L, pdf, doc, opts, ctx: pdf.context });
    this.x1a = opts.standard === 'x1a';
    this.transp = !this.x1a;
    this.cs = new Map(); this.gs = new Map(); this.sh = new Map(); this.xo = new Map();
    this.resDict = this.ctx.obj({}); this.resRef = this.ctx.register(this.resDict);
    this.warn = new Set(); this.inks = new Set(); this.n = 0;
  }
  name(map, key, make, prefix) { let e = map.get(key); if (!e) { e = { name: prefix + map.size, obj: make() }; map.set(key, e); } return e.name; }
  sepName(ink) {
    const key = ink.name + '|' + ink.alt.join();
    return this.name(this.cs, key, () => {
      const fn = this.ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: ink.alt.map((x) => +x.toFixed(4)), N: 1 });
      return this.ctx.register(this.ctx.obj([this.L.PDFName.of('Separation'), this.L.PDFName.of(ink.name), this.L.PDFName.of('DeviceCMYK'), this.ctx.register(fn)]));
    }, 'CS');
  }
  gsName(spec) {
    const key = JSON.stringify(spec);
    return this.name(this.gs, key, () => {
      const d = { Type: 'ExtGState' };
      if (spec.op != null) { d.OP = !!spec.OP; d.op = !!spec.op; d.OPM = 1; }
      if (spec.CA != null) d.CA = spec.CA;
      if (spec.ca != null) d.ca = spec.ca;
      if (spec.BM) d.BM = spec.BM;
      return this.ctx.register(this.ctx.obj(d));
    }, 'GS');
  }
  /** Colour operators for an ink (fill / stroke). */
  colorOps(ink, stroke) {
    if (ink.cs === 'cmyk') { if (ink.rgb) this.warn.add('rgb'); ['C', 'M', 'Y', 'K'].forEach((n, i) => ink.v[i] > 0.001 && this.inks.add(n)); return `${ink.v.map((x) => f(x)).join(' ')} ${stroke ? 'K' : 'k'}`; }
    this.inks.add(ink.reg ? '[Registration]' : ink.name);
    const n = this.sepName(ink);
    return stroke ? `/${n} CS ${f(ink.t)} SCN` : `/${n} cs ${f(ink.t)} scn`;
  }
  shading(k, box) {
    const gg = gradGeom(k.grad, box);
    const st = k.stops.slice().sort((a, b) => a.o - b.o);
    if (!st.length) return null;
    if (st[0].o > 0) st.unshift({ ...st[0], o: 0 });
    if (st[st.length - 1].o < 1) st.push({ ...st[st.length - 1], o: 1 });
    const fns = [], bounds = [], enc = [];
    for (let i = 0; i < st.length - 1; i++) {
      fns.push(this.ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: st[i].v.map((x) => +x.toFixed(4)), C1: st[i + 1].v.map((x) => +x.toFixed(4)), N: 1 }));
      if (i > 0) bounds.push(+st[i].o.toFixed(4)); enc.push(0, 1);
    }
    const fn = fns.length === 1 ? fns[0] : this.ctx.obj({ FunctionType: 3, Domain: [0, 1], Functions: fns, Bounds: bounds, Encode: enc });
    const coords = gg.radial ? [gg.x, gg.y, 0, gg.x, gg.y, gg.r] : [gg.x1, gg.y1, gg.x2, gg.y2];
    const sh = this.ctx.obj({ ShadingType: gg.radial ? 3 : 2, ColorSpace: 'DeviceCMYK', Coords: coords.map((v) => +v.toFixed(3)), Function: fn, Extend: [true, true] });
    for (let i = 0; i < 4; i++) if (k.stops.some((s) => s.v[i] > 0.001)) this.inks.add('CMYK'[i]);
    if (k.stops.some((s) => s.a != null && s.a < 1)) this.warn.add('galpha');
    if (k.grad.stops.some((s) => !(s.cmyk && (!s.cmykOf || s.cmykOf === s.c)))) this.warn.add('rgb');
    return this.name(this.sh, 'sh' + this.sh.size, () => this.ctx.register(sh), 'Sh');
  }
  /** Paints one area: kind 'fill' | 'stroke'. */
  paintPath(out, o, subs, p, kind, st = {}) {
    const ink = inkOf(p, this.doc); if (!ink) return;
    const rule = o.fillRule === 'evenodd' ? '*' : '';
    const box = G.subsBox(subs);
    const strokeState = (sw, dash, cap, join) => {
      const capN = { butt: 0, round: 1, square: 2 }[cap || 'butt'] ?? 0, joinN = { miter: 0, round: 1, bevel: 2 }[join || 'miter'] ?? 0;
      const d = dash && dash.length ? dash.map((v) => (v === 0 && cap === 'round' ? 0.001 : v)) : [];
      return `${f(sw)} w ${capN} J ${joinN} j ${f(o.miter || 10)} M [${d.map(f).join(' ')}] 0 d`;
    };
    const opKey = kind === 'fill' ? 'opFill' : 'opStroke';
    const black = ink.cs === 'cmyk' && isRichBlack(ink.v) && printOf(this.doc).overprintBlack;
    const op = !!o[opKey] || black;
    out.push('q');
    if (op) out.push(`/${this.gsName(kind === 'fill' ? { op: true, OP: false } : { op: false, OP: true })} gs`);
    if (st.opacity != null && st.opacity < 1 && this.transp) out.push(`/${this.gsName({ CA: +st.opacity.toFixed(3), ca: +st.opacity.toFixed(3) })} gs`);
    if (ink.grad) {
      if (kind === 'stroke') { // gradient strokes: solid mid colour
        this.warn.add('gstroke');
        const mid = ink.stops[Math.floor(ink.stops.length / 2)] || ink.stops[0];
        out.push(`${strokeState(st.sw ?? o.sw, st.dash !== undefined ? st.dash : o.dash, st.cap || o.cap, st.join || o.join)}`, `${mid.v.map(f).join(' ')} K`, subsOps(subs), 'S');
      } else {
        const sh = this.shading(ink, box);
        if (sh) out.push(subsOps(subs), `W${rule} n`, `/${sh} sh`);
      }
    } else if (kind === 'fill') {
      out.push(this.colorOps(ink, false), subsOps(subs), `f${rule}`);
    } else {
      const sw = st.sw ?? o.sw, sal = st.salign;
      out.push(this.colorOps(ink, true));
      if (sal === 'inside') out.push(subsOps(subs), `W${rule} n`, strokeState(sw * 2, st.dash !== undefined ? st.dash : o.dash, st.cap || o.cap, st.join || o.join), subsOps(subs), 'S');
      else if (sal === 'outside') {
        const big = G.rectSubs(box[0] - 1e4, box[1] - 1e4, box[2] - box[0] + 2e4, box[3] - box[1] + 2e4);
        out.push(subsOps(big), subsOps(subs), 'W* n', strokeState(sw * 2, st.dash !== undefined ? st.dash : o.dash, st.cap || o.cap, st.join || o.join), subsOps(subs), 'S');
      } else out.push(strokeState(sw, st.dash !== undefined ? st.dash : o.dash, st.cap || o.cap, st.join || o.join), subsOps(subs), 'S');
    }
    out.push('Q');
  }
  pathOps(out, o, subs) {
    const extra = (o.extra || []).filter((e) => !e.off);
    const doExtra = (pos) => { for (const e of extra) if ((e.pos || 'middle') === pos && e.paint) this.paintPath(out, o, subs, e.paint, e.kind === 'fill' ? 'fill' : 'stroke', { opacity: e.opacity, sw: e.sw, dash: e.dash || null, cap: e.cap, join: e.join }); };
    doExtra('bottom');
    const hasClosed = subs.some((s) => s.closed || s.nodes.length > 2);
    if (o.fill && hasClosed) this.paintPath(out, o, subs, o.fill, 'fill');
    doExtra('middle');
    if (o.stroke && o.sw > 0) {
      this.paintPath(out, o, subs, o.stroke, 'stroke', { salign: o.salign });
      for (const a of arrowsFor(o)) {
        if (a.bg) this.paintPath(out, { fillRule: 'nonzero' }, a.subs, { cmyk: [0, 0, 0, 0] }, 'fill');
        if (a.fill) this.paintPath(out, { fillRule: 'nonzero' }, a.subs, o.stroke, 'fill');
        else this.paintPath(out, { miter: 10 }, a.subs, o.stroke, 'stroke', { sw: a.sw, dash: null, cap: 'butt', join: 'miter' });
      }
    }
    doExtra('top');
  }
  async imageXObject(px, w, h, alpha, jpeg) {
    const { ctx } = this;
    let smask;
    if (alpha && this.transp) smask = ctx.register(ctx.flateStream(alpha, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    let dict;
    if (jpeg) dict = ctx.stream(jpeg, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: this.srgbCS, BitsPerComponent: 8, Filter: 'DCTDecode' });
    else dict = ctx.flateStream(px.data, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: px.cmyk ? 'DeviceCMYK' : this.srgbCS, BitsPerComponent: 8 });
    if (smask) dict.dict.set(this.L.PDFName.of('SMask'), smask);
    return this.name(this.xo, 'im' + this.xo.size, () => ctx.register(dict), 'Im');
  }
  /** Canvas pixels → { data, cmyk } + alpha (null when opaque). X-1a / no sRGB profile → CMYK, flattened on white. */
  pixels(cv) {
    const w = cv.width, hgt = cv.height, src = cv.getContext('2d').getImageData(0, 0, w, hgt).data;
    const n = w * hgt, toCmyk = this.x1a || !this.srgbCS;
    const data = new Uint8Array(n * (toCmyk ? 4 : 3)), al = new Uint8Array(n);
    let opaque = true;
    for (let i = 0; i < n; i++) {
      let r = src[i * 4] / 255, g = src[i * 4 + 1] / 255, b = src[i * 4 + 2] / 255; const a = src[i * 4 + 3];
      al[i] = a; if (a < 255) opaque = false;
      if (!this.transp && a < 255) { const t = a / 255; r = r * t + 1 - t; g = g * t + 1 - t; b = b * t + 1 - t; }
      if (toCmyk) { const v = rgbToCmykFast(r, g, b); for (let j = 0; j < 4; j++) data[i * 4 + j] = Math.round(c01(v[j]) * 255); }
      else { data[i * 3] = Math.round(r * 255); data[i * 3 + 1] = Math.round(g * 255); data[i * 3 + 2] = Math.round(b * 255); }
    }
    if (!opaque && !this.transp) this.warn.add('alphaflat');
    return { px: { data, cmyk: toCmyk }, alpha: opaque ? null : al };
  }
  async imageOps(out, o) {
    const im = R.imageFor(o.key, this.doc);
    if (!im) { this.warn.add('imgmissing'); return; }
    const src = this.doc.images[o.key] || '';
    let name;
    if (/^data:image\/jpe?g;base64,/i.test(src) && !this.x1a && this.srgbCS) {
      const bin = atob(src.slice(src.indexOf(',') + 1)); const by = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) by[i] = bin.charCodeAt(i);
      name = await this.imageXObject(null, im.naturalWidth, im.naturalHeight, null, by);
    } else {
      const cv = document.createElement('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight;
      cv.getContext('2d').drawImage(im, 0, 0);
      const { px, alpha } = this.pixels(cv);
      name = await this.imageXObject(px, cv.width, cv.height, alpha);
    }
    const m = G.mul(o.m, [o.w, 0, 0, -o.h, 0, o.h]);
    out.push('q', `${m.map(f).join(' ')} cm`, `/${name} Do`, 'Q');
  }
  async rasterOps(out, o) {
    const fx = (o.effects || []).filter((e) => !e.off);
    let pad = 2; for (const e of fx) pad = Math.max(pad, (e.blur ?? 4) * 2 + Math.abs(e.dx ?? 0) + Math.abs(e.dy ?? 0), (e.r || 4) * 2);
    const bx = M.objBox(o, this.doc, true); if (!G.boxOk(bx)) return;
    const x0 = bx[0] - pad, y0 = bx[1] - pad, W = bx[2] - bx[0] + pad * 2, H = bx[3] - bx[1] + pad * 2;
    const k = 300 / 72, cw = Math.max(1, Math.min(6000, Math.ceil(W * k))), ch = Math.max(1, Math.min(6000, Math.ceil(H * k)));
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    const c = cv.getContext('2d'); c.setTransform(cw / W, 0, 0, ch / H, -x0 * cw / W, -y0 * ch / H);
    R.drawObject(c, o, { doc: this.doc });
    const { px, alpha } = this.pixels(cv);
    const name = await this.imageXObject(px, cw, ch, alpha);
    out.push('q', `${f(W)} 0 0 ${f(-H)} ${f(x0)} ${f(y0 + H)} cm`, `/${name} Do`, 'Q');
    this.warn.add('raster');
  }
  async objOps(out, o) {
    if (o.hidden) return;
    const fx = (o.effects || []).filter((e) => !e.off && ['shadow', 'glow', 'feather'].includes(e.type));
    if (fx.length && this.transp) return this.rasterOps(out, o);
    if (fx.length) this.warn.add('fxdropped');
    const transp = (o.opacity != null && o.opacity < 1) || (o.blend && o.blend !== 'normal');
    if (transp && !this.transp) this.warn.add('transpdropped');
    if (transp && this.transp) {
      // transparency group: the object is drawn opaque into a form, the form is composited with CA/ca/BM
      const inner = []; const o2 = { ...o, opacity: 1, blend: 'normal' };
      await this.objOps(inner, o2);
      const bx = M.objBox(o, this.doc, true); const pad = 50;
      const form = this.ctx.flateStream(inner.join('\n'), { Type: 'XObject', Subtype: 'Form', BBox: [bx[0] - pad, bx[1] - pad, bx[2] + pad, bx[3] + pad].map((v) => +v.toFixed(3)), Group: { S: 'Transparency', CS: 'DeviceCMYK' }, Resources: this.resRef });
      const fn = this.name(this.xo, 'fm' + this.xo.size, () => this.ctx.register(form), 'Fm');
      const spec = {}; if (o.opacity != null && o.opacity < 1) { spec.CA = +o.opacity.toFixed(3); spec.ca = spec.CA; } if (o.blend && o.blend !== 'normal') spec.BM = BM(o.blend);
      out.push('q', `/${this.gsName(spec)} gs`, `/${fn} Do`, 'Q');
      return;
    }
    switch (o.type) {
      case 'path': this.pathOps(out, o, R.geomOf(o)); break;
      case 'text': {
        if (!String(o.text || '').trim()) break;
        const subs = await V3.textOutlineSubs(o);
        if (!subs || !subs.length) { this.warn.add('font'); break; }
        if (await fontIssue(o)) this.warn.add('font');
        this.pathOps(out, { ...o, type: 'path', fillRule: 'nonzero', salign: 'center', arrowS: null, arrowE: null }, subs);
        break;
      }
      case 'image': await this.imageOps(out, o); break;
      case 'group': {
        if (o.clip && o.children.length) {
          const clip = o.children[o.children.length - 1];
          let cs = null;
          if (clip.type === 'path') cs = R.geomOf(clip);
          else if (clip.type === 'text') cs = await V3.textOutlineSubs(clip);
          out.push('q');
          if (cs && cs.length) out.push(subsOps(cs), clip.fillRule === 'evenodd' ? 'W* n' : 'W n');
          for (let i = 0; i < o.children.length - 1; i++) await this.objOps(out, o.children[i]);
          out.push('Q');
          if (clip.type === 'path' && clip.stroke && clip.sw) this.pathOps(out, { ...clip, fill: null }, cs);
        } else for (const ch of o.children) await this.objOps(out, ch);
        break;
      }
      case 'symbol': {
        const d = M.symbolDef(o.sym, this.doc); if (!d) break;
        out.push('q', `${o.m.map(f).join(' ')} cm`);
        for (const ch of d.children) await this.objOps(out, ch);
        out.push('Q');
        break;
      }
    }
  }
  /** Printer's marks in page space (PDF units, y up). */
  async marksOps(out, geo, ab, pageNo, pages) {
    const P = printOf(this.doc), mk = P.marks;
    const { tx0, ty0, tx1, ty1, bl } = geo;   // trim box + bleed per side [t,r,b,l]
    const reg = { cs: 'sep', name: 'All', alt: [1, 1, 1, 1], t: 1, reg: true };
    const off = Math.max(3 * MM, ...bl), len = 5 * MM;
    out.push('q', this.colorOps(reg, true), '0.3 w 0 J [] 0 d');
    if (mk.crop) {
      for (const [x, sx] of [[tx0, -1], [tx1, 1]]) for (const [y, sy] of [[ty0, -1], [ty1, 1]]) {
        out.push(`${f(x + sx * off)} ${f(y)} m ${f(x + sx * (off + len))} ${f(y)} l S`, `${f(x)} ${f(y + sy * off)} m ${f(x)} ${f(y + sy * (off + len))} l S`);
      }
    }
    if (mk.reg) {
      const r = 2.2 * MM, d = off + len / 2;
      const target = (cx, cy) => {
        const e = G.ellipseSubs(cx, cy, r, r);
        out.push(subsOps(e), 'S', subsOps(G.ellipseSubs(cx, cy, r * 0.5, r * 0.5)), 'S', `${f(cx - r * 1.4)} ${f(cy)} m ${f(cx + r * 1.4)} ${f(cy)} l S`, `${f(cx)} ${f(cy - r * 1.4)} m ${f(cx)} ${f(cy + r * 1.4)} l S`);
      };
      const cx = (tx0 + tx1) / 2, cy = (ty0 + ty1) / 2;
      target(cx, ty1 + d); target(tx0 - d, cy); target(tx1 + d, cy);   // bottom margin holds the page info
    }
    out.push('Q');
    if (mk.colorBars) {
      const s = Math.max(1.5 * MM, Math.min(4 * MM, ((tx1 - tx0) / 2 - 6 * MM - 2 * MM) / 12)), y = ty1 + off + 0.5 * MM;
      const patches = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [1, 1, 0, 0], [1, 0, 1, 0], [0, 1, 1, 0], [0, 0, 0, 0.75], [0, 0, 0, 0.5], [0, 0, 0, 0.25], [0.5, 0.4, 0.4, 0], [0.25, 0.19, 0.19, 0]];
      let x = tx0 + 2 * MM;
      out.push('q');
      for (const v of patches) { out.push(`${v.map(f).join(' ')} k`, `${f(x)} ${f(y)} ${f(s)} ${f(s)} re f`); x += s; }
      out.push('Q');
    }
    if (mk.pageInfo) {
      const d = new Date(), pad = (n) => String(n).padStart(2, '0');
      const txt = `${S.name || 'Untitled'}  ·  ${ab.name}  ·  ${pageNo}/${pages}  ·  ${f(ab.w / MM)} × ${f(ab.h / MM)} mm  ·  ${STANDARDS[this.opts.standard]}${this.opts.standard === 'none' ? '' : ' ' + this.opts.condition}  ·  ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const t = { type: 'text', m: [1, 0, 0, 1, 0, 0], text: txt, font: 'Segoe UI', size: 6, weight: 400, italic: false, align: 'left', leading: 1.2, tracking: 0 };
      const subs = await V3.textOutlineSubs(t);
      if (subs && subs.length) {
        const tb = G.subsBox(subs), avail = tx1 - tx0 - 4 * MM, k = Math.min(1, avail / Math.max(1, tb[2] - tb[0]));
        const ox = tx0 + 2 * MM, oy = ty0 - off - 0.8 * MM;
        out.push('q', `${f(k)} 0 0 ${f(-k)} ${f(ox)} ${f(oy)} cm`, this.colorOps({ cs: 'cmyk', v: [0, 0, 0, 1] }, false), subsOps(subs), 'f', 'Q');
      }
    }
  }
}

/** Builds the print PDF. opts: { artboards, standard, bleed (mm), marks, condition }. Returns { bytes, warnings, inks }. */
export async function buildPrintPdf(opts = {}) {
  const doc = S.doc;
  const P = printOf(doc);
  const std = opts.standard || P.standard;
  const cond = CONDITIONS[opts.condition || P.condition];
  const bleed = (opts.bleed != null ? (Array.isArray(opts.bleed) ? opts.bleed : [opts.bleed, opts.bleed, opts.bleed, opts.bleed]) : P.bleed).map((v) => v * MM);
  const marks = { ...P.marks, ...(opts.marks || {}) };
  const anyMark = marks.crop || marks.reg || marks.colorBars || marks.pageInfo;
  const L = await pdfLib();
  const { PDFDocument, PDFName, PDFString, PDFHexString } = L;
  await R.preloadImages(doc);
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const ctx = pdf.context;
  if (L.PDFHeader) ctx.header = L.PDFHeader.forVersion(1, std === 'x1a' ? 3 : std === 'x4' ? 6 : 4);
  const W = new PrintWriter(L, pdf, doc, { standard: std, condition: cond.id });
  // ICC: output profile (CMYK) and sRGB for RGB images (X-4 / none only)
  const readIcc = async (file) => { try { return (await window.bla.fs.exists(ICC_DIR + file)) ? await window.bla.fs.read(ICC_DIR + file) : null; } catch { return null; } };
  const outIcc = std !== 'none' ? await readIcc(cond.file) : null;
  W.srgbCS = null;
  if (std !== 'x1a') {
    const srgb = await readIcc('sRGB Color Space Profile.icm');
    if (srgb) W.srgbCS = ctx.obj([PDFName.of('ICCBased'), ctx.register(ctx.flateStream(srgb, { N: 3, Alternate: 'DeviceRGB' }))]);
  }
  const prevName = R.geomOf;
  const idx = opts.artboards || doc.artboards.map((_, i) => i);
  let pageNo = 0;
  for (const i of idx) {
    const ab = doc.artboards[i]; if (!ab) continue; pageNo++;
    const [bt, br, bb, bl] = bleed;
    const mm = anyMark ? Math.max(3 * MM, ...bleed) + 5 * MM + 6 * MM : 0;
    const ml = Math.max(bl, mm), mr = Math.max(br, mm), mt = Math.max(bt, mm), mb = Math.max(bb, mm);
    const PW = ab.w + ml + mr, PH = ab.h + mt + mb;
    const page = pdf.addPage([PW, PH]);
    const tx0 = ml, ty0 = mb, tx1 = ml + ab.w, ty1 = mb + ab.h;
    const box = (a) => ctx.obj(a.map((v) => +v.toFixed(3)));
    page.node.set(PDFName.of('TrimBox'), box([tx0, ty0, tx1, ty1]));
    page.node.set(PDFName.of('BleedBox'), box([tx0 - bl, ty0 - bb, tx1 + br, ty1 + bt]));
    const out = ['q', `${f(tx0 - bl)} ${f(ty0 - bb)} ${f(ab.w + bl + br)} ${f(ab.h + bt + bb)} re W n`, `1 0 0 -1 ${f(ml - ab.x)} ${f(PH - mt + ab.y)} cm`];
    if (ab.bg && normHex(ab.bg) && normHex(ab.bg) !== '#ffffff') W.paintPath(out, { fillRule: 'nonzero' }, G.rectSubs(ab.x - bl, ab.y - bt, ab.w + bl + br, ab.h + bt + bb), ab.bgCmyk ? { cmyk: ab.bgCmyk } : ab.bg, 'fill');
    const vis = [ab.x - bl, ab.y - bt, ab.x + ab.w + br, ab.y + ab.h + bb];
    for (const l of doc.layers) {
      if (!l.visible || l.template || l.print === false) continue;
      for (const o of l.children) {
        const bx = M.objBox(o, doc, true);
        if (G.boxOk(bx) && (bx[2] < vis[0] || bx[0] > vis[2] || bx[3] < vis[1] || bx[1] > vis[3])) continue;
        await W.objOps(out, o);
      }
    }
    out.push('Q');
    if (anyMark) await W.marksOps(out, { tx0, ty0, tx1, ty1, bl: bleed }, ab, pageNo, idx.length);
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(out.join('\n'))));
    page.node.set(PDFName.of('Resources'), W.resRef);
  }
  void prevName;
  // resources (shared by every page and form)
  const map = (m) => { const d = ctx.obj({}); for (const e of m.values()) d.set(PDFName.of(e.name), e.obj); return d; };
  if (W.cs.size) W.resDict.set(PDFName.of('ColorSpace'), map(W.cs));
  if (W.gs.size) W.resDict.set(PDFName.of('ExtGState'), map(W.gs));
  if (W.sh.size) W.resDict.set(PDFName.of('Shading'), map(W.sh));
  if (W.xo.size) W.resDict.set(PDFName.of('XObject'), map(W.xo));
  // document info + PDF/X identification
  const title = S.name || 'Untitled', now = new Date();
  pdf.setTitle(title); pdf.setCreator('BLA Vector'); pdf.setProducer(`BLA Vector ${S.version || ''}`.trim());
  pdf.setCreationDate(now); pdf.setModificationDate(now);
  const info = pdf.getInfoDict();
  info.set(PDFName.of('Trapped'), PDFName.of('False'));
  if (std === 'x1a') { info.set(PDFName.of('GTS_PDFXVersion'), PDFString.of('PDF/X-1:2001')); info.set(PDFName.of('GTS_PDFXConformance'), PDFString.of('PDF/X-1a:2001')); }
  if (std === 'x4') info.set(PDFName.of('GTS_PDFXVersion'), PDFString.of('PDF/X-4'));
  if (std !== 'none') {
    const oi = { Type: 'OutputIntent', S: 'GTS_PDFX', OutputConditionIdentifier: PDFString.of(cond.id), OutputCondition: PDFString.of(cond.info), RegistryName: PDFString.of('http://www.color.org'), Info: PDFString.of(cond.info) };
    const oiD = ctx.obj(oi);
    if (outIcc) oiD.set(PDFName.of('DestOutputProfile'), ctx.register(ctx.flateStream(outIcc, { N: 4 })));
    else W.warn.add('noicc');
    pdf.catalog.set(PDFName.of('OutputIntents'), ctx.obj([ctx.register(oiD)]));
  }
  if (std === 'x4') {
    const iso = now.toISOString().replace(/\.\d+Z$/, 'Z'), esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:pdfxid="http://www.npes.org/pdfx/ns/id/">\n<dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${esc(title)}</rdf:li></rdf:Alt></dc:title>\n<xmp:CreateDate>${iso}</xmp:CreateDate><xmp:ModifyDate>${iso}</xmp:ModifyDate><xmp:MetadataDate>${iso}</xmp:MetadataDate><xmp:CreatorTool>BLA Vector</xmp:CreatorTool>\n<pdf:Producer>${esc(`BLA Vector ${S.version || ''}`.trim())}</pdf:Producer><pdf:Trapped>False</pdf:Trapped>\n<xmpMM:DocumentID>uuid:${uuid()}</xmpMM:DocumentID><xmpMM:InstanceID>uuid:${uuid()}</xmpMM:InstanceID><xmpMM:VersionID>1</xmpMM:VersionID><xmpMM:RenditionClass>default</xmpMM:RenditionClass>\n<pdfxid:GTS_PDFXVersion>PDF/X-4</pdfxid:GTS_PDFXVersion>\n</rdf:Description></rdf:RDF></x:xmpmeta>\n<?xpacket end="w"?>`;
    pdf.catalog.set(PDFName.of('Metadata'), ctx.register(ctx.stream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' })));
  }
  const id = rnd16();
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(id), PDFHexString.of(id)]);
  const bytes = await pdf.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  // header version (same length, so xref offsets stay valid): X-1a → 1.3, X-4 → 1.6, none → 1.4
  const ver = std === 'x1a' ? '3' : std === 'x4' ? '6' : '4';
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[5] === 0x31 && bytes[6] === 0x2e) bytes[7] = ver.charCodeAt(0);
  const WARN = { rgb: 'warna RGB dikonversi ke CMYK', gstroke: 'garis gradien diganti warna tengah', galpha: 'transparansi stop gradien diabaikan', raster: 'efek dirasterisasi 300 ppi', fxdropped: 'efek bayangan/glow/feather dibuang (X-1a)', transpdropped: 'transparansi dibuang (X-1a)', alphaflat: 'gambar transparan diratakan di atas putih', font: 'ada font pengganti', noicc: 'profil ICC tidak tertanam', imgmissing: 'gambar tidak ditemukan' };
  return { bytes, warnings: [...W.warn].map((k) => WARN[k] || k), warnKeys: [...W.warn], inks: [...W.inks], pages: pageNo };
}

CMD.exportPrintPdf = async (opts = {}) => {
  if (!S.doc) return null;
  const r = await buildPrintPdf(opts);
  if (opts.bytesOnly || opts.noSave) return r;
  const res = await window.bla.exportFile({ defaultPath: `${S.name || 'Untitled'} - cetak.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }], data: r.bytes });
  if (res && !res.canceled) toast(`PDF cetak tersimpan (${r.pages} hlm, tinta ${r.inks.join(' ')})${r.warnings.length ? ' — ' + r.warnings.join('; ') : ''}`);
  return { ...r, saved: res };
};
CMD.exportPrintPdfDialog = async () => {
  const P = printOf();
  const r = await modal('Ekspor PDF Cetak', [
    { key: 'standard', label: 'Standar', type: 'select', value: P.standard, options: Object.entries(STANDARDS).map(([v, l]) => [v, l]) },
    { key: 'condition', label: 'Kondisi cetak', type: 'select', value: P.condition, options: Object.values(CONDITIONS).map((c) => [c.id, c.label]) },
    { key: 'bleed', label: 'Bleed (mm)', type: 'num', value: P.bleed[0] },
    { key: 'which', label: 'Halaman', type: 'select', value: 'all', options: [['all', 'Semua artboard'], ['cur', 'Artboard aktif saja']] },
    { key: 'crop', label: 'Tanda potong', type: 'check', value: P.marks.crop }, { key: 'reg', label: 'Tanda registrasi', type: 'check', value: P.marks.reg },
    { key: 'colorBars', label: 'Bar warna', type: 'check', value: P.marks.colorBars }, { key: 'pageInfo', label: 'Info halaman', type: 'check', value: P.marks.pageInfo },
  ]);
  if (!r) return null;
  CMD.printSettings({ standard: r.standard, condition: r.condition, bleed: +r.bleed || 0, marks: { crop: !!r.crop, reg: !!r.reg, colorBars: !!r.colorBars, pageInfo: !!r.pageInfo } });
  const artboards = r.which === 'cur' ? [S.abIndex || 0] : undefined;
  const pf = await CMD.preflight({ artboards });
  if (pf.errors.length) toast(`Preflight: ${pf.errors.length} galat — ${pf.errors[0].msg}`);
  return CMD.exportPrintPdf({ artboards });
};

// ================================================================ swatch panel look
{
  const st = document.createElement('style');
  st.textContent = '.swatch.spot{position:relative}.swatch.spot::after{content:"";position:absolute;right:1px;bottom:1px;width:0;height:0;border-left:6px solid transparent;border-bottom:6px solid #fff;filter:drop-shadow(0 0 1px #000)}.swatch.cmyk::before{content:"";position:absolute;left:1px;top:1px;width:3px;height:3px;border-radius:50%;background:#fff;box-shadow:0 0 1px #000}.swatch.cmyk{position:relative}';
  document.head.append(st);
}
export { h as _h, INKS as _INKS, pdfLib };
export { cmykToHex, hexToCmyk, hexToRgb } from "./paint.js";
export { tintHex } from "./paint.js";
