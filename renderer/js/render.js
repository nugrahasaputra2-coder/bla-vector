// Canvas renderer: document (artboards, layers, objects) and editing overlays (selection, anchors, guides, rulers).
import * as G from './geom.js';
import * as M from './model.js';
import { S, emit } from './state.js';
import { layoutText, fontCss, trackPx } from './text.js';
import { arrowsFor, canvasPaint, canvasBlend, stopColor } from './paint.js';

let canvas, ctx, dpr = 1, queued = false;
const imgCache = new Map();
const hooks = { geom: null, textOnPath: null };
// 0.18: paint(p, doc, o, kind) → resolved paint; comp(o, kind) → composite op (overprint preview); image(im, o) → image
export const RP = (p, doc, o, kind) => (hooks.paint ? hooks.paint(p, doc, o, kind) : M.resolvePaint(p, doc));
const compOf = (o, kind) => (hooks.comp ? hooks.comp(o, kind) : null);
const withComp = (c, o, kind, fn) => { const op = compOf(o, kind); if (!op) return fn(); c.save(); c.globalCompositeOperation = op; try { fn(); } finally { c.restore(); } };
let screenPass = false;
export const onScreen = () => screenPass;   // true while the main view draws the art (previews stay off exports)
export const setHook = (k, fn) => { hooks[k] = fn; };
export const getHook = (k) => hooks[k];
/** Artboard background; the 'paper' hook (soft-proof) may swap it for the simulated paper colour. */
export const paperFill = (ab) => (hooks.paper && hooks.paper(ab)) || ab.bg || '#ffffff';   // 0.19: lets a later module chain onto an earlier hook
export const RULER = 18;

export function init(cv) {
  canvas = cv; ctx = cv.getContext('2d');
  new ResizeObserver(() => resize()).observe(cv.parentElement);
  resize();
}
function resize() {
  dpr = window.devicePixelRatio || 1;
  const r = canvas.parentElement.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
  canvas.style.width = r.width + 'px'; canvas.style.height = r.height + 'px';
  draw();
}
export const size = () => ({ w: canvas.width / dpr, h: canvas.height / dpr });
export function request() { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; draw(); }); }

export const toScreen = (x, y) => [x * S.view.z + S.view.x, y * S.view.z + S.view.y];
export const toDoc = (x, y) => [(x - S.view.x) / S.view.z, (y - S.view.y) / S.view.z];

// ---------------------------------------------------------------- images
export function imageFor(key, doc = S.doc) {
  let im = imgCache.get(key);
  if (im) return im.complete && im.naturalWidth ? im : null;
  const src = doc.images[key];
  if (!src) return null;
  im = new Image();
  im.onload = () => request();
  im.src = src;
  imgCache.set(key, im);
  return null;
}
export function dropImage(key) { imgCache.delete(key); }
export async function preloadImages(doc) {
  await Promise.all(Object.keys(doc.images || {}).map((k) => new Promise((res) => {
    if (imgCache.get(k)?.complete) return res();
    const im = new Image(); im.onload = res; im.onerror = res; im.src = doc.images[k]; imgCache.set(k, im);
  })));
}

// ---------------------------------------------------------------- object drawing (doc space)
export const geomOf = (o) => (hooks.geom ? hooks.geom(o) : o.subs);

/** Draws an object. ctx must already carry the doc→device transform. opts: { outline, px, doc } */
export function drawObject(c, o, opts = {}) {
  if (o.hidden) return;
  const doc = opts.doc || S.doc;
  if (opts.outline) return drawOutline(c, o, opts);
  c.save();
  if (o.opacity != null && o.opacity < 1) c.globalAlpha *= o.opacity;
  if (o.blend && o.blend !== 'normal') c.globalCompositeOperation = canvasBlend(o.blend);
  const fx = (o.effects || []).filter((e) => !e.off);
  const shadow = fx.find((e) => e.type === 'shadow'), glow = fx.find((e) => e.type === 'glow'), feather = fx.find((e) => e.type === 'feather');
  const k = G.matScale(c.getTransform()) || 1;
  if (feather) c.filter = `blur(${(feather.r || 4) * k / 2}px)`;
  const paintShadow = (e) => {
    const col = stopColor({ c: e.color || '#000000', a: e.opacity ?? 0.5 });
    c.shadowColor = col; c.shadowBlur = (e.blur ?? 4) * k; c.shadowOffsetX = (e.dx ?? 0) * k; c.shadowOffsetY = (e.dy ?? 0) * k;
  };
  if (glow && !shadow) paintShadow({ ...glow, dx: 0, dy: 0 });
  if (shadow) paintShadow(shadow);
  switch (o.type) {
    case 'path': drawPath(c, o, doc); break;
    case 'text': drawText(c, o, doc); break;
    case 'image': { let im = imageFor(o.key, doc); if (im && hooks.image) im = hooks.image(im, o) || im; c.save(); c.transform(...o.m); if (im) c.drawImage(im, 0, 0, o.w, o.h); else { c.fillStyle = '#8888'; c.fillRect(0, 0, o.w, o.h); } c.restore(); break; }
    case 'group': {
      c.shadowColor = 'transparent';
      if (o.clip && o.children.length) {
        const clip = o.children[o.children.length - 1];
        c.save();
        if (clip.type === 'path') c.clip(G.subsToPath2D(geomOf(clip)), clip.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
        for (let i = 0; i < o.children.length - 1; i++) drawObject(c, o.children[i], opts);
        c.restore();
        if (clip.stroke && clip.sw) drawPath(c, { ...clip, fill: null }, doc);
      } else for (const ch of o.children) drawObject(c, ch, opts);
      break;
    }
    case 'symbol': {
      const d = M.symbolDef(o.sym, doc);
      if (d) { c.save(); c.transform(...o.m); for (const ch of d.children) drawObject(c, ch, opts); c.restore(); }
      break;
    }
  }
  c.restore();
}

function strokeSetup(c, o, sw = o.sw) {
  c.lineWidth = sw; c.lineCap = o.cap || 'butt'; c.lineJoin = o.join || 'miter'; c.miterLimit = o.miter || 10;
  c.setLineDash(o.dash && o.dash.length ? o.dash.map((v) => (v === 0 && o.cap === 'round' ? 0.001 : v)) : []);
}
function fillPath(c, p2, paint, o, box) {
  c.fillStyle = canvasPaint(c, paint, box);
  c.fill(p2, o.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
}
function strokePath(c, p2, paint, o, box, sw, dash) {
  const st = { ...o, dash: dash !== undefined ? dash : o.dash };
  c.strokeStyle = canvasPaint(c, paint, box);
  if (o.salign === 'inside' || o.salign === 'outside') {
    c.save();
    if (o.salign === 'inside') c.clip(p2, o.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
    else { const big = new Path2D(); big.rect(box[0] - 1e5, box[1] - 1e5, 2e5, 2e5); big.addPath(p2); c.clip(big, 'evenodd'); }
    strokeSetup(c, st, sw * 2); c.stroke(p2); c.restore();
  } else { strokeSetup(c, st, sw); c.stroke(p2); }
}
function drawPath(c, o, doc) {
  const subs = geomOf(o);
  const p2 = G.subsToPath2D(subs);
  const box = G.subsBox(subs);
  const fill = RP(o.fill, doc, o, 'fill'), stroke = RP(o.stroke, doc, o, 'stroke');
  const extra = o.extra || [];
  const drawExtra = (pos) => {
    for (const e of extra) {
      if ((e.pos || 'middle') !== pos || e.off) continue;
      c.save();
      if (e.opacity != null && e.opacity < 1) c.globalAlpha *= e.opacity;
      const p = RP(e.paint, doc, o, e.kind);
      if (e.kind === 'fill') { if (p) fillPath(c, p2, p, o, box); }
      else if (p && e.sw) strokePath(c, p2, p, { ...o, cap: e.cap || o.cap, join: e.join || o.join }, box, e.sw, e.dash || null);
      c.restore();
    }
  };
  drawExtra('bottom');
  const hasClosed = subs.some((s) => s.closed || s.nodes.length > 2);
  if (fill && hasClosed) withComp(c, o, 'fill', () => fillPath(c, p2, fill, o, box));
  if (fill && (stroke || extra.length)) c.shadowColor = 'transparent';
  drawExtra('middle');
  if (stroke && o.sw > 0) withComp(c, o, 'stroke', () => {
    strokePath(c, p2, stroke, o, box, o.sw);
    c.setLineDash([]);
    for (const a of arrowsFor(o)) {
      const ap = G.subsToPath2D(a.subs);
      if (a.fill) { c.fillStyle = canvasPaint(c, stroke, box); c.fill(ap); }
      else {
        if (a.bg) { c.fillStyle = '#ffffff'; c.fill(ap); }
        c.strokeStyle = canvasPaint(c, stroke, box); c.lineWidth = a.sw; c.lineJoin = 'miter'; c.lineCap = 'butt'; c.stroke(ap);
      }
    }
  });
  drawExtra('top');
}
function drawText(c, o, doc) {
  if (o.onPath && hooks.textOnPath) return hooks.textOnPath(c, o, doc);
  const L = layoutText(o);
  c.save();
  c.transform(...o.m);
  // drawn at a 100px reference size (same as text.js measurement) so glyph advances match the layout at any zoom
  const k = (o.size || 12) / 100;
  c.scale(k, k);
  c.font = fontCss(o, 100); c.letterSpacing = `${trackPx(o) / k}px`; c.textBaseline = 'alphabetic'; c.textAlign = 'left';
  const bx = L.box.map((v) => v / k);
  const fill = RP(o.fill, doc, o, 'fill'), stroke = RP(o.stroke, doc, o, 'stroke');
  const ext = (pos) => { for (const e of o.extra || []) {
    if ((e.pos || 'middle') !== pos || e.off) continue;
    const p = RP(e.paint, doc, o, e.kind); if (!p) continue;
    c.save(); if (e.opacity != null && e.opacity < 1) c.globalAlpha *= e.opacity;
    if (e.kind === 'fill') { c.fillStyle = canvasPaint(c, p, bx); for (const l of L.lines) c.fillText(l.t, l.x / k, l.y / k); }
    else { c.shadowColor = 'transparent'; c.lineWidth = (e.sw || 1) / k; c.lineJoin = e.join || 'round'; c.lineCap = e.cap || 'butt'; c.setLineDash(e.dash && e.dash.length ? e.dash.map((d) => d / k) : []); c.strokeStyle = canvasPaint(c, p, bx); for (const l of L.lines) c.strokeText(l.t, l.x / k, l.y / k); }
    c.restore();
  } };
  ext('bottom');
  if (fill) withComp(c, o, 'fill', () => { c.fillStyle = canvasPaint(c, fill, bx); for (const l of L.lines) c.fillText(l.t, l.x / k, l.y / k); });
  ext('middle');
  if (stroke && o.sw) withComp(c, o, 'stroke', () => { c.shadowColor = 'transparent'; strokeSetup(c, o); c.lineWidth /= k; c.setLineDash(c.getLineDash().map((d) => d / k)); c.strokeStyle = canvasPaint(c, stroke, bx); for (const l of L.lines) c.strokeText(l.t, l.x / k, l.y / k); });
  ext('top');
  c.restore();
}
function drawOutline(c, o, opts) {
  if (o.hidden) return;
  const px = opts.px || 1;
  c.save();
  c.strokeStyle = '#000'; c.lineWidth = px; c.setLineDash([]);
  if (o.type === 'path') c.stroke(G.subsToPath2D(geomOf(o)));
  else if (o.type === 'group') for (const ch of o.children) drawOutline(c, ch, opts);
  else if (o.type === 'text') { c.fillStyle = '#000'; drawText(c, { ...o, fill: '#000000', stroke: null }, opts.doc || S.doc); }
  else if (o.type === 'image') { c.transform(...o.m); c.lineWidth = px / G.matScale(o.m); c.strokeRect(0, 0, o.w, o.h); c.beginPath(); c.moveTo(0, 0); c.lineTo(o.w, o.h); c.moveTo(o.w, 0); c.lineTo(0, o.h); c.stroke(); }
  else if (o.type === 'symbol') { const d = M.symbolDef(o.sym); if (d) { c.transform(...o.m); for (const ch of d.children) drawOutline(c, ch, { ...opts, px: px / G.matScale(o.m) }); } }
  c.restore();
}

/** Draws whole layers into ctx (doc space). Used by the view and by PNG export. */
export function drawLayers(c, doc, opts = {}) {
  for (const l of doc.layers) {
    if (!l.visible) continue;
    c.save();
    if (l.template) c.globalAlpha *= 0.5;
    for (const o of l.children) drawObject(c, o, { ...opts, doc });
    c.restore();
  }
}

// ---------------------------------------------------------------- main view
const css = (n, fb) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb;

export function draw() {
  if (!ctx || !S.doc) return;
  try { hooks.preDraw?.(); } catch (e) { console.error(e); }
  const { w, h } = size();
  const { x, y, z } = S.view;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = css('--canvas-bg', '#535353');
  ctx.fillRect(0, 0, w, h);
  const V = [dpr * z, 0, 0, dpr * z, dpr * x, dpr * y];
  // artboards
  ctx.setTransform(...V);
  for (const ab of S.doc.artboards) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = 8 * dpr; ctx.shadowOffsetY = 1 * dpr;
    ctx.fillStyle = paperFill(ab);
    ctx.fillRect(ab.x, ab.y, ab.w, ab.h);
    ctx.restore();
  }
  if (S.ui.grid) drawGrid(V, w, h);
  screenPass = true; try { drawLayers(ctx, S.doc, { outline: S.ui.outline, px: 1 / z }); } finally { screenPass = false; }
  try { hooks.afterArt?.(ctx, z); } catch (e) { console.error(e); }
  // artboard borders + names
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = '11px Segoe UI, sans-serif';
  S.doc.artboards.forEach((ab, i) => {
    const [sx, sy] = toScreen(ab.x, ab.y);
    const active = i === (S.abIndex || 0);
    ctx.strokeStyle = active ? 'rgba(0,0,0,0.85)' : 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(sx) + 0.5, Math.round(sy) + 0.5, Math.round(ab.w * z), Math.round(ab.h * z));
    ctx.fillStyle = css('--canvas-label', '#d0d0d0');
    ctx.fillText(`${i + 1} - ${ab.name}`, sx, sy - 5);
  });
  drawOverlays();
  if (S.ui.rulers) drawRulers(w, h);
  emit('drawn');
}

function drawGrid(V, w, h) {
  const step = (S.ui.gridStep || 10) * G.PT_PER[S.doc.units === 'px' ? 'px' : S.doc.units === 'pt' ? 'pt' : 'mm'];
  const z = S.view.z;
  let st = step; while (st * z < 6) st *= 5;
  const [x0, y0] = toDoc(0, 0), [x1, y1] = toDoc(w, h);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineWidth = 1;
  for (let gx = Math.floor(x0 / st) * st, i = Math.floor(x0 / st); gx <= x1; gx += st, i++) {
    ctx.strokeStyle = i % 8 === 0 ? 'rgba(80,140,255,0.35)' : 'rgba(80,140,255,0.13)';
    const sx = Math.round(gx * z + S.view.x) + 0.5; ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, h); ctx.stroke();
  }
  for (let gy = Math.floor(y0 / st) * st, i = Math.floor(y0 / st); gy <= y1; gy += st, i++) {
    ctx.strokeStyle = i % 8 === 0 ? 'rgba(80,140,255,0.35)' : 'rgba(80,140,255,0.13)';
    const sy = Math.round(gy * z + S.view.y) + 0.5; ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(w, sy); ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------- overlays (screen space)
const SEL = '#2f8cff';
function pathOutlineScreen(o, color = SEL, width = 1) {
  ctx.save();
  ctx.setTransform(dpr * S.view.z, 0, 0, dpr * S.view.z, dpr * S.view.x, dpr * S.view.y);
  ctx.strokeStyle = color; ctx.lineWidth = width / S.view.z; ctx.setLineDash([]);
  const rec = (x, m) => {
    if (x.type === 'path') { ctx.save(); if (m) ctx.transform(...m); ctx.stroke(G.subsToPath2D(geomOf(x))); ctx.restore(); }
    else if (x.type === 'group') x.children.forEach((c) => rec(c, m));
    else if (x.type === 'text' && x.onPath) { ctx.stroke(G.subsToPath2D(x.onPath.subs)); }
    else if (x.type === 'text' || x.type === 'image') {
      const b = x.type === 'text' ? layoutText(x).box : [0, 0, x.w, x.h];
      ctx.save(); ctx.transform(...(m ? G.mul(m, x.m) : x.m)); ctx.lineWidth = width / S.view.z / G.matScale(x.m);
      if (x.type === 'text' && !x.area) { ctx.beginPath(); for (const l of layoutText(x).lines) { ctx.moveTo(l.x, l.y); ctx.lineTo(l.x + l.w, l.y); } ctx.stroke(); }
      else ctx.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
      ctx.restore();
    } else if (x.type === 'symbol') { const d = M.symbolDef(x.sym); if (d) d.children.forEach((c) => rec(c, m ? G.mul(m, x.m) : x.m)); }
  };
  rec(o, null);
  ctx.restore();
}
function sq(x, y, s, fill = '#fff', stroke = SEL) { ctx.fillStyle = fill; ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.fillRect(Math.round(x - s / 2), Math.round(y - s / 2), s, s); ctx.strokeRect(Math.round(x - s / 2) + 0.5, Math.round(y - s / 2) + 0.5, s - 1, s - 1); }
function dot(x, y, r, fill, stroke = SEL) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }

/** Bounding box handles in screen coords: [x, y, id] (id: nw n ne e se s sw w) */
export function bboxHandles(b) {
  const [x0, y0] = toScreen(b[0], b[1]), [x1, y1] = toScreen(b[2], b[3]);
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  return [[x0, y0, 'nw'], [mx, y0, 'n'], [x1, y0, 'ne'], [x1, my, 'e'], [x1, y1, 'se'], [mx, y1, 's'], [x0, y1, 'sw'], [x0, my, 'w']];
}

function drawOverlays() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const ov = S.overlay;
  const direct = S.tool === 'direct' || S.tool === 'pen' || S.tool === 'addAnchor' || S.tool === 'delAnchor' || S.tool === 'convert' || S.tool === 'scissors';
  // hover
  if (S.hover && !S.sel.includes(S.hover)) { const o = M.get(S.hover); if (o) pathOutlineScreen(o, SEL, 1); }
  const objs = M.selected();
  for (const o of objs) pathOutlineScreen(o, layerColor(o.id), 1);
  // anchors
  if (direct || S.tool === 'curvature') {
    const nodeSet = new Set(S.nodes.map((n) => `${n.id}:${n.si}:${n.ni}`));
    for (const o of M.leaves(objs, (x) => x.type === 'path')) {
      const col = layerColor(o.id);
      o.subs.forEach((s, si) => {
        const n = s.nodes.length;
        s.nodes.forEach((nd, ni) => {
          const on = nodeSet.has(`${o.id}:${si}:${ni}`);
          const nb = (k) => nodeSet.has(`${o.id}:${si}:${(k + n) % n}`);
          const showH = on || nb(ni - 1) || nb(ni + 1) || (S.tool === 'pen' && ni === n - 1);
          const [ax, ay] = toScreen(nd.x, nd.y);
          if (showH) {
            ctx.strokeStyle = col; ctx.lineWidth = 1;
            for (const [hx, hy] of [[nd.ix, nd.iy], [nd.ox, nd.oy]]) {
              if (G.dist(hx, hy, nd.x, nd.y) < G.EPS) continue;
              const [sx, sy] = toScreen(hx, hy);
              ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(sx, sy); ctx.stroke(); dot(sx, sy, 3, col, col);
            }
          }
          sq(ax, ay, 6, on ? col : '#fff', col);
        });
      });
    }
  }
  // bounding box (Selection / transform tools)
  if (!direct && objs.length && ['select', 'rotate', 'scale', 'reflect', 'free', 'gradient', 'shaper', 'eyedropper'].includes(S.tool) && !ov.hideBox) {
    const b = M.selBox(objs);
    if (b) {
      const [x0, y0] = toScreen(b[0], b[1]), [x1, y1] = toScreen(b[2], b[3]);
      ctx.strokeStyle = SEL; ctx.lineWidth = 1; ctx.setLineDash([]);
      ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
      if (S.tool === 'select') for (const [hx, hy] of bboxHandles(b)) sq(hx, hy, 7);
    }
  }
  if (ov.origin) { const [ox, oy] = toScreen(ov.origin[0], ov.origin[1]); ctx.strokeStyle = '#00c8ff'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(ox, oy, 5, 0, 7); ctx.moveTo(ox - 9, oy); ctx.lineTo(ox + 9, oy); ctx.moveTo(ox, oy - 9); ctx.lineTo(ox, oy + 9); ctx.stroke(); }
  // marquee
  if (ov.marquee) {
    const [ax, ay] = toScreen(ov.marquee[0], ov.marquee[1]), [bx, by] = toScreen(ov.marquee[2], ov.marquee[3]);
    ctx.fillStyle = 'rgba(47,140,255,0.08)'; ctx.fillRect(ax, ay, bx - ax, by - ay);
    ctx.strokeStyle = SEL; ctx.setLineDash([3, 3]); ctx.strokeRect(ax + 0.5, ay + 0.5, bx - ax, by - ay); ctx.setLineDash([]);
  }
  if (ov.lasso && ov.lasso.length > 1) {
    ctx.strokeStyle = SEL; ctx.setLineDash([3, 3]); ctx.beginPath();
    ov.lasso.forEach(([px, py], i) => { const [sx, sy] = toScreen(px, py); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
    ctx.stroke(); ctx.setLineDash([]);
  }
  // pen rubber band
  if (ov.penLine) {
    const [a, b2, c2, d] = ov.penLine;
    ctx.save(); ctx.setTransform(dpr * S.view.z, 0, 0, dpr * S.view.z, dpr * S.view.x, dpr * S.view.y);
    ctx.strokeStyle = SEL; ctx.lineWidth = 1 / S.view.z; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.bezierCurveTo(b2[0], b2[1], c2[0], c2[1], d[0], d[1]); ctx.stroke(); ctx.restore();
  }
  if (ov.subs) { ctx.save(); ctx.setTransform(dpr * S.view.z, 0, 0, dpr * S.view.z, dpr * S.view.x, dpr * S.view.y); ctx.strokeStyle = ov.subsColor || SEL; ctx.lineWidth = 1 / S.view.z; ctx.setLineDash(ov.subsDash ? [4 / S.view.z, 3 / S.view.z] : []); ctx.stroke(G.subsToPath2D(ov.subs)); if (ov.subsFill) { ctx.fillStyle = ov.subsFill; ctx.fill(G.subsToPath2D(ov.subs), 'evenodd'); } ctx.restore(); }
  if (ov.regions) { ctx.save(); ctx.setTransform(dpr * S.view.z, 0, 0, dpr * S.view.z, dpr * S.view.x, dpr * S.view.y); for (const r of ov.regions) { ctx.fillStyle = r.hot ? 'rgba(47,140,255,0.35)' : 'rgba(47,140,255,0.06)'; ctx.fill(G.subsToPath2D(r.subs)); ctx.strokeStyle = 'rgba(47,140,255,0.5)'; ctx.lineWidth = 0.5 / S.view.z; ctx.stroke(G.subsToPath2D(r.subs)); } ctx.restore(); }
  // smart guides
  if (ov.guides) {
    ctx.strokeStyle = '#ff3fb6'; ctx.fillStyle = '#ff3fb6'; ctx.lineWidth = 1; ctx.font = '10px Segoe UI';
    for (const g of ov.guides) {
      const [ax, ay] = toScreen(g[0], g[1]), [bx, by] = toScreen(g[2], g[3]);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      if (g[4]) ctx.fillText(g[4], bx + 4, by - 4);
    }
  }
  if (ov.snapPt) { const [sx, sy] = toScreen(ov.snapPt[0], ov.snapPt[1]); ctx.strokeStyle = '#ff3fb6'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(sx - 4, sy - 4); ctx.lineTo(sx + 4, sy + 4); ctx.moveTo(sx + 4, sy - 4); ctx.lineTo(sx - 4, sy + 4); ctx.stroke(); if (ov.snapLabel) { ctx.fillStyle = '#ff3fb6'; ctx.font = '10px Segoe UI'; ctx.fillText(ov.snapLabel, sx + 7, sy - 6); } }
  // artboard tool
  if (S.tool === 'artboard') {
    S.doc.artboards.forEach((ab, i) => {
      const [x0, y0] = toScreen(ab.x, ab.y), [x1, y1] = toScreen(ab.x + ab.w, ab.y + ab.h);
      ctx.strokeStyle = i === (S.abIndex || 0) ? SEL : 'rgba(47,140,255,0.5)'; ctx.setLineDash([5, 3]); ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0, y1 - y0); ctx.setLineDash([]);
      if (i === (S.abIndex || 0)) for (const [hx, hy] of bboxHandles([ab.x, ab.y, ab.x + ab.w, ab.y + ab.h])) sq(hx, hy, 7);
    });
  }
  // Measure tool line (0.6)
  if (ov.measure) {
    const [ax, ay] = toScreen(ov.measure[0], ov.measure[1]), [bx, by] = toScreen(ov.measure[2], ov.measure[3]);
    const L = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / L * 5, ny = (bx - ax) / L * 5;
    ctx.strokeStyle = '#00c8e6'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
    ctx.moveTo(ax - nx, ay - ny); ctx.lineTo(ax + nx, ay + ny); ctx.moveTo(bx - nx, by - ny); ctx.lineTo(bx + nx, by + ny); ctx.stroke();
    ctx.fillStyle = '#00c8e6'; for (const [x, y] of [[ax, ay], [bx, by]]) { ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill(); }
  }
  // measurement tooltip
  if (ov.tip) {
    const [tx, ty] = [S.mouse.x + 14, S.mouse.y + 18];
    ctx.font = '11px Segoe UI'; const lines = ov.tip.split('\n'); const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 10;
    ctx.fillStyle = 'rgba(30,30,30,0.9)'; ctx.fillRect(tx, ty, tw, lines.length * 14 + 6);
    ctx.fillStyle = '#fff'; lines.forEach((l, i) => ctx.fillText(l, tx + 5, ty + 14 + i * 14));
  }
  if (S.editingText) { const o = M.get(S.editingText); if (o) pathOutlineScreen(o, '#2f8cff', 1); }
}
function layerColor(id) { const L = M.locate(id); return L?.layer?.color || SEL; }

// ---------------------------------------------------------------- rulers
function drawRulers(w, h) {
  const R = RULER, z = S.view.z;
  const unit = S.doc.units || 'mm', k = G.PT_PER[unit] || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = css('--ruler-bg', '#3a3a3a'); ctx.fillRect(0, 0, w, R); ctx.fillRect(0, 0, R, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.beginPath(); ctx.moveTo(0, R - 0.5); ctx.lineTo(w, R - 0.5); ctx.moveTo(R - 0.5, 0); ctx.lineTo(R - 0.5, h); ctx.stroke();
  const ab = S.doc.artboards[S.abIndex || 0] || { x: 0, y: 0 };
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
  const step = steps.find((s) => s * k * z >= 50) || 10000;
  ctx.fillStyle = css('--text-muted', '#aaa'); ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.font = '9px Segoe UI'; ctx.lineWidth = 1;
  const ruler = (horiz) => {
    const len = horiz ? w : h, org = horiz ? ab.x : ab.y, off = horiz ? S.view.x : S.view.y;
    const v0 = ((horiz ? toDoc(R, 0)[0] : toDoc(0, R)[1]) - org) / k, v1 = ((horiz ? toDoc(len, 0)[0] : toDoc(0, len)[1]) - org) / k;
    ctx.beginPath();
    for (let v = Math.floor(v0 / step) * step; v <= v1; v += step / 10) {
      const s = Math.round((org + v * k) * z + off) + 0.5;
      if (s < R) continue;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6, half = Math.abs((v / step) * 2 - Math.round((v / step) * 2)) < 1e-6;
      const t = major ? R : half ? 7 : 4;
      if (horiz) { ctx.moveTo(s, R - t); ctx.lineTo(s, R); } else { ctx.moveTo(R - t, s); ctx.lineTo(R, s); }
      if (major) {
        const lbl = String(Math.round(v * 100) / 100);
        if (horiz) ctx.fillText(lbl, s + 2, 9); else { ctx.save(); ctx.translate(9, s + 2); ctx.rotate(-Math.PI / 2); ctx.fillText(lbl, 0, 0); ctx.restore(); }
      }
    }
    ctx.stroke();
  };
  ruler(true); ruler(false);
  // cursor marks
  ctx.strokeStyle = '#2f8cff'; ctx.beginPath(); ctx.moveTo(S.mouse.x + 0.5, 0); ctx.lineTo(S.mouse.x + 0.5, R); ctx.moveTo(0, S.mouse.y + 0.5); ctx.lineTo(R, S.mouse.y + 0.5); ctx.stroke();
  ctx.fillStyle = css('--ruler-bg', '#3a3a3a'); ctx.fillRect(0, 0, R, R);
}

// ---------------------------------------------------------------- hit testing
const hitCtx = new OffscreenCanvas(4, 4).getContext('2d');
/** Does object o contain doc point (x,y)? tol in doc units for strokes. */
export function hitObject(o, x, y, tol, opts = {}) {
  if (o.hidden) return false;
  switch (o.type) {
    case 'path': {
      const subs = geomOf(o);
      const box = G.subsBox(subs);
      const pad = tol + (o.sw || 0);
      if (!G.boxHit(box, x, y, pad)) return false;
      const p2 = G.subsToPath2D(subs);
      const fill = M.resolvePaint(o.fill);
      if ((fill || opts.area) && !S.ui.outline && hitCtx.isPointInPath(p2, x, y, o.fillRule === 'evenodd' ? 'evenodd' : 'nonzero')) return true;
      hitCtx.lineWidth = Math.max((S.ui.outline ? 0 : o.stroke ? o.sw : 0), 0) + tol * 2;
      hitCtx.lineJoin = 'round';
      return hitCtx.isPointInStroke(p2, x, y);
    }
    case 'text': {
      if (o.onPath) { hitCtx.lineWidth = o.size + tol * 2; return hitCtx.isPointInStroke(G.subsToPath2D(o.onPath.subs), x, y); }
      const [lx, ly] = G.ap(G.inv(o.m), x, y);
      const b = layoutText(o).box, t = tol / G.matScale(o.m);
      return G.boxHit(b, lx, ly, t);
    }
    case 'image': { const [lx, ly] = G.ap(G.inv(o.m), x, y); return lx >= 0 && ly >= 0 && lx <= o.w && ly <= o.h; }
    case 'group':
      if (o.clip && o.children.length) {
        const clip = o.children[o.children.length - 1];
        if (clip.type === 'path' && !hitCtx.isPointInPath(G.subsToPath2D(clip.subs), x, y)) return hitObject(clip, x, y, tol, opts);
        return o.children.slice(0, -1).some((c) => hitObject(c, x, y, tol, opts)) || hitObject(clip, x, y, tol, opts);
      }
      return o.children.some((c) => hitObject(c, x, y, tol, opts));
    case 'symbol': {
      const d = M.symbolDef(o.sym); if (!d) return false;
      const [lx, ly] = G.ap(G.inv(o.m), x, y), t = tol / G.matScale(o.m);
      return d.children.some((c) => hitObject(c, lx, ly, t, opts));
    }
  }
  return false;
}
/** Topmost hit. mode 'top' returns the layer-level unit (group), 'leaf' returns the innermost object. */
export function pick(x, y, mode = 'top', tolPx = 4) {
  const tol = tolPx / S.view.z;
  const layers = S.doc.layers;
  for (let li = layers.length - 1; li >= 0; li--) {
    const l = layers[li];
    if (!l.visible || l.locked) continue;
    for (let i = l.children.length - 1; i >= 0; i--) {
      const o = l.children[i];
      if (o.hidden || o.locked) continue;
      if (!hitObject(o, x, y, tol)) continue;
      if (mode === 'top') return o;
      let cur = o;
      while (cur.type === 'group') {
        const kids = cur.children;
        let next = null;
        for (let k = kids.length - 1; k >= 0; k--) if (!kids[k].hidden && !kids[k].locked && hitObject(kids[k], x, y, tol)) { next = kids[k]; break; }
        if (!next) break;
        cur = next;
      }
      return cur;
    }
  }
  return null;
}
