// v0.3 panels: Appearance, Symbols, Graphic Styles, Type on a Path options.
import * as M from './model.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, addPanel, modal, PANELS } from './ui.js';
import { FX_LABEL } from './v04.js';
import { SYMBOL_LIB, symbolThumb, BUILTIN_GSTYLES, styleThumb } from './v03.js';

CMD.showPanel = (id) => {
  const p = PANELS.find((x) => x.id === id); if (!p || !p.el) return;
  if (p.el.classList.contains('closed')) CMD.__panel(id); else p.el.scrollIntoView({ block: 'nearest' });
};
CMD.newSymbolDialog = async () => {
  if (!M.selected().length) { emit('toast', 'Pilih objek untuk dijadikan simbol'); return; }
  const r = await modal('New Symbol', [{ key: 'name', label: 'Nama', type: 'text', value: `Simbol ${S.doc.symbols.length + 1}` }]);
  if (r) CMD.defineSymbol(r.name);
};
CMD.saveGraphicStyleDialog = async () => {
  if (!M.selected().length) { emit('toast', 'Pilih objek sumber gaya'); return; }
  const r = await modal('Graphic Style', [{ key: 'name', label: 'Nama', type: 'text', value: `Gaya ${(S.doc.gstyles || []).length + 1}` }]);
  if (r) CMD.saveGraphicStyle(r.name);
};

const stop = (e) => e.stopPropagation();
const num = (v, onChange, w = 44) => {
  const i = h('input', { class: 'txt', style: { width: w + 'px' }, value: String(v), onkeydown: (e) => { stop(e); if (e.key === 'Enter') i.blur(); } });
  i.addEventListener('change', () => { const n = Number(String(i.value).replace(',', '.')); if (Number.isFinite(n)) onChange(n); });
  return i;
};

// ---------------------------------------------------------------- Appearance
addPanel({ id: 'appear', title: 'Appearance', events: ['selection', 'change', 'doc'], closed: true, render(b) {
  const o = M.leaves(M.selected(), (x) => x.type === 'path' || x.type === 'text')[0];
  if (!o) { b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Pilih path atau teks. Tambah fill/stroke ekstra: halo putih di bawah label, garis ganda, bayangan warna.')); return; }
  const ex = o.extra || [];
  const row = (e, i) => {
    const col = h('input', { type: 'color', value: typeof e.paint === 'string' ? e.paint : '#000000', style: { width: '26px', height: '20px', padding: 0, border: 0 }, onchange: (ev) => CMD.setAppearance(i, { paint: ev.target.value }) });
    const pos = h('select', { class: 'sel', onkeydown: stop, onchange: (ev) => CMD.setAppearance(i, { pos: ev.target.value }) });
    for (const [v, t] of [['bottom', 'Bawah'], ['middle', 'Tengah'], ['top', 'Atas']]) { const op = h('option', { value: v }, t); if ((e.pos || 'middle') === v) op.selected = true; pos.append(op); }
    return h('div', { class: 'row' },
      h('input', { type: 'checkbox', checked: !e.off, title: 'Tampil', onchange: (ev) => CMD.setAppearance(i, { off: !ev.target.checked }) }),
      h('span', { style: { width: '38px', fontSize: '11px' } }, e.kind === 'fill' ? 'Fill' : 'Stroke'), col,
      e.kind === 'stroke' ? num(e.sw ?? 1, (v) => CMD.setAppearance(i, { sw: Math.max(0, v) }), 36) : null,
      num(Math.round((e.opacity ?? 1) * 100), (v) => CMD.setAppearance(i, { opacity: Math.max(0, Math.min(1, v / 100)) }), 34), h('span', { class: 'muted' }, '%'),
      pos, h('button', { class: 'btn', title: 'Hapus', onclick: () => CMD.removeAppearance(i) }, '×'));
  };
  b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, `${o.type === 'text' ? 'Teks' : 'Path'}: fill + stroke utama, ditambah ${ex.length} ekstra`));
  ex.forEach((e, i) => b.append(row(e, i)));
  b.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => CMD.addAppearance('fill') }, '+ Fill'),
    h('button', { class: 'btn', onclick: () => CMD.addAppearance('stroke') }, '+ Stroke'),
    ex.length ? h('button', { class: 'btn', onclick: () => CMD.clearAppearance() }, 'Bersihkan') : null));
  const fx = o.effects || [];
  b.append(h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '6px' } }, 'Efek (' + fx.length + ')'));
  fx.forEach((e, i) => b.append(h('div', { class: 'row' },
    h('input', { type: 'checkbox', checked: !e.off, title: 'Tampil', onchange: (ev) => CMD.setEffect(i, { off: !ev.target.checked }) }),
    h('span', { style: { flex: 1, fontSize: '11px', cursor: 'pointer' }, title: 'Klik untuk ubah', onclick: () => CMD.effectDialog(e.type, i) }, FX_LABEL[e.type] || e.type),
    h('button', { class: 'btn', title: 'Naik', onclick: () => CMD.moveEffect(i, -1) }, '↑'),
    h('button', { class: 'btn', title: 'Hapus', onclick: () => CMD.removeEffect(i) }, '×'))));
  const add = h('select', { class: 'sel', onkeydown: stop, onchange: (ev) => { const t = ev.target.value; ev.target.value = ''; if (t) CMD.effectDialog(t); } });
  add.append(h('option', { value: '' }, '+ Efek…'));
  for (const [k, l] of Object.entries(FX_LABEL)) add.append(h('option', { value: k }, l));
  b.append(h('div', { class: 'row' }, add, fx.length ? h('button', { class: 'btn', onclick: () => CMD.expandAppearance() }, 'Expand') : null));
} });

// ---------------------------------------------------------------- Symbols
const grid = () => h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(44px, 1fr))', gap: '4px' } });
const tile = (cv, title, onclick) => {
  cv.style.width = cv.style.height = '40px';
  return h('button', { class: 'ibtn', title, style: { width: '44px', height: '44px', padding: '1px', background: '#fff' }, onclick }, cv);
};
addPanel({ id: 'symbols', title: 'Symbols', events: ['symbols', 'doc', 'selection'], closed: true, render(b) {
  b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Dokumen (klik = taruh, ubah satu → semua instance ikut)'));
  const g1 = grid();
  for (const d of S.doc.symbols) {
    const t = tile(symbolThumb(d.children), d.name, () => CMD.placeSymbol(d.id));
    t.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      const r = await modal('Simbol: ' + d.name, [{ key: 'name', label: 'Nama', type: 'text', value: d.name }, { key: 'act', label: 'Aksi', type: 'select', value: 'rename', options: [['rename', 'Ganti nama'], ['redefine', 'Redefine dari seleksi'], ['delete', 'Hapus (instance diurai)']] }]);
      if (!r) return;
      if (r.act === 'rename') CMD.renameSymbol(d.id, r.name); else if (r.act === 'redefine') CMD.redefineSymbol(d.id); else CMD.deleteSymbol(d.id);
    });
    g1.append(t);
  }
  if (!S.doc.symbols.length) b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Belum ada. Seleksi objek → F8.'));
  else b.append(g1);
  b.append(h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '6px' } }, 'Pustaka BLA'));
  const g2 = grid();
  for (const [k, L] of Object.entries(SYMBOL_LIB)) g2.append(tile(symbolThumb(L.make()), L.name, () => CMD.placeSymbol('lib-' + k)));
  b.append(g2);
  b.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => CMD.newSymbolDialog(), title: 'F8' }, '+ Simbol'),
    h('button', { class: 'btn', onclick: () => CMD.breakSymbolLink() }, 'Break Link')));
} });

// ---------------------------------------------------------------- Graphic Styles
addPanel({ id: 'gstyles', title: 'Graphic Styles', events: ['gstyles', 'doc'], closed: true, render(b) {
  const g = grid();
  for (const s of [...BUILTIN_GSTYLES, ...(S.doc.gstyles || [])]) {
    const t = tile(styleThumb(s.style, 20), s.name, () => CMD.applyGraphicStyle(s.id));
    if (!s.id.startsWith('gs-')) t.addEventListener('contextmenu', (e) => { e.preventDefault(); CMD.deleteGraphicStyle(s.id); });
    g.append(t);
  }
  b.append(g);
  b.append(h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => CMD.saveGraphicStyleDialog() }, '+ Simpan gaya dari seleksi')));
  b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Klik = terapkan. Klik kanan gaya sendiri = hapus.'));
} });

// ---------------------------------------------------------------- Type on a Path options
addPanel({ id: 'typepath', title: 'Type on a Path', events: ['selection', 'change'], closed: true, render(b) {
  const t = M.leaves(M.selected(), (o) => o.type === 'text' && o.onPath)[0];
  if (!t) { b.append(h('div', { class: 'muted', style: { fontSize: '11px' } }, 'Pilih path (+ teks) lalu Type › Type on a Path.'), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => CMD.typeOnPath() }, 'Type on a Path'))); return; }
  const al = h('select', { class: 'sel', onkeydown: stop, onchange: (e) => { t.align = e.target.value; M.commit('Align'); emit('change'); emit('selection'); } });
  for (const [v, l] of [['left', 'Awal'], ['center', 'Tengah'], ['right', 'Akhir']]) { const op = h('option', { value: v }, l); if ((t.align || 'left') === v) op.selected = true; al.append(op); }
  b.append(h('div', { class: 'row' }, h('label', {}, 'Posisi'), al));
  b.append(h('div', { class: 'row' }, h('label', {}, 'Offset'), num(Math.round((t.onPath.offset || 0) * 100) / 100, (v) => CMD.setTypePath({ offset: v }), 50), h('label', {}, 'Geser'), num(t.onPath.shift || 0, (v) => CMD.setTypePath({ shift: v }), 40)));
  b.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => CMD.flipTypePath() }, '⇅ Flip'),
    h('button', { class: 'btn', onclick: () => CMD.releaseTypePath() }, 'Release'),
    h('button', { class: 'btn', onclick: () => CMD.createOutlines() }, 'Outline')));
} });
