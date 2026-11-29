// v0.11: "Pustaka Saya" — the user's own library of objects (shapes, symbols, small diagrams with their connectors)
// kept in the app settings, so it works across documents; export / import as .blavlib to share with the team.
// Auto layout ("Tata Letak Otomatis") for diagrams: layered layout of the selected objects along their connectors
// (cycles broken, longest-path layers, barycentre ordering, median alignment), down or to the right.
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
const clone = (x) => JSON.parse(JSON.stringify(x));
const isLabel = (o) => o && o.type === 'text' && !!o.connOf;

// ================================================================ library store
export const LIB_VERSION = 1;
let LIB = null;
/** The user library { v, items: [{ id, name, group, w, h, objs, at }] }. */
export function lib() {
  if (!LIB) {
    const s = S.settings?.userLib;
    LIB = s && Array.isArray(s.items) ? clone(s) : { v: LIB_VERSION, items: [] };
  }
  return LIB;
}
function persist() {
  const L = lib();
  if (S.settings) S.settings.userLib = L;
  if (!S.test) { try { window.bla.saveSettings({ userLib: L }); } catch { /* */ } }
  thumbs.clear();
  emit('userlib');
}
/** Tests: start from an empty (or given) library without touching the saved settings. */
export function resetLib(data = null) { LIB = data ? clone(data) : { v: LIB_VERSION, items: [] }; thumbs.clear(); emit('userlib'); }
export const libGroups = () => [...new Set(lib().items.map((i) => i.group || 'Umum'))];
const findItem = (idOrName) => lib().items.find((i) => i.id === idOrName) || lib().items.find((i) => i.name === idOrName) || null;

function deepHas(o, test) { if (test(o)) return true; return !!o.children?.some((c) => deepHas(c, test)); }
/** Moves an object (and a connector's free end points) by dx, dy. */
function shift(o, dx, dy) {
  M.transformObj(o, G.tr(dx, dy));
  if (o.conn) {
    for (const k of ['pa', 'pb']) if (o.conn[k]) o.conn[k] = [o.conn[k][0] + dx, o.conn[k][1] + dy];
    o.conn.key = null;
  }
  if (isLabel(o) && o.connMid) o.connMid = [o.connMid[0] + dx, o.connMid[1] + dy];
}
const topSel = () => S.sel.map(M.get).filter(Boolean);

/** Saves the selection to the user library. Connectors to objects outside the selection keep a free end there;
 *  connector labels come along with their connector. Images and symbol instances are refused (they live in the doc). */
CMD.saveToLibrary = (opts = {}) => {
  let objs = topSel();
  if (!objs.length) { toast('Pilih objek yang mau disimpan ke pustaka'); return null; }
  const ids = new Set(objs.map((o) => o.id));
  // labels of selected connectors come along
  M.walk(S.doc, (o) => { if (isLabel(o) && ids.has(o.connOf) && !ids.has(o.id)) { objs.push(o); ids.add(o.id); } return false; });
  { const z = new Map(); let n = 0; for (const L of S.doc.layers) for (const o of L.children) z.set(o.id, n++); objs.sort((p, q) => (z.get(p.id) ?? 0) - (z.get(q.id) ?? 0)); }
  if (objs.some((o) => deepHas(o, (x) => x.type === 'image' || x.type === 'symbol'))) { toast('Gambar dan simbol dokumen belum bisa masuk pustaka — lepas link / rasterkan dulu'); return null; }
  const inSel = new Set(); for (const o of objs) M.walk({ layers: [{ visible: true, children: [o] }] }, (x) => { inSel.add(x.id); });
  const out = objs.map((o) => {
    const c = clone(o);
    if (c.conn) {
      for (const [k, pk, i] of [['a', 'pa', 0], ['b', 'pb', 1]]) {
        if (c.conn[k] && !inSel.has(c.conn[k].id)) { const t = o.conn.tips?.[i]; c.conn[pk] = t ? [...t] : c.conn[pk]; c.conn[k] = null; }
      }
      c.conn.cid = c.id; c.conn.key = null;
    }
    if (isLabel(c)) c.connCid = c.id;
    return c;
  });
  let b = G.emptyBox(); for (const o of objs) b = G.boxUnion(b, M.objBox(o));
  if (!G.boxOk(b)) { toast('Objek kosong'); return null; }
  for (const o of out) shift(o, -b[0], -b[1]);
  const first = objs.find((o) => !V9.isConn(o) && !isLabel(o)) || objs[0];
  const item = {
    id: M.uid(), name: String(opts.name || first.name || (first.diag ? first.name : '') || `Item ${lib().items.length + 1}`).trim(),
    group: String(opts.group || 'Umum').trim() || 'Umum', w: b[2] - b[0], h: b[3] - b[1], objs: out, at: new Date().toISOString(),
  };
  const old = opts.replace ? findItem(item.name) : null;
  if (old) { item.id = old.id; lib().items.splice(lib().items.indexOf(old), 1, item); } else lib().items.push(item);
  persist();
  toast(`Tersimpan di Pustaka Saya: ${item.name}`);
  return item;
};
function viewCentre() {
  const ab = S.doc.artboards[S.abIndex || 0];
  return ab ? [ab.x + ab.w / 2, ab.y + ab.h / 2] : [0, 0];
}
/** Places a library item (id or name) centred at opts.at (default: artboard centre). Returns the new top objects. */
CMD.placeLibItem = (idOrName, opts = {}) => {
  const it = findItem(idOrName);
  if (!it) { toast('Item pustaka tidak ditemukan'); return []; }
  const layer = M.activeLayer();
  const [cx, cy] = opts.at || viewCentre();
  const dx = cx - it.w / 2, dy = cy - it.h / 2;
  const out = it.objs.map((o) => { const c = M.cloneObj(o); shift(c, dx, dy); return c; });
  // connectors go below the objects they join (same order as saved), so just append in saved order
  for (const c of out) layer.children.push(c);
  if (opts.commit !== false) { S.sel = out.filter((o) => !isLabel(o)).map((o) => o.id); M.commit('Pustaka'); emit('selection'); R.request(); }
  return out;
};
CMD.renameLibItem = (id, name, group) => {
  const it = findItem(id); if (!it) return false;
  if (name) it.name = String(name).trim();
  if (group) it.group = String(group).trim();
  persist(); return true;
};
CMD.deleteLibItem = (id) => {
  const it = findItem(id); if (!it) return false;
  lib().items.splice(lib().items.indexOf(it), 1); persist(); return true;
};
/** Library as .blavlib text (all items, or only one group). */
export function libText(group = null) {
  const items = lib().items.filter((i) => !group || (i.group || 'Umum') === group);
  return JSON.stringify({ format: 'blav-library', v: LIB_VERSION, items }, null, 1);
}
/** Merges a .blavlib (text or object). Same id → replaced; returns the number of items added or replaced. */
CMD.importLibrary = (src, opts = {}) => {
  let d;
  try { d = typeof src === 'string' ? JSON.parse(src) : src; } catch { toast('Berkas pustaka rusak'); return 0; }
  if (!d || d.format !== 'blav-library' || !Array.isArray(d.items)) { toast('Bukan berkas pustaka BLA Vector'); return 0; }
  if (opts.replaceAll) lib().items = [];
  let n = 0;
  for (const it of d.items) {
    if (!it || !Array.isArray(it.objs) || !it.objs.length) continue;
    const c = clone(it); c.id = c.id || M.uid(); c.group = opts.group || c.group || 'Umum';
    const i = lib().items.findIndex((x) => x.id === c.id);
    if (i >= 0) lib().items[i] = c; else lib().items.push(c);
    n++;
  }
  persist();
  toast(`${n} item pustaka diimpor`);
  return n;
};
CMD.exportLibrary = async (group = null) => {
  if (!lib().items.length) { toast('Pustaka Saya masih kosong'); return null; }
  const r = await window.bla.exportFile({ defaultPath: `Pustaka BLA Vector${group ? ' - ' + group : ''}.blavlib`, filters: [{ name: 'Pustaka BLA Vector', extensions: ['blavlib'] }], data: libText(group) });
  if (r?.path) toast(`Pustaka diekspor: ${r.path}`);
  return r?.path || null;
};
CMD.importLibraryDialog = async () => {
  const r = await window.bla.openTextDialog?.({ filters: [{ name: 'Pustaka BLA Vector', extensions: ['blavlib', 'json'] }] });
  if (r?.text) CMD.importLibrary(r.text);
};
CMD.saveToLibraryDialog = async () => {
  const objs = topSel();
  if (!objs.length) { toast('Pilih objek yang mau disimpan ke pustaka'); return; }
  const first = objs.find((o) => !V9.isConn(o)) || objs[0];
  const groups = libGroups();
  const r = await modal('Simpan ke Pustaka Saya', [
    { key: 'name', label: 'Nama', type: 'text', value: first.name || '' },
    { key: 'group', label: `Grup${groups.length ? ' (ada: ' + groups.join(', ') + ')' : ''}`, type: 'text', value: groups[0] || 'Umum' },
    { key: 'replace', label: 'Ganti item bernama sama', type: 'check', value: false },
  ]);
  if (r) CMD.saveToLibrary(r);
};
CMD.libItemDialog = async (id) => {
  const it = findItem(id); if (!it) return;
  const r = await modal(`Item Pustaka: ${it.name}`, [
    { key: 'name', label: 'Nama', type: 'text', value: it.name },
    { key: 'group', label: 'Grup', type: 'text', value: it.group || 'Umum' },
    { key: 'del', label: 'Hapus dari pustaka', type: 'check', value: false },
  ]);
  if (!r) return;
  if (r.del) CMD.deleteLibItem(id); else CMD.renameLibItem(id, r.name, r.group);
};

// ================================================================ panel
const thumbs = new Map();
function thumb(it) {
  if (!thumbs.has(it.id)) { try { thumbs.set(it.id, symbolThumb(it.objs, 36).toDataURL()); } catch { thumbs.set(it.id, ''); } }
  return thumbs.get(it.id);
}
addPanel({ id: 'userlib', title: 'Pustaka Saya', events: ['userlib', 'doc'], closed: true, render(b) {
  const items = lib().items;
  b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, items.length ? 'Klik = taruh · klik kanan = ubah nama / hapus' : 'Kosong — pilih objek lalu "Simpan Pilihan…". Tersimpan di aplikasi, bisa dipakai di semua dokumen.'));
  for (const g of libGroups()) {
    b.append(h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '6px' } }, g));
    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(40px, 1fr))', gap: '4px' } });
    for (const it of items.filter((i) => (i.group || 'Umum') === g)) {
      grid.append(h('button', { class: 'ibtn', title: it.name, style: { width: '40px', height: '40px', padding: '2px', background: '#fff' },
        onclick: () => CMD.placeLibItem(it.id), oncontextmenu: (e) => { e.preventDefault(); CMD.libItemDialog(it.id); } },
      h('img', { src: thumb(it), style: { width: '34px', height: '34px' } })));
    }
    b.append(grid);
  }
  b.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => CMD.saveToLibraryDialog() }, 'Simpan Pilihan…'),
    h('button', { class: 'btn', onclick: () => CMD.exportLibrary() }, 'Ekspor…'),
    h('button', { class: 'btn', onclick: () => CMD.importLibraryDialog() }, 'Impor…')));
} });

// ================================================================ auto layout
/** Layered layout. nodes: [{ id, w, h, x, y }] (x, y = current centre), edges: [[from, to]].
 *  Returns { pos: Map id → [cx, cy], layer: Map id → n, back: Set of edge indexes reversed }. Pure (no doc access). */
export function layeredLayout(nodes, edges, opts = {}) {
  const dir = opts.dir === 'right' ? 'right' : 'down';
  const gapMain = opts.gapMain ?? 12 * MM, gapCross = opts.gapCross ?? 8 * MM;
  const main = (n) => (dir === 'down' ? n.h : n.w), cross = (n) => (dir === 'down' ? n.w : n.h);
  const crossPos = (n) => (dir === 'down' ? n.x : n.y), mainPos = (n) => (dir === 'down' ? n.y : n.x);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const E = edges.filter(([a, b]) => a !== b && byId.has(a) && byId.has(b));
  // 1. break cycles: DFS in reading order, back edges reversed
  const order = [...nodes].sort((p, q) => mainPos(p) - mainPos(q) || crossPos(p) - crossPos(q));
  const out = new Map(nodes.map((n) => [n.id, []]));
  E.forEach(([a, b], i) => out.get(a).push([b, i]));
  const state = new Map(), back = new Set();
  const dfs = (v) => {
    state.set(v, 1);
    for (const [w, i] of out.get(v)) { if (state.get(w) === 1) back.add(i); else if (!state.get(w)) dfs(w); }
    state.set(v, 2);
  };
  const hasIn = new Set(E.map(([, b]) => b));
  for (const n of order) if (!state.get(n.id) && !hasIn.has(n.id)) dfs(n.id);
  // nodes only reachable through cycles: start where most connectors leave (the diagram's real "start" of a loop)
  const deg = new Map(nodes.map((n) => [n.id, 0])); for (const [a, b] of E) { deg.set(a, deg.get(a) + 1); deg.set(b, deg.get(b) - 1); }
  for (const n of [...order].sort((p, q) => deg.get(q.id) - deg.get(p.id))) if (!state.get(n.id)) dfs(n.id);
  const D = E.map(([a, b], i) => (back.has(i) ? [b, a] : [a, b]));
  // 2. layers by longest path
  const preds = new Map(nodes.map((n) => [n.id, []])), succs = new Map(nodes.map((n) => [n.id, []]));
  for (const [a, b] of D) { preds.get(b).push(a); succs.get(a).push(b); }
  const layer = new Map();
  const lay = (v, seen = new Set()) => {
    if (layer.has(v)) return layer.get(v);
    seen.add(v);
    let l = 0; for (const p of preds.get(v)) if (!seen.has(p)) l = Math.max(l, lay(p, seen) + 1);
    layer.set(v, l); return l;
  };
  for (const n of order) lay(n.id);
  // isolated nodes: after the last layer's neighbours they would scatter — keep them in layer 0
  const nL = Math.max(0, ...layer.values()) + 1;
  const layers = Array.from({ length: nL }, () => []);
  for (const n of order) layers[layer.get(n.id)].push(n.id);
  // 3. order inside layers: current position, then barycentre sweeps
  const idx = new Map();
  for (const L of layers) { L.sort((a, b) => crossPos(byId.get(a)) - crossPos(byId.get(b))); L.forEach((v, i) => idx.set(v, i)); }
  const bary = (v, nb) => { const ns = nb.get(v); return ns.length ? ns.reduce((s, u) => s + idx.get(u), 0) / ns.length : null; };
  for (let it = 0; it < 6; it++) {
    const down = it % 2 === 0, seq = down ? layers.slice(1) : layers.slice(0, -1).reverse(), nb = down ? preds : succs;
    for (const L of seq) {
      const key = new Map(L.map((v) => [v, bary(v, nb) ?? idx.get(v)]));
      L.sort((a, b) => key.get(a) - key.get(b) || idx.get(a) - idx.get(b));
      L.forEach((v, i) => idx.set(v, i));
    }
  }
  // 4. main-axis coordinate per layer
  const mainAt = []; let m = 0;
  for (const L of layers) { const s = Math.max(...L.map((v) => main(byId.get(v)))); mainAt.push(m + s / 2); m += s + gapMain; }
  // 5. cross coordinate: packed, then aligned to the median of neighbours with overlaps pushed apart
  const cp = new Map();
  for (const L of layers) { let c = 0; for (const v of L) { const w = cross(byId.get(v)); cp.set(v, c + w / 2); c += w + gapCross; } }
  const need = (u, v) => (cross(byId.get(u)) + cross(byId.get(v))) / 2 + gapCross;
  const place = (L, want) => {
    const n = L.length; if (!n) return;
    const f = want.slice(), g = want.slice();
    for (let i = 1; i < n; i++) f[i] = Math.max(f[i], f[i - 1] + need(L[i - 1], L[i]));
    for (let i = n - 2; i >= 0; i--) g[i] = Math.min(g[i], g[i + 1] - need(L[i], L[i + 1]));
    const r = f.map((v, i) => (v + g[i]) / 2);
    for (let i = 1; i < n; i++) r[i] = Math.max(r[i], r[i - 1] + need(L[i - 1], L[i]));
    L.forEach((v, i) => cp.set(v, r[i]));
  };
  const median = (a) => { const s = [...a].sort((p, q) => p - q), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
  for (let it = 0; it < 4; it++) {
    const down = it % 2 === 0, seq = down ? layers.slice(1) : layers.slice(0, -1).reverse(), nb = down ? preds : succs;
    // going down: follow the median parent; going up: centre a parent over the span of its children (tree look)
    const pick = down ? median : (a) => (Math.min(...a) + Math.max(...a)) / 2;
    for (const L of seq) place(L, L.map((v) => { const ns = nb.get(v); return ns.length ? pick(ns.map((u) => cp.get(u))) : cp.get(v); }));
  }
  const pos = new Map();
  layers.forEach((L, li) => L.forEach((v) => pos.set(v, dir === 'down' ? [cp.get(v), mainAt[li]] : [mainAt[li], cp.get(v)])));
  return { pos, layer, back, layers };
}

/** Lays out the selected objects (or every connected object) along their connectors. opts: dir 'down'|'right',
 *  gapMain, gapCross (pt), sides (true: forward connectors between neighbouring layers use bottom→top / right→left). */
CMD.autoLayout = (opts = {}) => {
  const dir = opts.dir === 'right' ? 'right' : 'down';
  // top-level object of every id (connectors may attach to objects inside groups)
  const top = new Map(), topObjs = [];
  for (const L of S.doc.layers) for (const o of L.children) { if (L.locked || !L.visible) continue; topObjs.push(o); M.walk({ layers: [{ visible: true, children: [o] }] }, (x) => { top.set(x.id, o); }); }
  const conns = topObjs.filter(V9.isConn);
  const linked = new Set(); for (const c of conns) for (const k of ['a', 'b']) if (c.conn[k] && top.get(c.conn[k].id)) linked.add(top.get(c.conn[k].id).id);
  const sel = new Set(S.sel);
  let objs = topObjs.filter((o) => !V9.isConn(o) && !isLabel(o) && (sel.size ? sel.has(o.id) : linked.has(o.id)));
  if (objs.length < 2) { toast('Pilih minimal dua objek diagram (atau buat konektor dulu)'); return null; }
  const ids = new Set(objs.map((o) => o.id));
  const edges = [], edgeConn = [];
  for (const c of conns) {
    const a = c.conn.a && top.get(c.conn.a.id), b = c.conn.b && top.get(c.conn.b.id);
    if (a && b && ids.has(a.id) && ids.has(b.id) && a !== b) { edges.push([a.id, b.id]); edgeConn.push(c); }
  }
  const boxes = new Map(objs.map((o) => [o.id, M.objBox(o)]));
  const nodes = objs.map((o) => { const b = boxes.get(o.id); return { id: o.id, w: b[2] - b[0], h: b[3] - b[1], x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 }; });
  const res = layeredLayout(nodes, edges, { dir, gapMain: opts.gapMain, gapCross: opts.gapCross });
  // keep the top-left corner of the selection where it was
  let ob = G.emptyBox(), nb = G.emptyBox();
  for (const n of nodes) {
    ob = G.boxUnion(ob, boxes.get(n.id));
    const [x, y] = res.pos.get(n.id); nb = G.boxUnion(nb, [x - n.w / 2, y - n.h / 2, x + n.w / 2, y + n.h / 2]);
  }
  const ox = ob[0] - nb[0], oy = ob[1] - nb[1];
  for (const o of objs) {
    const b = boxes.get(o.id), [x, y] = res.pos.get(o.id);
    const dx = x + ox - (b[0] + b[2]) / 2, dy = y + oy - (b[1] + b[3]) / 2;
    if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) M.transformObj(o, G.tr(dx, dy));
  }
  // free connector labels the user dragged would now be far away: re-anchor them to the route middle
  if (opts.sides !== false) {
    edgeConn.forEach((c, i) => {
      const [a, b] = edges[i], la = res.layer.get(a), lb = res.layer.get(b);
      const fwd = !res.back.has(i) && lb === la + 1;
      const [sa, sb] = dir === 'down' ? ['b', 't'] : ['r', 'l'];
      if (fwd) { c.conn.a = { ...c.conn.a, side: sa }; c.conn.b = { ...c.conn.b, side: sb }; } else { c.conn.a = { ...c.conn.a, side: 'auto' }; c.conn.b = { ...c.conn.b, side: 'auto' }; }
      c.conn.key = null;
    });
  }
  S.sel = objs.map((o) => o.id);
  M.commit('Tata Letak Otomatis'); emit('selection'); R.request();
  return { layers: res.layers.length, nodes: objs.length, edges: edges.length, back: res.back.size };
};
CMD.autoLayoutDialog = async () => {
  const r = await modal('Tata Letak Otomatis', [
    { key: 'dir', label: 'Arah', type: 'select', value: 'down', options: [['down', 'Ke bawah (pohon / alir)'], ['right', 'Ke kanan']] },
    { key: 'gapMain', label: 'Jarak antar tingkat (mm)', type: 'num', value: 12 },
    { key: 'gapCross', label: 'Jarak antar objek (mm)', type: 'num', value: 8 },
    { key: 'sides', label: 'Konektor maju: sisi bawah → atas', type: 'check', value: true },
  ]);
  if (r) CMD.autoLayout({ dir: r.dir, gapMain: (+r.gapMain || 12) * MM, gapCross: (+r.gapCross || 8) * MM, sides: !!r.sides });
};
