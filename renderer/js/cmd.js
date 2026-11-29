// Commands: everything the menus, panels and shortcuts can run. CMD[name](...args).
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as T from './tools.js';
import * as IO from './io.js';
import { S, emit } from './state.js';

export const CMD = {};
const done = (label) => { M.commit(label); emit('selection'); R.request(); };
const need = () => { if (!S.sel.length) { emit('toast', 'Pilih objek dulu'); return false; } return true; };
const units = () => G.PT_PER[S.doc.units] || G.PT_PER.mm;

// ---------------------------------------------------------------- file
CMD.newDoc = async (opts) => {
  if (!(await confirmDiscard())) return;
  opts ||= await emitAsk('new-doc');
  if (!opts) return;
  IO.loadDoc(M.newDoc(opts), null, 'Untitled-' + (++newCount));
  CMD.fitArtboard();
};
let newCount = 1;
export async function emitAsk(kind, data) { let r = null; const p = new Promise((res) => emit('ask', kind, data, res)); r = await p; return r; }
export async function confirmDiscard() {
  if (!S.dirty || S.test) return true;
  const r = await window.bla.confirm({ message: `Simpan perubahan pada "${S.name}"?`, buttons: ['Simpan', 'Jangan simpan', 'Batal'] });
  if (r === 0) return IO.save(false);
  return r === 1;
}
CMD.open = async () => {
  const list = await window.bla.openDialog();
  for (const r of list || []) await openResult(r);
};
export async function openResult(r) {
  if (!r) return;
  if (r.error) { emit('toast', 'Gagal membuka: ' + r.error); return; }
  if (r.kind === 'blav') {
    if (!(await confirmDiscard())) return;
    IO.loadDoc(IO.docFromParts(r.doc, r.files), r.path);
    CMD.fitArtboard();
    return;
  }
  const imp = CMD['import_' + r.kind];
  if (imp) return imp(r);
  emit('toast', 'Format belum didukung: ' + r.kind);
}
CMD.save = () => IO.save(false);
CMD.saveAs = () => IO.save(true);
CMD.exportPng = (scale = 2) => IO.exportPng(S.abIndex || 0, scale);
CMD.exportPngTransparent = () => IO.exportPng(S.abIndex || 0, 2, true);
CMD.exportSvg = () => IO.exportSvg(S.abIndex || 0);
CMD.place = async () => {
  const r = await window.bla.placeDialog();
  if (!r) return;
  if (r.kind === 'image') return placeImageBytes(r.bytes, r.path);
  return openResult(r);
};
export async function placeImageBytes(bytes, path, at) {
  const ext = (path || '').split('.').pop().toLowerCase();
  const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' }[ext] || 'image/png';
  const url = IO.bytesToDataUrl(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), mime);
  const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const key = M.uid('img');
  S.doc.images[key] = url;
  const ab = S.doc.artboards[S.abIndex || 0];
  let w = im.naturalWidth * 0.75, h = im.naturalHeight * 0.75; // 96 dpi → pt
  const k = Math.min(1, (ab.w * 0.8) / w, (ab.h * 0.8) / h); w *= k; h *= k;
  const [x, y] = at || [ab.x + (ab.w - w) / 2, ab.y + (ab.h - h) / 2];
  const o = M.makeImage(key, w, h, x, y);
  if (path) o.link = path;
  o.name = (path || 'Image').split(/[\\/]/).pop();
  M.addObject(o); S.sel = [o.id];
  await R.preloadImages(S.doc);
  done('Place');
  return o;
}

// ---------------------------------------------------------------- edit
CMD.undo = () => { if (S.editingText) return; T.penFinish(); if (M.undo()) { emit('selection'); emit('doc-change'); R.request(); } };
CMD.redo = () => { if (S.editingText) return; if (M.redo()) { emit('selection'); emit('doc-change'); R.request(); } };
CMD.copy = () => { if (!S.sel.length) return; S.clipboard = JSON.stringify(M.selectedInOrder()); emit('toast', `${S.sel.length} objek disalin`); };
CMD.cut = () => { if (!need()) return; CMD.copy(); M.removeIds(S.sel); done('Cut'); };
function pasteObjs(mode) {
  if (!S.clipboard) return [];
  const objs = JSON.parse(S.clipboard).map((o) => M.cloneObj(o));
  if (mode === 'center') {
    const b = M.selBox(objs, false);
    const { w, h } = R.size();
    const c = R.toDoc(w / 2, h / 2);
    if (b) objs.forEach((o) => M.transformObj(o, G.tr(c[0] - (b[0] + b[2]) / 2, c[1] - (b[1] + b[3]) / 2)));
  }
  return objs;
}
CMD.paste = () => { const objs = pasteObjs('center'); if (!objs.length) return; objs.forEach((o) => M.addObject(o)); S.sel = objs.map((o) => o.id); done('Paste'); };
CMD.pasteInPlace = () => { const objs = pasteObjs(); if (!objs.length) return; objs.forEach((o) => M.addObject(o)); S.sel = objs.map((o) => o.id); done('Paste in Place'); };
CMD.pasteInFront = () => pasteRel(true);
CMD.pasteInBack = () => pasteRel(false);
function pasteRel(front) {
  const objs = pasteObjs(); if (!objs.length) return;
  const ref = M.selectedInOrder(); const anchor = front ? ref[ref.length - 1] : ref[0];
  if (anchor) { const L = M.locate(anchor.id); const i = L.arr.indexOf(anchor); L.arr.splice(front ? i + 1 : i, 0, ...objs); }
  else objs.forEach((o) => (front ? M.addObject(o) : M.activeLayer().children.unshift(o)));
  S.sel = objs.map((o) => o.id); done('Paste');
}
CMD.duplicate = () => {
  if (!need()) return;
  const objs = M.selectedInOrder();
  const d = 10 * G.PT_PER.mm / 2.5;
  S.sel = objs.map((o) => { const c = M.cloneObj(o); M.transformObj(c, G.tr(d, d)); const L = M.locate(o.id); L.arr.splice(L.arr.indexOf(o) + 1, 0, c); return c.id; });
  done('Duplicate');
};
CMD.delete = () => {
  if (S.tool === 'direct' && S.nodes.length) {
    const byObj = new Map();
    for (const n of S.nodes) { if (!byObj.has(n.id)) byObj.set(n.id, []); byObj.get(n.id).push(n); }
    for (const [id, ns] of byObj) {
      const o = M.get(id); if (!o || o.type !== 'path') continue;
      ns.sort((a, b) => b.si - a.si || b.ni - a.ni).forEach((n) => { const s = o.subs[n.si]; s.nodes.splice(n.ni, 1); if (s.nodes.length < 2) o.subs.splice(n.si, 1); });
      if (!o.subs.length) M.removeIds([id]);
    }
    S.nodes = []; done('Delete anchors'); return;
  }
  if (!S.sel.length) return;
  M.removeIds(S.sel); done('Delete');
};
CMD.selectAll = () => {
  if (S.tool === 'direct') { S.nodes = []; S.sel = []; for (const l of S.doc.layers) if (l.visible && !l.locked) for (const o of M.leaves(l.children, (x) => x.type === 'path' && !x.locked && !x.hidden)) { S.sel.push(o.id); o.subs.forEach((s, si) => s.nodes.forEach((_, ni) => S.nodes.push({ id: o.id, si, ni }))); } }
  else S.sel = S.doc.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.children.filter((o) => !o.hidden && !o.locked).map((o) => o.id));
  emit('selection'); R.request();
};
CMD.selectArtboard = () => {
  const ab = S.doc.artboards[S.abIndex || 0]; const b = [ab.x, ab.y, ab.x + ab.w, ab.y + ab.h];
  S.sel = S.doc.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.children.filter((o) => !o.hidden && !o.locked && G.boxIntersects(M.objBox(o), b)).map((o) => o.id));
  emit('selection'); R.request();
};
CMD.deselect = () => { S.sel = []; S.nodes = []; emit('selection'); R.request(); };
CMD.inverse = () => { const cur = new Set(S.sel); S.sel = S.doc.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.children.filter((o) => !o.hidden && !o.locked && !cur.has(o.id)).map((o) => o.id)); emit('selection'); R.request(); };
/** Select Same: 'fill' | 'stroke' | 'sw' | 'appearance' */
CMD.selectSame = (key = 'fill') => {
  const src = M.leaves(M.selected())[0]; if (!src) return need();
  const eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const test = (o) => key === 'appearance' ? M.STYLE_KEYS.every((k) => eq(o[k], src[k])) : eq(o[key], src[key]);
  S.sel = S.doc.layers.filter((l) => l.visible && !l.locked).flatMap((l) => M.leaves(l.children, (o) => !o.hidden && !o.locked && test(o)).map((o) => o.id));
  emit('selection'); R.request();
};

// ---------------------------------------------------------------- object
CMD.group = () => {
  if (S.sel.length < 1) return need();
  const objs = M.selectedInOrder();
  const top = objs[objs.length - 1]; const L = M.locate(top.id);
  const g = M.makeGroup(objs.map((o) => M.cloneObj(o, false)));
  // children keep their ids, so remove the originals first, then put the group where the top object was
  const mark = { id: '__group_mark__', type: 'path', subs: [] };
  L.arr.splice(L.arr.indexOf(top) + 1, 0, mark);
  M.removeIds(objs.map((o) => o.id));
  L.arr.splice(L.arr.indexOf(mark), 1, g);
  S.sel = [g.id]; done('Group');
};
CMD.ungroup = () => {
  const out = [];
  for (const o of M.selectedInOrder()) {
    if (o.type !== 'group') { out.push(o.id); continue; }
    const L = M.locate(o.id); const i = L.arr.indexOf(o);
    const kids = o.children.map((c) => { if (o.opacity != null && o.opacity < 1) c.opacity = (c.opacity ?? 1) * o.opacity; return c; });
    if (o.clip) { const clip = kids[kids.length - 1]; if (clip && !clip.stroke && !clip.fill) { clip.stroke = null; } }
    L.arr.splice(i, 1, ...kids);
    out.push(...kids.map((c) => c.id));
  }
  S.sel = out; done('Ungroup');
};
/** Arrange: 'front' | 'forward' | 'backward' | 'back' — within each parent array. */
CMD.arrange = (how) => {
  if (!need()) return;
  const sel = new Set(S.sel);
  const groups = new Map();
  for (const id of S.sel) { const L = M.locate(id); if (!groups.has(L.arr)) groups.set(L.arr, []); }
  for (const arr of groups.keys()) {
    const picked = arr.filter((o) => sel.has(o.id));
    if (how === 'front' || how === 'back') {
      const rest = arr.filter((o) => !sel.has(o.id));
      arr.splice(0, arr.length, ...(how === 'front' ? [...rest, ...picked] : [...picked, ...rest]));
    } else if (how === 'forward') {
      for (let i = arr.length - 2; i >= 0; i--) if (sel.has(arr[i].id) && !sel.has(arr[i + 1].id)) [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
    } else {
      for (let i = 1; i < arr.length; i++) if (sel.has(arr[i].id) && !sel.has(arr[i - 1].id)) [arr[i], arr[i - 1]] = [arr[i - 1], arr[i]];
    }
  }
  done('Arrange');
};
CMD.lock = () => { if (!need()) return; M.selected().forEach((o) => { o.locked = true; }); S.sel = []; done('Lock'); };
CMD.unlockAll = () => { M.walk(S.doc, (o) => { o.locked = false; }); done('Unlock All'); };
CMD.hide = () => { if (!need()) return; M.selected().forEach((o) => { o.hidden = true; }); S.sel = []; done('Hide'); };
CMD.showAll = () => { const ids = []; M.walk(S.doc, (o) => { if (o.hidden) { o.hidden = false; ids.push(o.id); } }); S.sel = ids; done('Show All'); };
/** Moves selection by (dx, dy) in pt. */
CMD.nudge = (dx, dy) => {
  if (S.tool === 'direct' && S.nodes.length) {
    for (const n of S.nodes) { const nd = M.get(n.id)?.subs?.[n.si]?.nodes[n.ni]; if (nd) G.transformNode(nd, G.tr(dx, dy)); }
  } else { if (!S.sel.length) return; M.selected().forEach((o) => M.transformObj(o, G.tr(dx, dy))); }
  clearTimeout(CMD._nt); CMD._nt = setTimeout(() => done('Nudge'), 350); emit('selection'); R.request();
};
/** Applies a transform matrix to the selection (Transform panel, Object > Transform). */
CMD.transform = (m, label = 'Transform', copy = false) => {
  if (!need()) return;
  let objs = M.selectedInOrder();
  if (copy) objs = objs.map((o) => { const c = M.cloneObj(o); const L = M.locate(o.id); L.arr.splice(L.arr.indexOf(o) + 1, 0, c); return c; });
  objs.forEach((o) => M.transformObj(o, m, { strokes: S.ui.scaleStrokes }));
  S.sel = objs.map((o) => o.id); S.lastTransform = { m, label };
  done(label);
};
CMD.transformAgain = () => { if (S.lastTransform) CMD.transform(S.lastTransform.m, S.lastTransform.label, S.lastTransform.copy); };
/** Sets x/y/w/h (pt) of the selection bounding box. ref: 9-point reference ('tl','c',...). */
CMD.setBox = (key, v, ref = 'tl') => {
  const b = M.selBox(); if (!b) return;
  const w = b[2] - b[0], h = b[3] - b[1];
  const rx = ref.includes('l') ? 0 : ref.includes('r') ? 1 : 0.5, ry = ref.includes('t') ? 0 : ref.includes('b') ? 1 : 0.5;
  const ox = b[0] + w * rx, oy = b[1] + h * ry;
  let m;
  if (key === 'x') m = G.tr(v - ox, 0);
  else if (key === 'y') m = G.tr(0, v - oy);
  else if (key === 'w') m = G.sc(w ? v / w : 1, 1, ox, oy);
  else if (key === 'h') m = G.sc(1, h ? v / h : 1, ox, oy);
  else if (key === 'wh') m = G.sc(w ? v[0] / w : 1, h ? v[1] / h : 1, ox, oy);
  else if (key === 'rot') m = G.rot((-v * Math.PI) / 180, ox, oy);
  else if (key === 'shear') m = G.mul(G.tr(ox, oy), G.mul(G.shear(Math.tan((v * Math.PI) / 180), 0), G.tr(-ox, -oy)));
  if (m) CMD.transform(m, 'Transform');
};
CMD.flip = (axis) => { const b = M.selBox(); if (!b) return need(); const c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; CMD.transform(axis === 'h' ? G.sc(-1, 1, c[0], c[1]) : G.sc(1, -1, c[0], c[1]), 'Reflect'); };
CMD.rotateBy = (degCCW) => { const b = M.selBox(); if (!b) return need(); CMD.transform(G.rot((-degCCW * Math.PI) / 180, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2), 'Rotate'); };

// ---------------------------------------------------------------- style
/** Applies a style property to the selected leaves (or the default style when nothing is selected). */
CMD.setStyle = (key, value, { commit = true, text = false } = {}) => {
  const targets = M.leaves(M.selected(), (o) => (text ? o.type === 'text' : o.type !== 'image'));
  if (!targets.length) { S.style[key] = value; emit('style'); return; }
  for (const o of targets) o[key] = value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
  if (key === 'stroke' && value && targets.some((o) => !o.sw)) targets.forEach((o) => { if (!o.sw) o.sw = 1; });
  if (commit) done('Style'); else { emit('selection'); R.request(); }
};
CMD.swapFillStroke = () => {
  const t = M.leaves(M.selected(), (o) => o.type !== 'image');
  if (!t.length) { [S.style.fill, S.style.stroke] = [S.style.stroke, S.style.fill]; emit('style'); return; }
  t.forEach((o) => { [o.fill, o.stroke] = [o.stroke, o.fill]; if (o.stroke && !o.sw) o.sw = 1; }); done('Swap');
};
CMD.defaultFillStroke = () => {
  const t = M.leaves(M.selected(), (o) => o.type !== 'image');
  if (!t.length) { Object.assign(S.style, { fill: '#ffffff', stroke: '#000000', sw: 1 }); emit('style'); return; }
  t.forEach((o) => Object.assign(o, { fill: '#ffffff', stroke: '#000000', sw: 1, dash: null })); done('Default colors');
};
CMD.noneFocused = () => CMD.setStyle(S.focusStroke ? 'stroke' : 'fill', null);

// ---------------------------------------------------------------- align / distribute
/** kind: 'left'|'hcenter'|'right'|'top'|'vcenter'|'bottom'|'hdist'|'vdist'; to: 'selection'|'artboard'|'key' */
CMD.align = (kind, to = S.ui.alignTo || 'selection') => {
  const objs = M.selectedInOrder(); if (!objs.length) return need();
  const visual = S.ui.previewBounds;
  const boxes = objs.map((o) => M.objBox(o, S.doc, visual));
  let ref;
  if (to === 'artboard' || objs.length === 1) { const ab = S.doc.artboards[S.abIndex || 0]; ref = [ab.x, ab.y, ab.x + ab.w, ab.y + ab.h]; }
  else if (to === 'key' && S.keyObject && objs.find((o) => o.id === S.keyObject)) ref = M.objBox(M.get(S.keyObject), S.doc, visual);
  else ref = M.selBox(objs, visual);
  if (kind === 'hdist' || kind === 'vdist') {
    if (objs.length < 3) return;
    const ax = kind === 'hdist' ? 0 : 1;
    const order = objs.map((o, i) => ({ o, b: boxes[i], c: (boxes[i][ax] + boxes[i][ax + 2]) / 2 })).sort((a, b) => a.c - b.c);
    const c0 = order[0].c, c1 = order[order.length - 1].c, step = (c1 - c0) / (order.length - 1);
    order.forEach((e, i) => { const d = c0 + step * i - e.c; M.transformObj(e.o, ax ? G.tr(0, d) : G.tr(d, 0)); });
    done('Distribute'); return;
  }
  if (kind === 'hspace' || kind === 'vspace') {
    if (objs.length < 3) return;
    const ax = kind === 'hspace' ? 0 : 1;
    const order = objs.map((o, i) => ({ o, b: boxes[i] })).sort((a, b) => a.b[ax] - b.b[ax]);
    const total = order.reduce((s, e) => s + e.b[ax + 2] - e.b[ax], 0);
    const span = order[order.length - 1].b[ax + 2] - order[0].b[ax];
    const gap = (span - total) / (order.length - 1);
    let cur = order[0].b[ax];
    for (const e of order) { const d = cur - e.b[ax]; M.transformObj(e.o, ax ? G.tr(0, d) : G.tr(d, 0)); cur += e.b[ax + 2] - e.b[ax] + gap; }
    done('Distribute spacing'); return;
  }
  objs.forEach((o, i) => {
    if (to === 'key' && o.id === S.keyObject) return;
    const b = boxes[i];
    let dx = 0, dy = 0;
    if (kind === 'left') dx = ref[0] - b[0];
    if (kind === 'right') dx = ref[2] - b[2];
    if (kind === 'hcenter') dx = (ref[0] + ref[2]) / 2 - (b[0] + b[2]) / 2;
    if (kind === 'top') dy = ref[1] - b[1];
    if (kind === 'bottom') dy = ref[3] - b[3];
    if (kind === 'vcenter') dy = (ref[1] + ref[3]) / 2 - (b[1] + b[3]) / 2;
    M.transformObj(o, G.tr(dx, dy));
  });
  done('Align');
};

// ---------------------------------------------------------------- layers / artboards
CMD.newLayer = () => {
  const colors = ['#4f9bff', '#ff4f4f', '#3ec46d', '#4fd6ff', '#ff4fd8', '#ffb84f', '#9b6bff', '#bdbdbd'];
  const l = { id: M.uid('ly'), name: `Layer ${S.doc.layers.length + 1}`, color: colors[S.doc.layers.length % colors.length], visible: true, locked: false, children: [] };
  const i = S.doc.layers.findIndex((x) => x.id === S.layer);
  S.doc.layers.splice(i + 1, 0, l); S.layer = l.id;
  M.commit('New layer'); emit('layers'); R.request();
};
CMD.deleteLayer = (id = S.layer) => {
  if (S.doc.layers.length < 2) return emit('toast', 'Minimal satu layer');
  const i = S.doc.layers.findIndex((x) => x.id === id); if (i < 0) return;
  const ids = []; M.walk({ layers: [S.doc.layers[i]] }, (o) => { ids.push(o.id); });
  S.doc.layers.splice(i, 1); S.sel = S.sel.filter((x) => !ids.includes(x));
  S.layer = S.doc.layers[Math.max(0, i - 1)].id;
  M.commit('Delete layer'); emit('layers'); emit('selection'); R.request();
};
CMD.moveToLayer = (lid) => {
  const l = M.layerOf(lid); if (!l || !need()) return;
  const objs = M.selectedInOrder().map((o) => M.cloneObj(o, false));
  M.removeIds(objs.map((o) => o.id)); l.children.push(...objs); S.sel = objs.map((o) => o.id); done('Move to layer');
};
CMD.newArtboard = () => {
  const last = S.doc.artboards[S.doc.artboards.length - 1];
  S.doc.artboards.push({ id: M.uid('ab'), name: `Artboard ${S.doc.artboards.length + 1}`, x: last.x + last.w + 20 * G.PT_PER.mm, y: last.y, w: last.w, h: last.h });
  S.abIndex = S.doc.artboards.length - 1; M.commit('New artboard'); emit('artboards'); CMD.fitArtboard();
};
CMD.deleteArtboard = (i = S.abIndex || 0) => {
  if (S.doc.artboards.length < 2) return emit('toast', 'Minimal satu artboard');
  S.doc.artboards.splice(i, 1); S.abIndex = Math.max(0, i - 1); M.commit('Delete artboard'); emit('artboards'); R.request();
};
CMD.fitArtboardToSelection = () => {
  const b = M.selBox(M.selected(), true); if (!b) return need();
  Object.assign(S.doc.artboards[S.abIndex || 0], { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] });
  M.commit('Fit artboard'); emit('artboards'); R.request();
};
CMD.rearrangeArtboards = (cols = 3, gap = 20 * G.PT_PER.mm) => {
  let x = 0, y = 0, rowH = 0;
  S.doc.artboards.forEach((a, i) => {
    if (i && i % cols === 0) { x = 0; y += rowH + gap; rowH = 0; }
    const dx = x - a.x, dy = y - a.y;
    const box = [a.x, a.y, a.x + a.w, a.y + a.h];
    for (const l of S.doc.layers) for (const o of l.children) { const b = M.objBox(o); if (G.boxOk(b) && G.boxInside(b, box)) M.transformObj(o, G.tr(dx, dy)); }
    a.x = x; a.y = y; x += a.w + gap; rowH = Math.max(rowH, a.h);
  });
  M.commit('Rearrange artboards'); emit('artboards'); CMD.fitAll();
};

// ---------------------------------------------------------------- view
CMD.zoomIn = () => { const { w, h } = R.size(); T.zoomAt(w / 2, h / 2, S.view.z * 1.25); };
CMD.zoomOut = () => { const { w, h } = R.size(); T.zoomAt(w / 2, h / 2, S.view.z / 1.25); };
CMD.actualSize = () => { const { w, h } = R.size(); T.zoomAt(w / 2, h / 2, 1 / 0.75); };
CMD.fitArtboard = () => { const a = S.doc.artboards[S.abIndex || 0]; T.zoomToBox([a.x, a.y, a.x + a.w, a.y + a.h]); };
CMD.fitAll = () => { let b = G.emptyBox(); for (const a of S.doc.artboards) b = G.boxUnion(b, [a.x, a.y, a.x + a.w, a.y + a.h]); T.zoomToBox(b); };
CMD.zoomSelection = () => { const b = M.selBox(); if (b) T.zoomToBox(b, 60); };
const toggle = (k, label) => () => { S.ui[k] = !S.ui[k]; saveUi(); emit('ui'); R.request(); if (label) emit('toast', `${label}: ${S.ui[k] ? 'aktif' : 'mati'}`); };
CMD.toggleOutline = toggle('outline', 'Outline');
CMD.toggleRulers = toggle('rulers');
CMD.toggleGrid = toggle('grid');
CMD.toggleSnapGrid = toggle('snapGrid', 'Snap ke grid');
CMD.toggleSnapPoint = toggle('snapPoint', 'Snap ke titik');
CMD.toggleSmart = toggle('smart', 'Smart guides');
CMD.togglePreviewBounds = toggle('previewBounds', 'Preview bounds');
CMD.toggleScaleStrokes = toggle('scaleStrokes', 'Skala stroke');
CMD.toggleTheme = () => { S.ui.theme = S.ui.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = S.ui.theme; saveUi(); emit('ui'); R.request(); };
CMD.setUnits = (u) => { S.doc.units = u; S.ui.units = u; saveUi(); M.commit('Units'); emit('ui'); emit('selection'); R.request(); };
export function saveUi() { if (S.test) return; try { window.bla.saveSettings({ ui: S.ui }); } catch { /* */ } }

// ---------------------------------------------------------------- text
CMD.setText = (key, v) => CMD.setStyle(key, v, { text: true });
CMD.createOutlines = () => emit('toast', 'Create Outlines tersedia mulai 0.3');

export { units };
CMD.toggleLinkSvg = () => {
  S.doc.linkSvg = !S.doc.linkSvg; M.commit('SVG pendamping'); emit('ui');
  emit('toast', S.doc.linkSvg ? 'Saat Save, SVG pendamping ditulis di samping .blav (untuk Place Linked di BLA Layout)' : 'SVG pendamping dimatikan');
  if (S.doc.linkSvg && S.path) IO.writeCompanionSvg(S.path);
};
