// v0.8: presentations. Artboards are slides (array order = slide order). Each artboard may carry
// notes (speaker notes), transition ('none'|'fade'|'push') and hidden (skipped in the show and the slides PDF).
// Slides panel (thumbnails, reorder, hide, duplicate, notes), full-screen slideshow with keyboard control,
// presenter bar (notes + timer), slides PDF and speaker-notes export.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as IO from './io.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, addPanel, refreshPanels, run } from './ui.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
export const TRANSITIONS = [['none', 'Tanpa'], ['fade', 'Pudar'], ['push', 'Dorong']];
export const SLIDE_16x9 = [1920 * 0.264583 * MM, 1080 * 0.264583 * MM];

const abs = () => S.doc.artboards;
const cur = () => S.abIndex || 0;
const abBox = (a) => [a.x, a.y, a.x + a.w, a.y + a.h];
const center = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const inBox = (p, b) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];

/** Indices of the slides shown in the slideshow / slides PDF (artboard order, hidden skipped). */
export const slideOrder = () => abs().map((_, i) => i).filter((i) => !abs()[i].hidden);

/** Top-level objects (layer children) whose box centre lies on artboard i. */
export function objectsOn(i) {
  const b = abBox(abs()[i]); const out = [];
  for (const l of S.doc.layers) for (const o of l.children) { const ob = M.objBox(o); if (G.boxOk(ob) && inBox(center(ob), b)) out.push({ o, l }); }
  return out;
}

function goTo(i) { S.abIndex = i; CMD.fitArtboard?.(); emit('artboards'); R.request(); }

/** Free spot to the right of every artboard, on the row of artboard `ref`. */
function freeX(ref) { let x = -Infinity; for (const a of abs()) if (a.y < ref.y + ref.h && a.y + a.h > ref.y) x = Math.max(x, a.x + a.w); return x + 20 * MM; }

// ================================================================ slide commands
/** New slide after the current one; same size as the current artboard (16:9 when opts.wide). */
CMD.newSlide = (opts = {}) => {
  const ref = abs()[cur()];
  const [w, hh] = opts.wide ? SLIDE_16x9 : [ref.w, ref.h];
  const ab = { id: M.uid('ab'), name: opts.name || `Slide ${abs().length + 1}`, x: freeX(ref), y: ref.y, w, h: hh, transition: ref.transition || 'none' };
  if (ref.bg) ab.bg = ref.bg;
  const at = cur() + 1;
  abs().splice(at, 0, ab);
  if (opts.title !== false) {
    const size = Math.max(12, hh * 0.075);
    const t = M.makeText(ab.x + w * 0.07, ab.y + hh * 0.12 + size, opts.titleText || 'Judul slide', { size, weight: 700, fill: '#1d1d1f', font: 'Arial' });
    M.addObject(t);
  }
  S.abIndex = at; M.commit('Slide baru'); goTo(at);
  return ab;
};

/** Copies slide i (artboard + its objects) right after it. */
CMD.duplicateSlide = (i = cur()) => {
  const src = abs()[i]; if (!src) return null;
  const items = objectsOn(i);
  const ab = { ...src, id: M.uid('ab'), name: src.name + ' salinan', x: freeX(src) };
  const dx = ab.x - src.x, dy = ab.y - src.y;
  for (const { o, l } of items) { const c = M.cloneObj(o); M.transformObj(c, G.tr(dx, dy)); l.children.push(c); }
  abs().splice(i + 1, 0, ab);
  S.abIndex = i + 1; M.commit('Duplikat slide'); goTo(i + 1);
  return ab;
};

/** Moves slide i by d places in the order (canvas position unchanged). */
CMD.moveSlide = (i = cur(), d = 1) => {
  const j = i + d; if (j < 0 || j >= abs().length || d === 0) return false;
  const [a] = abs().splice(i, 1); abs().splice(j, 0, a);
  if (cur() === i) S.abIndex = j; else if (cur() === j) S.abIndex = i;
  M.commit('Urutan slide'); emit('artboards'); R.request();
  return true;
};

CMD.toggleSlideHidden = (i = cur()) => {
  const a = abs()[i]; if (!a) return;
  if (a.hidden) delete a.hidden; else a.hidden = true;
  M.commit(a.hidden ? 'Sembunyikan slide' : 'Tampilkan slide'); emit('artboards'); R.request();
  return !!a.hidden;
};

CMD.setSlideNotes = (i, text) => { const a = abs()[i ?? cur()]; if (!a) return; if (text) a.notes = String(text); else delete a.notes; M.commit('Catatan slide'); };

CMD.setSlideTransition = (t, { all = false, i } = {}) => {
  const list = all ? abs() : [abs()[i ?? cur()]];
  for (const a of list) if (a) { if (t && t !== 'none') a.transition = t; else delete a.transition; }
  M.commit('Transisi slide'); emit('artboards');
};

/** Makes the document a presentation: every artboard becomes 16:9 (contents kept in place). */
CMD.newPresentation = async (count = 3) => {
  await CMD.newDoc({ w: SLIDE_16x9[0], h: SLIDE_16x9[1], units: 'mm', count: 1 });
  S.doc.artboards[0].name = 'Slide 1';
  M.addObject(M.makeText(S.doc.artboards[0].x + SLIDE_16x9[0] * 0.07, S.doc.artboards[0].y + SLIDE_16x9[1] * 0.45, 'Judul presentasi', { size: SLIDE_16x9[1] * 0.1, weight: 700, fill: '#1d1d1f', font: 'Arial' }));
  M.commit('Presentasi');
  for (let k = 1; k < count; k++) CMD.newSlide({ name: `Slide ${k + 1}` });
  goTo(0);
  return S.doc;
};

// ================================================================ export
CMD.exportSlidesPdf = (opts = {}) => {
  const idx = slideOrder();
  if (!idx.length) { toast('Semua slide disembunyikan'); return null; }
  return CMD.exportPdf({ ...opts, artboards: idx });
};

/** Plain-text speaker notes, one block per (visible) slide. */
export function notesText(all = false) {
  const idx = all ? abs().map((_, i) => i) : slideOrder();
  return idx.map((i, k) => `${k + 1}. ${abs()[i].name}\n${abs()[i].notes || '—'}`).join('\n\n') + '\n';
}
CMD.exportSlideNotes = async (opts = {}) => {
  const text = notesText();
  const data = new TextEncoder().encode(text);
  if (opts.bytesOnly) return data;
  const r = await window.bla.exportFile({ defaultPath: `${S.name || 'Untitled'}-catatan.txt`, filters: [{ name: 'Teks', extensions: ['txt'] }], data });
  if (r && !r.canceled) toast('Catatan pembicara tersimpan');
  return r;
};

// ================================================================ slideshow
export const show = { active: false, pos: 0, order: [], black: '', notes: false, t0: 0, el: null, num: '', cache: new Map(), last: null };

function screenSize() { return { w: window.innerWidth, h: window.innerHeight }; }

function slideCanvas(i) {
  const { w, h: H } = screenSize();
  const key = `${i}:${w}x${H}`;
  if (show.cache.has(key)) return show.cache.get(key);
  const a = abs()[i]; const dpr = window.devicePixelRatio || 1;
  const fit = Math.min(w / a.w, H / a.h);
  const cv = IO.renderArtboard(i, 0.75 * fit * dpr);
  cv.style.width = `${Math.round(a.w * fit)}px`; cv.style.height = `${Math.round(a.h * fit)}px`;
  cv.className = 'ss-slide';
  show.cache.set(key, cv);
  return cv;
}

function fmtTime(ms) { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

function paintBar() {
  const bar = show.el?.querySelector('.ss-bar'); if (!bar) return;
  bar.style.display = show.notes ? '' : 'none';
  if (!show.notes) return;
  const i = show.order[show.pos]; const a = abs()[i]; const nx = abs()[show.order[show.pos + 1]];
  bar.innerHTML = '';
  bar.append(h('div', { class: 'ss-meta' }, h('b', {}, `${show.pos + 1} / ${show.order.length}`), h('span', {}, a.name), h('span', { class: 'ss-time' }, fmtTime(Date.now() - show.t0)), h('span', { class: 'muted' }, nx ? `Berikutnya: ${nx.name}` : 'Slide terakhir')),
    h('div', { class: 'ss-notes' }, a.notes || '(tanpa catatan)'));
}

function paint(dir = 1, animate = true) {
  if (!show.el) return;
  const stage = show.el.querySelector('.ss-stage');
  const i = show.order[show.pos];
  const cv = slideCanvas(i);
  const tr = animate && !S.test ? (abs()[i].transition || 'none') : 'none';
  const old = [...stage.children].filter((c) => c !== cv);
  if (cv.parentNode !== stage) stage.append(cv);
  cv.style.transition = 'none'; cv.style.opacity = '1'; cv.style.transform = '';
  for (const o of old) o.style.transition = 'none';
  if (tr === 'fade') {
    cv.style.opacity = '0'; void cv.offsetWidth;
    cv.style.transition = 'opacity 400ms ease'; cv.style.opacity = '1';
  } else if (tr === 'push') {
    cv.style.transform = `translateX(${dir * 100}vw)`; void cv.offsetWidth;
    cv.style.transition = 'transform 450ms ease'; cv.style.transform = 'translateX(0)';
    for (const o of old) { o.style.transition = 'transform 450ms ease'; o.style.transform = `translateX(${-dir * 100}vw)`; }
  }
  show.curCv = cv;
  const drop = () => old.forEach((o) => { if (o.parentNode === stage && o !== show.curCv) o.remove(); });
  if (tr === 'none') drop(); else setTimeout(drop, 480);
  show.el.querySelector('.ss-cover').style.background = show.black || 'transparent';
  show.el.querySelector('.ss-cover').style.display = show.black ? '' : 'none';
  show.last = i;
  paintBar();
}

export function showGo(pos, animate = true) {
  if (!show.active) return false;
  const p = Math.max(0, Math.min(show.order.length - 1, pos));
  const dir = p >= show.pos ? 1 : -1;
  const moved = p !== show.pos;
  show.pos = p; show.black = '';
  paint(dir, animate && moved);
  return moved;
}
export const showNext = () => { if (show.pos >= show.order.length - 1) { if (show.black !== '#000') { show.black = '#000'; paint(1, false); return true; } CMD.stopSlideshow(); return false; } return showGo(show.pos + 1); };
export const showPrev = () => showGo(show.pos - 1);

/** Key handling while the show runs (capture phase, so the editor never sees the keys). */
export function showKey(e) {
  if (!show.active) return false;
  const k = e.key;
  if (/^\d$/.test(k)) show.num += k;
  else if (k === 'Enter' && show.num) { showGo(Number(show.num) - 1); show.num = ''; }
  else if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n'].includes(k)) { show.num = ''; showNext(); }
  else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p'].includes(k)) { show.num = ''; showPrev(); }
  else if (k === 'Home') showGo(0);
  else if (k === 'End') showGo(show.order.length - 1);
  else if (k === 'b' || k === 'B' || k === '.') { show.black = show.black === '#000' ? '' : '#000'; paint(1, false); }
  else if (k === 'w' || k === 'W' || k === ',') { show.black = show.black === '#fff' ? '' : '#fff'; paint(1, false); }
  else if (k === 's' || k === 'S') { show.notes = !show.notes; paintBar(); }
  else if (k === 'Escape') CMD.stopSlideshow();
  else return true; // swallow everything else
  return true;
}

function onKey(e) { if (!show.active) return; e.preventDefault(); e.stopPropagation(); showKey(e); }
function onFs() { if (show.active && show.wasFull && !document.fullscreenElement) CMD.stopSlideshow(); }
let timer = 0;

/** Starts the slideshow at slide `from` (artboard index; default first visible) . */
CMD.startSlideshow = (from = null) => {
  if (show.active) return show;
  show.order = slideOrder();
  if (!show.order.length) { toast('Tidak ada slide untuk ditayangkan'); return null; }
  let pos = 0;
  if (from != null) { const p = show.order.indexOf(from); pos = p >= 0 ? p : Math.max(0, show.order.findIndex((i) => i > from)); }
  Object.assign(show, { active: true, pos, black: '', num: '', t0: Date.now(), wasFull: false });
  show.cache.clear();
  S.editingText && CMD.commitText?.();
  const el = h('div', { class: 'slideshow', tabindex: '-1' }, h('div', { class: 'ss-stage' }), h('div', { class: 'ss-cover', style: { display: 'none' } }), h('div', { class: 'ss-bar', style: { display: 'none' } }));
  el.addEventListener('mousedown', (e) => { if (e.target.closest('.ss-bar')) return; e.preventDefault(); if (e.button === 0) showNext(); else if (e.button === 2) showPrev(); });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('wheel', (e) => { if (e.deltaY > 0) showNext(); else if (e.deltaY < 0) showPrev(); }, { passive: true });
  let hideT; el.addEventListener('mousemove', () => { el.classList.remove('nocursor'); clearTimeout(hideT); hideT = setTimeout(() => el.classList.add('nocursor'), 1500); });
  document.body.append(el); show.el = el;
  window.addEventListener('keydown', onKey, true);
  document.addEventListener('fullscreenchange', onFs);
  window.addEventListener('resize', onResize);
  timer = setInterval(() => { if (show.notes) { const t = show.el?.querySelector('.ss-time'); if (t) t.textContent = fmtTime(Date.now() - show.t0); } }, 1000);
  if (!S.test && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().then(() => { show.wasFull = true; }).catch(() => {});
  el.focus();
  paint(1, false);
  return show;
};
CMD.startSlideshowCurrent = () => CMD.startSlideshow(cur());

function onResize() { if (!show.active) return; show.cache.clear(); show.el.querySelector('.ss-stage').innerHTML = ''; paint(1, false); }

CMD.stopSlideshow = () => {
  if (!show.active) return false;
  const last = show.last;
  show.active = false;
  window.removeEventListener('keydown', onKey, true);
  document.removeEventListener('fullscreenchange', onFs);
  window.removeEventListener('resize', onResize);
  clearInterval(timer);
  show.el?.remove(); show.el = null; show.cache.clear();
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  if (last != null && abs()[last]) goTo(last);
  return true;
};

// ================================================================ styles
const css = document.createElement('style');
css.textContent = `
.slideshow{position:fixed;inset:0;z-index:9999;background:#000;overflow:hidden;outline:none;user-select:none}
.slideshow.nocursor{cursor:none}
.ss-stage{position:absolute;inset:0}
.ss-slide{position:absolute;left:50%;top:50%;margin:0;translate:-50% -50%;box-shadow:0 0 0 1px #111}
.ss-cover{position:absolute;inset:0}
.ss-bar{position:absolute;left:0;right:0;bottom:0;max-height:34vh;overflow:auto;background:rgba(18,18,20,.92);color:#eee;font:14px/1.45 system-ui,sans-serif;padding:10px 18px;border-top:1px solid #333}
.ss-meta{display:flex;gap:16px;align-items:baseline;margin-bottom:6px;font-size:12px;color:#aaa}
.ss-meta b{color:#fff;font-size:14px}
.ss-time{margin-left:auto;font-variant-numeric:tabular-nums;color:#fff}
.ss-notes{white-space:pre-wrap;font-size:18px}
.slides .srow{display:flex;gap:8px;align-items:center;padding:4px;border-radius:6px;cursor:pointer}
.slides .srow.active{background:var(--accent-soft,rgba(80,130,255,.18))}
.slides .srow.hid canvas{opacity:.35}
.slides .srow canvas{width:96px;flex:none;border:1px solid var(--line,#ccc);background:#fff;border-radius:2px}
.slides .srow .meta{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.slides .srow .meta .nm{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.slides .srow .acts{display:flex;flex-direction:column;gap:1px}
.slides .srow .acts button{border:0;background:none;padding:0 3px;cursor:pointer;color:inherit;font-size:11px;line-height:14px;opacity:.7}
.slides .srow .acts button:hover{opacity:1}
.slides textarea{width:100%;min-height:64px;resize:vertical;font:12px/1.4 system-ui,sans-serif;box-sizing:border-box}
`;
document.head.append(css);

// ================================================================ Slides panel
const thumbW = 96;
export function thumb(i) {
  const a = abs()[i];
  const cv = IO.renderArtboard(i, 0.75 * (thumbW * (window.devicePixelRatio || 1)) / a.w);
  return cv;
}
addPanel({ id: 'slides', title: 'Slide', events: ['doc', 'artboards', 'change'], render(b) {
  if (!S.doc) return;
  const list = h('div', { class: 'slides' });
  let n = 0;
  abs().forEach((a, i) => {
    const num = a.hidden ? '–' : String(++n);
    const btn = (t, title, f) => h('button', { title, onclick: (e) => { e.stopPropagation(); f(); } }, t);
    list.append(h('div', { class: 'srow' + (i === cur() ? ' active' : '') + (a.hidden ? ' hid' : ''), 'data-i': i, onclick: () => goTo(i), ondblclick: () => CMD.startSlideshow(i) },
      h('span', { class: 'muted', style: { width: '16px', textAlign: 'right', fontSize: '11px' } }, num),
      thumb(i),
      h('div', { class: 'meta' }, h('span', { class: 'nm' }, a.name), h('span', { class: 'muted', style: { fontSize: '10px' } }, [a.transition && a.transition !== 'none' ? (TRANSITIONS.find((t) => t[0] === a.transition)?.[1] || '') : '', a.notes ? '✎ catatan' : ''].filter(Boolean).join(' · '))),
      h('div', { class: 'acts' }, btn('▲', 'Naikkan', () => CMD.moveSlide(i, -1)), btn('▼', 'Turunkan', () => CMD.moveSlide(i, 1)), btn(a.hidden ? '◌' : '●', a.hidden ? 'Tampilkan di tayangan' : 'Sembunyikan dari tayangan', () => CMD.toggleSlideHidden(i)))));
  });
  const a = abs()[cur()];
  const tsel = h('select', { class: 'sel grow', onchange: (e) => CMD.setSlideTransition(e.target.value) }, ...TRANSITIONS.map(([v, t]) => h('option', { value: v, selected: (a.transition || 'none') === v }, t)));
  b.append(list,
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => run('newSlide') }, '+ Slide'),
      h('button', { class: 'btn', onclick: () => run('duplicateSlide') }, 'Duplikat'),
      h('button', { class: 'btn', style: { marginLeft: 'auto' }, onclick: () => run('startSlideshow') }, '▶ Tayang')),
    h('div', { class: 'row' }, h('label', {}, 'Transisi'), tsel, h('button', { class: 'btn', title: 'Terapkan ke semua slide', onclick: () => CMD.setSlideTransition(a.transition || 'none', { all: true }) }, 'Semua')),
    h('label', { class: 'muted', style: { fontSize: '11px' } }, `Catatan pembicara — ${a.name}`),
    h('textarea', { class: 'notes', placeholder: 'Catatan untuk slide ini (tampil di layar presenter, tombol S saat tayang)', onchange: (e) => CMD.setSlideNotes(cur(), e.target.value) }, a.notes || ''));
} }, 'artboards');

export { refreshPanels };
