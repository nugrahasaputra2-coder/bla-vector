// v0.4: PDF export (multi-artboard), SVG / PDF / .ai import & place, live geometry effects
// (Round Corners, Offset Path, Zig Zag, Roughen) + Expand Appearance, and Blend.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as IO from './io.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { toSvg, svgHooks } from './svg.js';
import { mixHex } from './paint.js';
import { offsetSubs } from './pathfinder.js';
import { parseSvg, parsePdf, stripPageBackground } from './importers.js';
import { modal } from './ui.js';

const done = (label) => { M.commit(label); emit('selection'); R.request(); };
const toast = (m) => emit('toast', m);
const clone = (v) => JSON.parse(JSON.stringify(v));
const lerp = (a, b, t) => a + (b - a) * t;

// ================================================================ PDF export
/** Builds a PDF of all artboards (or opts.artboards). Returns bytes when opts.bytesOnly. */
CMD.exportPdf = async (opts = {}) => {
  if (!S.doc) return null;
  await R.preloadImages(S.doc);
  const idx = opts.artboards || S.doc.artboards.map((_, i) => i);
  const pages = idx.map((i) => { const ab = S.doc.artboards[i]; return { svg: toSvg({ artboard: i, unit: 'pt' }), w: ab.w, h: ab.h }; });
  const bytes = await window.bla.renderPdf(pages);
  if (opts.bytesOnly) return bytes;
  const r = await window.bla.exportFile({ defaultPath: `${S.name || 'Untitled'}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }], data: bytes });
  if (r && !r.canceled) toast(`PDF tersimpan (${pages.length} halaman)`);
  return r;
};

// ================================================================ import / place
/** Moves imported page objects by (dx,dy). */
function shiftObjs(objs, dx, dy) { const m = G.tr(dx, dy); for (const o of objs) M.transformObj(o, m); }

/** Opens parsed pages as a new document (one artboard per page). */
async function openPages(parsed, name) {
  const pages = parsed.pages.filter((p) => p.w > 0 && p.h > 0);
  if (!pages.length) { toast('Tidak ada halaman'); return null; }
  const doc = M.newDoc({ w: pages[0].w, h: pages[0].h, units: 'mm', name: 'Artboard 1', count: 1 });
  let x = 0;
  doc.artboards = pages.map((p, i) => { const ab = { id: M.uid('ab'), name: `Artboard ${i + 1}`, x, y: 0, w: p.w, h: p.h }; x += p.w + 20 * G.PT_PER.mm; return ab; });
  Object.assign(doc.images, parsed.images || {});
  const layer = doc.layers[0];
  pages.forEach((p, i) => { shiftObjs(p.objs, doc.artboards[i].x, 0); layer.children.push(...p.objs); });
  IO.loadDoc(doc, null, name);
  await R.preloadImages(S.doc);
  CMD.fitArtboard?.();
  R.request();
  return S.doc;
}

/** Places the first page as one group centred in the active artboard. */
async function placePage(parsed, name) {
  const p = parsed.pages[0];
  if (!p || !p.objs.length) { toast('Berkas kosong'); return null; }
  Object.assign(S.doc.images, parsed.images || {});
  const g = M.makeGroup(p.objs, { name });
  const ab = S.doc.artboards[S.abIndex || 0];
  const b = M.objBox(g);
  let k = 1;
  if (G.boxOk?.(b) !== false) {
    const w = b[2] - b[0], h = b[3] - b[1];
    if (w > ab.w || h > ab.h) k = Math.min(ab.w / w, ab.h / h) * 0.9;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    M.transformObj(g, G.mul(G.tr(ab.x + ab.w / 2, ab.y + ab.h / 2), G.mul([k, 0, 0, k, 0, 0], G.tr(-cx, -cy))));
  }
  M.addObject(g); S.sel = [g.id];
  await R.preloadImages(S.doc);
  done('Place');
  return g;
}

const baseName = (p, d) => (p || d).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
CMD.import_svg = async (r) => {
  let parsed;
  try { parsed = parseSvg(typeof r.text === 'string' ? r.text : new TextDecoder().decode(r.bytes)); } catch (e) { toast('SVG gagal: ' + e.message); return null; }
  if (r.place) return placePage(parsed, baseName(r.path, 'SVG'));
  return openPages(parsed, baseName(r.path, 'SVG'));
};
CMD.import_pdf = async (r) => {
  let parsed;
  try {
    parsed = await parsePdf(r.bytes instanceof Uint8Array ? r.bytes : new Uint8Array(r.bytes), { pages: r.place ? [0] : null });
  } catch (e) { toast('PDF gagal: ' + e.message); return null; }
  parsed.pages.forEach(stripPageBackground);
  if (/\.ai$/i.test(r.path || '') && !parsed.pages.some((p) => p.objs.length)) toast('Berkas .ai ini tidak memuat data PDF (simpan ulang dengan "Create PDF Compatible File")');
  if (r.place) return placePage(parsed, baseName(r.path, 'PDF'));
  return openPages(parsed, baseName(r.path, 'PDF'));
};
CMD.import_ai = CMD.import_pdf;
CMD.place = async () => {
  const r = await window.bla.placeDialog();
  if (!r) return;
  if (r.error) { toast('Gagal: ' + r.error); return; }
  if (r.kind === 'image') { const { placeImageBytes } = await import('./cmd.js'); return placeImageBytes(r.bytes, r.path); }
  const imp = CMD['import_' + r.kind];
  if (imp) return imp({ ...r, place: true });
  toast('Format belum didukung: ' + r.kind);
};

// ================================================================ live geometry effects
export const GEOM_FX = ['round', 'offset', 'zigzag', 'roughen'];
const isGeomFx = (e) => e && !e.off && GEOM_FX.includes(e.type);

/** Rounds the corners of straight-segment joins with a true radius r. */
export function roundCorners(subs, r) {
  return subs.map((s) => {
    const n = s.nodes, L = n.length;
    if (L < 2 || r <= 0) return clone(s);
    const out = [];
    for (let i = 0; i < L; i++) {
      const p = n[i];
      const endpoint = !s.closed && (i === 0 || i === L - 1);
      const prev = n[(i - 1 + L) % L], next = n[(i + 1) % L];
      const sharp = !G.hasIn(p) && !G.hasOut(p) && !G.hasOut(prev) && !G.hasIn(next);
      if (endpoint || !sharp) { out.push({ ...p }); continue; }
      const ax = prev.x - p.x, ay = prev.y - p.y, bx = next.x - p.x, by = next.y - p.y;
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      if (la < 1e-6 || lb < 1e-6) { out.push({ ...p }); continue; }
      const ux = ax / la, uy = ay / la, vx = bx / lb, vy = by / lb;
      const cos = Math.max(-1, Math.min(1, ux * vx + uy * vy)), th = Math.acos(cos);
      if (th < 1e-3 || Math.PI - th < 1e-3) { out.push({ ...p }); continue; }
      let t = r / Math.tan(th / 2);
      t = Math.min(t, la / 2, lb / 2);
      const rr = t * Math.tan(th / 2);
      const h = (4 / 3) * Math.tan((Math.PI - th) / 4) * rr;
      const p1x = p.x + ux * t, p1y = p.y + uy * t, p2x = p.x + vx * t, p2y = p.y + vy * t;
      out.push(G.N(p1x, p1y, p1x, p1y, p1x - ux * h, p1y - uy * h));
      out.push(G.N(p2x, p2y, p2x - vx * h, p2y - vy * h, p2x, p2y));
    }
    return { closed: s.closed, nodes: out };
  });
}

/** Zig zag: `ridges` points per segment, alternating ±size along the normal. */
export function zigzag(subs, size, ridges, smooth) {
  return subs.map((s) => {
    const pts = []; const verts = []; const ends = [];
    G.eachSeg(s, (x0, y0, x1, y1, x2, y2, x3, y3) => {
      const segs = Math.max(1, ridges) * 2;
      verts.push(pts.length);
      for (let k = 0; k < segs; k++) {
        const t = k / segs;
        pts.push(bezPt(t, x0, y0, x1, y1, x2, y2, x3, y3));
      }
      ends.push(bezPt(1, x0, y0, x1, y1, x2, y2, x3, y3));
    });
    // corner points: miter normal from both neighbouring segments (no spikes at polygon corners)
    verts.forEach((vi, j) => {
      const prev = j > 0 ? ends[j - 1] : s.closed ? ends[ends.length - 1] : null;
      if (!prev) return;
      const p = pts[vi]; let nx = prev[2] + p[2], ny = prev[3] + p[3]; const l = Math.hypot(nx, ny);
      if (l < 1e-6) return;
      nx /= l; ny /= l; const k = 1 / Math.max(0.5, nx * p[2] + ny * p[3]);
      pts[vi] = [p[0], p[1], nx * k, ny * k];
    });
    if (!s.closed) { const l = s.nodes[s.nodes.length - 1]; pts.push([l.x, l.y, 0, 0]); }
    const nodes = pts.map((p, i) => {
      const sign = i % 2 ? 1 : -1;
      const endp = !s.closed && (i === 0 || i === pts.length - 1);
      const d = endp ? 0 : size * sign;
      return G.N(p[0] + p[2] * d, p[1] + p[3] * d);
    });
    const sub = { closed: s.closed, nodes };
    if (smooth) for (let i = 0; i < nodes.length; i++) {
      const L = nodes.length, a = nodes[(i - 1 + L) % L], c = nodes[(i + 1) % L];
      if (!s.closed && (i === 0 || i === L - 1)) continue;
      G.smoothNode(nodes[i], a, c);
    }
    return sub;
  });
}
function bezPt(t, x0, y0, x1, y1, x2, y2, x3, y3) {
  const u = 1 - t;
  const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
  const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
  let dx = 3 * u * u * (x1 - x0) + 6 * u * t * (x2 - x1) + 3 * t * t * (x3 - x2);
  let dy = 3 * u * u * (y1 - y0) + 6 * u * t * (y2 - y1) + 3 * t * t * (y3 - y2);
  if (Math.hypot(dx, dy) < 1e-9) { dx = x3 - x0; dy = y3 - y0; }
  const l = Math.hypot(dx, dy) || 1;
  return [x, y, -dy / l, dx / l];
}

/** Deterministic pseudo-random. */
function rng(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; }; }
/** Roughen: resample at `detail` points per 100pt and jitter by ±size. */
export function roughen(subs, size, detail, seed = 1) {
  const rnd = rng(seed);
  return subs.map((s) => {
    const len = G.subLength(s);
    const n = Math.max(s.closed ? 6 : 3, Math.round((len / 100) * detail));
    const pts = G.flattenSub(s, 0.2);
    if (s.closed && pts.length) pts.push(pts[0].slice());
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + G.dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
    const L = cum[cum.length - 1] || 1;
    const count = s.closed ? n : n + 1;
    const nodes = [];
    let j = 0;
    for (let k = 0; k < count; k++) {
      const d = (k / n) * L;
      while (j < cum.length - 2 && cum[j + 1] < d) j++;
      const a = pts[j], b = pts[Math.min(j + 1, pts.length - 1)], seg = cum[j + 1] - cum[j] || 1, t = (d - cum[j]) / seg;
      const endp = !s.closed && (k === 0 || k === count - 1);
      const jx = endp ? 0 : (rnd() * 2 - 1) * size, jy = endp ? 0 : (rnd() * 2 - 1) * size;
      nodes.push(G.N(a[0] + (b[0] - a[0]) * t + jx, a[1] + (b[1] - a[1]) * t + jy));
    }
    return { closed: s.closed, nodes };
  });
}

/** Applies the geometry effects of o in order. */
export function applyGeomFx(o, subs = o.subs) {
  let cur = subs;
  for (const e of o.effects || []) {
    if (!isGeomFx(e)) continue;
    try {
      if (e.type === 'round') cur = roundCorners(cur, e.r ?? 6);
      else if (e.type === 'offset') cur = offsetSubs({ subs: cur, fillRule: o.fillRule }, e.d ?? 6, { join: e.join || 'miter', miter: e.miter || 4 });
      else if (e.type === 'zigzag') cur = zigzag(cur, e.size ?? 4, e.ridges ?? 4, !!e.smooth);
      else if (e.type === 'roughen') cur = roughen(cur, e.size ?? 3, e.detail ?? 10, e.seed ?? 1);
    } catch (err) { console.warn('effect', e.type, err); }
    if (!cur || !cur.length) return subs;
  }
  return cur;
}
const fxCache = new WeakMap();
function liveGeom(o) {
  if (!o.effects || !o.effects.some(isGeomFx)) return o.subs;
  const key = JSON.stringify([o.effects.filter(isGeomFx), o.subs, o.fillRule]);
  const c = fxCache.get(o);
  if (c && c.key === key) return c.subs;
  const subs = applyGeomFx(o);
  fxCache.set(o, { key, subs });
  return subs;
}
R.setHook('geom', liveGeom);
svgHooks.geom = liveGeom;

// effect commands -------------------------------------------------
const DEFAULTS = {
  shadow: { dx: 4, dy: 4, blur: 6, color: '#000000', opacity: 0.4 },
  glow: { blur: 8, color: '#ffd23f', opacity: 0.8 },
  feather: { r: 4 },
  round: { r: 6 },
  offset: { d: 6, join: 'miter' },
  zigzag: { size: 4, ridges: 4, smooth: false },
  roughen: { size: 3, detail: 10, seed: 1 },
};
export const FX_LABEL = { shadow: 'Drop Shadow', glow: 'Outer Glow', feather: 'Feather', round: 'Round Corners', offset: 'Offset Path', zigzag: 'Zig Zag', roughen: 'Roughen' };
const ONE_EACH = ['shadow', 'glow', 'feather'];
const pathOnly = (t) => GEOM_FX.includes(t);
/** Adds (or replaces, for raster-like effects) an effect on the selected objects. */
CMD.addEffect = (type, props = {}) => {
  const sel = pathOnly(type) ? M.leaves(M.selected(), (o) => o.type === 'path') : M.selected();
  if (!sel.length) { toast(pathOnly(type) ? 'Pilih path' : 'Pilih objek'); return 0; }
  for (const o of sel) {
    o.effects = (o.effects || []).slice();
    const e = { type, ...DEFAULTS[type], ...props };
    const i = ONE_EACH.includes(type) ? o.effects.findIndex((x) => x.type === type) : -1;
    if (i >= 0) o.effects[i] = e; else o.effects.push(e);
  }
  done(FX_LABEL[type] || 'Effect');
  return sel.length;
};
CMD.setEffect = (i, props) => {
  const o = M.selected()[0]; if (!o || !o.effects?.[i]) return;
  o.effects = o.effects.slice(); o.effects[i] = { ...o.effects[i], ...props };
  done('Effect');
};
CMD.removeEffect = (i) => {
  const o = M.selected()[0]; if (!o || !o.effects?.[i]) return;
  o.effects = o.effects.filter((_, k) => k !== i);
  done('Remove Effect');
};
CMD.moveEffect = (i, dir) => {
  const o = M.selected()[0]; if (!o || !o.effects) return;
  const j = i + dir; if (j < 0 || j >= o.effects.length) return;
  const e = o.effects.slice(); [e[i], e[j]] = [e[j], e[i]]; o.effects = e;
  done('Effect Order');
};
CMD.clearEffects = () => {
  const sel = M.selected(); let n = 0;
  for (const o of sel) if (o.effects?.length) { o.effects = []; n++; }
  if (n) done('Clear Effects');
};
/** Bakes live geometry effects and appearance extras into plain paths. */
CMD.expandAppearance = () => {
  const sel = M.selected(); const out = [];
  for (const o of sel) {
    if (o.type !== 'path') { out.push(o.id); continue; }
    const geo = o.effects?.some(isGeomFx);
    if (geo) { o.subs = G.cloneSubs(applyGeomFx(o)); o.effects = o.effects.filter((e) => !GEOM_FX.includes(e.type)); }
    if (o.extra && o.extra.length) {
      const loc = M.locate(o.id); const parent = loc?.arr;
      const mk = (e) => M.makePath(G.cloneSubs(o.subs), e.kind === 'fill' ? { fill: e.paint, stroke: null, opacity: e.opacity ?? 1 } : { fill: null, stroke: e.paint, sw: e.sw ?? 1, cap: o.cap, join: o.join, dash: e.dash || null, opacity: e.opacity ?? 1 });
      const below = o.extra.filter((e) => !e.off && (e.pos || 'middle') !== 'top').map(mk);
      const above = o.extra.filter((e) => !e.off && e.pos === 'top').map(mk);
      o.extra = [];
      const g = M.makeGroup([...below, clone(o), ...above], { name: o.name || 'Appearance' });
      g.children[below.length].id = M.uid();
      if (parent) { const k = parent.indexOf(o); if (k >= 0) parent[k] = g; }
      out.push(g.id);
      continue;
    }
    out.push(o.id);
  }
  S.sel = out;
  done('Expand Appearance');
};

// dialogs
const FX_FIELDS = {
  shadow: (e) => [{ key: 'dx', label: 'X', type: 'len', value: e.dx }, { key: 'dy', label: 'Y', type: 'len', value: e.dy }, { key: 'blur', label: 'Blur', type: 'len', value: e.blur }, { key: 'color', label: 'Warna', type: 'text', value: e.color }, { key: 'opacity', label: 'Opacity %', type: 'num', value: Math.round(e.opacity * 100) }],
  glow: (e) => [{ key: 'blur', label: 'Blur', type: 'len', value: e.blur }, { key: 'color', label: 'Warna', type: 'text', value: e.color }, { key: 'opacity', label: 'Opacity %', type: 'num', value: Math.round(e.opacity * 100) }],
  feather: (e) => [{ key: 'r', label: 'Radius', type: 'len', value: e.r }],
  round: (e) => [{ key: 'r', label: 'Radius', type: 'len', value: e.r }],
  offset: (e) => [{ key: 'd', label: 'Offset', type: 'len', value: e.d }, { key: 'join', label: 'Joins', type: 'select', value: e.join, options: [['miter', 'Miter'], ['round', 'Round'], ['bevel', 'Bevel']] }],
  zigzag: (e) => [{ key: 'size', label: 'Size', type: 'len', value: e.size }, { key: 'ridges', label: 'Ridges/segmen', type: 'num', value: e.ridges }, { key: 'smooth', label: 'Smooth', type: 'check', value: e.smooth }],
  roughen: (e) => [{ key: 'size', label: 'Size', type: 'len', value: e.size }, { key: 'detail', label: 'Detail/100pt', type: 'num', value: e.detail }, { key: 'seed', label: 'Seed', type: 'num', value: e.seed }],
};
CMD.effectDialog = async (type, index = null) => {
  const o = M.selected()[0];
  const cur = index != null && o?.effects?.[index] ? o.effects[index] : { ...DEFAULTS[type] };
  const r = await modal(FX_LABEL[type], FX_FIELDS[type](cur));
  if (!r) return;
  const p = { ...r };
  if ('opacity' in p) p.opacity = Math.max(0, Math.min(1, p.opacity / 100));
  if ('ridges' in p) p.ridges = Math.max(1, Math.round(p.ridges));
  if ('color' in p && !/^#[0-9a-f]{6}$/i.test(p.color)) p.color = DEFAULTS[type].color;
  if (index != null) CMD.setEffect(index, p); else CMD.addEffect(type, p);
};

// ================================================================ Blend
/** Path resampled to K points per sub (closed subs aligned by start nearest to the top-left, clockwise). */
function resample(sub, K) {
  const pts = G.flattenSub(sub, 0.2);
  if (sub.closed && pts.length) pts.push(pts[0].slice());
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + G.dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
  const L = cum[cum.length - 1] || 1;
  const out = []; let j = 0;
  const n = sub.closed ? K : K - 1;
  for (let k = 0; k < K; k++) {
    const d = (k / n) * L;
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const a = pts[j], b = pts[Math.min(j + 1, pts.length - 1)], s = cum[j + 1] - cum[j] || 1, t = Math.min(1, (d - cum[j]) / s);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}
function alignClosed(pts) {
  // clockwise (positive area in y-down) and start at the point with the smallest x+y
  let A = 0; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; A += a[0] * b[1] - b[0] * a[1]; }
  if (A < 0) pts.reverse();
  let bi = 0; for (let i = 1; i < pts.length; i++) if (pts[i][0] + pts[i][1] < pts[bi][0] + pts[bi][1]) bi = i;
  return pts.slice(bi).concat(pts.slice(0, bi));
}
const sameTopo = (a, b) => a.length === b.length && a.every((s, i) => s.closed === b[i].closed && s.nodes.length === b[i].nodes.length);
const lerpNode = (a, b, t) => G.N(lerp(a.x, b.x, t), lerp(a.y, b.y, t), lerp(a.ix, b.ix, t), lerp(a.iy, b.iy, t), lerp(a.ox, b.ox, t), lerp(a.oy, b.oy, t));
/** Shape interpolation between two subs arrays → function(t) → subs. */
const nodeArea = (s) => { let a = 0; const n = s.nodes; for (let i = 0; i < n.length; i++) { const p = n[i], q = n[(i + 1) % n.length]; a += p.x * q.y - q.x * p.y; } return a; };
/** Same node count: rotate B's closed subs so corresponding nodes sit at the same place relative to each shape's centre. */
function alignNodes(A, B) {
  const out = [];
  for (let i = 0; i < A.length; i++) {
    const a = A[i], b = B[i];
    if (!a.closed || a.nodes.length < 3) { out.push(b); continue; }
    if (Math.sign(nodeArea(a)) !== Math.sign(nodeArea(b))) return null;
    const ca = G.subsBox([a]), cb = G.subsBox([b]);
    const ax = (ca[0] + ca[2]) / 2, ay = (ca[1] + ca[3]) / 2, bx = (cb[0] + cb[2]) / 2, by = (cb[1] + cb[3]) / 2;
    const sa = Math.max(1e-9, ca[2] - ca[0], ca[3] - ca[1]), sb = Math.max(1e-9, cb[2] - cb[0], cb[3] - cb[1]);
    const n = a.nodes.length; let best = 0, bestD = Infinity;
    for (let r = 0; r < n; r++) {
      let d = 0;
      for (let k = 0; k < n; k++) { const p = a.nodes[k], q = b.nodes[(k + r) % n]; d += ((p.x - ax) / sa - (q.x - bx) / sb) ** 2 + ((p.y - ay) / sa - (q.y - by) / sb) ** 2; }
      if (d < bestD) { bestD = d; best = r; }
    }
    out.push({ closed: true, nodes: b.nodes.slice(best).concat(b.nodes.slice(0, best)) });
  }
  return out;
}
export function subsMorph(A, B) {
  const Bal = sameTopo(A, B) ? alignNodes(A, B) : null;
  if (Bal) return (t) => A.map((s, i) => ({ closed: s.closed, nodes: s.nodes.map((n, k) => lerpNode(n, Bal[i].nodes[k], t)) }));
  const n = Math.min(A.length, B.length);
  const pairs = [];
  for (let i = 0; i < n; i++) {
    const K = Math.max(24, Math.min(200, Math.round(Math.max(G.subLength(A[i]), G.subLength(B[i])) / 4)));
    let pa = resample(A[i], K), pb = resample(B[i], K);
    const closed = A[i].closed && B[i].closed;
    if (closed) { pa = alignClosed(pa); pb = alignClosed(pb); }
    pairs.push({ pa, pb, closed });
  }
  return (t) => pairs.map(({ pa, pb, closed }) => ({ closed, nodes: pa.map((p, k) => G.N(lerp(p[0], pb[k][0], t), lerp(p[1], pb[k][1], t))) }));
}
const isHex = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
function mixPaint(a, b, t) {
  if (isHex(a) && isHex(b)) return mixHex(a, b, t);
  if (a == null && b == null) return null;
  return t < 0.5 ? a : b;
}
function blendSteps(A, B, steps) {
  const out = [];
  const morph = A.type === 'path' && B.type === 'path' ? subsMorph(A.subs, B.subs) : null;
  const ba = M.objBox(A), bb = M.objBox(B);
  for (let i = 1; i <= steps; i++) {
    const t = i / (steps + 1);
    let o;
    if (morph) o = M.makePath(morph(t), { ...pickStyle(A) });
    else {
      o = M.cloneObj(t < 0.5 ? A : B);
      const src = t < 0.5 ? ba : bb;
      const cx = lerp((ba[0] + ba[2]) / 2, (bb[0] + bb[2]) / 2, t), cy = lerp((ba[1] + ba[3]) / 2, (bb[1] + bb[3]) / 2, t);
      M.transformObj(o, G.tr(cx - (src[0] + src[2]) / 2, cy - (src[1] + src[3]) / 2));
    }
    o.fill = mixPaint(A.fill, B.fill, t);
    o.stroke = mixPaint(A.stroke, B.stroke, t);
    if (A.sw != null && B.sw != null) o.sw = lerp(A.sw, B.sw, t);
    o.opacity = lerp(A.opacity ?? 1, B.opacity ?? 1, t);
    o.blendStep = true;
    delete o.name;
    out.push(o);
  }
  return out;
}
function pickStyle(o) { const s = {}; for (const k of M.STYLE_KEYS) if (o[k] !== undefined) s[k] = clone(o[k]); return s; }

CMD.makeBlend = (steps = 5) => {
  const sel = M.selectedInOrder ? M.selectedInOrder() : M.selected();
  if (sel.length !== 2) { toast('Pilih tepat 2 objek untuk Blend'); return null; }
  const [A, B] = sel;
  const loc = M.locate(A.id); const list = loc?.arr;
  const ids = [A.id, B.id];
  const a = M.cloneObj(A, false), b = M.cloneObj(B, false);
  const g = M.makeGroup([a, ...blendSteps(a, b, steps), b], { name: 'Blend', blend: 'normal' });
  g.blendSpec = { steps };
  let idx = list ? list.indexOf(A) : -1;
  M.removeIds(ids);
  if (list && idx >= 0) { idx = Math.min(idx, list.length); list.splice(idx, 0, g); } else M.addObject(g);
  S.sel = [g.id];
  done('Make Blend');
  return g;
};
const blendOf = () => M.selected().find((o) => o.type === 'group' && o.blendSpec);
CMD.setBlendSteps = (n) => {
  const g = blendOf(); if (!g) { toast('Pilih objek blend'); return; }
  n = Math.max(1, Math.min(200, Math.round(n)));
  const a = g.children.find((c) => !c.blendStep), b = [...g.children].reverse().find((c) => !c.blendStep);
  g.children = [a, ...blendSteps(a, b, n), b];
  g.blendSpec = { ...g.blendSpec, steps: n };
  done('Blend Steps');
};
/** Rebuilds blend steps after the end objects were edited. */
CMD.refreshBlends = () => {
  let n = 0;
  M.walk(S.doc, (o) => { if (o.type === 'group' && o.blendSpec) { const a = o.children.find((c) => !c.blendStep), b = [...o.children].reverse().find((c) => !c.blendStep); if (a && b && a !== b) { o.children = [a, ...blendSteps(a, b, o.blendSpec.steps), b]; n++; } } });
  if (n) R.request();
  return n;
};
CMD.releaseBlend = () => {
  const g = blendOf(); if (!g) return;
  g.children = g.children.filter((c) => !c.blendStep);
  delete g.blendSpec; g.name = 'Group';
  CMD.ungroup?.();
  if (S.sel.includes(g.id)) done('Release Blend');
};
CMD.expandBlend = () => {
  const g = blendOf(); if (!g) return;
  delete g.blendSpec; g.name = 'Blend (expanded)';
  for (const c of g.children) delete c.blendStep;
  done('Expand Blend');
};
CMD.blendDialog = async () => {
  const g = blendOf();
  const r = await modal('Blend Options', [{ key: 'steps', label: 'Specified Steps', type: 'num', value: g?.blendSpec.steps ?? 5 }]);
  if (!r) return;
  if (g) CMD.setBlendSteps(r.steps); else CMD.makeBlend(Math.max(1, Math.round(r.steps)));
};
export { parseSvg, parsePdf, parsePathD, pdfFontName, cssColor } from './importers.js';
