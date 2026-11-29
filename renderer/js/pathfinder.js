// v0.2 path operations on top of Paper.js: Pathfinder (unite/minus/intersect/exclude/divide/trim/merge/crop),
// compound paths, clipping masks, Offset Path, Outline Stroke, the Shape Builder tool and the Gradient tool.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import { TOOLS, ensurePaper, fromPaperPath } from './tools.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';

const P = () => { ensurePaper(); return window.paper; };
const done = (label) => { M.commit(label); emit('selection'); R.request(); };
const toast = (m) => emit('toast', m);
const EPS = 0.05; // pt² — regions smaller than this are dropped

// ---------------------------------------------------------------- conversion
function subToPaper(s) {
  const p = P();
  const segs = s.nodes.map((n) => new p.Segment(new p.Point(n.x, n.y), new p.Point(n.ix - n.x, n.iy - n.y), new p.Point(n.ox - n.x, n.oy - n.y)));
  return new p.Path({ segments: segs, closed: true, insert: false });
}
/** Area shape of an object as a Paper item (open subs are treated as closed, like Illustrator). Groups are united. */
export function toPaper(o) {
  const p = P();
  if (o.type === 'group') {
    const kids = (o.clip ? [o.children[o.children.length - 1]] : o.children).map(toPaper).filter(Boolean);
    if (!kids.length) return null;
    let u = kids[0]; for (let i = 1; i < kids.length; i++) u = u.unite(kids[i], { insert: false });
    return u;
  }
  if (o.type !== 'path') return null;
  const subs = o.subs.filter((s) => s.nodes.length > 1);
  if (!subs.length) return null;
  const cp = new p.CompoundPath({ children: subs.map(subToPaper), fillRule: o.fillRule === 'evenodd' ? 'evenodd' : 'nonzero', insert: false });
  return cp.reorient(o.fillRule !== 'evenodd', true); // consistent winding: holes opposite, islands clockwise
}
/** Normalises winding (boolean results can come back with islands of opposite direction, cancelling the signed area). */
const norm = (it) => { if (it && it.children && it.reorient) it.reorient(true, true); return it; };
const area = (it) => (it ? Math.abs(norm(it).area || 0) : 0);
const ok = (it) => it && area(it) > EPS;
const styleOf = (o) => { const st = {}; for (const k of M.STYLE_KEYS) if (o[k] !== undefined) st[k] = JSON.parse(JSON.stringify(o[k])); st.arrowS = null; st.arrowE = null; return st; };
const leafStyle = (o) => (o.type === 'group' ? styleOf(M.leaves([o]).filter((x) => x.type === 'path').at(-1) || o) : styleOf(o));
function itemToObj(it, style) {
  const subs = fromPaperPath(norm(it)).filter((s) => s.nodes.length > 1);
  if (!subs.length) return null;
  return M.makePath(subs, { ...style });
}
/** Splits a compound result into its disjoint islands (each outer ring keeps the holes inside it). */
export function splitParts(it) {
  const p = P();
  const kids = (it.children ? it.children.slice() : [it]).filter((c) => c.segments && c.segments.length > 1);
  if (kids.length <= 1) return [it];
  const depth = (c) => kids.filter((k) => k !== c && k.bounds.contains(c.bounds) && k.contains(c.firstSegment.point)).length;
  const outers = [], holes = [];
  for (const c of kids) (depth(c) % 2 === 0 ? outers : holes).push(c);
  const groups = outers.map((o) => ({ o, holes: [] }));
  for (const hh of holes) {
    const owners = groups.filter((g) => g.o.bounds.contains(hh.bounds) && g.o.contains(hh.firstSegment.point)).sort((a, b) => area(a.o) - area(b.o));
    (owners[0] || groups[0]).holes.push(hh);
  }
  return groups.map((g) => new p.CompoundPath({ children: [g.o.clone({ insert: false }), ...g.holes.map((x) => x.clone({ insert: false }))], insert: false }));
}

// ---------------------------------------------------------------- selection helpers
function sources(min = 2) {
  const objs = M.selectedInOrder().filter((o) => o.type === 'path' || o.type === 'group');
  const skipped = S.sel.length - objs.length;
  if (objs.length < min) { toast(min > 1 ? `Pilih minimal ${min} objek path` : 'Pilih objek path dulu'); return null; }
  if (skipped) toast(`${skipped} objek non-path dilewati (teks: Create Outlines dulu)`);
  return objs;
}
/** Replaces the source objects with the results, placed where the top-most source was. */
function replace(srcs, outs, label) {
  const top = srcs[srcs.length - 1]; const L = M.locate(top.id);
  const mark = { id: '__pf_mark__', type: 'path', subs: [] };
  L.arr.splice(L.arr.indexOf(top) + 1, 0, mark);
  M.removeIds(srcs.map((o) => o.id));
  L.arr.splice(L.arr.indexOf(mark), 1, ...outs);
  S.sel = outs.map((o) => o.id); S.nodes = [];
  done(label);
  return outs;
}
const unionAll = (items) => { let u = null; for (const it of items) if (it) u = u ? u.unite(it, { insert: false }) : it; return u; };

// ---------------------------------------------------------------- pathfinder
/** Divides shapes into non-overlapping regions. items bottom → top: [{ it, owner }] → [{ it, owner }] */
export function divideItems(items) {
  let pieces = [];
  for (const { it, owner } of items) {
    if (!ok(it)) continue;
    const next = [];
    let rest = it;
    for (const q of pieces) {
      const a = q.it.intersect(it, { insert: false }), b = q.it.subtract(it, { insert: false });
      if (ok(a)) next.push({ it: a, owner });
      if (ok(b)) next.push({ it: b, owner: q.owner });
      rest = rest.subtract(q.it, { insert: false });
    }
    if (ok(rest)) next.push({ it: rest, owner });
    pieces = next;
  }
  return pieces.flatMap((q) => splitParts(q.it).filter(ok).map((it) => ({ it, owner: q.owner })));
}
export const PATHFINDER = ['unite', 'minusFront', 'minusBack', 'intersect', 'exclude', 'divide', 'trim', 'merge', 'crop'];
CMD.pathfinder = (op) => {
  const srcs = sources(op === 'divide' || op === 'trim' || op === 'merge' ? 1 : 2); if (!srcs) return null;
  const items = srcs.map((o) => ({ o, it: toPaper(o) })).filter((x) => x.it);
  const topS = leafStyle(items[items.length - 1].o), botS = leafStyle(items[0].o);
  const one = (it, st) => { const outs = it && ok(it) ? [itemToObj(it, st)].filter(Boolean) : []; if (!outs.length) { M.removeIds(srcs.map((o) => o.id)); done('Pathfinder'); toast('Hasil kosong'); return []; } return replace(srcs, outs, 'Pathfinder'); };
  switch (op) {
    case 'unite': return one(unionAll(items.map((x) => x.it)), topS);
    case 'intersect': { let r = items[0].it; for (let i = 1; i < items.length; i++) r = r.intersect(items[i].it, { insert: false }); return one(r, topS); }
    case 'exclude': { let r = items[0].it; for (let i = 1; i < items.length; i++) r = r.exclude(items[i].it, { insert: false }); return one(r, topS); }
    case 'minusFront': return one(items[0].it.subtract(unionAll(items.slice(1).map((x) => x.it)), { insert: false }), botS);
    case 'minusBack': return one(items.at(-1).it.subtract(unionAll(items.slice(0, -1).map((x) => x.it)), { insert: false }), topS);
    case 'divide': {
      const parts = divideItems(items.map((x) => ({ it: x.it, owner: x.o })));
      const outs = parts.map((q) => itemToObj(q.it, leafStyle(q.owner))).filter(Boolean);
      return replace(srcs, [M.makeGroup(outs)], 'Divide');
    }
    case 'trim': case 'merge': {
      let outs = [];
      items.forEach((x, i) => {
        const above = unionAll(items.slice(i + 1).map((y) => y.it));
        const r = above ? x.it.subtract(above, { insert: false }) : x.it;
        if (ok(r)) outs.push({ it: r, st: { ...leafStyle(x.o), stroke: null } });
      });
      if (op === 'merge') {
        const byFill = new Map();
        for (const q of outs) { const k = JSON.stringify(q.st.fill ?? null); if (byFill.has(k)) byFill.get(k).it = byFill.get(k).it.unite(q.it, { insert: false }); else byFill.set(k, { ...q }); }
        outs = [...byFill.values()];
      }
      const objs = outs.flatMap((q) => splitParts(q.it).filter(ok).map((it) => itemToObj(it, q.st))).filter(Boolean);
      return replace(srcs, [M.makeGroup(objs)], op === 'trim' ? 'Trim' : 'Merge');
    }
    case 'crop': {
      const cutter = items.at(-1).it; const outs = [];
      items.slice(0, -1).forEach((x, i) => {
        const above = unionAll(items.slice(i + 1, -1).map((y) => y.it));
        let r = x.it.intersect(cutter, { insert: false }); if (above) r = r.subtract(above, { insert: false });
        if (ok(r)) outs.push(...splitParts(r).filter(ok).map((it) => itemToObj(it, { ...leafStyle(x.o), stroke: null })));
      });
      return replace(srcs, [M.makeGroup(outs.filter(Boolean))], 'Crop');
    }
  }
  return null;
};

// ---------------------------------------------------------------- compound path & clipping mask
CMD.makeCompound = () => {
  const objs = M.selectedInOrder().filter((o) => o.type === 'path' || o.type === 'group');
  const paths = M.leaves(objs, (o) => o.type === 'path');
  if (paths.length < 2) return toast('Pilih minimal 2 path');
  const subs = paths.flatMap((o) => G.cloneSubs(o.subs));
  const out = M.makePath(subs, styleOf(paths[0])); // Illustrator: compound takes the back-most style
  out.fillRule = 'evenodd'; out.compound = true;
  replace(objs, [out], 'Make Compound Path');
};
CMD.releaseCompound = () => {
  const objs = M.selectedInOrder().filter((o) => o.type === 'path' && o.subs.length > 1);
  if (!objs.length) return toast('Pilih compound path');
  const out = [];
  for (const o of objs) {
    const L = M.locate(o.id); const i = L.arr.indexOf(o);
    const parts = o.subs.map((s) => { const c = M.makePath([G.cloneSubs([s])[0]], styleOf(o)); c.fillRule = 'nonzero'; return c; });
    L.arr.splice(i, 1, ...parts); out.push(...parts.map((c) => c.id));
  }
  S.sel = out; done('Release Compound Path');
};
CMD.makeClip = () => {
  const objs = M.selectedInOrder();
  if (objs.length < 2) return toast('Pilih objek + bentuk mask di paling atas');
  const top = objs[objs.length - 1];
  const kids = objs.map((o) => M.cloneObj(o, false));
  const clip = kids[kids.length - 1];
  if (clip.type !== 'path') return toast('Objek paling atas harus path (bentuk mask)');
  clip.fill = null; clip.stroke = null; clip.isClip = true;
  const g = M.makeGroup(kids, { clip: true });
  void top;
  replace(objs, [g], 'Make Clipping Mask');
};
CMD.releaseClip = () => {
  const gs = M.selectedInOrder().filter((o) => o.type === 'group' && o.clip);
  if (!gs.length) return toast('Pilih clip group');
  const out = [];
  for (const g of gs) {
    const L = M.locate(g.id); const i = L.arr.indexOf(g);
    const clip = g.children[g.children.length - 1]; if (clip) { delete clip.isClip; }
    L.arr.splice(i, 1, ...g.children); out.push(...g.children.map((c) => c.id));
  }
  S.sel = out; done('Release Clipping Mask');
};

// ---------------------------------------------------------------- stroke region (shared by Offset Path and Outline Stroke)
function cw(path) { if (!path.clockwise) path.reverse(); return path; }
function poly(pts) { const p = P(); return cw(new p.Path({ segments: pts.map(([x, y]) => new p.Point(x, y)), closed: true, insert: false })); }
function disc(x, y, r) { const p = P(); return cw(new p.Path.Circle({ center: [x, y], radius: r, insert: false })); }
/** Polylines of the subs (curves flattened) → [{ pts, closed }] */
function flatten(subs, tol = 0.15) {
  const out = [];
  for (const s of subs) {
    if (s.nodes.length < 2) continue;
    const pp = subToPaper(s); pp.closed = !!s.closed; pp.flatten(tol);
    const pts = pp.segments.map((g) => [g.point.x, g.point.y]);
    out.push({ pts, closed: !!s.closed });
  }
  return out;
}
/** Area covered by a stroke of half-width d along the subs. join: miter|round|bevel, cap: butt|round|square. */
export function strokeRegion(subs, d, { join = 'miter', cap = 'butt', miter = 4 } = {}) {
  const p = P(); const parts = [];
  for (const { pts: raw, closed } of flatten(subs)) {
    const pts = raw.filter((q, i) => i === 0 || Math.hypot(q[0] - raw[i - 1][0], q[1] - raw[i - 1][1]) > 1e-6);
    if (closed && pts.length > 2 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 1e-6) pts.pop();
    const n = pts.length; if (n < 2) continue;
    const segN = closed ? n : n - 1;
    const nrm = [];
    for (let i = 0; i < segN; i++) {
      const a = pts[i], b = pts[(i + 1) % n]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L; nrm.push([nx, ny, (b[0] - a[0]) / L, (b[1] - a[1]) / L]);
      parts.push(poly([[a[0] + nx * d, a[1] + ny * d], [b[0] + nx * d, b[1] + ny * d], [b[0] - nx * d, b[1] - ny * d], [a[0] - nx * d, a[1] - ny * d]]));
    }
    // joins
    for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
      const v = pts[i]; const n1 = nrm[(i - 1 + segN) % segN], n2 = nrm[i % segN];
      const turn = n1[2] * n2[3] - n1[3] * n2[2]; // cross of directions; >0 = left turn
      if (Math.abs(turn) < 1e-9 && n1[2] * n2[2] + n1[3] * n2[3] > 0) continue;
      if (join === 'round') { parts.push(disc(v[0], v[1], d)); continue; }
      const s = turn > 0 ? -1 : 1; // outer side
      const A = [v[0] + n1[0] * d * s, v[1] + n1[1] * d * s], B = [v[0] + n2[0] * d * s, v[1] + n2[1] * d * s];
      if (join === 'miter') {
        const bx = n1[0] + n2[0], by = n1[1] + n2[1]; const bl = Math.hypot(bx, by);
        const cosh = bl / 2; // cos(theta/2)
        if (bl > 1e-9 && 1 / cosh <= miter) { const k = d / cosh; parts.push(poly([v, A, [v[0] + (bx / bl) * k * s, v[1] + (by / bl) * k * s], B])); continue; }
      }
      parts.push(poly([v, A, B]));
    }
    if (!closed) {
      for (const end of [0, 1]) {
        const v = end ? pts[n - 1] : pts[0]; const nn = end ? nrm[segN - 1] : nrm[0]; const dir = end ? 1 : -1;
        if (cap === 'round') parts.push(disc(v[0], v[1], d));
        else if (cap === 'square') { const ex = nn[2] * d * dir, ey = nn[3] * d * dir; parts.push(poly([[v[0] + nn[0] * d, v[1] + nn[1] * d], [v[0] + nn[0] * d + ex, v[1] + nn[1] * d + ey], [v[0] - nn[0] * d + ex, v[1] - nn[1] * d + ey], [v[0] - nn[0] * d, v[1] - nn[1] * d]])); }
      }
    }
  }
  if (!parts.length) return null;
  // Balanced pairwise union: one big self-union of the overlapping pieces drops coincident pieces (Paper.js), pairwise is robust.
  let lvl = parts;
  while (lvl.length > 1) { const nx = []; for (let i = 0; i < lvl.length; i += 2) nx.push(i + 1 < lvl.length ? lvl[i].unite(lvl[i + 1], { insert: false }) : lvl[i]); lvl = nx; }
  return lvl[0];
}
/** Refits long flattened polylines into curves; leaves paths that already have curves (arcs from round joins) alone, since simplify bulges at corners. */
function tidy(it) { const kids = it.children || [it]; for (const k of kids) { if (k.segments && k.segments.length > 24 && k.segments.every((g) => g.handleIn.isZero() && g.handleOut.isZero())) k.simplify(0.08); } return norm(it); }
export function offsetSubs(o, d, opts = {}) {
  const closed = o.subs.filter((s) => s.closed && s.nodes.length > 2), open = o.subs.filter((s) => !s.closed);
  const p = P();
  let res = null;
  if (closed.length) {
    const base = new p.CompoundPath({ children: closed.map(subToPaper), fillRule: o.fillRule === 'evenodd' ? 'evenodd' : 'nonzero', insert: false });
    const ring = strokeRegion(closed, Math.abs(d), opts);
    res = !ring ? base : d >= 0 ? base.unite(ring, { insert: false }) : base.subtract(ring, { insert: false });
  }
  if (open.length) { const r = strokeRegion(open, Math.abs(d), { ...opts, cap: opts.cap || 'butt' }); if (r) res = res ? res.unite(r, { insert: false }) : r; }
  return res && ok(res) ? fromPaperPath(tidy(res)) : [];
}
CMD.offsetPath = (d = 2 * G.PT_PER.mm, join = 'miter', miter = 4) => {
  const objs = M.leaves(M.selected(), (o) => o.type === 'path');
  if (!objs.length) return toast('Pilih path dulu');
  const out = [];
  for (const o of objs) {
    const subs = offsetSubs(o, d, { join, miter });
    if (!subs.length) continue;
    const c = M.makePath(subs, styleOf(o)); c.fillRule = 'nonzero';
    const L = M.locate(o.id); L.arr.splice(L.arr.indexOf(o) + (d >= 0 ? 0 : 1), 0, c); // outward offsets go behind, inward in front
    out.push(c.id);
  }
  if (!out.length) return toast('Offset menghasilkan bentuk kosong');
  S.sel = out; done('Offset Path');
};
CMD.offsetPathDialog = () => emit('ask-offset');
CMD.outlineStroke = () => {
  const objs = M.selectedInOrder().filter((o) => o.type === 'path' && o.stroke && o.sw > 0);
  if (!objs.length) return toast('Pilih path yang punya stroke');
  const sel = [];
  for (const o of objs) {
    const r = strokeRegion(o.subs, o.sw / 2, { join: o.join, cap: o.cap, miter: o.miter || 4 });
    if (!r || !ok(r)) continue;
    const st = styleOf(o);
    const strokeObj = M.makePath(fromPaperPath(tidy(r)), { ...st, fill: o.stroke, stroke: null, dash: null });
    const L = M.locate(o.id); const i = L.arr.indexOf(o);
    const fillObj = o.fill ? M.makePath(G.cloneSubs(o.subs), { ...st, stroke: null }) : null;
    const repl = fillObj ? M.makeGroup([fillObj, strokeObj]) : strokeObj;
    L.arr.splice(i, 1, repl); sel.push(repl.id);
  }
  S.sel = sel; done('Outline Stroke');
};

// ---------------------------------------------------------------- Shape Builder tool
const sb = { key: '', regions: [], picked: new Set(), alt: false };
function sbKey() { return S.sel.join(',') + '|' + S.undo.length + '|' + S.redo.length; }
function sbBuild() {
  const key = sbKey(); if (key === sb.key) return;
  sb.key = key; sb.regions = [];
  const objs = M.selectedInOrder().filter((o) => o.type === 'path' || o.type === 'group');
  if (!objs.length) { S.overlay.regions = null; return; }
  const parts = divideItems(objs.map((o) => ({ it: toPaper(o), owner: o })).filter((x) => x.it));
  sb.objs = objs;
  sb.regions = parts.map((q) => ({ it: q.it, owner: q.owner, subs: fromPaperPath(q.it) }));
  S.overlay.regions = sb.regions.map((r) => ({ subs: r.subs, hot: false }));
}
function sbHit(pt) { const p = P(); const q = new p.Point(pt[0], pt[1]); for (let i = sb.regions.length - 1; i >= 0; i--) if (sb.regions[i].it.contains(q)) return i; return -1; }
function sbPaint(hover = -1) { (S.overlay.regions || []).forEach((r, i) => { r.hot = sb.picked.has(i) || i === hover; }); R.request(); }
/** Merges (or with alt deletes) picked regions, then rebuilds every source as the union of the regions it still owns. */
export function shapeBuild(indices, alt = false) {
  sbBuild();
  const pick = new Set(indices.filter((i) => i >= 0 && i < sb.regions.length));
  if (!pick.size) return [];
  const order = sb.objs.map((o) => o.id);
  const groups = new Map(); // owner id → [it]
  const merged = [];
  sb.regions.forEach((r, i) => {
    if (pick.has(i)) { if (!alt) merged.push(r); return; }
    const k = r.owner.id; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r.it);
  });
  const outs = [];
  for (const id of order) {
    const its = groups.get(id); if (!its) continue;
    const owner = sb.objs.find((o) => o.id === id);
    const u = unionAll(its); if (ok(u)) for (const part of splitParts(u).filter(ok)) { const ob = itemToObj(part, leafStyle(owner)); if (ob) outs.push(ob); }
  }
  if (merged.length) {
    const first = merged[0]; const u = unionAll(merged.map((r) => r.it));
    const ob = ok(u) ? itemToObj(u, leafStyle(first.owner)) : null;
    if (ob) outs.push(ob); // merged shape lands on top, like Illustrator
  }
  const res = replace(sb.objs, outs, alt ? 'Shape Builder: hapus' : 'Shape Builder: gabung');
  sb.key = ''; sb.picked.clear(); sbBuild(); sbPaint();
  return res;
}
TOOLS.shaper = {
  cursor: 'crosshair',
  on() { sb.key = ''; sb.picked.clear(); sbBuild(); if (!sb.regions.length) toast('Shape Builder: pilih dulu bentuk-bentuk yang bertumpuk'); sbPaint(); },
  off() { S.overlay.regions = null; sb.picked.clear(); },
  down(e, p) { sbBuild(); sb.alt = e.altKey; sb.picked.clear(); const i = sbHit(p); if (i >= 0) sb.picked.add(i); sbPaint(); },
  move(e, p, held) { sbBuild(); const i = sbHit(p); if (held && i >= 0) sb.picked.add(i); sbPaint(held ? -1 : i); S.overlay.tip = held ? (sb.alt ? 'Hapus area' : 'Gabung area') + ` (${sb.picked.size})` : null; },
  up() { S.overlay.tip = null; const idx = [...sb.picked]; sb.picked.clear(); if (idx.length) shapeBuild(idx, sb.alt); sbPaint(); },
  key(e) { if (e.key === 'Escape') { CMD.deselect(); sb.key = ''; sbBuild(); return true; } return false; },
};

// ---------------------------------------------------------------- Gradient tool & helpers
export function defaultGradient(base = '#000000', kind = 'linear') {
  const c = typeof base === 'string' ? base : base?.stops?.[0]?.c || '#000000';
  return kind === 'radial' ? { g: 'radial', cx: 0.5, cy: 0.5, r: 0.5, stops: [{ o: 0, c: '#ffffff' }, { o: 1, c }] } : { g: 'linear', angle: 0, len: 1, stops: [{ o: 0, c: '#ffffff' }, { o: 1, c }] };
}
const gradKey = () => (S.focusStroke ? 'stroke' : 'fill');
/** Applies a gradient paint to every selected leaf (fill or stroke, following the focus). */
CMD.setGradient = (g, { commit = true, key = gradKey() } = {}) => {
  const objs = M.leaves(M.selected(), (o) => o.type !== 'group');
  if (!objs.length) { S.style[key] = g; emit('style'); return; }
  for (const o of objs) o[key] = g ? JSON.parse(JSON.stringify(g)) : null;
  if (commit) M.commit('Gradient'); emit('style'); R.request();
};
CMD.applyGradient = (kind = 'linear') => {
  const o = M.leaves(M.selected())[0]; const k = gradKey();
  const cur = o ? M.resolvePaint(o[k]) : S.style[k];
  if (cur && cur.g) CMD.setGradient({ ...cur, g: kind, ...(kind === 'radial' ? { cx: cur.cx ?? 0.5, cy: cur.cy ?? 0.5, r: cur.r ?? 0.5 } : { angle: cur.angle ?? 0, len: cur.len ?? 1 }) });
  else CMD.setGradient(defaultGradient(cur || '#000000', kind));
};
CMD.reverseGradient = () => {
  const o = M.leaves(M.selected())[0]; if (!o) return; const g = M.resolvePaint(o[gradKey()]); if (!g || !g.g) return;
  CMD.setGradient({ ...g, stops: g.stops.map((s) => ({ ...s, o: 1 - s.o })).reverse() });
};
let gst = null;
TOOLS.gradient = {
  cursor: 'crosshair',
  down(e, p) {
    const objs = M.leaves(M.selected(), (o) => o.type !== 'group');
    if (!objs.length) { toast('Pilih objek dulu, lalu drag untuk arah gradien'); gst = null; return; }
    const k = gradKey();
    const cur = M.resolvePaint(objs[0][k]);
    gst = { a: p, objs, k, base: cur && cur.g ? cur : defaultGradient(cur || '#000000', e.altKey ? 'radial' : 'linear') };
  },
  move(e, p, held) {
    if (!held || !gst) return;
    const [ax, ay] = gst.a; const dx = p[0] - ax, dy = p[1] - ay; const L = Math.hypot(dx, dy);
    S.overlay.subs = [{ closed: false, nodes: [G.N(ax, ay), G.N(p[0], p[1])] }];
    if (L < 1) return;
    for (const o of gst.objs) {
      const b = M.objBox(o); const w = b[2] - b[0] || 1, hh = b[3] - b[1] || 1;
      let g;
      if (gst.base.g === 'radial') g = { ...gst.base, cx: (ax - b[0]) / w, cy: (ay - b[1]) / hh, r: L / Math.max(w, hh) };
      else {
        const ang = Math.atan2(-dy, dx); const ux = Math.cos(ang), uy = -Math.sin(ang);
        const proj = Math.abs(ux) * w + Math.abs(uy) * hh;
        g = { ...gst.base, angle: Math.round(((ang * 180) / Math.PI) * 100) / 100, len: L / proj, cx: (ax + dx / 2 - b[0]) / w, cy: (ay + dy / 2 - b[1]) / hh };
      }
      o[gst.k] = g;
    }
    R.request();
  },
  up() { S.overlay.subs = null; if (gst) { M.commit('Gradient'); emit('style'); emit('selection'); } gst = null; },
};
