// Document model, object factories, lookup, bounds, transforms and undo history.
//
// doc = { version, units, artboards: [{ id, name, x, y, w, h }], layers: [{ id, name, color, visible, locked, children }],
//         swatches: [{ id, name, color | grad }], symbols: [{ id, name, children }], gstyles: [{ id, name, style }],
//         images: { key: dataURL } }
// Arrays of children are ordered bottom → top (the panel shows them reversed, like Illustrator).
//
// Objects share: id, type, name?, hidden?, locked?, opacity (0–1), blend, fill, stroke, sw, cap, join, miter, dash,
// salign ('center'|'inside'|'outside'), arrowS, arrowE, arrowScale, effects[], extra[] (Appearance: more fills/strokes).
//   path   { subs, fillRule }
//   text   { m, text, font, size, weight, italic, align, leading, tracking, area?: { w, h }, onPath?: { subs, offset } }
//   image  { m, w, h, key, link? }
//   group  { children, clip }
//   symbol { m, sym }
// Paint: null | '#rrggbb' | { sw: swatchId, tint? } | { cmyk: [c,m,y,k] } | { g: 'linear'|'radial', angle, stops: [{ o, c }] }
import * as G from './geom.js';
import { layoutText } from './text.js';
import { S, emit } from './state.js';
import { cmykToHex, tintHex } from './paint.js';

let seq = 1;
export const uid = (p = 'o') => p + (Date.now() % 1e8).toString(36) + (seq++).toString(36);

export const PAPER = {
  A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A5: [148, 210], Letter: [215.9, 279.4],
  '16:9 (1920×1080 px)': [1920 * 0.264583, 1080 * 0.264583], 'Square 1080': [1080 * 0.264583, 1080 * 0.264583],
};
export const mm = (v) => v * G.PT_PER.mm;

export function defaultSwatches() {
  const c = (name, color) => ({ id: uid('sw'), name, color });
  return [
    c('White', '#ffffff'), c('Black', '#000000'), c('Grey 80', '#333333'), c('Grey 60', '#666666'), c('Grey 40', '#999999'),
    c('Grey 20', '#cccccc'), c('Grey 10', '#e6e6e6'), c('Red', '#e5322d'), c('Orange', '#f28c28'), c('Yellow', '#f7c948'),
    c('Green', '#3aa757'), c('Teal', '#1fa2a6'), c('Blue', '#2f6fdb'), c('Navy', '#1f2a44'), c('Purple', '#7b4fd6'), c('Pink', '#e2559b'),
    c('Birka Terracotta', '#c0603a'), c('Birka Sand', '#d9c7a7'), c('Birka Olive', '#7a8450'), c('Birka Charcoal', '#2b2b2b'),
    c('Wood', '#b98a5a'), c('Concrete', '#bdbab3'), c('Water', '#8fc6e8'), c('Grass', '#9cc47a'),
    { id: uid('sw'), name: 'Black → White', grad: { g: 'linear', angle: 0, stops: [{ o: 0, c: '#000000' }, { o: 1, c: '#ffffff' }] } },
    { id: uid('sw'), name: 'Sky', grad: { g: 'linear', angle: 90, stops: [{ o: 0, c: '#8fc6e8' }, { o: 1, c: '#ffffff' }] } },
    { id: uid('sw'), name: 'Radial', grad: { g: 'radial', angle: 0, stops: [{ o: 0, c: '#ffffff' }, { o: 1, c: '#2f6fdb' }] } },
  ];
}

export function newDoc({ w = mm(297), h = mm(210), units = 'mm', name = 'Artboard 1', count = 1 } = {}) {
  const artboards = [];
  for (let i = 0; i < count; i++) artboards.push({ id: uid('ab'), name: i ? `Artboard ${i + 1}` : name, x: i * (w + mm(20)), y: 0, w, h });
  return {
    version: 1, units, artboards,
    layers: [{ id: uid('ly'), name: 'Layer 1', color: '#4f9bff', visible: true, locked: false, children: [] }],
    swatches: defaultSwatches(), symbols: [], gstyles: [], images: {},
  };
}

export const STYLE_KEYS = ['fill', 'stroke', 'sw', 'cap', 'join', 'miter', 'dash', 'salign', 'arrowS', 'arrowE', 'arrowScale', 'opacity', 'blend', 'effects', 'extra'];
export function baseStyle(o = {}) {
  return { fill: S.style.fill, stroke: S.style.stroke, sw: S.style.sw, cap: 'butt', join: 'miter', miter: 10, dash: null, salign: 'center', arrowS: null, arrowE: null, arrowScale: 100, opacity: 1, blend: 'normal', effects: [], ...o };
}
export function makePath(subs, o = {}) { return { id: uid(), type: 'path', subs, fillRule: 'nonzero', ...baseStyle(o) }; }
export function makeText(x, y, text = '', o = {}) {
  return { id: uid(), type: 'text', m: [1, 0, 0, 1, x, y], text, font: S.settings.font || 'Segoe UI', size: 12, weight: 400, italic: false, align: 'left', leading: 1.2, tracking: 0, ...baseStyle({ fill: '#1d1d1f', stroke: null, ...o }) };
}
export function makeImage(key, w, h, x, y, o = {}) { return { id: uid(), type: 'image', m: [1, 0, 0, 1, x, y], w, h, key, ...baseStyle({ fill: null, stroke: null }), ...o }; }
export function makeGroup(children, o = {}) { return { id: uid(), type: 'group', children, clip: false, opacity: 1, blend: 'normal', effects: [], ...o }; }

// ---------------------------------------------------------------- lookup
/** Visits every object: cb(o, arr, index, layer, parentGroup, depth). Return false from cb to skip children. */
export function walk(doc, cb) {
  const rec = (arr, layer, parent, depth) => {
    for (let i = 0; i < arr.length; i++) {
      const o = arr[i];
      if (cb(o, arr, i, layer, parent, depth) === false) continue;
      if (o.type === 'group') rec(o.children, layer, o, depth + 1);
    }
  };
  for (const l of doc.layers) rec(l.children, l, null, 0);
}
export function locate(id, doc = S.doc) {
  let r = null;
  walk(doc, (o, arr, index, layer, parent) => { if (r) return false; if (o.id === id) r = { o, arr, index, layer, parent }; });
  return r;
}
export const get = (id) => locate(id)?.o || null;
export const layerOf = (id) => S.doc.layers.find((l) => l.id === id) || null;
export function activeLayer() {
  let l = layerOf(S.layer);
  if (!l || l.locked || !l.visible) l = [...S.doc.layers].reverse().find((x) => !x.locked && x.visible) || S.doc.layers[S.doc.layers.length - 1];
  if (!l) { l = { id: uid('ly'), name: 'Layer 1', color: '#4f9bff', visible: true, locked: false, children: [] }; S.doc.layers.push(l); }
  S.layer = l.id;
  return l;
}
export function selected() { return S.sel.map((id) => get(id)).filter(Boolean); }
/** Is the object effectively hidden/locked (itself, a parent group or its layer)? */
export function isLive(id) {
  const L = locate(id);
  if (!L) return false;
  if (!L.layer.visible || L.layer.locked) return false;
  for (const a of [...ancestors(id), L.o]) if (a.hidden || a.locked) return false;
  return true;
}
export function ancestors(id) {
  const out = [];
  const rec = (arr, path) => {
    for (const o of arr) {
      if (o.id === id) { out.push(...path); return true; }
      if (o.type === 'group' && rec(o.children, [...path, o])) return true;
    }
    return false;
  };
  for (const l of S.doc.layers) if (rec(l.children, [])) break;
  return out;
}
/** Top-level selectable unit for an object (its outermost group inside the layer). */
export function topOf(id) { const a = ancestors(id); return a.length ? a[0] : get(id); }

// ---------------------------------------------------------------- bounds
export function symbolDef(id, doc = S.doc) { return doc.symbols.find((s) => s.id === id) || null; }
export function objBox(o, doc = S.doc, visual = false) {
  let b;
  switch (o.type) {
    case 'path': {
      b = G.subsBox(o.subs);
      if (visual && o.stroke && o.sw) { const h = o.sw / 2 * (o.salign === 'inside' ? 0 : o.salign === 'outside' ? 2 : 1); b = [b[0] - h, b[1] - h, b[2] + h, b[3] + h]; }
      return b;
    }
    case 'text': {
      if (o.onPath) { const s = G.subsBox(o.onPath.subs); return [s[0] - o.size, s[1] - o.size, s[2] + o.size, s[3] + o.size]; }
      return G.boxTransform(layoutText(o).box, o.m);
    }
    case 'image': return G.boxTransform([0, 0, o.w, o.h], o.m);
    case 'group': {
      if (o.clip && o.children.length) return objBox(o.children[o.children.length - 1], doc, false);
      b = G.emptyBox();
      for (const c of o.children) if (!c.hidden) b = G.boxUnion(b, objBox(c, doc, visual));
      return b;
    }
    case 'symbol': {
      const d = symbolDef(o.sym, doc);
      if (!d) return G.boxTransform([0, 0, 10, 10], o.m);
      b = G.emptyBox();
      for (const c of d.children) b = G.boxUnion(b, objBox(c, doc, visual));
      return G.boxOk(b) ? G.boxTransform(b, o.m) : G.boxTransform([0, 0, 1, 1], o.m);
    }
    default: return G.emptyBox();
  }
}
export function selBox(objs = selected(), visual = S.ui.previewBounds) {
  let b = G.emptyBox();
  for (const o of objs) b = G.boxUnion(b, objBox(o, S.doc, visual));
  return G.boxOk(b) ? b : null;
}

// ---------------------------------------------------------------- transforms
/** Applies matrix m to an object in place. Paths are baked; text/images/symbols keep a matrix. */
export function transformObj(o, m, opts = {}) {
  const k = G.matScale(m);
  if (opts.strokes && o.sw && Math.abs(k - 1) > 1e-6) o.sw *= k;
  switch (o.type) {
    case 'path': G.transformSubs(o.subs, m); break;
    case 'group': for (const c of o.children) transformObj(c, m, opts); break;
    case 'text':
      if (o.onPath) G.transformSubs(o.onPath.subs, m);
      else o.m = G.mul(m, o.m);
      break;
    case 'image': case 'symbol': o.m = G.mul(m, o.m); break;
  }
  if (o.fill && o.fill.g && o.fill.angle != null && (m[1] || m[2])) o.fill = { ...o.fill, angle: o.fill.angle - (G.matAngle(m) * 180) / Math.PI };
}
/** old id → id of its latest copy (lets copied dimensions follow copied objects). */
export const cloneMap = new Map();
export function cloneObj(o, newIds = true) {
  const c = JSON.parse(JSON.stringify(o));
  if (newIds) { const re = (x) => { const old = x.id; x.id = uid(); cloneMap.set(old, x.id); if (x.children) x.children.forEach(re); }; re(c); if (cloneMap.size > 5000) cloneMap.clear(); }
  return c;
}

// ---------------------------------------------------------------- paint / swatches
export function swatch(id) { return S.doc.swatches.find((s) => s.id === id) || null; }
/** Resolves a paint to a plain color string or gradient object (swatch references followed). */
export function resolvePaint(p, doc = S.doc) {
  if (!p) return null;
  if (typeof p === 'string') return p;
  if (p.sw) {
    const s = doc.swatches.find((x) => x.id === p.sw); if (!s) return null;
    if (s.grad) return s.grad;
    return tintHex(s.cmyk ? cmykToHex(s.cmyk) : s.color, p.tint);   // 0.17: CMYK / spot swatches, tints
  }
  if (p.g) return p;
  if (p.cmyk) return cmykToHex(p.cmyk);
  return null;
}

// ---------------------------------------------------------------- history
const snap = () => JSON.stringify({ ...S.doc, images: undefined });
export function resetHistory() { S.undo = []; S.redo = []; S.last = snap(); }
/** Records the current document state as one undo step. Call after a change is complete. */
/** Extension hooks: preCommit() runs before every snapshot (e.g. associative dimensions catch up). */
export const hooks = {};
export function commit(label = '') {
  try { hooks.preCommit?.(); } catch (e) { console.error(e); }
  const now = snap();
  if (now === S.last) { emit('change', { label, same: true }); return; }
  S.undo.push({ s: S.last, label, sel: S.sel.slice() });
  if (S.undo.length > 200) S.undo.shift();
  S.redo = [];
  S.last = now;
  setDirty(true);
  emit('change', { label });
}
function restore(s) {
  const images = S.doc.images;
  S.doc = JSON.parse(s);
  S.doc.images = images;
  S.last = s;
  S.sel = S.sel.filter((id) => locate(id));
  S.nodes = S.nodes.filter((n) => locate(n.id));
  setDirty(true);
  emit('change', { label: 'history' });
}
export function undo() { const u = S.undo.pop(); if (!u) return false; S.redo.push({ s: S.last, label: u.label, sel: S.sel.slice() }); restore(u.s); S.sel = u.sel.filter((id) => locate(id)); return true; }
export function redo() { const r = S.redo.pop(); if (!r) return false; S.undo.push({ s: S.last, label: r.label, sel: S.sel.slice() }); restore(r.s); return true; }
export function setDirty(v) { if (S.dirty === v) return; S.dirty = v; try { window.bla?.setDirty(v); } catch { /* test */ } emit('title'); }

// ---------------------------------------------------------------- insertion / removal
export function addObject(o, layer = activeLayer()) { layer.children.push(o); return o; }
export function removeIds(ids) {
  const set = new Set(ids);
  const rec = (arr) => { for (let i = arr.length - 1; i >= 0; i--) { if (set.has(arr[i].id)) arr.splice(i, 1); else if (arr[i].type === 'group') rec(arr[i].children); } };
  for (const l of S.doc.layers) rec(l.children);
  S.sel = S.sel.filter((id) => !set.has(id));
  S.nodes = S.nodes.filter((n) => !set.has(n.id));
}
/** Selected objects in document (paint) order, bottom → top. */
export function selectedInOrder() {
  const set = new Set(S.sel), out = [];
  walk(S.doc, (o) => { if (set.has(o.id)) { out.push(o); return false; } });
  return out;
}
/** All path-like leaf objects under the given objects (descends groups). */
export function leaves(objs, pred = () => true) {
  const out = [];
  const rec = (o) => { if (o.type === 'group') o.children.forEach(rec); else if (pred(o)) out.push(o); };
  objs.forEach(rec);
  return out;
}
