// Tools: pointer handlers for every tool in the toolbar. Each tool: { cursor, down(e,p), move(e,p,drag), up(e,p), dbl?, key?, on?, off? }
// p = [x, y] in document space. drag = true while a button is held.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import { S, emit } from './state.js';
import { layoutText, fontCss, trackPx } from './text.js';

export const TOOLS = {};
const ov = () => S.overlay;
const px = (n) => n / S.view.z; // screen px → doc units
const clone = (x) => JSON.parse(JSON.stringify(x));
function resetFrom(o, orig) { for (const k of Object.keys(o)) delete o[k]; Object.assign(o, clone(orig)); }
const fmt = (v) => { const u = S.doc.units || 'mm'; const k = G.PT_PER[u] || 1; return `${Math.round((v / k) * 100) / 100} ${u}`; };
const deg = (r) => `${Math.round((r * 180) / Math.PI * 10) / 10}°`;

export function setTool(name) {
  if (!TOOLS[name] || S.tool === name) { emit('tool'); return; }
  TOOLS[S.tool]?.off?.();
  if (S.editingText) endTextEdit();
  S.prevTool = S.tool;
  S.tool = name;
  S.overlay = {};
  if (!['direct', 'pen', 'addAnchor', 'delAnchor', 'convert', 'scissors'].includes(name)) S.nodes = [];
  if (['select', 'rotate', 'scale', 'reflect'].includes(name)) normalizeSelection();
  TOOLS[name].on?.();
  emit('tool');
  R.request();
}
/** Selection tool works on top-level units: lift any leaf selection to its outermost group. */
export function normalizeSelection() {
  const out = [];
  for (const id of S.sel) { const t = M.topOf(id); if (t && !out.includes(t.id)) out.push(t.id); }
  S.sel = out;
}
export function select(ids, add = false) {
  S.sel = add ? [...new Set([...S.sel, ...ids])] : ids.slice();
  emit('selection');
  R.request();
}

// ---------------------------------------------------------------- snapping & smart guides
let snapCache = null;
function buildSnapCache(excludeIds = S.sel) {
  const ex = new Set(excludeIds);
  const boxes = [], pts = [];
  for (const ab of S.doc.artboards) {
    boxes.push([ab.x, ab.y, ab.x + ab.w, ab.y + ab.h]);
    pts.push([ab.x, ab.y], [ab.x + ab.w, ab.y], [ab.x, ab.y + ab.h], [ab.x + ab.w, ab.y + ab.h], [ab.x + ab.w / 2, ab.y + ab.h / 2]);
  }
  for (const l of S.doc.layers) {
    if (!l.visible) continue;
    for (const o of l.children) {
      if (o.hidden || ex.has(o.id)) continue;
      const b = M.objBox(o); if (!G.boxOk(b)) continue;
      boxes.push(b);
      pts.push([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]);
      for (const p of M.leaves([o], (x) => x.type === 'path')) for (const s of p.subs) for (const n of s.nodes) pts.push([n.x, n.y]);
    }
  }
  snapCache = { boxes, pts };
  return snapCache;
}
const gridSnap = (v) => { const st = (S.ui.gridStep || 10) * (G.PT_PER[S.doc.units] || G.PT_PER.mm); return Math.round(v / st) * st; };
/** Snaps a single point (used while drawing). Returns [x, y]. */
export function snapPoint(p, opt = {}) {
  let [x, y] = p;
  ov().guides = null; ov().snapPt = null; ov().snapLabel = null;
  if (opt.noSnap) return [x, y];
  const tol = px(6);
  if (S.ui.snapPoint || S.ui.smart) {
    const c = snapCache || buildSnapCache(opt.exclude || []);
    let best = null, bd = tol;
    for (const q of c.pts) { const d = G.dist(x, y, q[0], q[1]); if (d < bd) { bd = d; best = q; } }
    if (best) { ov().snapPt = best; ov().snapLabel = S.ui.smart ? 'anchor' : null; return [best[0], best[1]]; }
  }
  if (S.ui.smart) {
    const c = snapCache || buildSnapCache(opt.exclude || []);
    let gx = null, gy = null, bx = tol, by = tol;
    for (const b of c.boxes) {
      for (const v of [b[0], (b[0] + b[2]) / 2, b[2]]) { const d = Math.abs(v - x); if (d < bx) { bx = d; gx = [v, b]; } }
      for (const v of [b[1], (b[1] + b[3]) / 2, b[3]]) { const d = Math.abs(v - y); if (d < by) { by = d; gy = [v, b]; } }
    }
    const guides = [];
    if (gx) { x = gx[0]; guides.push([x, Math.min(y, gx[1][1]), x, Math.max(y, gx[1][3])]); }
    if (gy) { y = gy[0]; guides.push([Math.min(x, gy[1][0]), y, Math.max(x, gy[1][2]), y]); }
    if (guides.length) { ov().guides = guides; return [x, y]; }
  }
  if (S.ui.snapGrid) return [gridSnap(x), gridSnap(y)];
  return [x, y];
}
/** Snaps a moving box (selection move). Returns adjusted [dx, dy] and sets guides. */
function snapMove(box, dx, dy) {
  ov().guides = null; ov().snapPt = null;
  if (S.ui.snapGrid && !S.ui.smart) { const nx = gridSnap(box[0] + dx), ny = gridSnap(box[1] + dy); return [nx - box[0], ny - box[1]]; }
  if (!S.ui.smart) return [dx, dy];
  const c = snapCache || buildSnapCache();
  const tol = px(5);
  const xs = [box[0] + dx, (box[0] + box[2]) / 2 + dx, box[2] + dx], ys = [box[1] + dy, (box[1] + box[3]) / 2 + dy, box[3] + dy];
  let bx = tol, by = tol, ax = 0, ay = 0, gx = null, gy = null;
  for (const b of c.boxes) {
    const cxs = [b[0], (b[0] + b[2]) / 2, b[2]], cys = [b[1], (b[1] + b[3]) / 2, b[3]];
    for (const v of xs) for (const w of cxs) { const d = Math.abs(w - v); if (d < bx) { bx = d; ax = w - v; gx = [w, b]; } }
    for (const v of ys) for (const w of cys) { const d = Math.abs(w - v); if (d < by) { by = d; ay = w - v; gy = [w, b]; } }
  }
  const guides = [];
  const nb = [box[0] + dx + ax, box[1] + dy + ay, box[2] + dx + ax, box[3] + dy + ay];
  if (gx) guides.push([gx[0], Math.min(nb[1], gx[1][1]), gx[0], Math.max(nb[3], gx[1][3])]);
  if (gy) guides.push([Math.min(nb[0], gy[1][0]), gy[0], Math.max(nb[2], gy[1][2]), gy[0]]);
  ov().guides = guides.length ? guides : null;
  return [dx + (gx ? ax : 0), dy + (gy ? ay : 0)];
}
export function clearSnap() { snapCache = null; ov().guides = null; ov().snapPt = null; ov().snapLabel = null; }

// ---------------------------------------------------------------- hit helpers for anchors
/** Finds an anchor or handle of the given path objects near doc point p. */
function hitNode(objs, p, withHandles = true) {
  const tol = px(5);
  const sel = new Set(S.nodes.map((n) => `${n.id}:${n.si}:${n.ni}`));
  for (let k = objs.length - 1; k >= 0; k--) {
    const o = objs[k];
    if (o.type !== 'path') continue;
    for (let si = 0; si < o.subs.length; si++) {
      const s = o.subs[si], n = s.nodes.length;
      for (let ni = 0; ni < n; ni++) {
        const nd = s.nodes[ni];
        if (withHandles) {
          const near = sel.has(`${o.id}:${si}:${ni}`) || sel.has(`${o.id}:${si}:${(ni + 1) % n}`) || sel.has(`${o.id}:${si}:${(ni - 1 + n) % n}`) || (S.tool === 'pen' && ni === n - 1);
          if (near) {
            if (G.hasOut(nd) && G.dist(nd.ox, nd.oy, p[0], p[1]) < tol) return { o, si, ni, h: 'out' };
            if (G.hasIn(nd) && G.dist(nd.ix, nd.iy, p[0], p[1]) < tol) return { o, si, ni, h: 'in' };
          }
        }
        if (G.dist(nd.x, nd.y, p[0], p[1]) < tol) return { o, si, ni, h: null };
      }
    }
  }
  return null;
}
function hitSegment(objs, p) {
  const tol = px(5);
  let best = null;
  for (const o of objs) {
    if (o.type !== 'path') continue;
    const r = G.nearestOnSubs(o.subs, p[0], p[1]);
    if (r && r.d < tol && (!best || r.d < best.d)) best = { o, ...r };
  }
  return best;
}
const livePaths = () => {
  const out = [];
  for (const l of S.doc.layers) { if (!l.visible || l.locked) continue; for (const o of M.leaves(l.children.filter((x) => !x.hidden && !x.locked), (x) => x.type === 'path' && !x.hidden && !x.locked)) out.push(o); }
  return out;
};
const selPaths = () => M.leaves(M.selected(), (x) => x.type === 'path');

// ---------------------------------------------------------------- Selection (V)
let drag = null;
function rotateZone(b, sp) {
  if (!b) return false;
  for (const [hx, hy] of R.bboxHandles(b).filter((h) => h[2].length === 2)) { const d = Math.hypot(sp[0] - hx, sp[1] - hy); if (d > 6 && d < 18) return true; }
  return false;
}
TOOLS.select = {
  cursor: 'default',
  down(e, p, sp) {
    const b = M.selBox();
    // bounding box handles
    if (b && S.sel.length) {
      const h = R.bboxHandles(b).find(([hx, hy]) => Math.abs(sp[0] - hx) < 6 && Math.abs(sp[1] - hy) < 6);
      if (h) { drag = { kind: 'scale', h: h[2], box: b, orig: M.selected().map(clone), start: p }; return; }
      if (rotateZone(b, sp)) { drag = { kind: 'rotate', box: b, c: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], orig: M.selected().map(clone), start: p }; return; }
    }
    const hit = R.pick(p[0], p[1], 'top');
    if (hit) {
      if (e.shiftKey) { S.sel = S.sel.includes(hit.id) ? S.sel.filter((x) => x !== hit.id) : [...S.sel, hit.id]; emit('selection'); R.request(); if (!S.sel.includes(hit.id)) return; }
      else if (!S.sel.includes(hit.id)) select([hit.id]);
      if (hit.type === 'group' || true) {
        drag = { kind: 'move', start: p, box: M.selBox(M.selected(), false), orig: M.selected().map(clone), copy: e.altKey, moved: false };
        buildSnapCache();
      }
    } else {
      if (!e.shiftKey) select([]);
      drag = { kind: 'marquee', start: p, add: e.shiftKey, base: S.sel.slice() };
    }
  },
  move(e, p, held, sp) {
    if (!held || !drag) {
      const hit = R.pick(p[0], p[1], 'top');
      S.hover = hit ? hit.id : null;
      const b = M.selBox();
      const h = b && R.bboxHandles(b).find(([hx, hy]) => Math.abs(sp[0] - hx) < 6 && Math.abs(sp[1] - hy) < 6);
      emit('cursor', h ? ({ nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' })[h[2]] : rotateZone(b, sp) ? 'alias' : 'default');
      R.request();
      return;
    }
    S.hover = null;
    if (drag.kind === 'move') {
      let dx = p[0] - drag.start[0], dy = p[1] - drag.start[1];
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (!drag.moved && Math.hypot(dx, dy) < px(2)) return;
      drag.moved = true;
      if (drag.box && !e.ctrlKey) [dx, dy] = snapMove(drag.box, dx, dy);
      if (drag.copy && !drag.copies) {
        // Alt-drag: originals stay, copies move
        const objs = M.selectedInOrder();
        drag.copies = objs.map((o) => { const c = M.cloneObj(o); const L = M.locate(o.id); L.arr.splice(L.arr.indexOf(o) + 1, 0, c); return c; });
        drag.orig = drag.copies.map(clone);
        S.sel = drag.copies.map((c) => c.id);
      }
      const objs = M.selected();
      objs.forEach((o, i) => { resetFrom(o, drag.orig[i]); M.transformObj(o, G.tr(dx, dy)); });
      ov().tip = `dX: ${fmt(dx)}\ndY: ${fmt(dy)}`;
    } else if (drag.kind === 'scale') {
      const b = drag.box, h = drag.h;
      const alt = e.altKey;
      const fx = h.includes('w') ? b[2] : h.includes('e') ? b[0] : (b[0] + b[2]) / 2;
      const fy = h.includes('n') ? b[3] : h.includes('s') ? b[1] : (b[1] + b[3]) / 2;
      const ox = alt ? (b[0] + b[2]) / 2 : fx, oy = alt ? (b[1] + b[3]) / 2 : fy;
      const w0 = b[2] - b[0] || 1, h0 = b[3] - b[1] || 1;
      let sx = 1, sy = 1;
      if (h.includes('e')) sx = (p[0] - ox) / (b[2] - ox || w0); if (h.includes('w')) sx = (p[0] - ox) / (b[0] - ox || -w0);
      if (h.includes('s')) sy = (p[1] - oy) / (b[3] - oy || h0); if (h.includes('n')) sy = (p[1] - oy) / (b[1] - oy || -h0);
      if (e.shiftKey) { if (h.length === 2) { const k = Math.abs(sx) > Math.abs(sy) ? sx : sy; sx = Math.sign(sx || 1) * Math.abs(k); sy = Math.sign(sy || 1) * Math.abs(k); } else if (h === 'n' || h === 's') sx = Math.abs(sy); else sy = Math.abs(sx); }
      if (Math.abs(sx) < 1e-4) sx = 1e-4; if (Math.abs(sy) < 1e-4) sy = 1e-4;
      const m = G.sc(sx, sy, ox, oy);
      M.selected().forEach((o, i) => { resetFrom(o, drag.orig[i]); M.transformObj(o, m, { strokes: S.ui.scaleStrokes }); });
      ov().tip = `W: ${fmt(Math.abs(w0 * sx))}\nH: ${fmt(Math.abs(h0 * sy))}`;
    } else if (drag.kind === 'rotate') {
      const c = drag.c;
      let a = Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(drag.start[1] - c[1], drag.start[0] - c[0]);
      if (e.shiftKey) a = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
      const m = G.rot(a, c[0], c[1]);
      M.selected().forEach((o, i) => { resetFrom(o, drag.orig[i]); M.transformObj(o, m); });
      ov().tip = deg(-a);
    } else if (drag.kind === 'marquee') {
      const m = [Math.min(drag.start[0], p[0]), Math.min(drag.start[1], p[1]), Math.max(drag.start[0], p[0]), Math.max(drag.start[1], p[1])];
      ov().marquee = [drag.start[0], drag.start[1], p[0], p[1]];
      const ids = [];
      for (const l of S.doc.layers) { if (!l.visible || l.locked) continue; for (const o of l.children) if (!o.hidden && !o.locked && G.boxIntersects(M.objBox(o), m)) ids.push(o.id); }
      S.sel = drag.add ? [...new Set([...drag.base, ...ids])] : ids;
      emit('selection');
    }
    R.request();
  },
  up() {
    if (!drag) return;
    const k = drag.kind;
    if (k === 'move' && drag.moved) M.commit(drag.copy ? 'Duplicate' : 'Move');
    else if (k === 'scale') M.commit('Scale');
    else if (k === 'rotate') M.commit('Rotate');
    drag = null; S.overlay = {}; clearSnap();
    emit('selection'); R.request();
  },
  dbl(e, p) {
    const leaf = R.pick(p[0], p[1], 'leaf');
    if (leaf?.type === 'text') { select([M.topOf(leaf.id).id]); startTextEdit(leaf); return; }
    if (leaf?.type === 'path') { setTool('direct'); select([leaf.id]); }
  },
};

// ---------------------------------------------------------------- Direct Selection (A)
function smoothPair(nd) {
  if (!G.hasIn(nd) || !G.hasOut(nd)) return false;
  const a = Math.atan2(nd.oy - nd.y, nd.ox - nd.x), b = Math.atan2(nd.y - nd.iy, nd.x - nd.ix);
  let d = Math.abs(a - b); if (d > Math.PI) d = 2 * Math.PI - d;
  return d < 0.03;
}
TOOLS.direct = {
  cursor: 'default',
  down(e, p) {
    const pool = [...new Map([...selPaths(), ...livePaths()].map((o) => [o.id, o])).values()];
    const hn = hitNode(selPaths(), p, true) || hitNode(livePaths(), p, false);
    if (hn) {
      const key = { id: hn.o.id, si: hn.si, ni: hn.ni };
      if (hn.h) { drag = { kind: 'handle', ...key, h: hn.h, smooth: smoothPair(hn.o.subs[hn.si].nodes[hn.ni]), orig: clone(hn.o) }; return; }
      const isSel = S.nodes.some((n) => n.id === key.id && n.si === key.si && n.ni === key.ni);
      if (e.shiftKey) { S.nodes = isSel ? S.nodes.filter((n) => !(n.id === key.id && n.si === key.si && n.ni === key.ni)) : [...S.nodes, key]; }
      else if (!isSel) S.nodes = [key];
      if (!S.sel.includes(hn.o.id)) S.sel = e.shiftKey ? [...S.sel, hn.o.id] : [hn.o.id];
      emit('selection');
      drag = { kind: 'nodes', start: p, orig: new Map(M.selected().map((o) => [o.id, clone(o)])), moved: false };
      buildSnapCache([]);
      R.request();
      return;
    }
    const seg = hitSegment(pool, p);
    if (seg) {
      if (!S.sel.includes(seg.o.id)) S.sel = e.shiftKey ? [...S.sel, seg.o.id] : [seg.o.id];
      if (!e.shiftKey) S.nodes = [];
      emit('selection');
      drag = { kind: 'segment', o: seg.o, si: seg.si, seg: seg.seg, t: seg.t, start: p, orig: clone(seg.o) };
      R.request();
      return;
    }
    const leaf = R.pick(p[0], p[1], 'leaf');
    if (leaf) {
      S.sel = e.shiftKey ? [...new Set([...S.sel, leaf.id])] : [leaf.id];
      S.nodes = leaf.type === 'path' ? leaf.subs.flatMap((s, si) => s.nodes.map((_, ni) => ({ id: leaf.id, si, ni }))) : [];
      emit('selection');
      drag = { kind: 'nodes', start: p, orig: new Map(M.selected().map((o) => [o.id, clone(o)])), moved: false, whole: leaf.type !== 'path' ? leaf.id : null };
      R.request();
      return;
    }
    if (!e.shiftKey) { S.sel = []; S.nodes = []; emit('selection'); }
    drag = { kind: 'marquee', start: p, add: e.shiftKey };
  },
  move(e, p, held) {
    if (!held || !drag) {
      const seg = hitSegment(livePaths(), p);
      S.hover = seg ? seg.o.id : null;
      R.request();
      return;
    }
    if (drag.kind === 'nodes') {
      let dx = p[0] - drag.start[0], dy = p[1] - drag.start[1];
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (!drag.moved && Math.hypot(dx, dy) < px(2)) return;
      drag.moved = true;
      // snap the grabbed point
      if (S.nodes.length === 1 && !drag.whole) {
        const n0 = S.nodes[0], orig = drag.orig.get(n0.id).subs[n0.si].nodes[n0.ni];
        const q = snapPoint([orig.x + dx, orig.y + dy], { exclude: [] });
        if (ov().snapPt || ov().guides) { dx = q[0] - orig.x; dy = q[1] - orig.y; }
      }
      for (const o of M.selected()) {
        const orig = drag.orig.get(o.id); if (!orig) continue;
        resetFrom(o, orig);
        if (drag.whole === o.id || o.type !== 'path') { M.transformObj(o, G.tr(dx, dy)); continue; }
        for (const n of S.nodes) if (n.id === o.id) { const nd = o.subs[n.si]?.nodes[n.ni]; if (nd) G.transformNode(nd, G.tr(dx, dy)); }
      }
      ov().tip = `dX: ${fmt(dx)}\ndY: ${fmt(dy)}`;
    } else if (drag.kind === 'handle') {
      const o = M.get(drag.id); resetFrom(o, drag.orig);
      const nd = o.subs[drag.si].nodes[drag.ni];
      let [hx, hy] = p;
      if (e.shiftKey) { const s = G.snapAngle(hx - nd.x, hy - nd.y, 45); hx = nd.x + s[0]; hy = nd.y + s[1]; }
      if (drag.h === 'out') { nd.ox = hx; nd.oy = hy; } else { nd.ix = hx; nd.iy = hy; }
      if (drag.smooth && !e.altKey) {
        const [ax, ay] = drag.h === 'out' ? [nd.ix, nd.iy] : [nd.ox, nd.oy];
        const L = G.dist(nd.x, nd.y, ax, ay), a = Math.atan2(hy - nd.y, hx - nd.x) + Math.PI;
        if (drag.h === 'out') { nd.ix = nd.x + Math.cos(a) * L; nd.iy = nd.y + Math.sin(a) * L; } else { nd.ox = nd.x + Math.cos(a) * L; nd.oy = nd.y + Math.sin(a) * L; }
      }
    } else if (drag.kind === 'segment') {
      const o = drag.o; resetFrom(o, drag.orig);
      const s = o.subs[drag.si], n = s.nodes.length, a = s.nodes[drag.seg], b = s.nodes[(drag.seg + 1) % n];
      const dx = p[0] - drag.start[0], dy = p[1] - drag.start[1];
      const line = !G.hasOut(a) && !G.hasIn(b);
      if (line || e.altKey && false) { G.transformNode(a, G.tr(dx, dy)); G.transformNode(b, G.tr(dx, dy)); }
      else {
        const t = Math.min(0.95, Math.max(0.05, drag.t));
        const k = 1 / (3 * t * (1 - t) * ((1 - t) ** 2 + t * t));
        a.ox += dx * k * (1 - t); a.oy += dy * k * (1 - t);
        b.ix += dx * k * t; b.iy += dy * k * t;
      }
    } else if (drag.kind === 'marquee') {
      ov().marquee = [drag.start[0], drag.start[1], p[0], p[1]];
      const m = [Math.min(drag.start[0], p[0]), Math.min(drag.start[1], p[1]), Math.max(drag.start[0], p[0]), Math.max(drag.start[1], p[1])];
      const nodes = drag.add ? S.nodes.slice() : [], ids = new Set(drag.add ? S.sel : []);
      for (const o of livePaths()) o.subs.forEach((s, si) => s.nodes.forEach((nd, ni) => { if (G.boxHit(m, nd.x, nd.y)) { nodes.push({ id: o.id, si, ni }); ids.add(o.id); } }));
      S.nodes = nodes; S.sel = [...ids];
      emit('selection');
    }
    R.request();
  },
  up() {
    if (!drag) return;
    if ((drag.kind === 'nodes' && drag.moved) || drag.kind === 'handle' || drag.kind === 'segment') M.commit('Edit path');
    drag = null; S.overlay = {}; clearSnap(); emit('selection'); R.request();
  },
};

// ---------------------------------------------------------------- Pen (P)
let pen = null; // { id, si, dragging, newNode }
function penPath() { return pen && M.get(pen.id); }
export function penFinish() {
  if (!pen) return;
  const o = penPath();
  if (o) {
    const s = o.subs[pen.si];
    if (s.nodes.length < 2 && !s.closed) { o.subs.splice(pen.si, 1); if (!o.subs.length) M.removeIds([o.id]); }
    M.commit('Pen');
  }
  pen = null; ov().penLine = null; R.request();
}
TOOLS.pen = {
  cursor: 'crosshair',
  off() { penFinish(); },
  down(e, p) {
    p = snapPoint(p, { noSnap: e.ctrlKey });
    const o = penPath();
    if (o) {
      const s = o.subs[pen.si];
      const first = s.nodes[0], last = s.nodes[s.nodes.length - 1];
      // click last node → drop its out handle (corner)
      if (G.dist(last.x, last.y, p[0], p[1]) < px(5) && s.nodes.length > 0) { last.ox = last.x; last.oy = last.y; pen.drag = { node: last, start: p, convertLast: true }; R.request(); return; }
      if (s.nodes.length > 1 && G.dist(first.x, first.y, p[0], p[1]) < px(6)) {
        s.closed = true;
        pen.drag = { node: first, start: [first.x, first.y], closing: true, inOnly: true };
        R.request(); return;
      }
      if (e.shiftKey) { const a = G.snapAngle(p[0] - last.x, p[1] - last.y, 45); p = [last.x + a[0], last.y + a[1]]; }
      const nd = G.N(p[0], p[1]);
      s.nodes.push(nd);
      S.nodes = [{ id: o.id, si: pen.si, ni: s.nodes.length - 1 }];
      pen.drag = { node: nd, start: p };
      R.request(); return;
    }
    // not drawing: continue an open path from its end, or add/delete anchors on the selected path
    const sp = selPaths();
    const hn = hitNode(sp, p, false);
    if (hn) {
      const s = hn.o.subs[hn.si];
      if (!s.closed && (hn.ni === 0 || hn.ni === s.nodes.length - 1)) {
        if (hn.ni === 0 && s.nodes.length > 1) G.reverseSub(s);
        pen = { id: hn.o.id, si: hn.si };
        S.nodes = [{ id: hn.o.id, si: hn.si, ni: s.nodes.length - 1 }];
        pen.drag = { node: s.nodes[s.nodes.length - 1], start: p, convertLast: true };
        R.request(); return;
      }
      deleteAnchor(hn.o, hn.si, hn.ni); M.commit('Delete anchor'); R.request(); return;
    }
    const seg = hitSegment(sp, p);
    if (seg) { addAnchorAt(seg); M.commit('Add anchor'); R.request(); return; }
    // start new path
    const style = { ...S.style };
    const np = M.makePath([{ closed: false, nodes: [G.N(p[0], p[1])] }], { fill: style.fill, stroke: style.stroke || '#1d1d1f', sw: style.sw });
    M.addObject(np);
    S.sel = [np.id]; S.nodes = [{ id: np.id, si: 0, ni: 0 }];
    pen = { id: np.id, si: 0, drag: { node: np.subs[0].nodes[0], start: p } };
    emit('selection'); R.request();
  },
  move(e, p, held) {
    const o = penPath();
    if (pen?.drag && held) {
      const { node: nd } = pen.drag;
      let [hx, hy] = p;
      if (e.shiftKey) { const a = G.snapAngle(hx - nd.x, hy - nd.y, 45); hx = nd.x + a[0]; hy = nd.y + a[1]; }
      if (G.dist(hx, hy, nd.x, nd.y) < px(1.5)) return;
      if (pen.drag.inOnly) { nd.ix = 2 * nd.x - hx; nd.iy = 2 * nd.y - hy; if (!e.altKey) { nd.ox = hx; nd.oy = hy; } }
      else if (pen.drag.convertLast) { nd.ox = hx; nd.oy = hy; }
      else { nd.ox = hx; nd.oy = hy; if (!e.altKey) { nd.ix = 2 * nd.x - hx; nd.iy = 2 * nd.y - hy; } }
      R.request(); return;
    }
    if (o && !held) {
      p = snapPoint(p, { noSnap: e.ctrlKey });
      const s = o.subs[pen.si], last = s.nodes[s.nodes.length - 1];
      if (e.shiftKey) { const a = G.snapAngle(p[0] - last.x, p[1] - last.y, 45); p = [last.x + a[0], last.y + a[1]]; }
      ov().penLine = [[last.x, last.y], [last.ox, last.oy], p, p];
      const first = s.nodes[0];
      emit('cursor', s.nodes.length > 1 && G.dist(first.x, first.y, p[0], p[1]) < px(6) ? 'cell' : 'crosshair');
      R.request(); return;
    }
    if (!o && !held) {
      snapPoint(p);
      const sp = selPaths();
      const hn = hitNode(sp, p, false);
      emit('cursor', hn ? (hn.o.subs[hn.si].closed || (hn.ni > 0 && hn.ni < hn.o.subs[hn.si].nodes.length - 1) ? 'not-allowed' : 'crosshair') : hitSegment(sp, p) ? 'copy' : 'crosshair');
      R.request();
    }
  },
  up() {
    if (!pen) return;
    const d = pen.drag; pen.drag = null;
    if (d?.closing) { penFinish(); return; }
    M.commit('Pen');
  },
  key(e) {
    if (e.key === 'Enter' || e.key === 'Escape') { if (pen) { penFinish(); S.sel = S.sel.slice(); return true; } }
    return false;
  },
};
function addAnchorAt(seg) {
  const o = seg.o;
  G.insertNode(o.subs, seg.si, seg.seg, seg.t);
  S.nodes = [{ id: o.id, si: seg.si, ni: seg.seg + 1 }];
}
function deleteAnchor(o, si, ni) {
  const s = o.subs[si];
  s.nodes.splice(ni, 1);
  if (s.nodes.length < 2) { o.subs.splice(si, 1); if (!o.subs.length) M.removeIds([o.id]); }
  S.nodes = [];
}
TOOLS.addAnchor = {
  cursor: 'copy',
  down(e, p) { const seg = hitSegment(selPaths().length ? selPaths() : livePaths(), p); if (seg) { if (!S.sel.includes(seg.o.id)) S.sel = [seg.o.id]; addAnchorAt(seg); M.commit('Add anchor'); emit('selection'); R.request(); } },
  move() {}, up() {},
};
TOOLS.delAnchor = {
  cursor: 'not-allowed',
  down(e, p) { const hn = hitNode(selPaths().length ? selPaths() : livePaths(), p, false); if (hn) { deleteAnchor(hn.o, hn.si, hn.ni); M.commit('Delete anchor'); emit('selection'); R.request(); } },
  move() {}, up() {},
};
TOOLS.convert = {
  cursor: 'default',
  down(e, p) {
    const pool = selPaths().length ? selPaths() : livePaths();
    const hn = hitNode(pool, p, true);
    if (!hn) return;
    if (!S.sel.includes(hn.o.id)) { S.sel = [hn.o.id]; emit('selection'); }
    const nd = hn.o.subs[hn.si].nodes[hn.ni];
    if (hn.h) { drag = { kind: 'handle', id: hn.o.id, si: hn.si, ni: hn.ni, h: hn.h, orig: clone(hn.o) }; return; }
    S.nodes = [{ id: hn.o.id, si: hn.si, ni: hn.ni }];
    if (G.hasIn(nd) || G.hasOut(nd)) { nd.ix = nd.x; nd.iy = nd.y; nd.ox = nd.x; nd.oy = nd.y; drag = { kind: 'none' }; M.commit('Convert anchor'); R.request(); return; }
    drag = { kind: 'pull', id: hn.o.id, si: hn.si, ni: hn.ni };
  },
  move(e, p, held) {
    if (!held || !drag) return;
    const o = drag.id && M.get(drag.id); if (!o) return;
    const nd = o.subs[drag.si].nodes[drag.ni];
    if (drag.kind === 'pull') { nd.ox = p[0]; nd.oy = p[1]; nd.ix = 2 * nd.x - p[0]; nd.iy = 2 * nd.y - p[1]; }
    else if (drag.kind === 'handle') { if (drag.h === 'out') { nd.ox = p[0]; nd.oy = p[1]; } else { nd.ix = p[0]; nd.iy = p[1]; } }
    R.request();
  },
  up() { if (drag && drag.kind !== 'none') M.commit('Convert anchor'); drag = null; R.request(); },
};

// ---------------------------------------------------------------- Scissors (C)
TOOLS.scissors = {
  cursor: 'crosshair',
  down(e, p) {
    const pool = livePaths();
    const hn = hitNode(pool, p, false);
    const seg = hn ? null : hitSegment(pool, p);
    if (!hn && !seg) return;
    const o = hn ? hn.o : seg.o;
    let si, ni;
    if (hn) { si = hn.si; ni = hn.ni; } else { G.insertNode(o.subs, seg.si, seg.seg, seg.t); si = seg.si; ni = seg.seg + 1; }
    const ids = splitAt(o, si, ni);
    S.sel = ids; S.nodes = [];
    M.commit('Scissors'); emit('selection'); R.request();
  },
  move(e, p, held) { if (!held) { const s = hitSegment(livePaths(), p); S.hover = s ? s.o.id : null; R.request(); } }, up() {},
};
/** Splits sub si of path o at node ni. Closed subs open there; open subs become two paths. Returns resulting ids. */
export function splitAt(o, si, ni) {
  const s = o.subs[si];
  if (s.closed) {
    const nodes = [...s.nodes.slice(ni), ...s.nodes.slice(0, ni)];
    const a = nodes[0];
    nodes.push({ ...a, ox: a.x, oy: a.y });
    nodes[0] = { ...a, ix: a.x, iy: a.y };
    s.nodes = nodes; s.closed = false;
    return [o.id];
  }
  if (ni === 0 || ni === s.nodes.length - 1) return [o.id];
  const n1 = s.nodes.slice(0, ni + 1), n2 = s.nodes.slice(ni).map((n) => ({ ...n }));
  n1[n1.length - 1] = { ...n1[n1.length - 1], ox: n1[n1.length - 1].x, oy: n1[n1.length - 1].y };
  n2[0] = { ...n2[0], ix: n2[0].x, iy: n2[0].y };
  s.nodes = n1;
  const c = M.cloneObj(o);
  c.subs = [{ closed: false, nodes: n2 }];
  const L = M.locate(o.id);
  L.arr.splice(L.arr.indexOf(o) + 1, 0, c);
  return [o.id, c.id];
}

// ---------------------------------------------------------------- Pencil (N)
let pencil = null;
export function fitPoints(pts, closed = false, tol = 2.5) {
  if (pts.length < 2) return null;
  const P = window.paper;
  if (P) {
    ensurePaper();
    const path = new P.Path({ segments: pts.map(([x, y]) => [x, y]), insert: false });
    if (closed) path.closed = true;
    path.simplify(tol);
    return fromPaperPath(path);
  }
  return [{ closed, nodes: pts.map(([x, y]) => G.N(x, y)) }];
}
let paperReady = false;
export function ensurePaper() { if (!paperReady && window.paper) { window.paper.setup(new window.paper.Size(1, 1)); paperReady = true; } }
export function fromPaperPath(item) {
  const out = [];
  const one = (path) => {
    if (!path.segments || !path.segments.length) return;
    out.push({ closed: path.closed, nodes: path.segments.map((s) => G.N(s.point.x, s.point.y, s.point.x + s.handleIn.x, s.point.y + s.handleIn.y, s.point.x + s.handleOut.x, s.point.y + s.handleOut.y)) });
  };
  if (item.children) item.children.forEach(one); else one(item);
  return out;
}
TOOLS.pencil = {
  cursor: 'crosshair',
  down(e, p) { pencil = [p]; ov().subs = [{ closed: false, nodes: [G.N(p[0], p[1])] }]; },
  move(e, p, held) {
    if (!held || !pencil) return;
    const l = pencil[pencil.length - 1];
    if (G.dist(l[0], l[1], p[0], p[1]) < px(1.5)) return;
    pencil.push(p);
    ov().subs[0].nodes.push(G.N(p[0], p[1]));
    R.request();
  },
  up(e) {
    if (!pencil) return;
    const pts = pencil; pencil = null; ov().subs = null;
    if (pts.length < 2) { R.request(); return; }
    const f0 = pts[0], fl = pts[pts.length - 1];
    const closed = pts.length > 4 && G.dist(f0[0], f0[1], fl[0], fl[1]) < px(8);
    const subs = fitPoints(closed ? pts.slice(0, -1) : pts, closed, px(2.5));
    if (!subs) return;
    const o = M.makePath(subs, { fill: closed ? S.style.fill : null, stroke: S.style.stroke || '#1d1d1f', sw: S.style.sw, cap: 'round', join: 'round' });
    M.addObject(o); S.sel = [o.id]; M.commit('Pencil'); emit('selection'); R.request();
  },
};

// ---------------------------------------------------------------- Shapes
export const shapeOpts = { sides: 6, points: 5, inner: 0.5, radius: 0 };
function shapeTool(kind) {
  let st = null;
  return {
    cursor: 'crosshair',
    down(e, p) { p = snapPoint(p, { noSnap: e.ctrlKey }); st = { a: p, b: p, obj: null }; },
    move(e, p, held) {
      if (!held || !st) { snapPoint(p); R.request(); return; }
      p = snapPoint(p, { noSnap: e.ctrlKey });
      let [ax, ay] = st.a, [bx, by] = p;
      let subs;
      if (kind === 'line') {
        if (e.shiftKey) { const s = G.snapAngle(bx - ax, by - ay, 45); bx = ax + s[0]; by = ay + s[1]; }
        if (e.altKey) { ax = 2 * st.a[0] - bx; ay = 2 * st.a[1] - by; }
        subs = G.lineSubs(ax, ay, bx, by);
        ov().tip = `L: ${fmt(G.dist(ax, ay, bx, by))}\n${deg(Math.atan2(-(by - ay), bx - ax))}`;
      } else if (kind === 'polygon' || kind === 'star') {
        const r = G.dist(ax, ay, bx, by);
        let ang = Math.atan2(by - ay, bx - ax);
        if (e.shiftKey) ang = -Math.PI / 2;
        subs = kind === 'polygon' ? G.polygonSubs(ax, ay, r, shapeOpts.sides, ang) : G.starSubs(ax, ay, r, r * shapeOpts.inner, shapeOpts.points, ang);
        ov().tip = `R: ${fmt(r)}`;
      } else {
        let w = bx - ax, h = by - ay;
        if (e.shiftKey) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
        let x = ax, y = ay;
        if (e.altKey) { x = ax - w; y = ay - h; w *= 2; h *= 2; }
        const x0 = Math.min(x, x + w), y0 = Math.min(y, y + h), W = Math.abs(w), H = Math.abs(h);
        subs = kind === 'ellipse' ? G.ellipseSubs(x0 + W / 2, y0 + H / 2, W / 2, H / 2) : G.rectSubs(x0, y0, W, H, kind === 'rrect' ? Math.min(shapeOpts.radius || 12 * G.PT_PER.pt, W / 2, H / 2) : 0);
        ov().tip = `W: ${fmt(W)}\nH: ${fmt(H)}`;
      }
      if (!st.obj) {
        st.obj = M.makePath(subs, kind === 'line' ? { fill: null, stroke: S.style.stroke || '#1d1d1f', sw: S.style.sw } : {});
        if (kind === 'line') { st.obj.arrowE = S.style.arrowE || null; st.obj.arrowS = S.style.arrowS || null; st.obj.dash = S.style.dash || null; }
        if (kind === 'rect' || kind === 'rrect' || kind === 'ellipse' || kind === 'polygon' || kind === 'star') st.obj.shape = { kind };
        M.addObject(st.obj); S.sel = [st.obj.id];
      } else st.obj.subs = subs;
      emit('selection'); R.request();
    },
    up(e, p) {
      if (st && !st.obj && kind !== 'line') { emit('shape-dialog', { kind, at: st.a }); }
      if (st?.obj) M.commit(kind[0].toUpperCase() + kind.slice(1));
      st = null; S.overlay = {}; clearSnap(); R.request();
    },
    key(e) {
      if (kind === 'polygon' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { shapeOpts.sides = Math.max(3, shapeOpts.sides + (e.key === 'ArrowUp' ? 1 : -1)); emit('toast', `Sisi: ${shapeOpts.sides}`); return true; }
      if (kind === 'star' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { shapeOpts.points = Math.max(3, shapeOpts.points + (e.key === 'ArrowUp' ? 1 : -1)); emit('toast', `Titik: ${shapeOpts.points}`); return true; }
      return false;
    },
  };
}
for (const k of ['line', 'rect', 'rrect', 'ellipse', 'polygon', 'star']) TOOLS[k] = shapeTool(k);

/** Creates a shape at a point with exact size (click without drag opens this through the UI). */
export function createShapeExact(kind, at, w, h) {
  let subs;
  if (kind === 'ellipse') subs = G.ellipseSubs(at[0] + w / 2, at[1] + h / 2, w / 2, h / 2);
  else if (kind === 'polygon') subs = G.polygonSubs(at[0], at[1], w / 2, shapeOpts.sides);
  else if (kind === 'star') subs = G.starSubs(at[0], at[1], w / 2, (w / 2) * shapeOpts.inner, shapeOpts.points);
  else subs = G.rectSubs(at[0], at[1], w, h, kind === 'rrect' ? Math.min(shapeOpts.radius || 12, w / 2, h / 2) : 0);
  const o = M.makePath(subs); o.shape = { kind };
  M.addObject(o); S.sel = [o.id]; M.commit('Shape'); emit('selection'); R.request();
  return o;
}

// ---------------------------------------------------------------- Type (T)
let ta = null;
export function startTextEdit(o, caretEnd = true) {
  if (S.editingText) endTextEdit();
  S.editingText = o.id;
  const host = document.getElementById('canvas-wrap');
  ta = document.createElement('textarea');
  ta.className = 'text-edit';
  ta.spellcheck = false;
  ta.value = o.text;
  host.appendChild(ta);
  placeTextArea(o);
  ta.addEventListener('input', () => { const x = M.get(S.editingText); if (!x) return; x.text = ta.value; placeTextArea(x); emit('selection'); R.request(); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && e.ctrlKey)) { e.preventDefault(); endTextEdit(); setTool('select'); }
    e.stopPropagation();
  });
  ta.addEventListener('blur', () => setTimeout(() => { if (ta && document.activeElement !== ta) endTextEdit(); }, 0));
  setTimeout(() => { ta?.focus(); if (caretEnd) ta?.setSelectionRange(ta.value.length, ta.value.length); else ta?.select(); }, 0);
  R.request();
}
export function placeTextArea(o = M.get(S.editingText)) {
  if (!ta || !o) return;
  const L = layoutText(o);
  const n0 = o.onPath?.subs?.[0]?.nodes?.[0];
  const om = n0 ? [1, 0, 0, 1, n0.x, n0.y] : o.m;
  const z = S.view.z, m = G.mul([z, 0, 0, z, S.view.x, S.view.y], om);
  ta.style.font = fontCss(o);
  ta.style.letterSpacing = `${trackPx(o)}px`;
  ta.style.lineHeight = `${L.lead}px`;
  ta.style.textAlign = o.align || 'left';
  const fill = M.resolvePaint(o.fill);
  ta.style.color = typeof fill === 'string' ? fill : '#1d1d1f';
  const w = o.area ? o.area.w : Math.max(L.box[2] - L.box[0], o.size) + o.size;
  const h = o.area ? Math.max(o.area.h, L.box[3]) : L.box[3] - L.box[1] + 2;
  const left = o.area ? 0 : o.align === 'center' ? -w / 2 : o.align === 'right' ? -w + o.size * 0.5 : 0;
  const top = o.area ? 0 : -L.asc - (L.lead - L.asc - L.desc) / 2;
  ta.style.width = `${w}px`; ta.style.height = `${h + L.lead}px`;
  ta.style.whiteSpace = o.area ? 'pre-wrap' : 'pre';
  ta.style.transform = `matrix(${m.join(',')}) translate(${left}px, ${top}px)`;
}
export function endTextEdit() {
  const id = S.editingText;
  if (!id) return;
  S.editingText = null;
  if (ta) { const t = ta; ta = null; t.remove(); }
  const o = M.get(id);
  if (o && !String(o.text).trim()) { M.removeIds([id]); }
  M.commit('Type');
  emit('selection'); R.request();
}
TOOLS.type = {
  cursor: 'text',
  down(e, p) {
    const hit = R.pick(p[0], p[1], 'leaf');
    if (hit?.type === 'text') { S.sel = [M.topOf(hit.id).id]; startTextEdit(hit); emit('selection'); return; }
    if (S.editingText) { endTextEdit(); return; }
    drag = { start: p };
  },
  move(e, p, held) {
    if (!held || !drag) return;
    ov().marquee = [drag.start[0], drag.start[1], p[0], p[1]]; R.request();
  },
  up(e, p) {
    if (!drag) return;
    const a = drag.start; drag = null; ov().marquee = null;
    const w = Math.abs(p[0] - a[0]), h = Math.abs(p[1] - a[1]);
    const base = { size: S.style.fontSize || 12, font: S.style.font || S.settings.font || 'Segoe UI', weight: S.style.weight || 400 };
    let o;
    if (w > px(8) && h > px(8)) { o = M.makeText(Math.min(a[0], p[0]), Math.min(a[1], p[1]), '', { ...base }); o.area = { w, h }; }
    else o = M.makeText(a[0], a[1], '', base);
    Object.assign(o, base);
    M.addObject(o); S.sel = [o.id]; emit('selection');
    startTextEdit(o);
  },
};

// ---------------------------------------------------------------- Rotate (R), Reflect (O), Scale (S)
function originOf() { const b = M.selBox(); return ov().origin || (b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null); }
function xformTool(kind) {
  return {
    cursor: 'crosshair',
    on() { ov().origin = null; },
    down(e, p) {
      if (!S.sel.length) { const h = R.pick(p[0], p[1], 'top'); if (h) select([h.id]); return; }
      if (e.altKey || (e.detail === 1 && e.ctrlKey)) { ov().origin = snapPoint(p); R.request(); return; }
      const c = originOf();
      if (c && G.dist(c[0], c[1], p[0], p[1]) < px(8)) { drag = { kind: 'origin' }; return; }
      drag = { kind, c, start: p, orig: M.selected().map(clone), copy: false };
    },
    move(e, p, held) {
      if (!held || !drag) return;
      if (drag.kind === 'origin') { ov().origin = snapPoint(p); R.request(); return; }
      const c = drag.c, s = drag.start;
      let m;
      if (kind === 'rotate') {
        let a = Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(s[1] - c[1], s[0] - c[0]);
        if (e.shiftKey) a = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
        m = G.rot(a, c[0], c[1]); ov().tip = deg(-a);
      } else if (kind === 'reflect') {
        let a = Math.atan2(p[1] - c[1], p[0] - c[0]);
        if (e.shiftKey) a = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
        const cs = Math.cos(2 * a), sn = Math.sin(2 * a);
        m = G.mul(G.tr(c[0], c[1]), G.mul([cs, sn, sn, -cs, 0, 0], G.tr(-c[0], -c[1])));
        ov().tip = `Axis ${deg(-a)}`;
      } else {
        const d0x = s[0] - c[0] || 1e-6, d0y = s[1] - c[1] || 1e-6;
        let sx = (p[0] - c[0]) / d0x, sy = (p[1] - c[1]) / d0y;
        if (e.shiftKey) { const k = Math.abs(sx) > Math.abs(sy) ? sx : sy; sx = sy = k; }
        m = G.sc(sx || 1e-4, sy || 1e-4, c[0], c[1]); ov().tip = `${Math.round(sx * 100)}% × ${Math.round(sy * 100)}%`;
      }
      if (e.altKey && !drag.copy) {
        drag.copy = true;
        const objs = M.selectedInOrder();
        const copies = objs.map((o) => { const cpy = M.cloneObj(o); const L = M.locate(o.id); L.arr.splice(L.arr.indexOf(o) + 1, 0, cpy); return cpy; });
        S.sel = copies.map((x) => x.id); drag.orig = copies.map(clone);
      }
      M.selected().forEach((o, i) => { resetFrom(o, drag.orig[i]); M.transformObj(o, m, { strokes: kind === 'scale' && S.ui.scaleStrokes }); });
      R.request();
    },
    up() { if (drag && drag.kind !== 'origin') M.commit(kind[0].toUpperCase() + kind.slice(1)); drag = null; ov().tip = null; ov().guides = null; R.request(); emit('selection'); },
  };
}
for (const k of ['rotate', 'reflect', 'scale']) TOOLS[k] = xformTool(k);

// ---------------------------------------------------------------- Eyedropper (I)
export const STYLE_PICK = ['fill', 'stroke', 'sw', 'cap', 'join', 'miter', 'dash', 'salign', 'arrowS', 'arrowE', 'arrowScale', 'opacity', 'blend', 'effects', 'extra'];
const TEXT_PICK = ['font', 'size', 'weight', 'italic', 'leading', 'tracking', 'align'];
TOOLS.eyedropper = {
  cursor: 'copy',
  down(e, p) {
    const src = R.pick(p[0], p[1], 'leaf');
    if (!src) return;
    const targets = M.leaves(M.selected(), (x) => x.type === 'path' || x.type === 'text').filter((x) => x.id !== src.id);
    if (!targets.length) { for (const k of ['fill', 'stroke', 'sw']) S.style[k] = clone(src[k] ?? null); emit('style'); emit('toast', 'Gaya bawaan diambil'); return; }
    for (const t of targets) {
      for (const k of STYLE_PICK) if (src[k] !== undefined) t[k] = clone(src[k]);
      if (src.type === 'text' && t.type === 'text') for (const k of TEXT_PICK) t[k] = src[k];
    }
    M.commit('Eyedropper'); emit('selection'); R.request();
  },
  move() {}, up() {},
};

// ---------------------------------------------------------------- Artboard (Shift+O)
TOOLS.artboard = {
  cursor: 'crosshair',
  down(e, p, sp) {
    const abs = S.doc.artboards;
    const cur = abs[S.abIndex || 0];
    if (cur) {
      const h = R.bboxHandles([cur.x, cur.y, cur.x + cur.w, cur.y + cur.h]).find(([hx, hy]) => Math.abs(sp[0] - hx) < 6 && Math.abs(sp[1] - hy) < 6);
      if (h) { drag = { kind: 'resize', h: h[2], orig: { ...cur }, start: p }; return; }
    }
    for (let i = abs.length - 1; i >= 0; i--) {
      const a = abs[i];
      if (G.boxHit([a.x, a.y, a.x + a.w, a.y + a.h], p[0], p[1])) {
        S.abIndex = i; emit('artboards');
        const inside = M.leaves(S.doc.layers.flatMap((l) => l.children), () => true);
        drag = { kind: 'move', i, start: p, orig: { ...a }, objs: e.altKey ? null : S.doc.layers.flatMap((l) => l.children).filter((o) => { const b = M.objBox(o); return G.boxOk(b) && G.boxInside(b, [a.x, a.y, a.x + a.w, a.y + a.h]); }).map((o) => [o, clone(o)]) };
        void inside;
        R.request(); return;
      }
    }
    drag = { kind: 'new', start: p };
  },
  move(e, p, held) {
    if (!held || !drag) return;
    const abs = S.doc.artboards;
    if (drag.kind === 'move') {
      const [dx, dy] = [p[0] - drag.start[0], p[1] - drag.start[1]];
      const a = abs[drag.i]; a.x = drag.orig.x + dx; a.y = drag.orig.y + dy;
      for (const [o, orig] of drag.objs || []) { resetFrom(o, orig); M.transformObj(o, G.tr(dx, dy)); }
    } else if (drag.kind === 'resize') {
      const a = abs[S.abIndex || 0], o = drag.orig, h = drag.h;
      let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
      const q = snapPoint(p);
      if (h.includes('w')) x0 = Math.min(q[0], x1 - 1); if (h.includes('e')) x1 = Math.max(q[0], x0 + 1);
      if (h.includes('n')) y0 = Math.min(q[1], y1 - 1); if (h.includes('s')) y1 = Math.max(q[1], y0 + 1);
      Object.assign(a, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      ov().tip = `W: ${fmt(a.w)}\nH: ${fmt(a.h)}`;
    } else if (drag.kind === 'new') {
      ov().marquee = [drag.start[0], drag.start[1], p[0], p[1]];
    }
    R.request();
  },
  up(e, p) {
    if (!drag) return;
    if (drag.kind === 'new') {
      const a = drag.start, w = Math.abs(p[0] - a[0]), h = Math.abs(p[1] - a[1]);
      if (w > px(10) && h > px(10)) {
        S.doc.artboards.push({ id: M.uid('ab'), name: `Artboard ${S.doc.artboards.length + 1}`, x: Math.min(a[0], p[0]), y: Math.min(a[1], p[1]), w, h });
        S.abIndex = S.doc.artboards.length - 1;
        M.commit('New artboard');
      }
    } else M.commit('Artboard');
    drag = null; S.overlay = {}; emit('artboards'); R.request();
  },
  key(e) {
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.doc.artboards.length > 1) {
      S.doc.artboards.splice(S.abIndex || 0, 1); S.abIndex = 0; M.commit('Delete artboard'); emit('artboards'); R.request(); return true;
    }
    return false;
  },
};

// ---------------------------------------------------------------- Hand (H), Zoom (Z)
TOOLS.hand = {
  cursor: 'grab',
  down(e, p, sp) { drag = { sp, v: { ...S.view } }; emit('cursor', 'grabbing'); },
  move(e, p, held, sp) { if (!held || !drag) return; S.view.x = drag.v.x + sp[0] - drag.sp[0]; S.view.y = drag.v.y + sp[1] - drag.sp[1]; emit('view'); R.request(); },
  up() { drag = null; emit('cursor', 'grab'); },
};
export function zoomAt(sx, sy, z) {
  z = Math.min(64, Math.max(0.02, z));
  const [dx, dy] = R.toDoc(sx, sy);
  S.view.z = z; S.view.x = sx - dx * z; S.view.y = sy - dy * z;
  emit('view'); R.request();
}
export function zoomToBox(b, pad = 40) {
  const { w, h } = R.size();
  const off = S.ui.rulers ? R.RULER : 0;
  const z = Math.min((w - off - pad * 2) / (b[2] - b[0] || 1), (h - off - pad * 2) / (b[3] - b[1] || 1));
  S.view.z = Math.min(64, Math.max(0.02, z));
  S.view.x = off + (w - off) / 2 - ((b[0] + b[2]) / 2) * S.view.z;
  S.view.y = off + (h - off) / 2 - ((b[1] + b[3]) / 2) * S.view.z;
  emit('view'); R.request();
}
TOOLS.zoom = {
  cursor: 'zoom-in',
  down(e, p, sp) { drag = { sp, p }; },
  move(e, p, held) { if (held && drag) { ov().marquee = [drag.p[0], drag.p[1], p[0], p[1]]; R.request(); } },
  up(e, p, sp) {
    if (!drag) return;
    const d = drag; drag = null; ov().marquee = null;
    if (Math.hypot(sp[0] - d.sp[0], sp[1] - d.sp[1]) > 6 && !e.altKey) zoomToBox([Math.min(d.p[0], p[0]), Math.min(d.p[1], p[1]), Math.max(d.p[0], p[0]), Math.max(d.p[1], p[1])], 10);
    else zoomAt(sp[0], sp[1], S.view.z * (e.altKey ? 1 / 1.5 : 1.5));
  },
};

// ---------------------------------------------------------------- tool list (for the toolbar)
export const TOOL_LIST = [
  { id: 'select', icon: 'mouse-pointer-2', name: 'Selection', key: 'V' },
  { id: 'direct', icon: 'mouse-pointer', name: 'Direct Selection', key: 'A' },
  { id: 'pen', icon: 'pen-tool', name: 'Pen', key: 'P', group: [
    { id: 'addAnchor', icon: 'plus-circle', name: 'Add Anchor Point', key: '+' },
    { id: 'delAnchor', icon: 'minus-circle', name: 'Delete Anchor Point', key: '-' },
    { id: 'convert', icon: 'spline-pointer', name: 'Anchor Point', key: 'Shift+C' }] },
  { id: 'pencil', icon: 'pencil', name: 'Pencil', key: 'N' },
  { id: 'type', icon: 'type', name: 'Type', key: 'T' },
  { id: 'line', icon: 'slash', name: 'Line Segment', key: '\\' },
  { id: 'rect', icon: 'square', name: 'Rectangle', key: 'M', group: [
    { id: 'rrect', icon: 'square-round-corner', name: 'Rounded Rectangle' },
    { id: 'ellipse', icon: 'circle', name: 'Ellipse', key: 'L' },
    { id: 'polygon', icon: 'pentagon', name: 'Polygon' },
    { id: 'star', icon: 'star', name: 'Star' }] },
  { id: 'rotate', icon: 'rotate-cw', name: 'Rotate', key: 'R', group: [{ id: 'reflect', icon: 'flip-horizontal-2', name: 'Reflect', key: 'O' }] },
  { id: 'scale', icon: 'scaling', name: 'Scale', key: 'S' },
  { id: 'shaper', icon: 'combine', name: 'Shape Builder', key: 'Shift+M' },
  { id: 'gradient', icon: 'blend', name: 'Gradient', key: 'G' },
  { id: 'scissors', icon: 'scissors', name: 'Scissors', key: 'C' },
  { id: 'eyedropper', icon: 'pipette', name: 'Eyedropper', key: 'I' },
  { id: 'artboard', icon: 'frame', name: 'Artboard', key: 'Shift+O' },
  { id: 'hand', icon: 'hand', name: 'Hand', key: 'H' },
  { id: 'zoom', icon: 'zoom-in', name: 'Zoom', key: 'Z' },
];
export const TOOL_KEYS = { v: 'select', a: 'direct', p: 'pen', '+': 'addAnchor', '=': 'addAnchor', '-': 'delAnchor', C: 'convert', n: 'pencil', t: 'type', '\\': 'line', m: 'rect', M: 'shaper', g: 'gradient', l: 'ellipse', r: 'rotate', o: 'reflect', s: 'scale', c: 'scissors', i: 'eyedropper', O: 'artboard', h: 'hand', z: 'zoom' };
