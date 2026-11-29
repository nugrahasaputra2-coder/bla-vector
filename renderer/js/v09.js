// v0.9: smart diagram connectors. A connector is a path with o.conn = { a, b, route, gap, cid, key } whose ends
// stick to objects: end = { id, side: 'auto'|'t'|'r'|'b'|'l' } or null (free end, point kept in conn.pa / conn.pb).
// Before every draw and commit, updateConnectors() re-routes the connectors whose objects moved (elbow / straight /
// curve). A text with t.connOf = connector id is its label and follows the route midpoint (hand offsets kept).
// Copies re-point to the copied objects via M.cloneMap.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as T from './tools.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { ICON_DATA } from './icons-data.js';
import { modal } from './ui.js';
import { updateAll as updateDims } from './v07.js';

const toast = (m) => emit('toast', m);
const px = (v) => v / S.view.z;

export const ROUTES = ['elbow', 'straight', 'curve'];
export const SIDES = ['auto', 't', 'r', 'b', 'l'];
export const CONN_DEFAULT = { route: 'elbow', stroke: '#1d1d1f', sw: 1.25, arrowE: 'triangle', arrowS: null, dash: null, gap: 0, round: 0, avoid: true };
/** Extension points set by later versions (v10: outline exits, obstacle-avoiding elbows). */
export const HOOKS = { exit: null, elbow: null, keyExtra: null, begin: null };
export const connDefaults = () => ({ ...CONN_DEFAULT, ...(S.doc?.connStyle || {}) });

export const isConn = (o) => !!(o && o.type === 'path' && o.conn);
const isLabel = (o) => !!(o && o.type === 'text' && o.connOf);
const DIR = { t: [0, -1], r: [1, 0], b: [0, 1], l: [-1, 0] };

// ================================================================ geometry
function boxOf(id) {
  const o = M.get(id); if (!o) return null;
  const b = M.objBox(o); return G.boxOk(b) ? b : null;
}
const center = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
function sidePoint(b, side, gap = 0) {
  const [cx, cy] = center(b);
  if (side === 't') return [cx, b[1] - gap];
  if (side === 'b') return [cx, b[3] + gap];
  if (side === 'l') return [b[0] - gap, cy];
  return [b[2] + gap, cy];
}
/** Side of box b that faces point q (by the larger free gap, so stacked boxes connect top/bottom). */
function facingSide(b, q) {
  const [cx, cy] = center(b);
  const gx = q[0] > b[2] ? q[0] - b[2] : q[0] < b[0] ? b[0] - q[0] : -1;
  const gy = q[1] > b[3] ? q[1] - b[3] : q[1] < b[1] ? b[1] - q[1] : -1;
  if (gx < 0 && gy < 0) return Math.abs(q[0] - cx) / (b[2] - b[0] || 1) >= Math.abs(q[1] - cy) / (b[3] - b[1] || 1) ? (q[0] >= cx ? 'r' : 'l') : (q[1] >= cy ? 'b' : 't');
  if (gx >= gy) return q[0] >= cx ? 'r' : 'l';
  return q[1] >= cy ? 'b' : 't';
}
/** Side of box a facing box b (gap-based, ties go horizontal). */
function facingBoxSide(a, b) {
  const gx = Math.max(b[0] - a[2], a[0] - b[2]), gy = Math.max(b[1] - a[3], a[1] - b[3]);
  const [ax, ay] = center(a), [bx, by] = center(b);
  if (gx >= gy) return bx >= ax ? 'r' : 'l';
  return by >= ay ? 'b' : 't';
}
/** Where the ray from the box center toward q leaves the box (straight connectors with side 'auto'). */
function boxExit(b, q, gap = 0) {
  const [cx, cy] = center(b), dx = q[0] - cx, dy = q[1] - cy;
  const hw = (b[2] - b[0]) / 2 + gap, hh = (b[3] - b[1]) / 2 + gap;
  if (!dx && !dy) return [cx, cy];
  const t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return [cx + dx * Math.min(t, 1), cy + dy * Math.min(t, 1)];
}
function simplify(pts) {
  const out = [];
  for (const p of pts) { const l = out[out.length - 1]; if (!l || Math.hypot(p[0] - l[0], p[1] - l[1]) > 1e-6) out.push(p); }
  for (let i = out.length - 2; i > 0; i--) {
    const a = out[i - 1], b = out[i], c = out[i + 1];
    if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-6) out.splice(i, 1);
  }
  return out;
}
/** Orthogonal route from pa (leaving along da) to pb (entering against db). */
export function elbowPoints(pa, da, pb, db, stub = 12) {
  const a1 = [pa[0] + da[0] * stub, pa[1] + da[1] * stub], b1 = [pb[0] + db[0] * stub, pb[1] + db[1] * stub];
  const ha = !!da[0], hb = !!db[0];
  const mid = [];
  // facing each other with room: one middle jog, no stubs needed
  if (ha && hb && da[0] === -db[0] && (pb[0] - pa[0]) * da[0] > 0) { const mx = (pa[0] + pb[0]) / 2; return simplify([pa, [mx, pa[1]], [mx, pb[1]], pb]); }
  if (!ha && !hb && da[1] === -db[1] && (pb[1] - pa[1]) * da[1] > 0) { const my = (pa[1] + pb[1]) / 2; return simplify([pa, [pa[0], my], [pb[0], my], pb]); }
  if (ha && !hb && (pb[0] - pa[0]) * da[0] > 0 && (pa[1] - pb[1]) * db[1] > 0) return simplify([pa, [pb[0], pa[1]], pb]);
  if (!ha && hb && (pb[1] - pa[1]) * da[1] > 0 && (pa[0] - pb[0]) * db[0] > 0) return simplify([pa, [pa[0], pb[1]], pb]);
  if (ha && hb) { const mx = da[0] === db[0] ? (da[0] > 0 ? Math.max(a1[0], b1[0]) : Math.min(a1[0], b1[0])) : (a1[0] + b1[0]) / 2; mid.push([mx, a1[1]], [mx, b1[1]]); }
  else if (!ha && !hb) { const my = da[1] === db[1] ? (da[1] > 0 ? Math.max(a1[1], b1[1]) : Math.min(a1[1], b1[1])) : (a1[1] + b1[1]) / 2; mid.push([a1[0], my], [b1[0], my]); }
  else if (ha) mid.push([b1[0], a1[1]]);
  else mid.push([a1[0], b1[1]]);
  return simplify([pa, a1, ...mid, b1, pb]);
}
/** Polyline → open sub, optionally with rounded corners (radius r, pt). */
function polySub(pts, r = 0) {
  if (r <= 0 || pts.length < 3) return { closed: false, nodes: pts.map((p) => G.N(p[0], p[1])) };
  const nodes = [G.N(pts[0][0], pts[0][1])];
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]), l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const p1 = [b[0] + ((a[0] - b[0]) / l1) * rr, b[1] + ((a[1] - b[1]) / l1) * rr];
    const p2 = [b[0] + ((c[0] - b[0]) / l2) * rr, b[1] + ((c[1] - b[1]) / l2) * rr];
    const k = 0.5523;
    nodes.push(G.N(p1[0], p1[1], p1[0], p1[1], p1[0] + (b[0] - p1[0]) * k, p1[1] + (b[1] - p1[1]) * k));
    nodes.push(G.N(p2[0], p2[1], p2[0] + (b[0] - p2[0]) * k, p2[1] + (b[1] - p2[1]) * k, p2[0], p2[1]));
  }
  const l = pts[pts.length - 1]; nodes.push(G.N(l[0], l[1]));
  return { closed: false, nodes };
}

/** Ends of a connector: { pa, da, pb, db } (da/db = leaving direction at each end, null for free ends). */
function ends(c) {
  const ba = c.a ? boxOf(c.a.id) : null, bb = c.b ? boxOf(c.b.id) : null;
  const gap = c.gap || 0, straight = c.route === 'straight';
  const fixA = ba && c.a.side && c.a.side !== 'auto', fixB = bb && c.b.side && c.b.side !== 'auto';
  let pa = c.pa, pb = c.pb, da = null, db = null;
  // fixed sides first: they are where the other end aims
  if (fixA) { pa = sidePoint(ba, c.a.side, gap); da = DIR[c.a.side]; }
  if (fixB) { pb = sidePoint(bb, c.b.side, gap); db = DIR[c.b.side]; }
  const aimA = fixA ? pa : ba ? center(ba) : c.pa, aimB = fixB ? pb : bb ? center(bb) : c.pb;
  if (ba && !fixA) {
    const s = bb ? facingBoxSide(ba, bb) : facingSide(ba, aimB);
    pa = straight ? (HOOKS.exit?.(c.a.id, ba, aimB, gap) || boxExit(ba, aimB, gap)) : sidePoint(ba, s, gap); da = DIR[s];
  }
  if (bb && !fixB) {
    const s = ba ? facingBoxSide(bb, ba) : facingSide(bb, aimA);
    pb = straight ? (HOOKS.exit?.(c.b.id, bb, aimA, gap) || boxExit(bb, aimA, gap)) : sidePoint(bb, s, gap); db = DIR[s];
  }
  return { pa, da, pb, db };
}
/** Route geometry (subs) for a connector. */
export function routeConn(c) {
  const { pa, da, pb, db } = ends(c);
  if (!pa || !pb) return null;
  const route = c.route || 'elbow';
  if (route === 'straight') return [{ closed: false, nodes: [G.N(pa[0], pa[1]), G.N(pb[0], pb[1])] }];
  const fa = da || dirToward(pa, pb), fb = db || dirToward(pb, pa);
  if (route === 'curve') {
    const k = Math.max(20, Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) / 2.5);
    return [{ closed: false, nodes: [G.N(pa[0], pa[1], pa[0], pa[1], pa[0] + fa[0] * k, pa[1] + fa[1] * k), G.N(pb[0], pb[1], pb[0] + fb[0] * k, pb[1] + fb[1] * k, pb[0], pb[1])] }];
  }
  const pts = (HOOKS.elbow && c.avoid !== false && HOOKS.elbow(c, pa, fa, pb, fb)) || elbowPoints(pa, fa, pb, fb);
  return [polySub(pts, c.round || 0)];
}
function dirToward(p, q) {
  const dx = q[0] - p[0], dy = q[1] - p[1];
  return Math.abs(dx) >= Math.abs(dy) ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dy) || 1];
}
/** Point at half the length of a connector's route, plus the segment direction there. */
export function routeMid(o) {
  const pts = G.flattenSub(o.subs[0], 0.25);
  let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let h = L / 2;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (h <= l || i === pts.length - 1) { const t = l ? Math.min(1, h / l) : 0; return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir: [b[0] - a[0], b[1] - a[1]] }; }
    h -= l;
  }
  return { p: pts[0] ? [pts[0][0], pts[0][1]] : [0, 0], dir: [1, 0] };
}

// ================================================================ associative update
function keyOf(o) {
  const c = o.conn;
  const ba = c.a ? boxOf(c.a.id) : null, bb = c.b ? boxOf(c.b.id) : null;
  return JSON.stringify([ba, bb, c.a?.side, c.b?.side, c.route, c.gap, c.round, c.pa, c.pb, o.arrowS, o.arrowE, o.sw, o.arrowScale, c.avoid, HOOKS.keyExtra?.(c) ?? null]);
}
// arrowheads start at the path end and point outward: pull the ends back so the tips touch the objects
const ARROW_LEN = { triangle: 4.5, stealth: 5, open: 0.5, circle: 3.52, dot: 4.4, square: 3.6, diamond: 5.2, bar: 0 };
export const arrowLen = (o, kind) => (kind ? (ARROW_LEN[kind] ?? 4) * Math.max(o.sw || 0, 0.25) * ((o.arrowScale || 100) / 100) : 0);
function trimEnds(o, sub) {
  const ns = sub.nodes; if (ns.length < 2) return;
  for (const atEnd of [false, true]) {
    const len = arrowLen(o, atEnd ? o.arrowE : o.arrowS); if (!len) continue;
    const t = G.endTangent(sub, atEnd); if (!t) continue;
    const n = atEnd ? ns[ns.length - 1] : ns[0], m = atEnd ? ns[ns.length - 2] : ns[1];
    const room = Math.hypot(n.x - m.x, n.y - m.y) * 0.45;
    const d = Math.min(len, room), dx = -t.dx * d, dy = -t.dy * d;
    for (const k of ['x', 'ix', 'ox']) n[k] += dx;
    for (const k of ['y', 'iy', 'oy']) n[k] += dy;
  }
}
let known = new Set(); // ids present at the previous update: a copy only re-points to objects new since then
const fresh = (id) => !!id && !known.has(id) && !!M.get(id);
function updateConn(o) {
  const c = o.conn;
  // copied connector: re-point ends to the copied objects (ends whose object was not copied stay where they were)
  if (c.cid && c.cid !== o.id) {
    for (const k of ['a', 'b']) {
      if (!c[k]) continue;
      const nid = M.cloneMap.get(c[k].id);
      if (fresh(nid)) c[k] = { ...c[k], id: nid };
    }
    c.cid = o.id; c.key = null;
  }
  // an attached object was deleted → that end becomes free at its last point
  for (const [k, pk, first] of [['a', 'pa', true], ['b', 'pb', false]]) {
    if (c[k] && !M.get(c[k].id)) {
      const nodes = o.subs?.[0]?.nodes || [];
      const n = first ? nodes[0] : nodes[nodes.length - 1];
      c[pk] = c.tips?.[first ? 0 : 1] ? [...c.tips[first ? 0 : 1]] : n ? [n.x, n.y] : c[pk]; c[k] = null; c.key = null;
    }
  }
  // a free end dragged with the Direct Selection tool → keep the new point
  const nodes = o.subs?.[0]?.nodes;
  if (nodes?.length && c.drawn) {
    const n0 = nodes[0], n1 = nodes[nodes.length - 1];
    const t0 = c.tips?.[0] || [c.drawn[0], c.drawn[1]], t1 = c.tips?.[1] || [c.drawn[2], c.drawn[3]];
    if (!c.a && c.pa && (Math.abs(n0.x - c.drawn[0]) > 1e-6 || Math.abs(n0.y - c.drawn[1]) > 1e-6)) { c.pa = [t0[0] + n0.x - c.drawn[0], t0[1] + n0.y - c.drawn[1]]; c.key = null; }
    if (!c.b && c.pb && (Math.abs(n1.x - c.drawn[2]) > 1e-6 || Math.abs(n1.y - c.drawn[3]) > 1e-6)) { c.pb = [t1[0] + n1.x - c.drawn[2], t1[1] + n1.y - c.drawn[3]]; c.key = null; }
  }
  const key = keyOf(o);
  if (key === c.key) return false;
  const subs = routeConn(c);
  if (!subs) return false;
  const s0 = subs[0].nodes, sl = s0[s0.length - 1];
  c.tips = [[s0[0].x, s0[0].y], [sl.x, sl.y]];
  trimEnds(o, subs[0]);
  o.subs = subs;
  const ns = subs[0].nodes, l = ns[ns.length - 1];
  c.drawn = [ns[0].x, ns[0].y, l.x, l.y];
  c.key = key;
  return true;
}
function updateLabel(t, conns) {
  const o = conns.get(t.connOf) || M.get(t.connOf);
  if (!isConn(o)) { delete t.connOf; delete t.connMid; return false; }
  const { p } = routeMid(o);
  const m0 = t.connMid || p;
  if (Math.abs(m0[0] - p[0]) < 1e-6 && Math.abs(m0[1] - p[1]) < 1e-6) { t.connMid = p; return false; }
  t.m = [...t.m]; t.m[4] += p[0] - m0[0]; t.m[5] += p[1] - m0[1];
  t.connMid = p;
  return true;
}
let busy = false;
export function updateConnectors() {
  if (busy || !S.doc) return 0;
  busy = true;
  let n = 0;
  try {
    HOOKS.begin?.();
    const conns = new Map(), labels = [], all = new Set();
    M.walk(S.doc, (o) => { all.add(o.id); if (isConn(o)) conns.set(o.id, o); else if (isLabel(o)) labels.push(o); });
    // labels whose connector was copied together with them follow the copy
    for (const t of labels) { const nid = M.cloneMap.get(t.connOf); if (t.connCid && t.connCid !== t.id && fresh(nid) && conns.has(nid)) t.connOf = nid; t.connCid = t.id; }
    // connectors attached to connectors / labels resolve in a second pass
    for (let pass = 0; pass < 2; pass++) for (const o of conns.values()) if (updateConn(o)) n++;
    for (const t of labels) if (updateLabel(t, conns)) n++;
    known = all;
  } finally { busy = false; }
  return n;
}
const prevPre = M.hooks.preCommit;
M.hooks.preCommit = () => { updateConnectors(); prevPre?.(); };
R.setHook('preDraw', () => { updateConnectors(); updateDims(); });

// ================================================================ targets
/** Object a connector end may attach to at p: smallest top-level object whose box holds p (non-text first). */
export function targetAt(p, tol = px(4), exclude = new Set()) {
  let best = null, bestA = Infinity, bestText = null, bestTA = Infinity;
  M.walk(S.doc, (o, arr, i, layer) => {
    if (!layer.visible || layer.locked || o.hidden || o.locked) return false;
    if (isConn(o) || isLabel(o) || o.dim || exclude.has(o.id)) return false;
    const b = M.objBox(o); if (!G.boxOk(b)) return false;
    if (p[0] < b[0] - tol || p[0] > b[2] + tol || p[1] < b[1] - tol || p[1] > b[3] + tol) return false;
    const a = (b[2] - b[0]) * (b[3] - b[1]);
    if (o.type === 'text') { if (a < bestTA) { bestTA = a; bestText = o; } }
    else if (a < bestA) { bestA = a; best = o; }
    return false; // groups attach as a whole
  });
  return best || bestText;
}
/** Side of object o whose midpoint is within tol of p, else 'auto'. */
export function sideAt(o, p, tol = px(10)) {
  const b = M.objBox(o); if (!G.boxOk(b)) return 'auto';
  let best = 'auto', bd = tol;
  for (const s of ['t', 'r', 'b', 'l']) { const q = sidePoint(b, s); const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d < bd) { bd = d; best = s; } }
  return best;
}

// ================================================================ commands
const pickStyle = (o) => Object.fromEntries(['route', 'stroke', 'sw', 'arrowE', 'arrowS', 'dash', 'gap', 'round', 'arrowScale', 'avoid'].filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const endOf = (x, side) => (x == null ? null : Array.isArray(x) ? null : { id: typeof x === 'string' ? x : x.id, side: side || 'auto' });

/** Builds (does not add) a connector between a and b: object / id (attached) or [x, y] (free end). */
export function makeConnector(a, b, opts = {}) {
  const st = { ...connDefaults(), ...pickStyle(opts) };
  const conn = { a: endOf(a, opts.sideA), b: endOf(b, opts.sideB), route: st.route, gap: st.gap || 0, round: st.round || 0, avoid: st.avoid !== false };
  if (Array.isArray(a)) conn.pa = [...a];
  if (Array.isArray(b)) conn.pb = [...b];
  if (!conn.a && !conn.pa) return null;
  if (!conn.b && !conn.pb) return null;
  const subs = routeConn(conn);
  if (!subs) return null;
  const o = M.makePath(subs, { fill: null, stroke: st.stroke, sw: st.sw });
  if (st.arrowE) o.arrowE = st.arrowE;
  if (st.arrowS) o.arrowS = st.arrowS;
  if (st.dash) o.dash = st.dash;
  if (st.arrowScale) o.arrowScale = st.arrowScale;
  o.conn = conn;
  return o;
}
/** Adds a connector a → b (ids/objects or points). Options: route, sideA, sideB, stroke, sw, arrowE, arrowS, dash, gap, round, label. */
CMD.addConnector = (a, b, opts = {}) => {
  const o = makeConnector(a, b, opts);
  if (!o) { toast('Konektor butuh dua ujung'); return null; }
  insertBelowEnds(o);
  o.conn.cid = o.id; o.conn.key = null;
  updateConn(o);
  if (opts.label) addLabel(o, opts.label);
  if (opts.commit !== false) { S.sel = [o.id]; M.commit('Konektor'); emit('selection'); R.request(); }
  return o;
};
/** Connectors go just below the lowest of their two objects on the same layer, so they never cover the boxes. */
function insertBelowEnds(o) {
  const ids = [o.conn.a?.id, o.conn.b?.id].filter(Boolean);
  for (const L of S.doc.layers) {
    const idx = L.children.map((c, i) => (ids.includes(c.id) ? i : -1)).filter((i) => i >= 0);
    if (idx.length && !L.locked) { L.children.splice(Math.min(...idx), 0, o); return; }
  }
  M.addObject(o);
}
function addLabel(o, text, size = 9) {
  const { p, dir } = routeMid(o);
  const vert = Math.abs(dir[1]) > Math.abs(dir[0]);
  const t = vert ? M.makeText(p[0] + 3, p[1] + size * 0.35, text, { size, align: 'left', fill: o.stroke || '#1d1d1f' })
    : M.makeText(p[0], p[1] - 3, text, { size, align: 'center', fill: o.stroke || '#1d1d1f' });
  t.connOf = o.id; t.connMid = p; t.connCid = t.id;
  M.addObject(t);
  return t;
}
const selConns = () => S.sel.map(M.get).filter(isConn);
const needConns = () => { const c = selConns(); if (!c.length) toast('Pilih konektor dulu'); return c; };

/** Connects the selected objects in selection order (a→b→c…). */
CMD.connectSelected = (opts = {}) => {
  const objs = S.sel.map(M.get).filter((o) => o && !isConn(o) && !isLabel(o));
  if (objs.length < 2) { toast('Pilih minimal dua objek'); return []; }
  const out = [];
  for (let i = 0; i < objs.length - 1; i++) { const o = CMD.addConnector(objs[i], objs[i + 1], { ...opts, commit: false }); if (o) out.push(o); }
  S.sel = out.map((o) => o.id); M.commit('Hubungkan'); emit('selection'); R.request();
  return out;
};
/** Copies the selected object to the right / down / left / up and connects it (flowchart "next step"). */
CMD.addConnectedShape = (dir = 'right', opts = {}) => {
  const src = S.sel.map(M.get).find((o) => o && !isConn(o) && !isLabel(o));
  if (!src) { toast('Pilih bentuk dulu'); return null; }
  const b = M.objBox(src), gap = opts.gap ?? 36;
  const w = b[2] - b[0], hh = b[3] - b[1];
  const [dx, dy] = { right: [w + gap, 0], left: [-(w + gap), 0], down: [0, hh + gap], up: [0, -(hh + gap)] }[dir] || [w + gap, 0];
  const c = M.cloneObj(src);
  M.transformObj(c, [1, 0, 0, 1, dx, dy]);
  if (opts.text != null) { const setT = (x) => { if (x.type === 'text') x.text = opts.text; x.children?.forEach(setT); }; setT(c); }
  // place right after the source
  let placed = false;
  for (const L of S.doc.layers) { const i = L.children.indexOf(src); if (i >= 0) { L.children.splice(i + 1, 0, c); placed = true; break; } }
  if (!placed) M.addObject(c);
  const k = CMD.addConnector(src, c, { ...opts, commit: false });
  S.sel = [c.id]; M.commit('Bentuk Terhubung'); emit('selection'); R.request();
  return { shape: c, connector: k };
};
CMD.setConnectorRoute = (route) => {
  if (!ROUTES.includes(route)) return 0;
  const cs = needConns(); cs.forEach((o) => { o.conn.route = route; o.conn.key = null; updateConn(o); });
  if (cs.length) { M.commit('Rute Konektor'); R.request(); }
  return cs.length;
};
CMD.setConnectorRound = (r = 6) => {
  const cs = needConns(); cs.forEach((o) => { o.conn.round = Math.max(0, +r || 0); o.conn.key = null; updateConn(o); });
  if (cs.length) { M.commit('Sudut Konektor'); R.request(); }
  return cs.length;
};
CMD.setConnectorGap = (g = 4) => {
  const cs = needConns(); cs.forEach((o) => { o.conn.gap = Math.max(0, +g || 0); o.conn.key = null; updateConn(o); });
  if (cs.length) { M.commit('Jarak Konektor'); R.request(); }
  return cs.length;
};
/** Elbow routes go around other objects (true) or take the plain route (false). */
CMD.setConnectorAvoid = (on = true) => {
  const cs = needConns(); cs.forEach((o) => { o.conn.avoid = !!on; o.conn.key = null; updateConn(o); });
  if (cs.length) { M.commit(on ? 'Hindari Objek' : 'Rute Biasa'); R.request(); }
  return cs.length;
};
/** Sets the attached side of an end ('a' = start, 'b' = end) of the selected connectors. */
CMD.setConnectorSide = (end, side) => {
  if (!SIDES.includes(side) || !['a', 'b'].includes(end)) return 0;
  const cs = needConns(); let n = 0;
  cs.forEach((o) => { if (o.conn[end]) { o.conn[end] = { ...o.conn[end], side }; o.conn.key = null; updateConn(o); n++; } });
  if (n) { M.commit('Sisi Konektor'); R.request(); }
  return n;
};
/** Arrowheads: which = 'end' | 'start' | 'both' | 'none'; kind = paint.js arrow name. */
CMD.setConnectorArrows = (which = 'end', kind = 'triangle') => {
  const cs = needConns();
  cs.forEach((o) => {
    o.arrowS = which === 'start' || which === 'both' ? kind : null;
    o.arrowE = which === 'end' || which === 'both' ? kind : null;
  });
  if (cs.length) { M.commit('Panah Konektor'); R.request(); }
  return cs.length;
};
CMD.setConnectorStyle = (st = {}) => {
  const cs = needConns();
  cs.forEach((o) => {
    if (st.stroke !== undefined) o.stroke = st.stroke;
    if (st.sw !== undefined) o.sw = st.sw;
    if (st.dash !== undefined) o.dash = st.dash || null;
    if (st.arrowScale !== undefined) o.arrowScale = st.arrowScale;
  });
  if (cs.length) { M.commit('Gaya Konektor'); emit('style'); R.request(); }
  return cs.length;
};
/** Swaps start and end (and their arrowheads). */
CMD.reverseConnector = () => {
  const cs = needConns();
  cs.forEach((o) => {
    const c = o.conn;
    [c.a, c.b] = [c.b, c.a]; [c.pa, c.pb] = [c.pb, c.pa];
    [o.arrowS, o.arrowE] = [o.arrowE, o.arrowS];
    c.key = null; updateConn(o);
  });
  if (cs.length) { M.commit('Balik Konektor'); R.request(); }
  return cs.length;
};
/** Label of the selected connector (empty text removes it). */
CMD.setConnectorLabel = (text = '', id) => {
  const o = id ? M.get(id) : selConns()[0];
  if (!isConn(o)) { toast('Pilih konektor dulu'); return null; }
  let t = null;
  M.walk(S.doc, (x) => { if (isLabel(x) && x.connOf === o.id) t = x; });
  if (!text) { if (t) M.removeIds([t.id]); M.commit('Label Konektor'); R.request(); return null; }
  if (t) t.text = text; else t = addLabel(o, text);
  M.commit('Label Konektor'); R.request();
  return t;
};
/** Makes the selected connectors plain paths (they stop following the objects). */
CMD.detachConnector = () => {
  const cs = needConns();
  cs.forEach((o) => { delete o.conn; });
  M.walk(S.doc, (t) => { if (isLabel(t) && cs.some((o) => o.id === t.connOf)) { delete t.connOf; delete t.connMid; delete t.connCid; } });
  if (cs.length) { M.commit('Lepas Konektor'); emit('selection'); R.request(); }
  return cs.length;
};
/** Selects every connector touching the selected objects. */
CMD.selectConnectors = () => {
  const ids = new Set(S.sel), out = [];
  M.walk(S.doc, (o) => { if (isConn(o) && ((o.conn.a && ids.has(o.conn.a.id)) || (o.conn.b && ids.has(o.conn.b.id)) || !ids.size)) out.push(o.id); });
  S.sel = out; emit('selection'); R.request();
  return out.length;
};
/** Default style for new connectors (stored in the document). */
CMD.setConnectorDefaults = (st = {}) => {
  S.doc.connStyle = { ...(S.doc.connStyle || {}), ...pickStyle(st) };
  M.commit('Gaya Konektor Bawaan');
  return connDefaults();
};
/** Dialog: label text of the selected connector. */
CMD.connectorLabelDialog = async () => {
  const o = selConns()[0];
  if (!o) { toast('Pilih konektor dulu'); return; }
  let cur = ''; M.walk(S.doc, (x) => { if (isLabel(x) && x.connOf === o.id) cur = x.text; });
  const r = await modal('Label Konektor', [{ key: 'text', label: 'Teks (kosong = hapus)', type: 'text', value: cur }]);
  if (r) CMD.setConnectorLabel(r.text || '', o.id);
};
/** Dialog: route, arrows, corner radius and gap of the selected connectors (or the defaults when none selected). */
CMD.connectorStyleDialog = async () => {
  const cs = selConns(), o = cs[0], d = connDefaults();
  const cur = o ? { route: o.conn.route, arrows: o.arrowS && o.arrowE ? 'both' : o.arrowS ? 'start' : o.arrowE ? 'end' : 'none', kind: o.arrowE || o.arrowS || 'triangle', round: o.conn.round || 0, gap: o.conn.gap || 0, sw: o.sw, stroke: o.stroke, dash: !!o.dash, avoid: o.conn.avoid !== false }
    : { route: d.route, arrows: d.arrowS && d.arrowE ? 'both' : d.arrowS ? 'start' : d.arrowE ? 'end' : 'none', kind: d.arrowE || d.arrowS || 'triangle', round: d.round, gap: d.gap, sw: d.sw, stroke: d.stroke, dash: !!d.dash, avoid: d.avoid !== false };
  const r = await modal(o ? 'Gaya Konektor' : 'Gaya Konektor Bawaan', [
    { key: 'route', label: 'Rute', type: 'select', value: cur.route, options: [['elbow', 'Siku'], ['straight', 'Lurus'], ['curve', 'Kurva']] },
    { key: 'arrows', label: 'Panah', type: 'select', value: cur.arrows, options: [['end', 'Di ujung'], ['start', 'Di awal'], ['both', 'Dua arah'], ['none', 'Tanpa']] },
    { key: 'kind', label: 'Bentuk panah', type: 'select', value: cur.kind, options: [['triangle', 'Segitiga'], ['open', 'Terbuka'], ['circle', 'Bulat'], ['square', 'Kotak'], ['bar', 'Garis']] },
    { key: 'round', label: 'Radius sudut siku (pt)', type: 'num', value: cur.round },
    { key: 'gap', label: 'Jarak dari objek (pt)', type: 'num', value: cur.gap },
    { key: 'sw', label: 'Tebal garis (pt)', type: 'num', value: cur.sw },
    { key: 'stroke', label: 'Warna', type: 'text', value: cur.stroke },
    { key: 'dash', label: 'Putus-putus', type: 'check', value: cur.dash },
    { key: 'avoid', label: 'Rute siku menghindari objek', type: 'check', value: cur.avoid },
  ]);
  if (!r) return;
  const color = /^#[0-9a-f]{6}$/i.test(r.stroke) ? r.stroke : cur.stroke;
  const arrowS = r.arrows === 'start' || r.arrows === 'both' ? r.kind : null, arrowE = r.arrows === 'end' || r.arrows === 'both' ? r.kind : null;
  if (!o) { CMD.setConnectorDefaults({ route: r.route, arrowS, arrowE, round: +r.round || 0, gap: +r.gap || 0, sw: r.sw > 0 ? r.sw : cur.sw, stroke: color, dash: r.dash ? [4, 3] : null, avoid: !!r.avoid }); toast('Gaya bawaan konektor disimpan'); return; }
  cs.forEach((c) => { c.conn.route = r.route; c.conn.round = Math.max(0, +r.round || 0); c.conn.gap = Math.max(0, +r.gap || 0); c.conn.key = null; c.arrowS = arrowS; c.arrowE = arrowE; c.sw = r.sw > 0 ? r.sw : c.sw; c.stroke = color; c.dash = r.dash ? (c.dash || [4, 3]) : null; c.conn.avoid = !!r.avoid; updateConn(c); });
  M.commit('Gaya Konektor'); emit('style'); R.request();
};
/** Info for the bridge / tests. */
export { boxOf, sidePoint, simplify, DIR };
export function connInfo(o) {
  if (!isConn(o)) return null;
  const { pa, pb } = ends(o.conn);
  return { a: o.conn.a?.id || null, b: o.conn.b?.id || null, route: o.conn.route, pa, pb, nodes: o.subs[0].nodes.length };
}

// ================================================================ tool
ICON_DATA['connector'] = '<rect x="2" y="3" width="7" height="6" rx="1"/><rect x="15" y="15" width="7" height="6" rx="1"/><path d="M9 6h4v12h2"/>';
ICON_DATA['connector-curve'] = '<rect x="2" y="3" width="7" height="6" rx="1"/><rect x="15" y="15" width="7" height="6" rx="1"/><path d="M9 6c6 0 0 12 6 12"/>';

/** Connector tool: drag from one object to another. Ends near a side midpoint stick to that side, else to the
 *  side facing the other object. Releasing on empty canvas leaves a free end. Shift = straight, Alt = curve. */
T.TOOLS.connector = {
  cursor: 'crosshair',
  on() { this.reset(); S.overlay.tip = 'Tarik dari objek ke objek'; },
  off() { this.reset(); S.overlay.tip = null; S.hover = null; },
  reset() { this.a = null; this.p0 = null; S.overlay.subs = null; S.overlay.snapPt = null; },
  routeFor(e) { return e.shiftKey ? 'straight' : e.altKey ? 'curve' : (this.route || connDefaults().route); },
  down(e, p) {
    const o = targetAt(p);
    this.a = o ? { id: o.id, side: sideAt(o, p) } : null;
    this.p0 = o ? null : T.snapPoint(p, { noSnap: e.ctrlKey });
  },
  move(e, p, held) {
    const ex = new Set(this.a ? [this.a.id] : []);
    const o = targetAt(p, px(4), held ? ex : new Set());
    S.hover = o ? o.id : null;
    S.overlay.snapPt = null;
    if (o) { const s = sideAt(o, p); if (s !== 'auto') S.overlay.snapPt = sidePoint(M.objBox(o), s); }
    if (held && (this.a || this.p0)) {
      const c = { a: this.a, b: o ? { id: o.id, side: sideAt(o, p) } : null, route: this.routeFor(e), pa: this.p0, pb: o ? null : [...p], gap: connDefaults().gap };
      S.overlay.subs = routeConn(c);
    }
    R.request();
  },
  up(e, p) {
    S.overlay.subs = null; S.overlay.snapPt = null;
    if (!this.a && !this.p0) return;
    const ex = new Set(this.a ? [this.a.id] : []);
    const o = targetAt(p, px(4), ex);
    const start = this.a ? this.a.id : this.p0, sideA = this.a?.side;
    const startPt = this.a ? center(M.objBox(M.get(this.a.id))) : this.p0;
    this.a = null; this.p0 = null;
    if (!o && Math.hypot(p[0] - startPt[0], p[1] - startPt[1]) < px(6)) { R.request(); return; }
    if (!o && Array.isArray(start)) { R.request(); return; } // needs at least one attached end
    const end = o ? o.id : T.snapPoint(p, { noSnap: e.ctrlKey });
    CMD.addConnector(start, end, { route: this.routeFor(e), sideA, sideB: o ? sideAt(o, p) : undefined });
    S.hover = null;
  },
  key(e) { if (e.key === 'Escape' && (this.a || this.p0)) { this.reset(); R.request(); return true; } return false; },
};
T.TOOLS.connectorCurve = { ...T.TOOLS.connector, route: 'curve' };

const line = T.TOOL_LIST.find((t) => t.id === 'line');
if (line) {
  const add = [
    { id: 'connector', icon: 'connector', name: 'Konektor (tarik antar objek; Shift = lurus, Alt = kurva)' },
    { id: 'connectorCurve', icon: 'connector-curve', name: 'Konektor Kurva' },
  ];
  line.group = [...(line.group || []), ...add.filter((a) => !(line.group || []).some((t) => t.id === a.id))];
}
CMD.setTool ??= (name) => T.setTool(name);
