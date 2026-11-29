// v0.2 panels: Pathfinder and Gradient, plus the Offset Path dialog.
import * as G from './geom.js';
import * as M from './model.js';
import { CMD } from './cmd.js';
import { S, on, emit } from './state.js';
import { h, addPanel, modal, currentStyle } from './ui.js';
import { defaultGradient } from './pathfinder.js';

// Small two-square pictograms for the Pathfinder buttons (a = back square, b = front square).
const PF_ICON = {
  unite: '<path d="M3 3h11v5h7v13H8v-5H3z" fill="currentColor"/>',
  minusFront: '<path d="M3 3h11v5H8v8H3z" fill="currentColor"/><rect x="8.5" y="8.5" width="12" height="12" fill="none" stroke="currentColor" stroke-dasharray="2 1.5"/>',
  minusBack: '<path d="M14 8h7v13H8v-5h6z" fill="currentColor"/><rect x="3.5" y="3.5" width="10" height="12" fill="none" stroke="currentColor" stroke-dasharray="2 1.5"/>',
  intersect: '<rect x="3.5" y="3.5" width="10.5" height="12.5" fill="none" stroke="currentColor" stroke-dasharray="2 1.5"/><rect x="8.5" y="8.5" width="12" height="12" fill="none" stroke="currentColor" stroke-dasharray="2 1.5"/><rect x="8" y="8" width="6" height="8" fill="currentColor"/>',
  exclude: '<path d="M3 3h11v5H8v8H3zM14 8h7v13H8v-5h6z" fill="currentColor"/>',
  divide: '<path d="M3 3h11v5H8v8H3z" fill="currentColor" opacity=".55"/><rect x="8" y="8" width="6" height="8" fill="currentColor"/><path d="M14 8h7v13H8v-5h6z" fill="currentColor" opacity=".8"/><path d="M8 8h6v8" stroke="var(--bg,#fff)" fill="none"/>',
  trim: '<path d="M3 3h11v5H8v8H3z" fill="currentColor" opacity=".55"/><rect x="8" y="8" width="13" height="13" fill="currentColor"/>',
  merge: '<path d="M3 3h11v5h7v13H8v-5H3z" fill="currentColor" opacity=".8"/>',
  crop: '<rect x="3.5" y="3.5" width="10.5" height="12.5" fill="none" stroke="currentColor" stroke-dasharray="2 1.5"/><rect x="8" y="8" width="6" height="8" fill="currentColor"/>',
};
const pfBtn = (op, title) => {
  const b = h('button', { class: 'ibtn', title, onclick: () => CMD.pathfinder(op) });
  b.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24">${PF_ICON[op]}</svg>`;
  return b;
};
addPanel({ id: 'pathfinder', title: 'Pathfinder', events: ['selection'], closed: true, render(b) {
  b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Shape Modes'));
  b.append(h('div', { class: 'row' }, pfBtn('unite', 'Unite'), pfBtn('minusFront', 'Minus Front'), pfBtn('minusBack', 'Minus Back'), pfBtn('intersect', 'Intersect'), pfBtn('exclude', 'Exclude')));
  b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Pathfinders'));
  b.append(h('div', { class: 'row' }, pfBtn('divide', 'Divide'), pfBtn('trim', 'Trim'), pfBtn('merge', 'Merge'), pfBtn('crop', 'Crop')));
  b.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => CMD.makeCompound(), title: 'Ctrl+8' }, 'Compound'),
    h('button', { class: 'btn', onclick: () => CMD.makeClip(), title: 'Ctrl+7' }, 'Clip Mask'),
    h('button', { class: 'btn', onclick: () => CMD.offsetPathDialog() }, 'Offset…'),
    h('button', { class: 'btn', onclick: () => CMD.outlineStroke() }, 'Outline Stroke')));
} });

// ---------------------------------------------------------------- Gradient
const gkey = () => (S.focusStroke ? 'stroke' : 'fill');
function curGrad() { const p = M.resolvePaint(currentStyle()[gkey()]); return p && p.g ? p : null; }
const css = (g) => `linear-gradient(90deg, ${g.stops.slice().sort((a, b) => a.o - b.o).map((s) => `${s.a != null && s.a < 1 ? hexA(s.c, s.a) : s.c} ${Math.round(s.o * 100)}%`).join(',')})`;
function hexA(c, a) { const n = parseInt(c.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; }
const num = (v, onChange, w = 46, suffix = '') => {
  const i = h('input', { class: 'txt', style: { width: w + 'px' }, value: String(v), onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') i.blur(); } });
  i.addEventListener('change', () => { const n = Number(String(i.value).replace(',', '.')); if (Number.isFinite(n)) onChange(n); });
  return h('label', { class: 'field' }, i, suffix ? h('span', {}, suffix) : null);
};
addPanel({ id: 'gradient', title: 'Gradient', events: ['selection', 'change', 'style', 'doc'], closed: true, render(b) {
  const g = curGrad();
  const set = (patch) => CMD.setGradient({ ...curGrad(), ...patch });
  const type = h('select', { class: 'sel grow', onkeydown: (e) => e.stopPropagation(), onchange: (e) => {
    const v = e.target.value;
    if (v === 'none') { const c = curGrad(); CMD.setStyle(gkey(), c ? c.stops[c.stops.length - 1].c : '#000000'); } else CMD.applyGradient(v);
  } });
  for (const [v, t] of [['none', 'Tanpa gradien'], ['linear', 'Linear'], ['radial', 'Radial']]) { const o = h('option', { value: v }, t); if ((g ? g.g : 'none') === v) o.selected = true; type.append(o); }
  b.append(h('div', { class: 'row' }, h('label', {}, S.focusStroke ? 'Stroke' : 'Fill'), type));
  if (!g) { b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Pilih objek lalu pilih Linear/Radial, atau pakai Gradient tool (G): drag di atas objek. Alt+drag = radial.')); return; }
  // preview bar: click to add a stop
  const bar = h('div', { style: { height: '16px', borderRadius: '3px', background: css(g), cursor: 'copy', border: '1px solid var(--line,#8884)' }, title: 'Klik untuk tambah stop' });
  bar.addEventListener('click', (e) => {
    const r = bar.getBoundingClientRect(); const o = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const st = g.stops.slice().sort((a, c) => a.o - c.o); const nb = st.findLast((s) => s.o <= o) || st[0];
    set({ stops: [...g.stops, { o: Math.round(o * 1000) / 1000, c: nb.c }] });
  });
  b.append(h('div', { class: 'row' }, bar));
  if (g.g === 'linear') b.append(h('div', { class: 'row' }, h('label', {}, 'Sudut'), num(g.angle || 0, (v) => set({ angle: v }), 50, '°'), h('label', {}, 'Panjang'), num(Math.round((g.len || 1) * 100), (v) => set({ len: Math.max(0.01, v / 100) }), 46, '%')));
  else b.append(h('div', { class: 'row' }, h('label', {}, 'Radius'), num(Math.round((g.r ?? 0.5) * 100), (v) => set({ r: Math.max(0.01, v / 100) }), 46, '%'), h('label', {}, 'Pusat'), num(Math.round((g.cx ?? 0.5) * 100), (v) => set({ cx: v / 100 }), 40, '%'), num(Math.round((g.cy ?? 0.5) * 100), (v) => set({ cy: v / 100 }), 40, '%')));
  g.stops.forEach((s, i) => {
    const col = h('input', { type: 'color', value: s.c, style: { width: '30px', height: '20px', padding: 0, border: 0 }, onchange: (e) => { const st = g.stops.map((x) => ({ ...x })); st[i].c = e.target.value; set({ stops: st }); } });
    b.append(h('div', { class: 'row' }, col,
      num(Math.round(s.o * 100), (v) => { const st = g.stops.map((x) => ({ ...x })); st[i].o = Math.max(0, Math.min(1, v / 100)); set({ stops: st }); }, 40, '%'),
      h('label', {}, 'α'), num(Math.round((s.a ?? 1) * 100), (v) => { const st = g.stops.map((x) => ({ ...x })); st[i].a = Math.max(0, Math.min(1, v / 100)); set({ stops: st }); }, 40, '%'),
      g.stops.length > 2 ? h('button', { class: 'btn', title: 'Hapus stop', onclick: () => set({ stops: g.stops.filter((_, j) => j !== i) }) }, '×') : null));
  });
  b.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => CMD.reverseGradient() }, '⇄ Balik'),
    h('button', { class: 'btn', onclick: () => { const sw = { id: 'sw' + Date.now().toString(36), name: 'Gradien', grad: JSON.parse(JSON.stringify(curGrad())) }; S.doc.swatches.push(sw); M.commit('Swatch gradien'); emit('swatches'); } }, '+ Swatch'),
    h('button', { class: 'btn', onclick: () => CMD.setGradient(defaultGradient('#000000', g.g)) }, 'Reset')));
} });

// ---------------------------------------------------------------- Offset Path dialog
on('ask-offset', async () => {
  const r = await modal('Offset Path', [
    { key: 'd', label: 'Offset', type: 'len', value: S.ui.offsetD ?? 2 * G.PT_PER.mm },
    { key: 'join', label: 'Joins', type: 'select', value: S.ui.offsetJoin || 'miter', options: [['miter', 'Miter'], ['round', 'Round'], ['bevel', 'Bevel']] },
    { key: 'miter', label: 'Miter limit', type: 'num', value: 4 }]);
  if (!r || !Number.isFinite(r.d)) return;
  S.ui.offsetD = r.d; S.ui.offsetJoin = r.join;
  CMD.offsetPath(r.d, r.join, r.miter || 4);
});
