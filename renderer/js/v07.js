// v0.7: associative dimensions (follow the objects they measure), Dimension tool (drag + place), angle and
// radius/diameter dimensions, dimension style (unit, decimals, ticks, size), auto-dimension, area labels and
// selection size/area/perimeter in the Info panel.
//
// A dimension is a group with g.dim = { kind: 'linear'|'angle'|'radius', …points, anc: [anchor|null, …], st, gid }.
// Anchor = { id, si, ni } (a path node) | { id, fx, fy } (a point of the object's box, fractions 0–1) | { id, circ: 1 }.
// Before every draw and commit, updateAll() re-reads the anchors and rebuilds the dimensions that changed.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as T from './tools.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal } from './ui.js';
import { ICON_DATA } from './icons-data.js';
import { makeDimension, dimTicks, infoExtras } from './v06.js';

const toast = (m) => emit('toast', m);
const px = (v) => v / S.view.z;

// ================================================================ style + formatting
export const DIM_DEFAULT = { color: '#1d1d1f', sw: 0.5, size: 8, tick: 'slash', dec: -1, unit: '', suffix: true, comma: false, font: 'Arial' };
export const dimStyle = () => ({ ...DIM_DEFAULT, ...(S.doc?.dimStyle || {}) });
const UNIT_PT = (u) => G.PT_PER[u] || G.PT_PER.mm;

function num(v, dec, comma) {
  let s;
  if (dec >= 0) s = v.toFixed(dec);
  else s = String(Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
  return comma ? s.replace('.', ',') : s;
}
/** Real length text of a doc distance (pt) with a dimension style: unit ('' = document unit), decimals (-1 = auto). */
export function fmtLen(pt, st = dimStyle(), scale = S.doc?.dxfScale || 1) {
  const u = st.unit || S.doc?.units || 'mm';
  const v = (pt / UNIT_PT(u)) * scale;
  return num(v, st.dec, st.comma) + (st.suffix === false ? '' : ' ' + u);
}
/** Real area text: metric documents in m², others in unit². */
export function fmtArea(pt2, st = dimStyle(), scale = S.doc?.dxfScale || 1) {
  const u = st.unit || S.doc?.units || 'mm';
  const metric = ['mm', 'cm', 'm'].includes(u);
  const k = metric ? G.PT_PER.m : UNIT_PT(u);
  const v = (Math.abs(pt2) / (k * k)) * scale * scale;
  return num(v, st.dec >= 0 ? st.dec : 2, st.comma) + ' ' + (metric ? 'm²' : u + '²');
}
export function fmtAngle(deg, st = dimStyle()) {
  const d = st.dec >= 0 ? st.dec : (Math.abs(deg - Math.round(deg)) < 0.05 ? 0 : 1);
  return num(deg, d, st.comma) + '°';
}

// ================================================================ anchors
const isDim = (o) => o && o.type === 'group' && o.dim;
/** Nearest anchor to p within tol (pt): path nodes first, then box points of objects. Dimensions are ignored. */
export function findAnchor(p, tol = 0.5, exclude = new Set()) {
  let best = null, bd = tol;
  const boxCands = [];
  M.walk(S.doc, (o, arr, i, layer) => {
    if (!layer.visible || o.hidden || isDim(o) || o.areaOf || exclude.has(o.id)) return false;
    if (o.type === 'path') {
      o.subs.forEach((s, si) => s.nodes.forEach((n, ni) => { const d = G.dist(p[0], p[1], n.x, n.y); if (d < bd) { bd = d; best = { id: o.id, si, ni }; } }));
    }
    if (o.type !== 'group' || o.clip) boxCands.push(o);
  });
  if (best) return best;
  for (const o of boxCands) {
    const b = M.objBox(o); if (!G.boxOk(b)) continue;
    const w = b[2] - b[0], hh = b[3] - b[1];
    for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) {
      const d = G.dist(p[0], p[1], b[0] + w * fx, b[1] + hh * fy);
      if (d < bd) { bd = d; best = { id: o.id, fx, fy }; }
    }
  }
  return best;
}
/** Current position of an anchor, or null when its object is gone / changed shape. */
export function resolveAnchor(a) {
  if (!a) return null;
  const o = M.get(a.id);
  if (!o) return null;
  if (a.circ) return fitCircle(o);
  if (a.si != null) { const n = o.subs?.[a.si]?.nodes?.[a.ni]; return n ? [n.x, n.y] : null; }
  const b = M.objBox(o); if (!G.boxOk(b)) return null;
  return [b[0] + (b[2] - b[0]) * a.fx, b[1] + (b[3] - b[1]) * a.fy];
}
/** Circle through a path (circle or circular arc): { c: [x, y], r } or null. */
export function fitCircle(o) {
  if (!o || o.type !== 'path' || !o.subs.length) return null;
  const s = o.subs[0];
  const pts = G.flattenSub(s, 0.1);
  if (pts.length < 3) return null;
  // nodes of a circle / arc lie exactly on it; flattened points carry the bezier approximation error
  const src = s.nodes.length >= 3 ? s.nodes.map((q) => [q.x, q.y]) : pts;
  const n = src.length;
  const [A, B, C] = s.closed ? [src[0], src[Math.floor(n / 3)], src[Math.floor((2 * n) / 3)]] : [src[0], src[Math.floor(n / 2)], src[n - 1]];
  const d = 2 * (A[0] * (B[1] - C[1]) + B[0] * (C[1] - A[1]) + C[0] * (A[1] - B[1]));
  if (Math.abs(d) < G.EPS) return null;
  const a2 = A[0] ** 2 + A[1] ** 2, b2 = B[0] ** 2 + B[1] ** 2, c2 = C[0] ** 2 + C[1] ** 2;
  const cx = (a2 * (B[1] - C[1]) + b2 * (C[1] - A[1]) + c2 * (A[1] - B[1])) / d;
  const cy = (a2 * (C[0] - B[0]) + b2 * (A[0] - C[0]) + c2 * (B[0] - A[0])) / d;
  const r = Math.hypot(A[0] - cx, A[1] - cy);
  const tol = Math.max(0.02 * r, 0.3);
  // check flattened points and the midpoints between them (a polygon's corners alone could all sit on a circle)
  const m = pts.length, last = s.closed ? m : m - 1;
  for (let i = 0; i < last; i++) {
    const p = pts[i], q = pts[(i + 1) % m];
    for (const t of [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]]) if (Math.abs(Math.hypot(t[0] - cx, t[1] - cy) - r) > tol) return null;
  }
  return { c: [cx, cy], r };
}

// ================================================================ builders
const close2 = (a, b, e = 1e-6) => Math.abs(a[0] - b[0]) <= e && Math.abs(a[1] - b[1]) <= e;
function linearDir(p0, p1, dir) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
  if (dir === 'h') return [dx < 0 ? -1 : 1, 0];
  if (dir === 'v') return [0, dy < 0 ? -1 : 1];
  const l = Math.hypot(dx, dy) || 1;
  return [dx / l, dy / l];
}
function buildLinear(d, st) {
  return makeDimension(d.p0, d.p1, { off: d.off || 0, dir: d.dir || null, color: st.color, sw: st.sw, size: st.size, tick: st.tick, font: st.font, label: d.label, fmt: (L) => fmtLen(L, st) });
}
/** Arc subs from angle a0 sweeping by sw (radians, screen coords) around c with radius r. */
function arcPath(c, r, a0, sw) {
  const n = Math.max(1, Math.ceil(Math.abs(sw) / (Math.PI / 2)));
  const st = sw / n, k = (4 / 3) * Math.tan(st / 4);
  const nodes = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + st * i, cs = Math.cos(t), sn = Math.sin(t);
    const x = c[0] + r * cs, y = c[1] + r * sn;
    const tx = -sn * r * k, ty = cs * r * k;
    nodes.push(G.N(x, y, i ? x - tx : x, i ? y - ty : y, i < n ? x + tx : x, i < n ? y + ty : y));
  }
  return [{ closed: false, nodes }];
}
export function makeAngleDim(c, a, b, { r, st = dimStyle(), label } = {}) {
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]), a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  let sw = a1 - a0;
  while (sw > Math.PI) sw -= 2 * Math.PI;
  while (sw <= -Math.PI) sw += 2 * Math.PI;
  if (Math.abs(sw) < 1e-3) return null;
  const ra = Math.hypot(a[0] - c[0], a[1] - c[1]), rb = Math.hypot(b[0] - c[0], b[1] - c[1]);
  r = r > 0 ? r : Math.max(6, Math.min(ra, rb) * 0.6);
  const line = { fill: null, stroke: st.color, sw: st.sw };
  const parts = [M.makePath(arcPath(c, r, a0, sw), line)];
  const ext = 2 * st.sw + 2;
  for (const [rr, t] of [[ra, a0], [rb, a1]]) if (rr < r - 0.5) parts.push(M.makePath(G.lineSubs(c[0] + Math.cos(t) * (rr + 1), c[1] + Math.sin(t) * (rr + 1), c[0] + Math.cos(t) * (r + ext), c[1] + Math.sin(t) * (r + ext)), line));
  if (st.tick !== 'none') {
    const tick = st.tick === 'dot' ? 'dot' : 'arrow';
    const pa = [c[0] + Math.cos(a0) * r, c[1] + Math.sin(a0) * r], pb = [c[0] + Math.cos(a1) * r, c[1] + Math.sin(a1) * r];
    const s = Math.sign(sw);
    // tangent directions pointing into the arc at each end
    const ta = [-Math.sin(a0) * s, Math.cos(a0) * s], tb = [Math.sin(a1) * s, -Math.cos(a1) * s];
    parts.push(dimTicks(pa, pb, ta[0], ta[1], tick, st.color, st.sw)[0]);
    parts.push(dimTicks(pb, pa, tb[0], tb[1], tick, st.color, st.sw)[0]);
  }
  const deg = Math.abs(sw) * 180 / Math.PI;
  const am = a0 + sw / 2, tr = r + st.size * 0.9;
  const t = M.makeText(c[0] + Math.cos(am) * tr, c[1] + Math.sin(am) * tr + st.size * 0.35, label || fmtAngle(deg, st), { size: st.size, align: 'center', fill: st.color, font: st.font });
  const g = M.makeGroup(parts.concat([t]), { name: 'Dimensi Sudut' });
  g.dim = { kind: 'angle', c: [...c], a: [...a], b: [...b], r, deg };
  return g;
}
export function makeRadiusDim(c, r, ang, { dia = false, st = dimStyle(), label } = {}) {
  if (!(r > G.EPS)) return null;
  const u = [Math.cos(ang), Math.sin(ang)];
  const p = [c[0] + u[0] * r, c[1] + u[1] * r], q = dia ? [c[0] - u[0] * r, c[1] - u[1] * r] : c;
  const line = { fill: null, stroke: st.color, sw: st.sw };
  const parts = [M.makePath(G.lineSubs(q[0], q[1], p[0], p[1]), line)];
  if (st.tick !== 'none') {
    const tick = st.tick === 'dot' ? 'dot' : 'arrow';
    parts.push(dimTicks(p, q, -u[0], -u[1], tick, st.color, st.sw)[0]);
    if (dia) parts.push(dimTicks(q, p, u[0], u[1], tick, st.color, st.sw)[0]);
    if (!dia) parts.push(M.makePath(G.ellipseSubs(c[0], c[1], 0.6 + st.sw, 0.6 + st.sw), { fill: st.color, stroke: null, sw: 0 }));
  }
  let tx = u[0], ty = u[1];
  if (tx < -G.EPS || (Math.abs(tx) <= G.EPS && ty > 0)) { tx = -tx; ty = -ty; }
  const mid = dia ? [c[0] + u[0] * r * 0.5, c[1] + u[1] * r * 0.5] : [(c[0] + p[0]) / 2, (c[1] + p[1]) / 2];
  const text = label || (dia ? 'Ø ' : 'R ') + fmtLen(dia ? 2 * r : r, st);
  const t = M.makeText(0, 0, text, { size: st.size, align: 'center', fill: st.color, font: st.font });
  t.m = [tx, ty, -ty, tx, mid[0] + ty * 1.5, mid[1] - tx * 1.5];
  const g = M.makeGroup(parts.concat([t]), { name: dia ? 'Dimensi Diameter' : 'Dimensi Radius' });
  g.dim = { kind: 'radius', c: [...c], r, ang, dia: !!dia };
  return g;
}
function buildFrom(d, st) {
  if (d.kind === 'angle') return makeAngleDim(d.c, d.a, d.b, { r: d.r, st, label: d.label });
  if (d.kind === 'radius') return makeRadiusDim(d.c, d.r, d.ang, { dia: d.dia, st, label: d.label });
  return buildLinear(d, st);
}
/** Replaces g's children with a fresh build of g.dim (child ids kept where possible). */
function rebuild(g) {
  const st = { ...DIM_DEFAULT, ...(g.dim.st || {}) };
  const n = buildFrom(g.dim, st);
  if (!n) return false;
  const old = g.children;
  n.children.forEach((c, i) => { if (old[i]) c.id = old[i].id; });
  g.children = n.children;
  const keep = { anc: g.dim.anc, st: g.dim.st, gid: g.dim.gid, label: g.dim.label };
  g.dim = { ...n.dim, ...Object.fromEntries(Object.entries(keep).filter(([, v]) => v !== undefined)) };
  const t = g.children.find((c) => c.type === 'text');
  if (t) g.dim.txt = t.text;
  return true;
}

// ================================================================ associative update
function dimText(g) { return g.children.find((c) => c.type === 'text'); }
/** Brings one dimension up to date with its anchors. Returns true when it changed. */
function updateDim(g) {
  const d = g.dim;
  // copied dimension: re-point anchors to the copied objects, drop anchors to objects that were not copied
  if (d.gid && d.gid !== g.id) {
    if (d.anc) d.anc = d.anc.map((a) => { if (!a) return null; const nid = M.cloneMap.get(a.id); return nid && M.get(nid) ? { ...a, id: nid } : null; });
    d.gid = g.id;
  }
  // a hand-edited label sticks
  const t = dimText(g);
  if (t && d.txt != null && t.text !== d.txt) { d.label = t.text || undefined; d.txt = t.text; }
  if (!d.anc || !d.anc.some(Boolean)) return false;
  let changed = false;
  if ((d.kind || 'linear') === 'linear') {
    const q0 = resolveAnchor(d.anc[0]) || d.p0, q1 = resolveAnchor(d.anc[1]) || d.p1;
    // was the dimension itself moved? (its line is not where p0/off says) → keep that as a new offset
    const line = g.children[0]?.subs?.[0]?.nodes;
    const [ux, uy] = linearDir(d.p0, d.p1, d.dir), nx = uy, ny = -ux;
    let off = d.off || 0;
    if (line) {
      const ex = d.p0[0] + nx * off, ey = d.p0[1] + ny * off;
      const mx = line[0].x - ex, my = line[0].y - ey;
      if (Math.hypot(mx, my) > 1e-6) {
        const ax = q0[0] - d.p0[0], ay = q0[1] - d.p0[1]; // anchor movement
        off += (mx - ax) * nx + (my - ay) * ny;
        changed = true;
      }
    }
    if (!close2(q0, d.p0) || !close2(q1, d.p1)) changed = true;
    if (!changed) return false;
    if (G.dist(q0[0], q0[1], q1[0], q1[1]) < G.EPS) return false;
    d.p0 = [...q0]; d.p1 = [...q1]; d.off = off;
  } else if (d.kind === 'angle') {
    const c = resolveAnchor(d.anc[0]) || d.c, a = resolveAnchor(d.anc[1]) || d.a, b = resolveAnchor(d.anc[2]) || d.b;
    if (close2(c, d.c) && close2(a, d.a) && close2(b, d.b)) return false;
    d.c = [...c]; d.a = [...a]; d.b = [...b];
  } else if (d.kind === 'radius') {
    const f = resolveAnchor(d.anc[0]);
    if (!f) { d.anc = null; return false; }
    if (close2(f.c, d.c) && Math.abs(f.r - d.r) < 1e-6) return false;
    d.c = [...f.c]; d.r = f.r;
  }
  return rebuild(g);
}
/** Area labels: text with areaOf = id follows the object's centroid and area. */
function updateArea(t) {
  const o = M.get(t.areaOf);
  if (!o) { delete t.areaOf; return false; }
  if (t.areaTxt != null && t.text !== t.areaTxt) { delete t.areaOf; delete t.areaTxt; delete t.areaC; return false; }
  const m = measureObj(o);
  if (!m || !m.c) return false;
  const st = { ...DIM_DEFAULT, ...(t.areaSt || {}) };
  const txt = fmtArea(m.area, st);
  const c0 = t.areaC || m.c;
  if (txt === t.text && close2(c0, m.c)) return false;
  t.m = [...t.m]; t.m[4] += m.c[0] - c0[0]; t.m[5] += m.c[1] - c0[1];
  t.text = txt; t.areaTxt = txt; t.areaC = [...m.c];
  return true;
}
let busy = false;
export function updateAll() {
  if (busy || !S.doc) return 0;
  busy = true;
  let n = 0;
  try {
    M.walk(S.doc, (o) => {
      if (isDim(o)) { if (updateDim(o)) n++; return false; }
      if (o.type === 'text' && o.areaOf && updateArea(o)) n++;
    });
  } finally { busy = false; }
  return n;
}
M.hooks.preCommit = updateAll;
R.setHook('preDraw', updateAll);

// ================================================================ commands: linear dimensions
/** Adds a linear dimension p0→p1. Endpoints that sit on an object's node / box point are anchored to it. */
CMD.addDimension = (p0, p1, opts = {}) => {
  const st = { ...dimStyle(), ...pick(opts, ['color', 'sw', 'size', 'tick', 'font', 'unit', 'dec', 'suffix', 'comma']) };
  const d = { p0: [...p0], p1: [...p1], off: opts.off ?? S.measureOff ?? 0, dir: opts.dir || null, label: opts.label };
  const g = buildLinear(d, st);
  if (!g) return null;
  g.dim.st = st;
  if (opts.label) g.dim.label = opts.label;
  if (opts.anchor !== false) attachAnchors(g, [p0, p1], opts.tol);
  M.addObject(g);
  g.dim.gid = g.id;
  g.dim.txt = dimText(g)?.text;
  S.sel = [g.id];
  M.commit('Dimensi'); emit('selection'); R.request();
  return g;
};
function pick(o, keys) { const r = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; }
function attachAnchors(g, pts, tol = 0.5) {
  const anc = pts.map((p) => findAnchor(p, tol));
  if (anc.some(Boolean)) g.dim.anc = anc;
}

/** Width (top) and height (right) dimensions for each selected object, anchored to its box. */
CMD.autoDimension = (opts = {}) => {
  const objs = M.selected().filter((o) => !isDim(o));
  if (!objs.length) { toast('Pilih objek yang ingin diberi dimensi'); return []; }
  const st = dimStyle(), gap = opts.gap ?? st.size * 1.6;
  const out = [];
  for (const o of objs) {
    const b = M.objBox(o); if (!G.boxOk(b)) continue;
    const mk = (p0, p1, off, fx0, fy0, fx1, fy1) => {
      const g = buildLinear({ p0, p1, off }, st); if (!g) return;
      g.dim.st = { ...st }; g.dim.anc = [{ id: o.id, fx: fx0, fy: fy0 }, { id: o.id, fx: fx1, fy: fy1 }];
      M.addObject(g); g.dim.gid = g.id; g.dim.txt = dimText(g)?.text; out.push(g);
    };
    if (b[2] - b[0] > G.EPS) mk([b[0], b[1]], [b[2], b[1]], gap, 0, 0, 1, 0);
    if (b[3] - b[1] > G.EPS) mk([b[2], b[1]], [b[2], b[3]], gap, 1, 0, 1, 1);
  }
  if (!out.length) return out;
  S.sel = out.map((g) => g.id);
  M.commit('Dimensi Otomatis'); emit('selection'); R.request();
  return out;
};
CMD.addAngleDimension = (c, a, b, opts = {}) => {
  const st = { ...dimStyle(), ...pick(opts, ['color', 'sw', 'size', 'tick', 'font', 'dec', 'comma']) };
  const g = makeAngleDim(c, a, b, { r: opts.r, st, label: opts.label });
  if (!g) return null;
  g.dim.st = st;
  if (opts.label) g.dim.label = opts.label;
  if (opts.anchor !== false) { const anc = [c, a, b].map((p) => findAnchor(p, opts.tol ?? 0.5)); if (anc.some(Boolean)) g.dim.anc = anc; }
  M.addObject(g); g.dim.gid = g.id; g.dim.txt = dimText(g)?.text;
  S.sel = [g.id];
  M.commit('Dimensi Sudut'); emit('selection'); R.request();
  return g;
};
/** Radius (or diameter) dimension of a circle / circular arc path. ang = direction of the leader (radians). */
CMD.addRadiusDimension = (o, { ang = -Math.PI / 4, dia = false, ...opts } = {}) => {
  if (typeof o === 'string') o = M.get(o);
  const f = fitCircle(o);
  if (!f) { toast('Pilih lingkaran atau busur lingkaran'); return null; }
  const st = { ...dimStyle(), ...pick(opts, ['color', 'sw', 'size', 'tick', 'font', 'unit', 'dec', 'suffix', 'comma']) };
  const g = makeRadiusDim(f.c, f.r, ang, { dia, st, label: opts.label });
  g.dim.st = st; g.dim.anc = [{ id: o.id, circ: 1 }];
  if (opts.label) g.dim.label = opts.label;
  M.addObject(g); g.dim.gid = g.id; g.dim.txt = dimText(g)?.text;
  S.sel = [g.id];
  M.commit(dia ? 'Dimensi Diameter' : 'Dimensi Radius'); emit('selection'); R.request();
  return g;
};
/** Detaches selected dimensions / area labels from their objects (they stay where they are). */
CMD.releaseDimension = () => {
  let n = 0;
  for (const o of M.selected()) {
    if (isDim(o) && o.dim.anc) { delete o.dim.anc; n++; }
    else if (o.areaOf) { delete o.areaOf; delete o.areaTxt; delete o.areaC; n++; }
  }
  if (n) { M.commit('Lepas Dimensi'); emit('selection'); }
  return n;
};

// ================================================================ dimension style
/** Sets the document's dimension style; all = also restyle every existing dimension and area label. */
CMD.setDimStyle = (patch, { all = false } = {}) => {
  S.doc.dimStyle = { ...dimStyle(), ...patch };
  if (all) restyleAll(S.doc.dimStyle);
  M.commit('Gaya Dimensi'); emit('ui'); R.request();
  return S.doc.dimStyle;
};
function restyleAll(st) {
  M.walk(S.doc, (o) => {
    if (isDim(o)) { o.dim.st = { ...st }; rebuild(o); return false; }
    if (o.type === 'text' && o.areaOf) { o.areaSt = { ...st }; o.size = st.size; o.fill = st.color; o.text = o.areaTxt = ''; updateArea(o); }
  });
}
CMD.dimStyleDialog = async () => {
  const st = dimStyle();
  const r = await modal('Gaya Dimensi', [
    { key: 'unit', label: 'Satuan', type: 'select', value: st.unit, options: [['', `Dokumen (${S.doc.units})`], 'mm', 'cm', 'm', 'in', 'pt'] },
    { key: 'dec', label: 'Desimal', type: 'select', value: String(st.dec), options: [['-1', 'Otomatis'], ['0', '0'], ['1', '0.0'], ['2', '0.00'], ['3', '0.000']] },
    { key: 'tick', label: 'Ujung', type: 'select', value: st.tick, options: [['slash', 'Tick 45°'], ['arrow', 'Panah'], ['dot', 'Titik'], ['none', 'Tanpa']] },
    { key: 'size', label: 'Ukuran teks (pt)', type: 'num', value: st.size },
    { key: 'sw', label: 'Tebal garis (pt)', type: 'num', value: st.sw },
    { key: 'color', label: 'Warna', type: 'text', value: st.color },
    { key: 'suffix', label: 'Tampilkan satuan', type: 'check', value: st.suffix },
    { key: 'comma', label: 'Pemisah desimal koma', type: 'check', value: st.comma },
    { key: 'all', label: 'Terapkan ke semua dimensi', type: 'check', value: true },
  ]);
  if (!r) return;
  const patch = { unit: r.unit, dec: Number(r.dec), tick: r.tick, size: r.size > 0 ? r.size : st.size, sw: r.sw > 0 ? r.sw : st.sw, color: /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : st.color, suffix: r.suffix, comma: r.comma };
  CMD.setDimStyle(patch, { all: r.all });
};

// ================================================================ measurements + area labels
/** Area (pt², holes subtracted by winding), perimeter (pt) and centroid of an object's closed paths. */
export function measureObj(o) {
  const paths = M.leaves([o], (x) => x.type === 'path');
  if (!paths.length) return null;
  let area = 0, per = 0, cx = 0, cy = 0, aw = 0, closed = 0;
  for (const p of paths) {
    let pa = 0;
    for (const s of p.subs) {
      per += G.subLength(s);
      if (!s.closed) continue;
      closed++;
      const a = G.subArea(s); pa += a;
      const pts = G.flattenSub(s, 0.5);
      let A = 0, X = 0, Y = 0;
      for (let i = 0; i < pts.length; i++) { const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length]; const k = x0 * y1 - x1 * y0; A += k; X += (x0 + x1) * k; Y += (y0 + y1) * k; }
      if (Math.abs(A) > G.EPS) { cx += X / 3; cy += Y / 3; aw += A / 2; }
    }
    area += Math.abs(pa);
  }
  const c = Math.abs(aw) > G.EPS ? [cx / (2 * aw) * 1, cy / (2 * aw) * 1] : null;
  return { area, per, c: c ? [c[0], c[1]] : null, closed };
}
/** Puts an area label ("12.50 m²") in the middle of each selected closed shape; it follows the shape. */
CMD.addAreaLabel = (opts = {}) => {
  const st = { ...dimStyle(), ...pick(opts, ['color', 'size', 'unit', 'dec', 'comma', 'font']) };
  const out = [];
  for (const o of M.selected()) {
    if (isDim(o) || o.areaOf) continue;
    const m = measureObj(o);
    if (!m || !m.closed || !m.c) continue;
    const txt = fmtArea(m.area, st);
    const t = M.makeText(m.c[0], m.c[1] + st.size * 0.35, txt, { size: st.size, align: 'center', fill: st.color, font: st.font, name: 'Luas' });
    t.areaOf = o.id; t.areaTxt = txt; t.areaC = [...m.c]; t.areaSt = st;
    const L = M.locate(o.id);
    (L.parent ? L.layer.children : L.arr).push(t);
    out.push(t);
  }
  if (!out.length) { toast('Pilih bentuk tertutup untuk diberi label luas'); return out; }
  S.sel = out.map((t) => t.id);
  M.commit('Label Luas'); emit('selection'); R.request();
  return out;
};
// Info panel: selection size, area and perimeter in real units
infoExtras.push((b) => {
  const objs = M.selected();
  if (!objs.length) return;
  const bx = M.selBox(objs, false);
  if (bx) b.append(h('div', { class: 'row' }, h('label', {}, 'L × T'), h('span', { id: 'info-wh' }, `${fmtLen(bx[2] - bx[0])} × ${fmtLen(bx[3] - bx[1])}`)));
  let area = 0, per = 0, closed = 0;
  for (const o of objs) { if (isDim(o)) continue; const m = measureObj(o); if (m) { area += m.area; per += m.per; closed += m.closed; } }
  if (closed) b.append(h('div', { class: 'row' }, h('label', {}, 'Luas'), h('span', { id: 'info-area' }, fmtArea(area))));
  if (per > 0) b.append(h('div', { class: 'row' }, h('label', {}, 'Keliling'), h('span', { id: 'info-per' }, fmtLen(per))));
  const row = h('div', { class: 'row' });
  if (closed) row.append(h('button', { class: 'btn', onclick: () => CMD.addAreaLabel() }, 'Label luas'));
  row.append(h('button', { class: 'btn', onclick: () => CMD.autoDimension() }, 'Dimensi otomatis'));
  b.append(row, h('hr', { style: { border: 0, borderTop: '1px solid var(--line, #444)', margin: '6px 0' } }));
});

// ================================================================ tools
ICON_DATA['dim-linear'] = '<path d="M3 7v10M21 7v10M3 12h18"/><path d="m6 10-3 2 3 2M18 10l3 2-3 2"/>';
ICON_DATA['dim-angle'] = '<path d="M4 20h16M4 20 16 6"/><path d="M11 20a7 7 0 0 0-2-5"/>';
ICON_DATA['dim-radius'] = '<circle cx="12" cy="12" r="9"/><path d="M12 12l6-6"/><circle cx="12" cy="12" r="1"/>';

/** Dimension tool: drag from point to point, then move to set the offset and click to place.
 *  Shift while dragging = horizontal/vertical only. Esc cancels. Ends snap to anchors and stay attached. */
T.TOOLS.dimension = {
  cursor: 'crosshair',
  on() { this.reset(); },
  off() { if (this.g) this.place(); this.reset(); },
  reset() { this.p0 = null; this.g = null; this.d = null; S.overlay.measure = null; S.overlay.tip = null; },
  down(e, p) {
    if (this.g) return; // placing: click handled on up
    this.p0 = T.snapPoint(p, { noSnap: e.ctrlKey });
  },
  move(e, p, held) {
    const q = T.snapPoint(p, { noSnap: e.ctrlKey });
    if (this.g) { this.setOff(q); R.request(); return; }
    if (!held || !this.p0) { R.request(); return; }
    const dir = e.shiftKey ? (Math.abs(q[0] - this.p0[0]) >= Math.abs(q[1] - this.p0[1]) ? 'h' : 'v') : null;
    this.dir = dir;
    S.overlay.measure = [this.p0[0], this.p0[1], q[0], q[1]];
    const L = dir === 'h' ? Math.abs(q[0] - this.p0[0]) : dir === 'v' ? Math.abs(q[1] - this.p0[1]) : G.dist(this.p0[0], this.p0[1], q[0], q[1]);
    S.overlay.tip = fmtLen(L) + (dir ? (dir === 'h' ? '  (horisontal)' : '  (vertikal)') : '');
    R.request();
  },
  up(e, p) {
    if (this.g) { this.place(); return; }
    if (!this.p0) return;
    let q = T.snapPoint(p, { noSnap: e.ctrlKey });
    const dir = e.shiftKey ? (Math.abs(q[0] - this.p0[0]) >= Math.abs(q[1] - this.p0[1]) ? 'h' : 'v') : null;
    S.overlay.measure = null; S.overlay.guides = null; S.overlay.snapPt = null;
    if (G.dist(this.p0[0], this.p0[1], q[0], q[1]) < px(3)) { this.p0 = null; R.request(); return; }
    const st = dimStyle();
    this.d = { p0: this.p0, p1: q, off: 0, dir };
    const g = buildLinear(this.d, st);
    if (!g) { this.p0 = null; return; }
    g.dim.st = st;
    attachAnchors(g, [this.p0, q], Math.max(0.5, px(1)));
    M.addObject(g); g.dim.gid = g.id; g.dim.txt = dimText(g)?.text;
    this.g = g;
    S.overlay.tip = 'Gerakkan untuk jarak garis, klik untuk menaruh';
    R.request();
  },
  setOff(q) {
    const d = this.g.dim, [ux, uy] = linearDir(d.p0, d.p1, d.dir);
    d.off = (q[0] - d.p0[0]) * uy + (q[1] - d.p0[1]) * -ux;
    rebuild(this.g);
  },
  place() {
    const g = this.g; this.g = null; this.p0 = null;
    S.overlay.tip = null;
    S.sel = [g.id];
    M.commit('Dimensi'); emit('selection'); R.request();
  },
  key(e) {
    if (e.key === 'Escape' && (this.g || this.p0)) { if (this.g) M.removeIds([this.g.id]); this.reset(); R.request(); return true; }
    return false;
  },
};

/** Angle dimension tool: click the vertex, a point on the first leg, a point on the second leg. */
T.TOOLS.dimAngle = {
  cursor: 'crosshair',
  on() { this.pts = []; S.overlay.tip = 'Klik titik sudut'; },
  off() { this.pts = []; S.overlay.measure = null; S.overlay.tip = null; },
  down() {},
  move(e, p) {
    const q = T.snapPoint(p, { noSnap: e.ctrlKey });
    if (this.pts.length) { const c = this.pts.length === 1 ? this.pts[0] : this.pts[0]; S.overlay.measure = [c[0], c[1], q[0], q[1]]; }
    R.request();
  },
  up(e, p) {
    const q = T.snapPoint(p, { noSnap: e.ctrlKey });
    this.pts.push(q);
    S.overlay.tip = ['Klik titik sudut', 'Klik titik pada kaki pertama', 'Klik titik pada kaki kedua'][this.pts.length] || null;
    if (this.pts.length === 3) {
      const [c, a, b] = this.pts; this.pts = [];
      S.overlay.measure = null; S.overlay.tip = null; S.overlay.guides = null; S.overlay.snapPt = null;
      CMD.addAngleDimension(c, a, b, { tol: Math.max(0.5, px(1)) });
    }
    R.request();
  },
  key(e) { if (e.key === 'Escape' && this.pts.length) { this.pts = []; S.overlay.measure = null; S.overlay.tip = 'Klik titik sudut'; return true; } return false; },
};

/** Radius tool: click a circle or arc (the leader points where you click). Shift = diameter. */
T.TOOLS.dimRadius = {
  cursor: 'crosshair',
  down() {},
  move(e, p) { const hit = R.pick(p[0], p[1], 'leaf'); S.hover = hit && fitCircle(hit) ? hit.id : null; R.request(); },
  up(e, p) {
    const hit = R.pick(p[0], p[1], 'leaf');
    const f = hit && fitCircle(hit);
    if (!f) { toast('Klik lingkaran atau busur lingkaran'); return; }
    CMD.addRadiusDimension(hit, { ang: Math.atan2(p[1] - f.c[1], p[0] - f.c[0]), dia: e.shiftKey });
  },
};

const eye = T.TOOL_LIST.find((t) => t.id === 'eyedropper');
if (eye) {
  const add = [
    { id: 'dimension', icon: 'dim-linear', name: 'Dimension (drag, lalu klik untuk menaruh; Shift = H/V)' },
    { id: 'dimAngle', icon: 'dim-angle', name: 'Dimensi Sudut (3 klik)' },
    { id: 'dimRadius', icon: 'dim-radius', name: 'Dimensi Radius (Shift = diameter)' },
  ];
  eye.group = [...(eye.group || []), ...add.filter((a) => !(eye.group || []).some((t) => t.id === a.id))];
}
CMD.setTool ??= (name) => T.setTool(name);
