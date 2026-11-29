// v0.10: diagram shape library (Flowchart / Umum / Denah) + connectors that route around objects.
// A library shape is a group g with g.diag = { key }: part 0 is the main outline (keeps its style on Ganti Bentuk),
// other parts are detail lines; a text child is the label. Denah symbols are real size (mm) at the drawing scale.
// Elbow connectors (conn.avoid !== false) whose plain route crosses another object take an orthogonal grid route
// (Dijkstra, bend penalty) around the objects near them; containers (objects holding an end) are not obstacles.
// Straight connectors meet the real outline of circles / diamonds instead of their bounding box.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, addPanel, modal } from './ui.js';
import { symbolThumb } from './v03.js';
import * as V9 from './v09.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const N = G.N;
const PI = Math.PI;
const clone = (x) => JSON.parse(JSON.stringify(x));

// ================================================================ shape geometry (local coords, 0..w × 0..h)
const L = (...pts) => pts.map(([x, y]) => N(x, y));
const poly = (pts, closed = true) => ({ closed, nodes: L(...pts) });
/** Elliptic arc (cx, cy, rx, ry) from angle a0 to a1 (rad, y down) as cubic nodes. */
function arcNodes(cx, cy, rx, ry, a0, a1) {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (PI / 2) - 1e-9));
  const da = (a1 - a0) / n, k = (4 / 3) * Math.tan(da / 4);
  const pts = [];
  for (let i = 0; i <= n; i++) { const a = a0 + da * i; pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a), -Math.sin(a), Math.cos(a)]); }
  const nodes = pts.map(([x, y]) => N(x, y));
  for (let i = 0; i < n; i++) {
    const [x0, y0, tx0, ty0] = pts[i], [x1, y1, tx1, ty1] = pts[i + 1];
    nodes[i].ox = x0 + tx0 * rx * k; nodes[i].oy = y0 + ty0 * ry * k;
    nodes[i + 1].ix = x1 - tx1 * rx * k; nodes[i + 1].iy = y1 - ty1 * ry * k;
  }
  return nodes;
}
/** Joins node runs (shared end points merge) into one sub. */
function chain(pieces, closed = true) {
  const out = [];
  for (const p of pieces) for (const n0 of p) {
    const n = { ...n0 }, l = out[out.length - 1];
    if (l && Math.abs(l.x - n.x) < 1e-6 && Math.abs(l.y - n.y) < 1e-6) { l.ox = n.ox; l.oy = n.oy; continue; }
    out.push(n);
  }
  if (closed && out.length > 2) {
    const f = out[0], l = out[out.length - 1];
    if (Math.abs(l.x - f.x) < 1e-6 && Math.abs(l.y - f.y) < 1e-6) { f.ix = l.ix; f.iy = l.iy; out.pop(); }
  }
  return { closed, nodes: out };
}
const FILL = '#e8eef7', INK = '#1d1d1f', PLAN = '#ffffff';
const part = (subs, o = {}) => ({ subs: Array.isArray(subs) ? subs : [subs], style: { fill: FILL, stroke: INK, sw: 0.75, join: 'round', ...o } });
const line = (subs, o = {}) => part(subs, { fill: null, ...o });
const plan = (subs, o = {}) => part(subs, { fill: PLAN, sw: 0.35, ...o });
const planLine = (subs, o = {}) => part(subs, { fill: null, sw: 0.25, ...o });
const rect = (x, y, w, h, r = 0) => G.rectSubs(x, y, w, h, r);
const ell = (cx, cy, rx, ry) => G.ellipseSubs(cx, cy, rx, ry);
const seg = (x0, y0, x1, y1) => ({ closed: false, nodes: L([x0, y0], [x1, y1]) });
function docShape(w, h, y0 = 0) {
  return chain([L([0, y0], [w, y0], [w, y0 + h * 0.85]), [{ ...N(w, y0 + h * 0.85), ox: w * 0.62, oy: y0 + h * 0.62 }, { ...N(0, y0 + h * 0.85), ix: w * 0.38, iy: y0 + h * 1.1 }]]);
}
function cloud(w, h) {
  const cx = w / 2, cy = h / 2, rx = w * 0.42, ry = h * 0.36, n = 9;
  const pts = []; for (let i = 0; i < n; i++) { const a = -PI / 2 + (i * 2 * PI) / n; pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); }
  const nodes = pts.map(([x, y]) => N(x, y));
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n], m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    let nx = m[0] - cx, ny = m[1] - cy; const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    const b = Math.hypot(q[0] - p[0], q[1] - p[1]) * 0.62;
    nodes[i].ox = p[0] + nx * b; nodes[i].oy = p[1] + ny * b;
    const j = (i + 1) % n; nodes[j].ix = q[0] + nx * b; nodes[j].iy = q[1] + ny * b;
  }
  return fitBox({ closed: true, nodes }, w, h);
}
/** Scales / moves a sub so its drawn curve fills exactly 0..w × 0..h. */
function fitBox(s, w, h) {
  const b = G.boxOfPoints(G.flattenSub(s, 0.05));
  const sx = w / (b[2] - b[0] || 1), sy = h / (b[3] - b[1] || 1);
  G.transformSubs([s], [sx, 0, 0, sy, -b[0] * sx, -b[1] * sy]);
  return s;
}
/** Builds a closed shape box (w×h) back to a part list with the outline normalised to start at (0,0)-ish box. */
const chair = (x, y, w, h) => plan(rect(x, y, w, h, Math.min(w, h) * 0.15));

/** Shape library. w/h: paper mm (flowchart, umum) or real mm (denah, scaled by the drawing scale). */
export const SHAPES = {
  // ---------------------------------------------------------------- Flowchart
  proses: { cat: 'flow', name: 'Proses', w: 30, h: 15, make: (w, h) => [part(rect(0, 0, w, h))] },
  terminator: { cat: 'flow', name: 'Mulai / Selesai', text: 'Mulai', w: 30, h: 13, make: (w, h) => [part(rect(0, 0, w, h, h / 2))] },
  keputusan: { cat: 'flow', name: 'Keputusan', text: 'Ya?', w: 32, h: 20, make: (w, h) => [part(poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]))] },
  data: { cat: 'flow', name: 'Data (Input/Output)', text: 'Data', w: 32, h: 15, make: (w, h) => { const s = h * 0.45; return [part(poly([[s, 0], [w, 0], [w - s, h], [0, h]]))]; } },
  dokumen: { cat: 'flow', name: 'Dokumen', w: 30, h: 17, textAt: (w, h) => [w / 2, h * 0.42], make: (w, h) => [part(docShape(w, h))] },
  multiDokumen: { cat: 'flow', name: 'Banyak Dokumen', text: 'Dokumen', w: 32, h: 19, textAt: (w, h) => [w * 0.45, h * 0.5],
    make: (w, h) => { const d = h * 0.09, W = w - 2 * d, H = h - 2 * d; const at = (dx, dy) => { const s = docShape(W, H); G.transformSubs([s], G.tr(dx, dy)); return s; }; return [part(at(0, 2 * d)), part(at(2 * d, 0)), part(at(d, d)), part(at(0, 2 * d))]; } },
  terdefinisi: { cat: 'flow', name: 'Proses Terdefinisi', text: 'Subproses', w: 32, h: 15, make: (w, h) => [part(rect(0, 0, w, h)), line([seg(w * 0.1, 0, w * 0.1, h), seg(w * 0.9, 0, w * 0.9, h)])] },
  database: { cat: 'flow', name: 'Database', text: 'Data', w: 24, h: 20, textAt: (w, h) => [w / 2, h * 0.58],
    make: (w, h) => { const e = h * 0.13; return [part(chain([L([0, e], [0, h - e]), arcNodes(w / 2, h - e, w / 2, e, PI, 0), L([w, h - e], [w, e]), arcNodes(w / 2, e, w / 2, e, 0, -PI)])), line({ closed: false, nodes: arcNodes(w / 2, e, w / 2, e, PI, 0) })]; } },
  persiapan: { cat: 'flow', name: 'Persiapan', w: 32, h: 15, make: (w, h) => { const s = h * 0.35; return [part(poly([[s, 0], [w - s, 0], [w, h / 2], [w - s, h], [s, h], [0, h / 2]]))]; } },
  inputManual: { cat: 'flow', name: 'Input Manual', text: 'Input', w: 30, h: 15, textAt: (w, h) => [w / 2, h * 0.6], make: (w, h) => [part(poly([[0, h * 0.32], [w, 0], [w, h], [0, h]]))] },
  operasiManual: { cat: 'flow', name: 'Operasi Manual', text: 'Manual', w: 30, h: 15, make: (w, h) => [part(poly([[0, 0], [w, 0], [w - h * 0.35, h], [h * 0.35, h]]))] },
  penyimpanan: { cat: 'flow', name: 'Penyimpanan Internal', text: 'Simpan', w: 28, h: 17, make: (w, h) => [part(rect(0, 0, w, h)), line([seg(h * 0.22, 0, h * 0.22, h), seg(0, h * 0.22, w, h * 0.22)])] },
  delay: { cat: 'flow', name: 'Tunda', text: 'Tunda', w: 28, h: 15, textAt: (w, h) => [(w - h / 4) / 2, h / 2], make: (w, h) => [part(chain([L([0, 0], [w - h / 2, 0]), arcNodes(w - h / 2, h / 2, h / 2, h / 2, -PI / 2, PI / 2), L([w - h / 2, h], [0, h])]))] },
  display: { cat: 'flow', name: 'Tampilan', text: 'Tampil', w: 32, h: 15, make: (w, h) => [part(chain([L([0, h / 2], [w * 0.18, 0], [w - h / 2, 0]), arcNodes(w - h / 2, h / 2, h / 2, h / 2, -PI / 2, PI / 2), L([w - h / 2, h], [w * 0.18, h])]))] },
  konektor: { cat: 'flow', name: 'Konektor Halaman', text: 'A', w: 10, h: 10, make: (w, h) => [part(ell(w / 2, h / 2, w / 2, h / 2))] },
  offPage: { cat: 'flow', name: 'Ke Halaman Lain', text: '1', w: 16, h: 16, textAt: (w, h) => [w / 2, h * 0.4], make: (w, h) => [part(poly([[0, 0], [w, 0], [w, h * 0.62], [w / 2, h], [0, h * 0.62]]))] },
  kartu: { cat: 'flow', name: 'Kartu', text: 'Kartu', w: 30, h: 15, make: (w, h) => [part(poly([[w * 0.18, 0], [w, 0], [w, h], [0, h], [0, h * 0.35]]))] },
  merge: { cat: 'flow', name: 'Gabung', text: '', w: 18, h: 15, make: (w, h) => [part(poly([[0, 0], [w, 0], [w / 2, h]]))] },
  anotasi: { cat: 'flow', name: 'Anotasi', text: 'Catatan', w: 28, h: 13, textAt: (w, h) => [w * 0.12, h / 2], textAlign: 'left', make: (w, h) => [line(poly([[w * 0.22, 0], [0, 0], [0, h], [w * 0.22, h]], false))] },
  // ---------------------------------------------------------------- Umum
  kotakBulat: { cat: 'umum', name: 'Kotak Bulat', text: 'Teks', w: 30, h: 15, make: (w, h) => [part(rect(0, 0, w, h, h * 0.22))] },
  elips: { cat: 'umum', name: 'Elips', text: 'Teks', w: 30, h: 17, make: (w, h) => [part(ell(w / 2, h / 2, w / 2, h / 2))] },
  lingkaran: { cat: 'umum', name: 'Lingkaran', text: '1', w: 15, h: 15, make: (w, h) => [part(ell(w / 2, h / 2, w / 2, h / 2))] },
  segitiga: { cat: 'umum', name: 'Segitiga', text: '', w: 22, h: 19, textAt: (w, h) => [w / 2, h * 0.68], make: (w, h) => [part(poly([[w / 2, 0], [w, h], [0, h]]))] },
  panahKanan: { cat: 'umum', name: 'Panah Blok', text: '', w: 30, h: 15, make: (w, h) => { const a = w - h * 0.55; return [part(poly([[0, h * 0.27], [a, h * 0.27], [a, 0], [w, h / 2], [a, h], [a, h * 0.73], [0, h * 0.73]]))]; } },
  chevron: { cat: 'umum', name: 'Chevron (Tahap)', text: 'Tahap', w: 30, h: 13, make: (w, h) => { const s = h * 0.42; return [part(poly([[0, 0], [w - s, 0], [w, h / 2], [w - s, h], [0, h], [s, h / 2]]))]; } },
  callout: { cat: 'umum', name: 'Callout', text: 'Catatan', w: 30, h: 19, textAt: (w, h) => [w / 2, h * 0.36], make: (w, h) => [part(poly([[0, 0], [w, 0], [w, h * 0.72], [w * 0.42, h * 0.72], [w * 0.2, h], [w * 0.26, h * 0.72], [0, h * 0.72]]), { fill: '#fff8db' })] },
  heksagon: { cat: 'umum', name: 'Heksagon', text: 'Teks', w: 26, h: 22.5, make: (w, h) => [part(poly([[w / 4, 0], [w * 0.75, 0], [w, h / 2], [w * 0.75, h], [w / 4, h], [0, h / 2]]))] },
  segilima: { cat: 'umum', name: 'Segilima', text: '', w: 22, h: 21, textAt: (w, h) => [w / 2, h * 0.58], make: (w, h) => { const p = []; for (let i = 0; i < 5; i++) { const a = -PI / 2 + (i * 2 * PI) / 5; p.push([Math.cos(a), Math.sin(a)]); } const y0 = -1, y1 = Math.sin(-PI / 2 + (4 * PI) / 5), x1 = Math.cos(-PI / 2 + (2 * PI) / 5); return [part(poly(p.map(([x, y]) => [((x + x1) / (2 * x1)) * w, ((y - y0) / (y1 - y0)) * h])))]; } },
  panahDua: { cat: 'umum', name: 'Panah Dua Arah', text: '', w: 34, h: 15, make: (w, h) => { const a = h * 0.55; return [part(poly([[0, h / 2], [a, 0], [a, h * 0.27], [w - a, h * 0.27], [w - a, 0], [w, h / 2], [w - a, h], [w - a, h * 0.73], [a, h * 0.73], [a, h]]))]; } },
  plus: { cat: 'umum', name: 'Plus', text: '', w: 16, h: 16, make: (w, h) => { const a = w * 0.33, b = w * 0.67, c = h * 0.33, d = h * 0.67; return [part(poly([[a, 0], [b, 0], [b, c], [w, c], [w, d], [b, d], [b, h], [a, h], [a, d], [0, d], [0, c], [a, c]]))]; } },
  tabung: { cat: 'umum', name: 'Tabung', text: 'Teks', w: 30, h: 15, textAt: (w, h) => [w * 0.45, h / 2], make: (w, h) => { const e = h * 0.18; return [part(chain([L([e, 0], [w - e, 0]), arcNodes(w - e, h / 2, e, h / 2, -PI / 2, PI / 2), L([w - e, h], [e, h]), arcNodes(e, h / 2, e, h / 2, PI / 2, PI * 1.5)])), line({ closed: false, nodes: arcNodes(w - e, h / 2, e, h / 2, PI / 2, PI * 1.5) })]; } },
  awan: { cat: 'umum', name: 'Awan', text: 'Ide', w: 32, h: 20, make: (w, h) => [part(cloud(w, h))] },
  bintang: { cat: 'umum', name: 'Bintang', text: '', w: 18, h: 18, make: (w, h) => [part(G.starSubs(w / 2, h * 0.53, h * 0.5, h * 0.21, 5), { fill: '#f7c948' })] },
  kontainer: { cat: 'umum', name: 'Kontainer / Zona', text: 'Zona', w: 90, h: 60, textAt: (w, h) => [8, 5.5 * MM * 0.5], textAlign: 'left', size: 10,
    make: (w, h) => [part(rect(0, 0, w, h, 4), { fill: '#f6f8fb', stroke: '#8a94a6', sw: 0.75 }), part(rect(0, 0, w, 5.5 * MM, 4), { fill: '#dfe6f1', stroke: null })] },
  // ---------------------------------------------------------------- Denah (real mm)
  pintu: { cat: 'denah', real: true, name: 'Pintu Ayun 90', w: 900, h: 900, make: (w, h) => [plan(rect(0, 0, w * 0.045, h)), planLine({ closed: false, nodes: arcNodes(0, h, w, h, -PI / 2, 0) })] },
  pintuGanda: { cat: 'denah', real: true, name: 'Pintu Ganda 150', w: 1500, h: 750, make: (w, h) => { const t = w * 0.027; return [plan(rect(0, 0, t, h)), plan(rect(w - t, 0, t, h)), planLine([{ closed: false, nodes: arcNodes(0, h, w / 2, h, -PI / 2, 0) }, { closed: false, nodes: arcNodes(w, h, w / 2, h, -PI / 2, -PI) }])]; } },
  pintuGeser: { cat: 'denah', real: true, name: 'Pintu Geser 180', w: 1800, h: 110, make: (w, h) => [plan(rect(0, 0, w * 0.53, h * 0.5)), plan(rect(w * 0.47, h * 0.5, w * 0.53, h * 0.5))] },
  jendela: { cat: 'denah', real: true, name: 'Jendela 120', w: 1200, h: 150, make: (w, h) => [plan(rect(0, 0, w, h)), planLine([seg(0, h * 0.42, w, h * 0.42), seg(0, h * 0.58, w, h * 0.58)])] },
  tangga: { cat: 'denah', real: true, name: 'Tangga 100×300', w: 1000, h: 3000,
    make: (w, h) => { const n = 12, ls = []; for (let i = 1; i < n; i++) ls.push(seg(0, (h * i) / n, w, (h * i) / n)); return [plan(rect(0, 0, w, h)), planLine(ls), planLine([seg(w / 2, h * 0.96, w / 2, h * 0.06)], { arrowE: 'triangle', sw: 0.35 })]; } },
  kloset: { cat: 'denah', real: true, name: 'Kloset', w: 400, h: 700, make: (w, h) => [plan(ell(w / 2, h * 0.62, w * 0.42, h * 0.36)), plan(ell(w / 2, h * 0.64, w * 0.28, h * 0.25)), plan(rect(0, 0, w, h * 0.27, w * 0.05))] },
  wastafel: { cat: 'denah', real: true, name: 'Wastafel', w: 550, h: 450, make: (w, h) => [plan(rect(0, 0, w, h, w * 0.08)), plan(ell(w / 2, h * 0.56, w * 0.36, h * 0.32)), plan(ell(w / 2, h * 0.56, w * 0.035, w * 0.035), { fill: INK })] },
  shower: { cat: 'denah', real: true, name: 'Shower 90', w: 900, h: 900, make: (w, h) => [plan(rect(0, 0, w, h)), planLine([seg(0, 0, w, h), seg(w, 0, 0, h)]), plan(ell(w / 2, h / 2, w * 0.05, w * 0.05))] },
  bathtub: { cat: 'denah', real: true, name: 'Bathtub', w: 750, h: 1700, make: (w, h) => [plan(rect(0, 0, w, h, w * 0.08)), plan(rect(w * 0.08, w * 0.08, w * 0.84, h - w * 0.16, w * 0.3)), plan(ell(w / 2, h * 0.88, w * 0.04, w * 0.04), { fill: INK })] },
  kasur1: { cat: 'denah', real: true, name: 'Kasur 100×200', w: 1000, h: 2000, make: (w, h) => [plan(rect(0, 0, w, h)), plan(rect(w * 0.12, h * 0.04, w * 0.76, h * 0.12, w * 0.05)), planLine([seg(0, h * 0.3, w, h * 0.3), seg(0, h * 0.3, w * 0.3, h * 0.38)])] },
  kasur2: { cat: 'denah', real: true, name: 'Kasur 160×200', w: 1600, h: 2000, make: (w, h) => [plan(rect(0, 0, w, h)), plan(rect(w * 0.06, h * 0.04, w * 0.4, h * 0.12, w * 0.03)), plan(rect(w * 0.54, h * 0.04, w * 0.4, h * 0.12, w * 0.03)), planLine([seg(0, h * 0.3, w, h * 0.3), seg(0, h * 0.3, w * 0.2, h * 0.38)])] },
  sofa: { cat: 'denah', real: true, name: 'Sofa 3 Dudukan', w: 2000, h: 850, make: (w, h) => { const a = w * 0.09, cw = (w - 2 * a) / 3; return [plan(rect(a, h * 0.25, cw, h * 0.75)), plan(rect(a + cw, h * 0.25, cw, h * 0.75)), plan(rect(a + 2 * cw, h * 0.25, cw, h * 0.75)), plan(rect(0, 0, w, h * 0.25)), plan(rect(0, 0, a, h, a * 0.3)), plan(rect(w - a, 0, a, h, a * 0.3))]; } },
  mejaKursi: { cat: 'denah', real: true, name: 'Meja Makan 4 Kursi', w: 1200, h: 1500, make: (w, h) => { const cw = w * 0.36, ch = h * 0.27; return [chair(w * 0.08, 0, cw, ch), chair(w * 0.56, 0, cw, ch), chair(w * 0.08, h - ch, cw, ch), chair(w * 0.56, h - ch, cw, ch), plan(rect(0, h * 0.2, w, h * 0.6))]; } },
  mejaBundar: { cat: 'denah', real: true, name: 'Meja Bundar 4 Kursi', w: 1700, h: 1700, make: (w, h) => { const c = w * 0.265, d = w * 0.235; return [chair(w / 2 - c / 2, 0, c, d), chair(w / 2 - c / 2, h - d, c, d), chair(0, h / 2 - c / 2, d, c), chair(w - d, h / 2 - c / 2, d, c), plan(ell(w / 2, h / 2, w * 0.3, h * 0.3))]; } },
  kompor: { cat: 'denah', real: true, name: 'Kompor 4 Tungku', w: 600, h: 600, make: (w, h) => [plan(rect(0, 0, w, h)), planLine([...ell(w * 0.28, h * 0.28, w * 0.13, w * 0.13), ...ell(w * 0.72, h * 0.28, w * 0.13, w * 0.13), ...ell(w * 0.28, h * 0.72, w * 0.13, w * 0.13), ...ell(w * 0.72, h * 0.72, w * 0.13, w * 0.13)])] },
  kulkas: { cat: 'denah', real: true, name: 'Kulkas', w: 700, h: 700, make: (w, h) => [plan(rect(0, 0, w, h)), planLine([seg(0, h * 0.86, w, h * 0.86), seg(0, 0, w, h * 0.86), seg(w, 0, 0, h * 0.86)])] },
  kursi: { cat: 'denah', real: true, name: 'Kursi', w: 450, h: 450, make: (w, h) => [plan(rect(0, h * 0.2, w, h * 0.8, w * 0.06)), plan(rect(0, 0, w, h * 0.2, w * 0.06))] },
  mejaKerja: { cat: 'denah', real: true, name: 'Meja Kerja 120×60', w: 1200, h: 1000, make: (w, h) => [chair(w * 0.31, h * 0.55, w * 0.38, h * 0.45), plan(rect(0, 0, w, h * 0.6))] },
  pot: { cat: 'denah', real: true, name: 'Pot Tanaman', w: 500, h: 500, make: (w, h) => [plan(ell(w / 2, h / 2, w / 2, h / 2)), planLine([seg(w / 2, h * 0.1, w / 2, h * 0.9), seg(w * 0.1, h / 2, w * 0.9, h / 2), seg(w * 0.22, h * 0.22, w * 0.78, h * 0.78), seg(w * 0.78, h * 0.22, w * 0.22, h * 0.78)])] },
  lemari: { cat: 'denah', real: true, name: 'Lemari 120×60', w: 1200, h: 600, make: (w, h) => [plan(rect(0, 0, w, h)), planLine([seg(0, 0, w, h), seg(w, 0, 0, h)], { dash: [2, 1.5] })] },
};
export const CATS = [['flow', 'Flowchart'], ['umum', 'Umum'], ['denah', 'Denah (ukuran nyata)']];
export const drawScale = () => { const s = +S.doc?.dxfScale; return s > 1 ? s : 50; };
export const isShape = (o) => !!(o && o.type === 'group' && o.diag && SHAPES[o.diag.key]);

/** Paper size (pt) of a library shape at the current drawing scale. */
export function shapeSize(key) {
  const d = SHAPES[key]; if (!d) return null;
  const k = d.real ? MM / drawScale() : MM;
  return [d.w * k, d.h * k];
}
function makeLabel(d, w, h, x, y, text, size) {
  const [tx, ty] = d.textAt ? d.textAt(w, h) : [w / 2, h / 2];
  const lines = String(text).split('\n').length;
  const by = y + ty - ((lines - 1) * size * 1.2) / 2 + size * 0.35;
  const t = M.makeText(x + tx, by, text, { size, align: d.textAlign || 'center', fill: INK, stroke: null });
  t.diagText = true;
  return t;
}
/** Builds (does not add) a library shape group with its top-left at (x, y). opts: w, h (pt), text, size. */
export function buildShape(key, x = 0, y = 0, opts = {}) {
  const d = SHAPES[key]; if (!d) return null;
  const [w0, h0] = shapeSize(key);
  const w = opts.w ?? w0, hh = opts.h ?? h0;
  const kids = d.make(w, hh).map((p, i) => {
    const o = M.makePath(clone(p.subs), { ...p.style });
    G.transformSubs(o.subs, G.tr(x, y));
    o.diagPart = i;
    return o;
  });
  const text = opts.text ?? (d.real ? '' : d.text ?? d.name);
  if (text) kids.push(makeLabel(d, w, hh, x, y, text, opts.size ?? d.size ?? 9));
  return M.makeGroup(kids, { name: d.name, diag: { key } });
}
/** Box of a shape without its label. */
function outlineBox(g) {
  let b = G.emptyBox();
  for (const c of g.children) if (c.type !== 'text') b = G.boxUnion(b, M.objBox(c));
  return G.boxOk(b) ? b : M.objBox(g);
}
function viewCentre() {
  const ab = S.doc.artboards[S.abIndex || 0];
  return ab ? [ab.x + ab.w / 2, ab.y + ab.h / 2] : [0, 0];
}
const selShapes = () => S.sel.map(M.get).filter(isShape);
const firstPlain = () => S.sel.map(M.get).find((o) => o && !V9.isConn(o) && !(o.type === 'text' && o.connOf));

/** Places a library shape at the artboard centre (or opts.at = centre point). opts.after = 'right'|'down'|'left'|'up'
 *  puts it next to the selected object and connects them. Also: text, w, h, size, gap (pt), connect, commit. */
CMD.placeShape = (key, opts = {}) => {
  const d = SHAPES[key];
  if (!d) { toast('Bentuk tidak ditemukan'); return null; }
  if (d.real && !(+S.doc.dxfScale > 1)) toast('Simbol denah memakai skala 1:50 — atur di View › Skala Gambar');
  const g = buildShape(key, 0, 0, opts);
  const b = outlineBox(g), w = b[2] - b[0], hh = b[3] - b[1];
  const src = opts.after ? firstPlain() : null;
  let cx, cy;
  if (src) {
    const sb = M.objBox(src), gap = opts.gap ?? 36, sx = (sb[0] + sb[2]) / 2, sy = (sb[1] + sb[3]) / 2;
    [cx, cy] = { right: [sb[2] + gap + w / 2, sy], left: [sb[0] - gap - w / 2, sy], down: [sx, sb[3] + gap + hh / 2], up: [sx, sb[1] - gap - hh / 2] }[opts.after] || [sb[2] + gap + w / 2, sy];
  } else [cx, cy] = opts.at || viewCentre();
  M.transformObj(g, G.tr(cx - (b[0] + b[2]) / 2, cy - (b[1] + b[3]) / 2));
  let placed = false;
  if (src) for (const Ly of S.doc.layers) { const i = Ly.children.indexOf(src); if (i >= 0 && !Ly.locked) { Ly.children.splice(i + 1, 0, g); placed = true; break; } }
  if (!placed) M.addObject(g);
  if (src && opts.connect !== false) CMD.addConnector(src, g, { commit: false });
  if (opts.commit !== false) { S.sel = [g.id]; M.commit('Bentuk'); emit('selection'); R.request(); }
  return g;
};
/** Replaces the outline of the selected library shapes (size, style of the main outline, label and connectors kept). */
CMD.changeShape = (key) => {
  const d = SHAPES[key];
  if (!d) { toast('Bentuk tidak ditemukan'); return 0; }
  const gs = selShapes();
  if (!gs.length) { toast('Pilih bentuk dari pustaka dulu'); return 0; }
  for (const g of gs) {
    const b = outlineBox(g), w = b[2] - b[0], hh = b[3] - b[1];
    const old = SHAPES[g.diag.key], main = g.children.find((c) => c.diagPart === 0);
    const texts = g.children.filter((c) => c.type === 'text');
    const nu = buildShape(key, b[0], b[1], { w, h: hh, text: '' });
    if (main) { const m0 = nu.children.find((c) => c.diagPart === 0); for (const k of ['fill', 'stroke', 'sw', 'dash', 'opacity']) if (main[k] !== undefined) m0[k] = clone(main[k]); }
    // labels move with the anchor of the new shape
    const [ox, oy] = old.textAt ? old.textAt(w, hh) : [w / 2, hh / 2], [nx, ny] = d.textAt ? d.textAt(w, hh) : [w / 2, hh / 2];
    for (const t of texts) if (t.diagText) { t.m = [...t.m]; t.m[4] += nx - ox; t.m[5] += ny - oy; }
    g.children = [...nu.children, ...texts];
    g.diag = { key }; g.name = d.name;
  }
  M.commit('Ganti Bentuk'); emit('selection'); R.request();
  return gs.length;
};
/** Label of the selected library shapes ('' removes it). */
CMD.setShapeText = (text = '') => {
  const gs = selShapes();
  if (!gs.length) { toast('Pilih bentuk dari pustaka dulu'); return 0; }
  for (const g of gs) {
    const t = g.children.find((c) => c.type === 'text');
    if (!text) { g.children = g.children.filter((c) => c !== t); continue; }
    if (t) { t.text = text; continue; }
    const b = outlineBox(g), d = SHAPES[g.diag.key];
    g.children.push(makeLabel(d, b[2] - b[0], b[3] - b[1], b[0], b[1], text, d.size ?? 9));
  }
  M.commit('Teks Bentuk'); R.request();
  return gs.length;
};
CMD.shapeTextDialog = async () => {
  const g = selShapes()[0];
  if (!g) { toast('Pilih bentuk dari pustaka dulu'); return; }
  const cur = g.children.find((c) => c.type === 'text')?.text || '';
  const r = await modal('Teks Bentuk', [{ key: 'text', label: 'Teks (\\n = baris baru, kosong = hapus)', type: 'text', value: cur.replace(/\n/g, '\\n') }]);
  if (r) CMD.setShapeText(String(r.text || '').replace(/\\n/g, '\n'));
};
const shapeOptions = (cat) => Object.entries(SHAPES).filter(([, d]) => !cat || d.cat === cat).map(([k, d]) => [k, d.name]);
CMD.changeShapeDialog = async () => {
  const g = selShapes()[0];
  if (!g) { toast('Pilih bentuk dari pustaka dulu'); return; }
  const r = await modal('Ganti Bentuk', [{ key: 'key', label: 'Bentuk', type: 'select', value: g.diag.key, options: shapeOptions(SHAPES[g.diag.key].cat === 'denah' ? 'denah' : null).filter(([k]) => SHAPES[k].cat !== 'denah' || SHAPES[g.diag.key].cat === 'denah') }]);
  if (r) CMD.changeShape(r.key);
};

/** Flowchart from text steps (array or text split by newline / ';'). "…?" = Keputusan, first/last = Mulai/Selesai
 *  (when 3+ steps), others = Proses. Stacked down (or right) from the artboard top, connected in order. */
CMD.flowchartFromText = (src, opts = {}) => {
  const steps = (Array.isArray(src) ? src : String(src || '').split(/\n|;/)).map((s) => String(s).trim()).filter(Boolean);
  if (!steps.length) { toast('Tulis langkah-langkahnya dulu'); return []; }
  const dir = opts.dir === 'right' ? 'right' : 'down', size = opts.size ?? 9, gap = opts.gap ?? 10 * MM;
  const kinds = steps.map((s, i) => (/\?$/.test(s) ? 'keputusan' : steps.length >= 3 && (i === 0 || i === steps.length - 1) ? 'terminator' : 'proses'));
  const widest = Math.max(...steps.map((s, i) => Math.max(shapeSize(kinds[i])[0], s.length * size * 0.56 + (kinds[i] === 'keputusan' ? 34 : 16))));
  const ab = S.doc.artboards[S.abIndex || 0];
  let x = opts.at ? opts.at[0] : ab ? ab.x + (dir === 'down' ? ab.w / 2 : 20 * MM) : 0;
  let y = opts.at ? opts.at[1] : ab ? ab.y + (dir === 'down' ? 18 * MM : ab.h / 2) : 0;
  const out = [];
  steps.forEach((s, i) => {
    const [w0, h0] = shapeSize(kinds[i]);
    const w = dir === 'down' ? widest : Math.max(w0, s.length * size * 0.56 + (kinds[i] === 'keputusan' ? 34 : 16));
    const hh = kinds[i] === 'keputusan' ? Math.max(h0, w * 0.5) : h0;
    const g = buildShape(kinds[i], 0, 0, { w, h: hh, text: s, size });
    if (dir === 'down') { M.transformObj(g, G.tr(x - w / 2, y)); y += hh + gap; }
    else { M.transformObj(g, G.tr(x, y - hh / 2)); x += w + gap; }
    M.addObject(g); out.push(g);
  });
  const conns = [];
  for (let i = 0; i < out.length - 1; i++) conns.push(CMD.addConnector(out[i], out[i + 1], { commit: false, label: kinds[i] === 'keputusan' ? 'Ya' : undefined }));
  S.sel = out.map((g) => g.id); M.commit('Flowchart dari Teks'); emit('selection'); R.request();
  return out;
};
CMD.flowchartTextDialog = async () => {
  const r = await modal('Flowchart dari Teks', [
    { key: 'text', label: 'Langkah (pisah dengan ;)', type: 'text', value: 'Mulai; Survei lokasi; Desain skematik; Disetujui klien?; Gambar kerja; Selesai' },
    { key: 'dir', label: 'Arah', type: 'select', value: 'down', options: [['down', 'Ke bawah'], ['right', 'Ke kanan']] },
  ]);
  if (r) CMD.flowchartFromText(r.text, { dir: r.dir });
};

// ================================================================ outline exits (straight connectors)
function outlineSegs(o) {
  const segs = [];
  const add = (x) => {
    if (x.hidden) return;
    if (x.type === 'path') for (const s of x.subs) { const p = G.flattenSub(s, 0.3); for (let i = 1; i < p.length; i++) segs.push([p[i - 1], p[i]]); if (s.closed && p.length > 2) segs.push([p[p.length - 1], p[0]]); }
    else if (x.type === 'group' && !x.clip && !x.dim) x.children.forEach(add);
  };
  add(o);
  return segs;
}
/** Where the ray from the box centre toward q leaves the object's real outline (outermost crossing), + gap. */
export function outlineExit(id, b, q, gap = 0) {
  const o = M.get(id);
  if (!o || (o.type !== 'path' && o.type !== 'group')) return null;
  const c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], dx = q[0] - c[0], dy = q[1] - c[1], len = Math.hypot(dx, dy);
  if (!len) return null;
  let best = -1;
  for (const [p, r] of outlineSegs(o)) {
    const ex = r[0] - p[0], ey = r[1] - p[1], den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p[0] - c[0]) * ey - (p[1] - c[1]) * ex) / den, u = ((p[0] - c[0]) * dy - (p[1] - c[1]) * dx) / den;
    if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9 && t > best) best = t;
  }
  if (best < 0) return null;
  return [c[0] + dx * best + (dx / len) * gap, c[1] + dy * best + (dy / len) * gap];
}
V9.HOOKS.exit = outlineExit;

// ================================================================ obstacle-avoiding elbows
export const AVOID = { margin: 8, stub: 12, bend: 24 };
let OBS = null;
/** Top-level objects connectors should go around (paths, groups, images, symbols; not text, connectors, dimensions). */
function obstacles() {
  if (OBS) return OBS;
  const out = [];
  M.walk(S.doc, (o, arr, i, layer) => {
    if (!layer.visible || o.hidden || V9.isConn(o) || o.type === 'text' || o.dim || o.areaOf) return false;
    const b = M.objBox(o);
    if (G.boxOk(b) && (b[2] - b[0] > 0.5 || b[3] - b[1] > 0.5)) out.push({ id: o.id, b });
    return false;
  });
  OBS = out;
  Promise.resolve().then(() => { OBS = null; }); // valid for this tick only
  return out;
}
V9.HOOKS.begin = () => { OBS = null; };
const holds = (o, x) => o[0] <= x[0] + 1e-6 && o[1] <= x[1] + 1e-6 && o[2] >= x[2] - 1e-6 && o[3] >= x[3] - 1e-6;
/** Obstacles near connector c (by its end boxes / free points), minus its own objects and containers. */
function relevant(c) {
  const ba = c.a ? V9.boxOf(c.a.id) : null, bb = c.b ? V9.boxOf(c.b.id) : null;
  const ea = ba || (c.pa ? [c.pa[0], c.pa[1], c.pa[0], c.pa[1]] : null), eb = bb || (c.pb ? [c.pb[0], c.pb[1], c.pb[0], c.pb[1]] : null);
  if (!ea || !eb) return { list: [], ba, bb };
  const r = G.boxUnion(ea, eb), pad = 40 + 0.5 * Math.max(r[2] - r[0], r[3] - r[1]);
  const region = [r[0] - pad, r[1] - pad, r[2] + pad, r[3] + pad];
  const list = [];
  for (const ob of obstacles()) {
    if (ob.id === c.a?.id || ob.id === c.b?.id) continue;
    const b = ob.b;
    if (b[2] < region[0] || b[0] > region[2] || b[3] < region[1] || b[1] > region[3]) continue;
    if (holds(b, ea) || holds(b, eb) || holds(ea, b) || holds(eb, b)) continue;
    list.push(b);
  }
  return { list, region, ba, bb };
}
V9.HOOKS.keyExtra = (c) => {
  if (c.avoid === false || (c.route || 'elbow') !== 'elbow') return null;
  return relevant(c).list.map((b) => b.map((v) => Math.round(v * 100) / 100).join(',')).join(';');
};
/** Does segment p→q pass through the inside of box b? */
function segHits(p, q, b, e = 0.5) {
  const x0 = b[0] + e, y0 = b[1] + e, x1 = b[2] - e, y1 = b[3] - e;
  if (x0 >= x1 || y0 >= y1) return false;
  let t0 = 0, t1 = 1; const dx = q[0] - p[0], dy = q[1] - p[1];
  for (const [pp, qq] of [[-dx, p[0] - x0], [dx, x1 - p[0]], [-dy, p[1] - y0], [dy, y1 - p[1]]]) {
    if (Math.abs(pp) < 1e-12) { if (qq < 0) return false; continue; }
    const t = qq / pp;
    if (pp < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t1 - t0 > 1e-9;
}
export const routeHits = (pts, boxes) => pts.some((p, i) => i && boxes.some((b) => segHits(pts[i - 1], p, b)));

/** Orthogonal grid route from s (leaving along sd) to t (arriving moving along td) around boxes (inflated by m). */
export function gridRoute(s, sd, t, td, boxes, region, m = AVOID.margin, bend = AVOID.bend) {
  const inf = boxes.map((b) => [b[0] - m, b[1] - m, b[2] + m, b[3] + m]);
  const uniq = (a) => { a.sort((p, q) => p - q); const o = []; for (const v of a) if (!o.length || v - o[o.length - 1] > 1e-6) o.push(v); return o; };
  const xs0 = [s[0], t[0], region[0], region[2]], ys0 = [s[1], t[1], region[1], region[3]];
  for (const b of inf) { xs0.push(b[0], b[2]); ys0.push(b[1], b[3]); }
  // channel centres between neighbouring obstacles keep routes off the margins where there is room
  const xs = uniq(xs0), ys = uniq(ys0);
  const inside = (x, y) => inf.some((b) => x > b[0] + 1e-6 && x < b[2] - 1e-6 && y > b[1] + 1e-6 && y < b[3] - 1e-6);
  const nX = xs.length, nY = ys.length;
  // blocked[node], blockH[edge i→i+1 on row j], blockV[edge j→j+1 on column i], filled per box by index ranges
  const blocked = new Uint8Array(nX * nY), blockH = new Uint8Array(nX * nY), blockV = new Uint8Array(nX * nY);
  const lo = (a, v) => { let l = 0, r = a.length; while (l < r) { const m = (l + r) >> 1; if (a[m] <= v + 1e-6) l = m + 1; else r = m; } return l; }; // first index > v
  const hi = (a, v) => { let l = 0, r = a.length; while (l < r) { const m = (l + r) >> 1; if (a[m] < v - 1e-6) l = m + 1; else r = m; } return l - 1; }; // last index < v
  for (const b of inf) {
    const i0 = lo(xs, b[0]), i1 = hi(xs, b[2]), j0 = lo(ys, b[1]), j1 = hi(ys, b[3]);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) blocked[j * nX + i] = 1;
    // edges whose midpoint is strictly inside: horizontal edges on rows j0..j1 from column i0-1 to i1; vertical likewise
    for (let j = j0; j <= j1; j++) for (let i = Math.max(0, i0 - 1); i <= i1 && i < nX - 1; i++) { const mx = (xs[i] + xs[i + 1]) / 2; if (mx > b[0] + 1e-6 && mx < b[2] - 1e-6) blockH[j * nX + i] = 1; }
    for (let i = i0; i <= i1; i++) for (let j = Math.max(0, j0 - 1); j <= j1 && j < nY - 1; j++) { const my = (ys[j] + ys[j + 1]) / 2; if (my > b[1] + 1e-6 && my < b[3] - 1e-6) blockV[j * nX + i] = 1; }
  }
  const find = (v, a) => a.findIndex((w) => Math.abs(w - v) <= 1e-6);
  const si = find(s[0], xs), sj = find(s[1], ys), ti = find(t[0], xs), tj = find(t[1], ys);
  if (si < 0 || sj < 0 || ti < 0 || tj < 0 || inside(s[0], s[1]) || inside(t[0], t[1])) return null;
  const nx = xs.length, ny = ys.length, DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const dirOf = (v) => (v[0] > 0 ? 0 : v[1] > 0 ? 1 : v[0] < 0 ? 2 : 3);
  const sd0 = dirOf(sd), td0 = dirOf(td);
  const nS = nx * ny * 4, dist = new Float64Array(nS).fill(Infinity), prev = new Int32Array(nS).fill(-1);
  const heap = [];
  const push = (c, st) => { heap.push([c, st]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { const a = 2 * i + 1, b = a + 1; let k = i; if (a < heap.length && heap[a][0] < heap[k][0]) k = a; if (b < heap.length && heap[b][0] < heap[k][0]) k = b; if (k === i) break; [heap[k], heap[i]] = [heap[i], heap[k]]; i = k; } } return top; };
  const st0 = (sj * nx + si) * 4 + sd0;
  dist[st0] = 0; push(0, st0);
  let best = Infinity, bestSt = -1;
  while (heap.length) {
    const [c, st] = pop();
    if (c > dist[st] || c >= best) { if (c >= best) break; continue; }
    const d = st & 3, cell = st >> 2, i = cell % nx, j = (cell - i) / nx;
    if (i === ti && j === tj) { const tot = c + (d === td0 ? 0 : bend); if (tot < best) { best = tot; bestSt = st; } }
    for (let nd = 0; nd < 4; nd++) {
      if (nd === ((d + 2) & 3)) continue;
      const ni = i + DX[nd], nj = j + DY[nd];
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
      if (blocked[nj * nX + ni]) continue;
      if (nd === 0 ? blockH[j * nX + i] : nd === 2 ? blockH[j * nX + ni] : nd === 1 ? blockV[j * nX + i] : blockV[nj * nX + i]) continue;
      const nc = c + Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]) + (nd === d ? 0 : bend);
      const ns = (nj * nx + ni) * 4 + nd;
      if (nc < dist[ns] - 1e-9) { dist[ns] = nc; prev[ns] = st; push(nc, ns); }
    }
  }
  if (bestSt < 0) return null;
  const pts = [];
  for (let st = bestSt; st >= 0; st = prev[st]) { const cell = st >> 2, i = cell % nx, j = (cell - i) / nx; pts.push([xs[i], ys[j]]); }
  pts.reverse();
  pts[0] = [...s]; pts[pts.length - 1] = [...t];
  return pts;
}
V9.HOOKS.elbow = (c, pa, da, pb, db) => {
  const { list, region, ba, bb } = relevant(c);
  if (!list.length) return null;
  const plain = V9.elbowPoints(pa, da, pb, db);
  if (!routeHits(plain, list)) return null;
  const st = AVOID.stub;
  const a1 = [pa[0] + da[0] * st, pa[1] + da[1] * st], b1 = [pb[0] + db[0] * st, pb[1] + db[1] * st];
  const boxes = [...list, ...(ba ? [ba] : []), ...(bb ? [bb] : [])];
  const path = gridRoute(a1, da, b1, [-db[0], -db[1]], boxes, region);
  if (!path) return null;
  const pts = V9.simplify([pa, ...path, pb]);
  return routeHits(pts, list) ? null : pts;
};

// ================================================================ panel + info
const thumbs = new Map();
function thumb(key) {
  if (!thumbs.has(key)) {
    const g = buildShape(key, 0, 0, { text: '' });
    try { thumbs.set(key, symbolThumb(g.children, 36).toDataURL()); } catch { thumbs.set(key, ''); }
  }
  return thumbs.get(key);
}
addPanel({ id: 'shapes', title: 'Bentuk', events: ['doc'], closed: true, render(b) {
  b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Klik = taruh · Shift+klik = sambung ke kanan · Alt+klik = sambung ke bawah'));
  for (const [cat, title] of CATS) {
    b.append(h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '6px' } }, cat === 'denah' ? `${title} · 1:${drawScale()}` : title));
    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(40px, 1fr))', gap: '4px' } });
    for (const [k, d] of Object.entries(SHAPES)) {
      if (d.cat !== cat) continue;
      const img = h('img', { src: thumb(k), style: { width: '34px', height: '34px' } });
      grid.append(h('button', { class: 'ibtn', title: d.name, style: { width: '40px', height: '40px', padding: '2px', background: '#fff' },
        onclick: (e) => CMD.placeShape(k, { after: e.shiftKey ? 'right' : e.altKey ? 'down' : null }) }, img));
    }
    b.append(grid);
  }
  b.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => CMD.changeShapeDialog() }, 'Ganti Bentuk…'),
    h('button', { class: 'btn', onclick: () => CMD.flowchartTextDialog() }, 'Dari Teks…')));
} });

/** Info for the bridge / tests. */
export function shapeInfo(o) {
  if (!isShape(o)) return null;
  const b = outlineBox(o);
  return { key: o.diag.key, w: b[2] - b[0], h: b[3] - b[1], text: o.children.find((c) => c.type === 'text')?.text || '' };
}
