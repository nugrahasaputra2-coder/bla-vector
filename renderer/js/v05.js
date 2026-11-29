// v0.5: DXF export (R12 ASCII) + DXF import (open/place, blocks, hatch, text, auto scale),
// and Image Trace (bitmap → vector via ImageTracer).
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as IO from './io.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { layoutText } from './text.js';
import { applyGeomFx } from './v04.js';
import { modal } from './ui.js';

const done = (label) => { M.commit(label); emit('selection'); R.request(); };
const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const baseName = (p, d) => (p || d).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');

// ================================================================ colours (AutoCAD Color Index)
export const ACI = (() => {
  const t = new Array(256).fill('#000000');
  const base = ['#000000', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffffff', '#808080', '#c0c0c0'];
  base.forEach((c, i) => { t[i] = c; });
  const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
  const val = [1, 1, 0.8, 0.8, 0.6, 0.6, 0.5, 0.5, 0.3, 0.3];
  for (let i = 10; i < 250; i++) {
    const hue = (Math.floor(i / 10) - 1) * 15, j = i % 10, v = val[j] * 255, s = j % 2 ? 0.5 : 1;
    const f = (n) => { const k = (n + hue / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    t[i] = hex(f(5), f(3), f(1));
  }
  [0x33, 0x5b, 0x84, 0xad, 0xd6, 0xff].forEach((g, k) => { t[250 + k] = hex(g, g, g); });
  return t;
})();
const rgbOf = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
/** Nearest ACI index for a #rrggbb colour (black/white → 7, the CAD foreground colour). */
export function nearestAci(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return 7;
  const [r, g, b] = rgbOf(hex);
  if (r + g + b < 40 || r + g + b > 750) return 7;
  let best = 7, bd = Infinity;
  for (let i = 1; i < 256; i++) {
    if (i === 7) continue;
    const [R2, G2, B2] = rgbOf(ACI[i]); const d = (r - R2) ** 2 * 0.3 + (g - G2) ** 2 * 0.59 + (b - B2) ** 2 * 0.11;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
const paintHex = (p) => (typeof p === 'string' ? p : p && p.stops && p.stops[0] ? p.stops[0].color : null);

// ================================================================ DXF export
const fmt = (v) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? '0.0' : String(r).includes('.') ? String(r) : r + '.0'; };
export const dxfLayerName = (n) => (String(n || '0').toUpperCase().replace(/[^A-Z0-9_$-]/g, '_').slice(0, 31) || '0');

/**
 * Builds an ASCII DXF (AC1009 / R12) of the document. Units are mm in real-world size
 * (paper mm × scale). Origin = bottom-left of the reference artboard, Y up.
 * opts: { scale=doc.dxfScale||1, artboard=0, textOnly, tol }.
 */
CMD.exportDxf = async (opts = {}) => {
  if (!S.doc) return null;
  const scale = opts.scale || S.doc.dxfScale || 1;
  const ab = S.doc.artboards[opts.artboard ?? S.abIndex ?? 0] || S.doc.artboards[0];
  const f = scale / MM, ox = ab.x, oy = ab.y + ab.h;
  const X = (x) => (x - ox) * f, Y = (y) => (oy - y) * f;
  const tol = opts.tol || 0.15;
  const ent = [];
  let skipped = 0, nEnt = 0;
  const ext = [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (x, y) => { ext[0] = Math.min(ext[0], x); ext[1] = Math.min(ext[1], y); ext[2] = Math.max(ext[2], x); ext[3] = Math.max(ext[3], y); };
  const put = (...kv) => { for (let i = 0; i < kv.length; i += 2) ent.push(String(kv[i]).padStart(3, ' '), String(kv[i + 1])); };
  const layerNames = new Map();
  const usedNames = new Set();
  for (const L of S.doc.layers) {
    let n = dxfLayerName(L.name), k = 2; const b = n;
    while (usedNames.has(n)) n = (b.slice(0, 28) + '_' + k++);
    usedNames.add(n); layerNames.set(L.id, n);
  }
  const pathOut = (o, lname) => {
    const subs = o.effects && o.effects.length ? applyGeomFx(o) : o.subs;
    const col = nearestAci(paintHex(o.stroke) || paintHex(o.fill));
    for (const s of subs) {
      const pts = G.flattenSub(s, tol);
      if (pts.length < 2) continue;
      const P = pts.map(([x, y]) => [X(x), Y(y)]);
      P.forEach(([x, y]) => grow(x, y));
      nEnt++;
      if (P.length === 2 && !s.closed) { put(0, 'LINE', 8, lname, 62, col, 10, fmt(P[0][0]), 20, fmt(P[0][1]), 30, '0.0', 11, fmt(P[1][0]), 21, fmt(P[1][1]), 31, '0.0'); continue; }
      put(0, 'POLYLINE', 8, lname, 62, col, 66, 1, 10, '0.0', 20, '0.0', 30, '0.0', 70, s.closed ? 1 : 0);
      for (const [x, y] of P) put(0, 'VERTEX', 8, lname, 10, fmt(x), 20, fmt(y), 30, '0.0');
      put(0, 'SEQEND', 8, lname);
    }
  };
  const textOut = (o, lname) => {
    if (o.onPath) { skipped++; return; }
    const L = layoutText(o), m = o.m;
    const sx = Math.hypot(m[0], m[1]), ang = -Math.atan2(m[1], m[0]) * 180 / Math.PI;
    const h = o.size * 0.7 * sx * f;
    const just = o.area ? 0 : o.align === 'center' ? 1 : o.align === 'right' ? 2 : 0;
    const col = nearestAci(paintHex(o.fill) || paintHex(o.stroke));
    for (const l of L.lines) {
      if (!l.t.trim()) continue;
      const ax = o.area ? l.x : 0;
      const [px, py] = G.ap(m, ax, l.y); const x = X(px), y = Y(py);
      grow(x, y); nEnt++;
      put(0, 'TEXT', 8, lname, 62, col, 10, fmt(x), 20, fmt(y), 30, '0.0', 40, fmt(h), 1, l.t.replace(/[\r\n]/g, ' '));
      if (Math.abs(ang) > 1e-6) put(50, fmt(ang));
      put(7, 'STANDARD');
      if (just) put(72, just, 11, fmt(x), 21, fmt(y), 31, '0.0');
    }
  };
  const rec = (o, lname) => {
    if (o.hidden) return;
    if (o.type === 'path') pathOut(o, lname);
    else if (o.type === 'text') textOut(o, lname);
    else if (o.type === 'group') o.children.forEach((c) => rec(c, lname));
    else if (o.type === 'symbol') {
      const d = M.symbolDef(o.sym); if (!d) return;
      for (const c of d.children) { const k = M.cloneObj(c); M.transformObj(k, o.m); rec(k, lname); }
    } else skipped++;
  };
  for (const L of S.doc.layers) if (L.visible !== false) for (const o of L.children) rec(o, layerNames.get(L.id));
  if (!Number.isFinite(ext[0])) { ext[0] = ext[1] = 0; ext[2] = ab.w * f; ext[3] = ab.h * f; }

  const out = [];
  const w = (...kv) => { for (let i = 0; i < kv.length; i += 2) out.push(String(kv[i]).padStart(3, ' '), String(kv[i + 1])); };
  w(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 4,
    9, '$EXTMIN', 10, fmt(ext[0]), 20, fmt(ext[1]), 30, '0.0', 9, '$EXTMAX', 10, fmt(ext[2]), 20, fmt(ext[3]), 30, '0.0', 0, 'ENDSEC');
  w(0, 'SECTION', 2, 'TABLES');
  w(0, 'TABLE', 2, 'LTYPE', 70, 1, 0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, '0.0', 0, 'ENDTAB');
  w(0, 'TABLE', 2, 'LAYER', 70, S.doc.layers.length + 1, 0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS');
  for (const L of S.doc.layers) if (layerNames.get(L.id) !== '0') w(0, 'LAYER', 2, layerNames.get(L.id), 70, L.locked ? 4 : 0, 62, L.visible === false ? -7 : 7, 6, 'CONTINUOUS');
  w(0, 'ENDTAB');
  w(0, 'TABLE', 2, 'STYLE', 70, 1, 0, 'STYLE', 2, 'STANDARD', 70, 0, 40, '0.0', 41, '1.0', 50, '0.0', 71, 0, 42, '2.5', 3, 'txt', 4, '', 0, 'ENDTAB');
  w(0, 'ENDSEC', 0, 'SECTION', 2, 'BLOCKS', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  out.push(...ent);
  w(0, 'ENDSEC', 0, 'EOF');
  const text = out.join('\r\n') + '\r\n';
  if (opts.textOnly) return text;
  const r = await window.bla.exportFile({ defaultPath: `${S.name || 'Untitled'}.dxf`, filters: [{ name: 'DXF', extensions: ['dxf'] }], data: text });
  if (r && !r.canceled) toast(`DXF tersimpan: ${nEnt} entitas, skala 1:${scale}` + (skipped ? ` (${skipped} objek dilewati: gambar/teks-di-path)` : ''));
  return text;
};
CMD.exportDxfDialog = async () => {
  if (!S.doc) return;
  const r = await modal('Export DXF', [
    { key: 'scale', label: 'Skala 1 :', type: 'num', value: S.doc.dxfScale || 1 },
    { key: 'ab', label: 'Titik nol', type: 'select', value: String(S.abIndex || 0), options: S.doc.artboards.map((a, i) => [String(i), `Kiri-bawah ${a.name}`]) },
  ]);
  if (!r) return;
  const sc = Number(r.scale) > 0 ? Number(r.scale) : 1;
  return CMD.exportDxf({ scale: sc, artboard: Number(r.ab) || 0 });
};

// ================================================================ DXF parse
/** Splits DXF text into [code, value] pairs. */
export function dxfPairs(text) {
  const lines = String(text).split(/\r\n|\r|\n/);
  const out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const c = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(c)) { i--; continue; }
    out.push([c, lines[i + 1].replace(/^\s+|\s+$/g, '')]);
  }
  return out;
}
const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
function entGet(e, code, d) { for (const [c, v] of e.p) if (c === code) return v; return d; }
const entNum = (e, code, d = 0) => num(entGet(e, code), d);

/** Groups pairs into sections → entity records {type, p:[[c,v]...]}; attaches VERTEX/ATTRIB to their owner. */
export function parseDxf(text) {
  const pairs = dxfPairs(text);
  const sections = {};
  let i = 0;
  while (i < pairs.length) {
    if (pairs[i][0] === 0 && pairs[i][1] === 'SECTION' && pairs[i + 1] && pairs[i + 1][0] === 2) {
      const name = pairs[i + 1][1]; i += 2;
      const recs = [];
      let cur = null;
      while (i < pairs.length && !(pairs[i][0] === 0 && pairs[i][1] === 'ENDSEC')) {
        const [c, v] = pairs[i];
        if (c === 0) { cur = { type: v, p: [] }; recs.push(cur); } else if (cur) cur.p.push([c, v]); else (sections[name + '_head'] ||= []).push([c, v]);
        i++;
      }
      sections[name] = recs; i++;
    } else i++;
  }
  // header variables
  const header = {};
  const hp = sections.HEADER_head || [];
  for (let k = 0; k < hp.length; k++) if (hp[k][0] === 9) { const name = hp[k][1]; const vals = []; k++; while (k < hp.length && hp[k][0] !== 9) vals.push(hp[k++]); k--; header[name] = vals; }
  // also scan records (some writers emit header vars as plain pairs)
  // layers
  const layers = new Map();
  for (const r of sections.TABLES || []) if (r.type === 'LAYER') {
    const name = entGet(r, 2); if (name == null) continue;
    const c = entNum(r, 62, 7), tc = entGet(r, 420), fl = entNum(r, 70, 0);
    layers.set(name, { name, aci: Math.abs(c) || 7, rgb: tc != null ? (parseInt(tc, 10) & 0xffffff) : null, off: c < 0 || (fl & 1) === 1, lw: entNum(r, 370, -3) });
  }
  const nest = (recs) => {
    const out = [];
    for (let k = 0; k < recs.length; k++) {
      const r = recs[k];
      if (r.type === 'POLYLINE' || (r.type === 'INSERT' && entNum(r, 66, 0) === 1)) {
        r.kids = [];
        while (k + 1 < recs.length && recs[k + 1].type !== 'SEQEND' && (recs[k + 1].type === 'VERTEX' || recs[k + 1].type === 'ATTRIB')) r.kids.push(recs[++k]);
        if (k + 1 < recs.length && recs[k + 1].type === 'SEQEND') k++;
      }
      out.push(r);
    }
    return out;
  };
  const blocks = new Map();
  const br = sections.BLOCKS || [];
  for (let k = 0; k < br.length; k++) if (br[k].type === 'BLOCK') {
    const b = br[k], name = entGet(b, 2) ?? entGet(b, 3), body = [];
    k++;
    while (k < br.length && br[k].type !== 'ENDBLK') body.push(br[k++]);
    blocks.set(name, { name, bx: entNum(b, 10), by: entNum(b, 20), ents: nest(body) });
  }
  return { header, layers, blocks, entities: nest(sections.ENTITIES || []) };
}

// ---------------------------------------------------------------- geometry builders (DXF space, Y up)
class PB {
  constructor() { this.subs = []; this.cur = null; }
  move(x, y) { this.cur = { closed: false, nodes: [G.N(x, y)] }; this.subs.push(this.cur); }
  last() { return this.cur.nodes[this.cur.nodes.length - 1]; }
  line(x, y) { if (!this.cur) return this.move(x, y); const l = this.last(); if (Math.abs(l.x - x) < 1e-9 && Math.abs(l.y - y) < 1e-9) return; this.cur.nodes.push(G.N(x, y)); }
  cubic(x1, y1, x2, y2, x, y) { if (!this.cur) this.move(x1, y1); const l = this.last(); l.ox = x1; l.oy = y1; this.cur.nodes.push(G.N(x, y, x2, y2)); }
  arc(cx, cy, r, a0, sweep) {
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)), d = sweep / n, k = 4 / 3 * Math.tan(d / 4);
    const p0x = cx + r * Math.cos(a0), p0y = cy + r * Math.sin(a0);
    if (!this.cur) this.move(p0x, p0y); else this.line(p0x, p0y);
    for (let i = 0; i < n; i++) {
      const t0 = a0 + d * i, t1 = t0 + d;
      const c0 = Math.cos(t0), s0 = Math.sin(t0), c1 = Math.cos(t1), s1 = Math.sin(t1);
      this.cubic(cx + r * (c0 - k * s0), cy + r * (s0 + k * c0), cx + r * (c1 + k * s1), cy + r * (s1 - k * c1), cx + r * c1, cy + r * s1);
    }
  }
  /** Arc between two points defined by a DXF bulge (tan(θ/4), positive = CCW). */
  bulgeTo(x0, y0, x1, y1, b) {
    if (!b || Math.abs(b) < 1e-9) return this.line(x1, y1);
    const th = 4 * Math.atan(b), dx = x1 - x0, dy = y1 - y0, c = Math.hypot(dx, dy);
    if (c < 1e-12) return;
    const r = c / (2 * Math.sin(th / 2)), mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const hgt = r * Math.cos(th / 2);
    const cx = mx - hgt * dy / c, cy = my + hgt * dx / c;
    this.arc(cx, cy, Math.abs(r), Math.atan2(y0 - cy, x0 - cx), th);
  }
  close() {
    if (!this.cur) return;
    const ns = this.cur.nodes;
    if (ns.length > 1) { const a = ns[0], z = ns[ns.length - 1]; if (Math.abs(a.x - z.x) < 1e-7 && Math.abs(a.y - z.y) < 1e-7) { a.ix = z.ix; a.iy = z.iy; ns.pop(); } }
    this.cur.closed = true;
  }
}
/** Non-uniform rational B-spline sampled into points (de Boor). */
function bspline(ctrl, knots, deg, weights, samples) {
  const n = ctrl.length;
  if (n < 2) return ctrl.slice();
  deg = Math.max(1, Math.min(deg || 3, n - 1));
  if (!knots || knots.length !== n + deg + 1) { knots = []; for (let i = 0; i < n + deg + 1; i++) knots.push(i <= deg ? 0 : i >= n ? n - deg : i - deg); }
  const w = weights && weights.length === n ? weights : ctrl.map(() => 1);
  const lo = knots[deg], hi = knots[n], out = [];
  for (let s = 0; s <= samples; s++) {
    const t = Math.min(hi - 1e-10, lo + (hi - lo) * s / samples);
    let k = deg; while (k < n - 1 && t >= knots[k + 1]) k++;
    const d = []; for (let j = 0; j <= deg; j++) { const P = ctrl[k - deg + j], ww = w[k - deg + j]; d.push([P[0] * ww, P[1] * ww, ww]); }
    for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
      const i = k - deg + j, den = knots[i + deg - r + 1] - knots[i], a = den ? (t - knots[i]) / den : 0;
      d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1], (1 - a) * d[j - 1][2] + a * d[j][2]];
    }
    out.push([d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]]);
  }
  return out;
}
/** Smooth curve through fit points (Catmull-Rom → Bézier). */
function fitCurve(pb, pts, closed) {
  if (pts.length < 2) return;
  pb.move(pts[0][0], pts[0][1]);
  const n = pts.length, P = (i) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    pb.cubic(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]);
  }
  if (closed) pb.close();
}
const deg2rad = (d) => d * Math.PI / 180;
/** Decodes DXF text control codes. */
export function dxfText(s, mtext = false) {
  let t = String(s ?? '');
  t = t.replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  t = t.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoOkK]/g, '').replace(/%%(\d{3})/g, (_, n) => String.fromCharCode(+n)).replace(/%%%/g, '%');
  if (mtext) {
    t = t.replace(/\\[Pp]/g, '\n').replace(/\\~/g, ' ')
      .replace(/\\S([^;]*?)[\^/#]([^;]*?);/g, '$1/$2')
      .replace(/\\[ACcFfHhQTWp][^;\\]*;/g, '')
      .replace(/\\[LlOoKkNX]/g, '')
      .replace(/\\\\/g, '\u0000').replace(/\\([{}])/g, '\u0001$1').replace(/[{}]/g, '').replace(/\u0001/g, '').replace(/\u0000/g, '\\');
  }
  return t;
}

/**
 * Converts parsed DXF into primitives in drawing units (Y up):
 * { kind:'path', subs, fill, closed, layer, color, lw, hatch } | { kind:'text', x, y, h, rot, text, align, valign, layer, color }.
 */
export function dxfPrims(D) {
  const prims = [];
  const layerOf = (name) => D.layers.get(name) || { name, aci: 7, rgb: null, off: false, lw: -3 };
  const colorOf = (e, ctx) => {
    const tc = entGet(e, 420);
    if (tc != null) return '#' + (parseInt(tc, 10) & 0xffffff).toString(16).padStart(6, '0');
    let c = entNum(e, 62, 256);
    const lname = entGet(e, 8, '0');
    if (c === 0) return ctx.color || '#000000';
    if (c === 256) { const L = layerOf(lname === '0' && ctx.layer ? ctx.layer : lname); return L.rgb != null ? '#' + L.rgb.toString(16).padStart(6, '0') : L.aci === 7 ? '#000000' : ACI[L.aci] || '#000000'; }
    c = Math.abs(c);
    return c === 7 ? '#000000' : ACI[c] || '#000000';
  };
  const lwOf = (e, ctx) => {
    let lw = entNum(e, 370, -1);
    if (lw === -1) lw = layerOf(entGet(e, 8, '0')).lw;
    if (lw === -2) lw = ctx.lw ?? -3;
    return lw < 0 ? 18 : lw;
  };
  const tx = (ctx, x, y) => G.ap(ctx.m, x, y);
  const emitPath = (pb, e, ctx, extra = {}) => {
    const subs = pb.subs.filter((s) => s.nodes.length > 1 || (s.nodes.length === 1 && s.closed));
    if (!subs.length) return;
    G.transformSubs(subs, ctx.m);
    const lname = entGet(e, 8, '0');
    prims.push({ kind: 'path', subs, layer: lname === '0' && ctx.layer ? ctx.layer : lname, color: colorOf(e, ctx), lw: lwOf(e, ctx), ...extra });
  };
  const emitText = (e, ctx, t) => {
    const lname = entGet(e, 8, '0');
    const [x, y] = tx(ctx, t.x, t.y);
    const sx = Math.hypot(ctx.m[0], ctx.m[1]) || 1, rotM = Math.atan2(ctx.m[1], ctx.m[0]);
    prims.push({ kind: 'text', ...t, x, y, h: t.h * sx, rot: t.rot + rotM, layer: lname === '0' && ctx.layer ? ctx.layer : lname, color: colorOf(e, ctx) });
  };
  const all = (e, code) => e.p.filter((q) => q[0] === code).map((q) => q[1]);

  const doEnt = (e, ctx, depth) => {
    if (entNum(e, 67, 0) === 1) return; // paper space
    const lname = entGet(e, 8, '0');
    if (layerOf(lname).off && !(lname === '0' && ctx.layer)) return;
    const pb = new PB();
    switch (e.type) {
      case 'LINE': pb.move(entNum(e, 10), entNum(e, 20)); pb.line(entNum(e, 11), entNum(e, 21)); return emitPath(pb, e, ctx);
      case 'LWPOLYLINE': {
        const V = []; let cur = null;
        for (const [c, v] of e.p) { if (c === 10) { cur = { x: num(v), y: 0, b: 0 }; V.push(cur); } else if (cur && c === 20) cur.y = num(v); else if (cur && c === 42) cur.b = num(v); }
        if (!V.length) return;
        const closed = (entNum(e, 70, 0) & 1) === 1;
        pb.move(V[0].x, V[0].y);
        for (let i = 1; i < V.length; i++) pb.bulgeTo(V[i - 1].x, V[i - 1].y, V[i].x, V[i].y, V[i - 1].b);
        if (closed) { const z = V[V.length - 1]; if (V.length > 1) pb.bulgeTo(z.x, z.y, V[0].x, V[0].y, z.b); pb.close(); }
        return emitPath(pb, e, ctx);
      }
      case 'POLYLINE': {
        const fl = entNum(e, 70, 0);
        if (fl & (16 | 64)) return; // meshes
        const V = (e.kids || []).filter((v) => v.type === 'VERTEX' && !(entNum(v, 70, 0) & 16)).map((v) => ({ x: entNum(v, 10), y: entNum(v, 20), b: entNum(v, 42, 0) }));
        if (!V.length) return;
        pb.move(V[0].x, V[0].y);
        for (let i = 1; i < V.length; i++) pb.bulgeTo(V[i - 1].x, V[i - 1].y, V[i].x, V[i].y, V[i - 1].b);
        if (fl & 1) { const z = V[V.length - 1]; if (V.length > 1) pb.bulgeTo(z.x, z.y, V[0].x, V[0].y, z.b); pb.close(); }
        return emitPath(pb, e, ctx);
      }
      case 'CIRCLE': {
        const cx = entNum(e, 10), cy = entNum(e, 20), r = entNum(e, 40);
        if (r <= 0) return;
        pb.arc(cx, cy, r, 0, Math.PI * 2); pb.close();
        return emitPath(pb, e, ctx);
      }
      case 'ARC': {
        const cx = entNum(e, 10), cy = entNum(e, 20), r = entNum(e, 40);
        let a0 = entNum(e, 50), a1 = entNum(e, 51); while (a1 <= a0) a1 += 360;
        if (r <= 0) return;
        pb.arc(cx, cy, r, deg2rad(a0), deg2rad(a1 - a0));
        return emitPath(pb, e, ctx);
      }
      case 'ELLIPSE': {
        const cx = entNum(e, 10), cy = entNum(e, 20), mx = entNum(e, 11), my = entNum(e, 21), ratio = entNum(e, 40, 1);
        let t0 = entNum(e, 41, 0), t1 = entNum(e, 42, Math.PI * 2); while (t1 <= t0) t1 += Math.PI * 2;
        const full = Math.abs(t1 - t0 - Math.PI * 2) < 1e-6;
        pb.arc(0, 0, 1, t0, t1 - t0); if (full) pb.close();
        G.transformSubs(pb.subs, [mx, my, -my * ratio, mx * ratio, cx, cy]);
        return emitPath(pb, e, ctx);
      }
      case 'SPLINE': {
        const fl = entNum(e, 70, 0), deg = entNum(e, 71, 3);
        const xs = all(e, 10).map(num), ys = all(e, 20).map(num);
        const ctrl = xs.map((x, i) => [x, ys[i] ?? 0]);
        const knots = all(e, 40).map(num), wts = all(e, 41).map(num);
        if (ctrl.length >= 2) {
          const pts = bspline(ctrl, knots, deg, wts, Math.max(16, ctrl.length * 8));
          pb.move(pts[0][0], pts[0][1]); for (const p of pts.slice(1)) pb.line(p[0], p[1]);
          if (fl & 1) pb.close();
        } else {
          const fx = all(e, 11).map(num), fy = all(e, 21).map(num);
          fitCurve(pb, fx.map((x, i) => [x, fy[i] ?? 0]), (fl & 1) === 1);
        }
        return emitPath(pb, e, ctx);
      }
      case 'LEADER': {
        const xs = all(e, 10).map(num), ys = all(e, 20).map(num);
        if (xs.length < 2) return;
        pb.move(xs[0], ys[0]); for (let i = 1; i < xs.length; i++) pb.line(xs[i], ys[i]);
        return emitPath(pb, e, ctx);
      }
      case 'SOLID': case 'TRACE': case '3DFACE': {
        const P = [[10, 20], [11, 21], [12, 22], [13, 23]].map(([a, b]) => [entNum(e, a), entNum(e, b)]);
        const order = e.type === '3DFACE' ? [0, 1, 2, 3] : [0, 1, 3, 2];
        pb.move(P[order[0]][0], P[order[0]][1]); for (const k of order.slice(1)) pb.line(P[k][0], P[k][1]); pb.close();
        return emitPath(pb, e, ctx, { fill: e.type !== '3DFACE' });
      }
      case 'HATCH': return hatch(e, ctx, pb);
      case 'TEXT': case 'ATTRIB': {
        if (e.type === 'ATTRIB' && (entNum(e, 70, 0) & 1)) return;
        const h = entNum(e, 40, 2.5), hj = entNum(e, 72, 0), vj = entNum(e, e.type === 'ATTRIB' ? 74 : 73, 0);
        const useAl = (hj || vj) && entGet(e, 11) != null;
        let x = useAl ? entNum(e, 11) : entNum(e, 10), y = useAl ? entNum(e, 21) : entNum(e, 20);
        const rot = deg2rad(entNum(e, 50, 0));
        const dv = vj === 2 ? -h / 2 : vj === 3 ? -h : hj === 4 ? -h / 2 : 0;
        x += -Math.sin(rot) * dv; y += Math.cos(rot) * dv;
        const text = dxfText(entGet(e, 1, ''));
        if (!text.trim()) return;
        return emitText(e, ctx, { x, y, h, rot, text, align: hj === 1 || hj === 4 ? 'center' : hj === 2 ? 'right' : 'left', lines: 1 });
      }
      case 'MTEXT': {
        const h = entNum(e, 40, 2.5), att = entNum(e, 71, 1);
        let rot = deg2rad(entNum(e, 50, 0));
        if (entGet(e, 11) != null && entGet(e, 50) == null) rot = Math.atan2(entNum(e, 21), entNum(e, 11));
        const text = dxfText([...all(e, 3), entGet(e, 1, '')].join(''), true).replace(/\n+$/, '');
        if (!text.trim()) return;
        const n = text.split('\n').length, lead = h * 1.667, H = h + (n - 1) * lead;
        const row = Math.floor((att - 1) / 3), col = (att - 1) % 3;
        const topOff = row === 0 ? 0 : row === 1 ? H / 2 : H; // distance from insertion up to top
        const dv = topOff - h; // first baseline relative to insertion along local Y
        const x = entNum(e, 10) - Math.sin(rot) * dv, y = entNum(e, 20) + Math.cos(rot) * dv;
        return emitText(e, ctx, { x, y, h, rot, text, align: col === 1 ? 'center' : col === 2 ? 'right' : 'left', lines: n });
      }
      case 'INSERT': case 'DIMENSION': {
        if (depth > 8) return;
        const name = entGet(e, 2);
        const B = D.blocks.get(name);
        const sub = { color: colorOf(e, ctx), lw: lwOf(e, ctx), layer: lname === '0' && ctx.layer ? ctx.layer : lname };
        if (B) {
          if (e.type === 'DIMENSION') { for (const c of B.ents) doEnt(c, { ...ctx, ...sub, m: ctx.m }, depth + 1); return; }
          const sx = entNum(e, 41, 1), sy = entNum(e, 42, 1), rot = deg2rad(entNum(e, 50, 0));
          const cols = Math.max(1, entNum(e, 70, 1)), rows = Math.max(1, entNum(e, 71, 1)), csp = entNum(e, 44, 0), rsp = entNum(e, 45, 0);
          for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
            const local = G.mul(G.tr(entNum(e, 10), entNum(e, 20)), G.mul(G.rot(rot), G.mul(G.tr(c * csp, r * rsp), G.mul([sx, 0, 0, sy, 0, 0], G.tr(-B.bx, -B.by)))));
            const m = G.mul(ctx.m, local);
            for (const c2 of B.ents) doEnt(c2, { ...ctx, ...sub, m }, depth + 1);
          }
        }
        for (const a of e.kids || []) if (a.type === 'ATTRIB') doEnt(a, ctx, depth + 1);
        return;
      }
      default: return;
    }
  };
  const hatch = (e, ctx, pb) => {
    const p = e.p; let i = 0;
    const solid = entNum(e, 70, 0) === 1;
    while (i < p.length && p[i][0] !== 91) i++;
    if (i >= p.length) return;
    const nb = num(p[i][1]); i++;
    const at = (code) => { while (i < p.length && p[i][0] !== code) i++; return i < p.length ? num(p[i++][1]) : 0; };
    for (let b = 0; b < nb && i < p.length; b++) {
      const type = at(92);
      if (type & 2) {
        const hasB = at(72), closed = at(73), nv = at(93);
        const V = [];
        for (let k = 0; k < nv; k++) { const x = at(10), y = at(20); let bl = 0; if (hasB && p[i] && p[i][0] === 42) bl = num(p[i++][1]); V.push({ x, y, b: bl }); }
        if (!V.length) continue;
        pb.move(V[0].x, V[0].y);
        for (let k = 1; k < V.length; k++) pb.bulgeTo(V[k - 1].x, V[k - 1].y, V[k].x, V[k].y, V[k - 1].b);
        const z = V[V.length - 1]; pb.bulgeTo(z.x, z.y, V[0].x, V[0].y, z.b); pb.close();
        void closed;
      } else {
        const ne = at(93);
        let started = false;
        for (let k = 0; k < ne; k++) {
          const et = at(72);
          if (et === 1) {
            const x0 = at(10), y0 = at(20), x1 = at(11), y1 = at(21);
            if (!started) { pb.move(x0, y0); started = true; } else pb.line(x0, y0);
            pb.line(x1, y1);
          } else if (et === 2) {
            const cx = at(10), cy = at(20), r = at(40); let a0 = at(50), a1 = at(51); const ccw = at(73);
            if (!ccw) { a0 = -a0; a1 = -a1; }
            let sw = a1 - a0; if (ccw) { while (sw <= 0) sw += 360; } else { while (sw >= 0) sw -= 360; }
            if (!started) { pb.move(cx + r * Math.cos(deg2rad(a0)), cy + r * Math.sin(deg2rad(a0))); started = true; }
            pb.arc(cx, cy, r, deg2rad(a0), deg2rad(sw));
          } else if (et === 3) {
            const cx = at(10), cy = at(20), mx = at(11), my = at(21), ratio = at(40); let a0 = at(50), a1 = at(51); const ccw = at(73);
            if (!ccw) { a0 = -a0; a1 = -a1; }
            let sw = a1 - a0; if (ccw) { while (sw <= 0) sw += 360; } else { while (sw >= 0) sw -= 360; }
            const tmp = new PB(); tmp.arc(0, 0, 1, deg2rad(a0), deg2rad(sw));
            G.transformSubs(tmp.subs, [mx, my, -my * ratio, mx * ratio, cx, cy]);
            const ns = tmp.subs[0].nodes;
            if (!started) { pb.move(ns[0].x, ns[0].y); started = true; } else pb.line(ns[0].x, ns[0].y);
            const l = pb.last(); l.ox = ns[0].ox; l.oy = ns[0].oy;
            for (let q = 1; q < ns.length; q++) { pb.cur.nodes.push({ ...ns[q] }); }
          } else if (et === 4) {
            const deg = at(94); at(73); at(74); const nk = at(95), nc = at(96);
            const knots = []; for (let q = 0; q < nk; q++) knots.push(at(40));
            const ctrl = []; for (let q = 0; q < nc; q++) ctrl.push([at(10), at(20)]);
            const pts = bspline(ctrl, knots, deg, null, Math.max(16, nc * 8));
            for (const pt of pts) { if (!started) { pb.move(pt[0], pt[1]); started = true; } else pb.line(pt[0], pt[1]); }
          }
        }
        if (started) pb.close();
      }
      // skip source-boundary handles
      if (p[i] && p[i][0] === 97) { const n = num(p[i][1]); i++; for (let q = 0; q < n && p[i] && p[i][0] === 330; q++) i++; }
    }
    emitPath(pb, e, ctx, { fill: true, hatch: solid ? 'solid' : 'pattern', evenodd: true });
  };
  for (const e of D.entities) doEnt(e, { m: [1, 0, 0, 1, 0, 0], color: '#000000', lw: -3, layer: null }, 0);
  return prims;
}

const UNIT_MM = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0000254, 9: 0.0254, 10: 914.4, 14: 100 };
const SCALES = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
const LAYER_COLORS = ['#4f9bff', '#ff6b6b', '#2ec27e', '#f5a623', '#9b59b6', '#00b5ad', '#e67e22', '#e84393'];

/** Turns DXF text into BLA objects in pt (paper space at scale 1:N). Returns { layers:[{name, objs, hidden}], box, scale, unit }. */
export function dxfToObjects(text, opts = {}) {
  const D = parseDxf(text);
  const iu = D.header.$INSUNITS ? num(D.header.$INSUNITS[0][1]) : 0;
  const u = opts.unitMM || UNIT_MM[iu] || 1;
  const prims = dxfPrims(D);
  // bbox in drawing units
  const box = G.emptyBox();
  for (const p of prims) {
    if (p.kind === 'path') { const b = G.subsBox(p.subs); box[0] = Math.min(box[0], b[0]); box[1] = Math.min(box[1], b[1]); box[2] = Math.max(box[2], b[2]); box[3] = Math.max(box[3], b[3]); }
    else { box[0] = Math.min(box[0], p.x); box[1] = Math.min(box[1], p.y); box[2] = Math.max(box[2], p.x); box[3] = Math.max(box[3], p.y + p.h); }
  }
  if (!prims.length || !Number.isFinite(box[0])) return { layers: [], box: null, scale: 1, unit: u, count: 0 };
  const wmm = (box[2] - box[0]) * u, hmm = (box[3] - box[1]) * u;
  const margin = opts.margin ?? 10;
  let N = opts.scale;
  if (!N) {
    const big = Math.max(wmm, hmm), small = Math.min(wmm, hmm);
    N = SCALES.find((s) => big / s <= 841 - 2 * margin && small / s <= 594 - 2 * margin) || Math.ceil(big / 800);
  }
  const k = u / N * MM;
  const m = [k, 0, 0, -k, margin * MM - k * box[0], margin * MM + k * box[3]];
  const order = [...D.layers.keys()];
  const byLayer = new Map();
  const getL = (n) => { if (!byLayer.has(n)) byLayer.set(n, []); return byLayer.get(n); };
  for (const p of prims) {
    if (p.kind === 'path') {
      G.transformSubs(p.subs, m);
      const sw = Math.max(0.1, p.lw / 100 * MM);
      const o = p.fill
        ? M.makePath(p.subs, { fill: p.color, stroke: null, sw: 0, opacity: p.hatch === 'pattern' ? 0.25 : 1 })
        : M.makePath(p.subs, { fill: null, stroke: p.color, sw, cap: 'round', join: 'round' });
      if (p.evenodd) o.fillRule = 'evenodd';
      getL(p.layer).push(o);
    } else {
      const [x, y] = G.ap(m, p.x, p.y);
      const size = Math.max(0.5, p.h * k / 0.7);
      const c = Math.cos(p.rot), s = Math.sin(p.rot);
      const t = M.makeText(0, 0, p.text, { fill: p.color, size, align: p.align, leading: p.lines > 1 ? 1.17 : 1.2, font: opts.font || 'Arial' });
      t.m = [c, -s, s, c, x, y];
      getL(p.layer).push(t);
    }
  }
  const names = [...byLayer.keys()].sort((a, b) => (order.indexOf(a) + 1 || 1e9) - (order.indexOf(b) + 1 || 1e9));
  const layers = names.map((n) => ({ name: n, objs: byLayer.get(n), hidden: !!D.layers.get(n)?.off }));
  return { layers, scale: N, unit: u, count: prims.length, w: wmm / N + 2 * margin, h: hmm / N + 2 * margin, blocks: D.blocks.size };
}

CMD.import_dxf = async (r) => {
  let res;
  try { res = dxfToObjects(typeof r.text === 'string' ? r.text : new TextDecoder('latin1').decode(r.bytes), { scale: r.scale }); } catch (e) { toast('DXF gagal: ' + e.message); return null; }
  if (!res.count) { toast('DXF kosong / entitas tidak didukung'); return null; }
  const name = baseName(r.path, 'DXF');
  if (r.place) {
    const objs = res.layers.flatMap((L) => L.objs);
    const g = M.makeGroup(objs, { name: `${name} 1:${res.scale}` });
    const ab = S.doc.artboards[S.abIndex || 0], b = M.objBox(g);
    M.transformObj(g, G.tr(ab.x + ab.w / 2 - (b[0] + b[2]) / 2, ab.y + ab.h / 2 - (b[1] + b[3]) / 2));
    M.addObject(g); S.sel = [g.id];
    done('Place DXF');
    toast(`DXF ditaruh: skala 1:${res.scale}, ${res.count} entitas`);
    return g;
  }
  const doc = M.newDoc({ w: res.w * MM, h: res.h * MM, units: 'mm', name: 'Artboard 1', count: 1 });
  doc.layers = res.layers.map((L, i) => ({ id: M.uid('ly'), name: L.name, color: LAYER_COLORS[i % LAYER_COLORS.length], visible: !L.hidden, locked: false, children: L.objs })).reverse();
  doc.dxfScale = res.scale;
  IO.loadDoc(doc, null, name);
  CMD.fitArtboard?.();
  R.request();
  toast(`DXF dibuka: skala 1:${res.scale}, ${res.count} entitas, ${res.layers.length} layer`);
  return S.doc;
};

// ================================================================ Image Trace
let tracerP = null;
export function imageTracer() {
  if (window.ImageTracer) return Promise.resolve(window.ImageTracer);
  return (tracerP ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = '../vendor/imagetracer/imagetracer.js';
    s.onload = () => res(window.ImageTracer);
    s.onerror = () => { tracerP = null; rej(new Error('imagetracer gagal dimuat')); };
    document.head.append(s);
  }));
}
export const TRACE_PRESETS = {
  bw: { label: 'Hitam-putih', numberofcolors: 2, colorsampling: 0, colorquantcycles: 1, blurradius: 0, pathomit: 8, ltres: 1, qtres: 1 },
  c6: { label: '6 warna', numberofcolors: 6, colorsampling: 2, colorquantcycles: 3, blurradius: 0, pathomit: 8, ltres: 1, qtres: 1 },
  c16: { label: '16 warna', numberofcolors: 16, colorsampling: 2, colorquantcycles: 3, blurradius: 0, pathomit: 4, ltres: 1, qtres: 1 },
  photo: { label: 'Foto (24 warna, blur)', numberofcolors: 24, colorsampling: 2, colorquantcycles: 3, blurradius: 2, blurdelta: 20, pathomit: 12, ltres: 1, qtres: 1 },
  curvy: { label: 'Lengkung halus', numberofcolors: 6, colorsampling: 2, colorquantcycles: 3, blurradius: 0, pathomit: 8, ltres: 0.01, qtres: 1, rightangleenhance: false },
};
const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('gambar gagal dibaca')); i.src = src; });
const hex2 = (v) => Math.round(v).toString(16).padStart(2, '0');

/** Converts ImageTracer tracedata into BLA paths (pixel space). */
export function tracedataToPaths(td, opts = {}) {
  const out = [];
  td.layers.forEach((layer, li) => {
    const c = td.palette[li];
    if (!c || c.a < 128) return;
    if (opts.ignoreWhite && c.r > 240 && c.g > 240 && c.b > 240) return;
    const fill = '#' + hex2(c.r) + hex2(c.g) + hex2(c.b);
    const subOf = (path) => {
      const segs = path.segments; if (!segs.length) return null;
      const pb = new PB(); pb.move(segs[0].x1, segs[0].y1);
      for (const s of segs) {
        if (s.type === 'L') pb.line(s.x2, s.y2);
        else { const l = pb.last(); pb.cubic(l.x + 2 / 3 * (s.x2 - l.x), l.y + 2 / 3 * (s.y2 - l.y), s.x3 + 2 / 3 * (s.x2 - s.x3), s.y3 + 2 / 3 * (s.y2 - s.y3), s.x3, s.y3); }
      }
      pb.close();
      return pb.cur.nodes.length > 1 ? pb.cur : null;
    };
    layer.forEach((path) => {
      if (path.isholepath) return;
      const own = subOf(path); if (!own) return;
      const subs = [own];
      for (const hi of path.holechildren || []) { const hs = layer[hi] && subOf(layer[hi]); if (hs) subs.push(hs); }
      const o = M.makePath(subs, { fill, stroke: null, sw: 0 });
      o.fillRule = 'evenodd';
      out.push(o);
    });
  });
  return out;
}

/** Traces the selected image (or opts.id). opts: preset, numberofcolors, pathomit, ignoreWhite, keepImage, maxSize. */
CMD.imageTrace = async (opts = {}) => {
  const img = opts.id ? M.get(opts.id) : M.selected().find((o) => o.type === 'image');
  if (!img || img.type !== 'image') { toast('Pilih sebuah gambar untuk di-trace'); return null; }
  const src = S.doc.images[img.key];
  if (!src) { toast('Data gambar tidak ditemukan'); return null; }
  const IT = await imageTracer();
  const el = await loadImg(src);
  const max = opts.maxSize || 800, sc = Math.min(1, max / Math.max(el.naturalWidth, el.naturalHeight));
  const cw = Math.max(1, Math.round(el.naturalWidth * sc)), ch = Math.max(1, Math.round(el.naturalHeight * sc));
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(el, 0, 0, cw, ch);
  const imgd = cx.getImageData(0, 0, cw, ch);
  const preset = TRACE_PRESETS[opts.preset || 'c6'] || TRACE_PRESETS.c6;
  const o2 = { ...preset, ...(opts.numberofcolors ? { numberofcolors: opts.numberofcolors } : {}), ...(opts.pathomit != null ? { pathomit: opts.pathomit } : {}), viewbox: false, desc: false };
  delete o2.label;
  const td = IT.imagedataToTracedata(imgd, o2);
  const ignoreWhite = opts.ignoreWhite ?? true;
  const paths = tracedataToPaths(td, { ignoreWhite });
  if (!paths.length) { toast('Trace tidak menghasilkan path'); return null; }
  const pm = G.mul(img.m, [img.w / cw, 0, 0, img.h / ch, 0, 0]);
  for (const p of paths) G.transformSubs(p.subs, pm);
  const g = M.makeGroup(paths, { name: 'Trace' });
  const loc = M.locate(img.id);
  loc.arr.splice(loc.index + 1, 0, g);
  if (!opts.keepImage) img.hidden = true;
  S.sel = [g.id];
  done('Image Trace');
  toast(`Trace: ${paths.length} path, ${new Set(paths.map((p) => p.fill)).size} warna`);
  return g;
};
CMD.imageTraceDialog = async () => {
  if (!M.selected().some((o) => o.type === 'image')) { toast('Pilih sebuah gambar untuk di-trace'); return; }
  const r = await modal('Image Trace', [
    { key: 'preset', label: 'Preset', type: 'select', value: 'c6', options: Object.entries(TRACE_PRESETS).map(([k, v]) => [k, v.label]) },
    { key: 'colors', label: 'Jumlah warna (0 = preset)', type: 'num', value: 0 },
    { key: 'omit', label: 'Abaikan noda < px', type: 'num', value: 8 },
    { key: 'white', label: 'Abaikan putih', type: 'check', value: true },
    { key: 'keep', label: 'Pertahankan gambar asli (tampil)', type: 'check', value: false },
  ]);
  if (!r) return;
  toast('Tracing…');
  return CMD.imageTrace({ preset: r.preset, numberofcolors: Number(r.colors) > 1 ? Number(r.colors) : undefined, pathomit: Number(r.omit) >= 0 ? Number(r.omit) : undefined, ignoreWhite: r.white, keepImage: r.keep });
};
