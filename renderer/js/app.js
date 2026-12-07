// Boot, pointer/keyboard input, shortcuts, drag-drop and the bridge entry point.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as T from './tools.js';
import * as IO from './io.js';
import * as UI from './ui.js';
import * as SVG from './svg.js';
import * as PF from './pathfinder.js';
import './panels2.js';
import * as V3 from './v03.js';
import './panels3.js';
import * as V4 from './v04.js';
import * as V5 from './v05.js';
import * as V6 from './v06.js';
import * as V7 from './v07.js';
import * as V8 from './v08.js';
import * as V9 from './v09.js';
import * as V10 from './v10.js';
import * as V11 from './v11.js';
import * as V12 from './v12.js';
import * as V13 from './v13.js';
import * as V14 from './v14.js';
import * as V15 from './v15.js';
import * as V16 from './v16.js';
import * as V17 from './v17.js';
import * as V18 from './v18.js';
import * as V19 from './v19.js';
import * as V20 from './v20.js';
import * as V21 from './v21.js';
import * as V22 from './v22.js';
import * as V23 from './v23.js';
import * as V24 from './v24.js';
import * as V25 from './v25.js';
import * as V26 from './v26.js';
import * as V27 from './v27.js';
import * as V28 from './v28.js';
import * as V29 from './v29.js';
import { CMD, confirmDiscard, openResult, placeImageBytes } from './cmd.js';
import { S, on, emit } from './state.js';

const cv = document.getElementById('cv');
const wrap = document.getElementById('canvas-wrap');
const plugins = []; // later versions register modules here (see register())

/** Extension point for later versions: register({ init(ctx) }) */
export function register(mod) { plugins.push(mod); if (booted) mod.init?.(ctx()); }
const ctx = () => ({ S, M, G, R, T, IO, UI, CMD, on, emit });
let booted = false;

// ---------------------------------------------------------------- pointer
let held = false, tempTool = null, spaceDown = false, lastDown = 0;
const spOf = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
function trackMouse(sp) { S.mouse.x = sp[0]; S.mouse.y = sp[1]; const [dx, dy] = R.toDoc(sp[0], sp[1]); S.mouse.dx = dx; S.mouse.dy = dy; UI.updatePos(); return [dx, dy]; }
const tool = () => T.TOOLS[S.tool];

cv.addEventListener('pointerdown', (e) => {
  if (!S.doc) return;
  if (document.activeElement && document.activeElement !== document.body && document.activeElement.classList?.contains('text-edit') === false) document.activeElement.blur?.();
  const sp = spOf(e), p = trackMouse(sp);
  if (e.button === 1 || (spaceDown && e.button === 0)) { e.preventDefault(); tempTool ||= S.tool; if (S.tool !== 'hand') T.setTool('hand'); }
  else if (e.button !== 0) return;
  cv.setPointerCapture(e.pointerId);
  held = true;
  try { tool()?.down?.(e, p, sp); } catch (err) { console.error(err); }
  R.request();
});
cv.addEventListener('pointermove', (e) => {
  if (!S.doc) return;
  const sp = spOf(e), p = trackMouse(sp);
  try { tool()?.move?.(e, p, held, sp); } catch (err) { console.error(err); }
  if (S.ui.rulers) R.request();
});
const finish = (e) => {
  if (!held) return;
  held = false;
  const sp = spOf(e), p = trackMouse(sp);
  try { tool()?.up?.(e, p, sp); } catch (err) { console.error(err); }
  if (tempTool && !spaceDown) { const t = tempTool; tempTool = null; T.setTool(t); }
  R.request();
};
cv.addEventListener('pointerup', finish);
cv.addEventListener('pointercancel', finish);
cv.addEventListener('dblclick', (e) => { const sp = spOf(e); try { tool()?.dbl?.(e, trackMouse(sp), sp); } catch (err) { console.error(err); } R.request(); });
cv.addEventListener('pointerleave', () => { S.hover = null; R.request(); });
cv.addEventListener('contextmenu', (e) => e.preventDefault());
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  const sp = spOf(e);
  if (e.ctrlKey || e.altKey) T.zoomAt(sp[0], sp[1], S.view.z * Math.pow(1.0015, -e.deltaY * (e.deltaMode ? 30 : 1)));
  else {
    const dx = e.shiftKey ? e.deltaY : e.deltaX, dy = e.shiftKey ? 0 : e.deltaY;
    S.view.x -= dx; S.view.y -= dy; emit('view'); R.request();
  }
}, { passive: false });
void lastDown;

// ---------------------------------------------------------------- keyboard
const typing = () => { const a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable); };
/** Ctrl shortcuts: key string (with modifiers) → [cmd, ...args] */
export const SHORTCUTS = {
  'ctrl+n': ['newDoc'], 'ctrl+o': ['open'], 'ctrl+s': ['save'], 'ctrl+shift+s': ['saveAs'], 'ctrl+shift+p': ['place'],
  'ctrl+alt+e': ['exportPng'], 'ctrl+alt+s': ['exportSvg'],
  'ctrl+z': ['undo'], 'ctrl+shift+z': ['redo'], 'ctrl+y': ['toggleOutline'],
  'ctrl+c': ['copy'], 'ctrl+x': ['cut'], 'ctrl+v': ['paste'], 'ctrl+f': ['pasteInFront'], 'ctrl+b': ['pasteInBack'], 'ctrl+shift+v': ['pasteInPlace'], 'ctrl+j': ['duplicate'],
  'ctrl+a': ['selectAll'], 'ctrl+alt+a': ['selectArtboard'], 'ctrl+shift+a': ['deselect'],
  'ctrl+g': ['group'], 'ctrl+shift+g': ['ungroup'], 'ctrl+d': ['transformAgain'],
  'ctrl+]': ['arrange', 'forward'], 'ctrl+[': ['arrange', 'backward'], 'ctrl+shift+]': ['arrange', 'front'], 'ctrl+shift+[': ['arrange', 'back'],
  'ctrl+2': ['lock'], 'ctrl+alt+2': ['unlockAll'], 'ctrl+3': ['hide'], 'ctrl+alt+3': ['showAll'],
  'ctrl+r': ['toggleRulers'], "ctrl+'": ['toggleGrid'], "ctrl+shift+'": ['toggleSnapGrid'], "ctrl+alt+'": ['toggleSnapPoint'], 'ctrl+u': ['toggleSmart'],
  'ctrl+=': ['zoomIn'], 'ctrl++': ['zoomIn'], 'ctrl+-': ['zoomOut'], 'ctrl+0': ['fitArtboard'], 'ctrl+alt+0': ['fitAll'], 'ctrl+1': ['actualSize'],
  'ctrl+shift+o': ['createOutlines'], 'ctrl+8': ['makeCompound'], 'ctrl+alt+shift+8': ['releaseCompound'], 'ctrl+7': ['makeClip'], 'ctrl+alt+7': ['releaseClip'], 'shift+x': ['swapFillStroke'], 'd': ['defaultFillStroke'], '/': ['noneFocused'], 'x': ['__toggleFocus'], f1: ['shortcuts'], f5: ['startSlideshow'], 'ctrl+f5': ['startSlideshowCurrent'], f8: ['newSymbolDialog'],
  'ctrl+alt+p': ['exportPdf'], 'ctrl+alt+shift+p': ['exportPrintPdfDialog'], 'ctrl+alt+b': ['makeBlend'], 'ctrl+alt+shift+b': ['releaseBlend'],
};
CMD.__toggleFocus = () => { S.focusStroke = !S.focusStroke; emit('style'); };
function keyName(e) {
  let k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  // Map shifted symbols back (Shift+] arrives as "}")
  const shiftMap = { '}': ']', '{': '[', '"': "'", '+': '=', '_': '-', '@': '2', '#': '3', ')': '0', '!': '1' };
  if (e.shiftKey && shiftMap[k] && (e.ctrlKey || e.metaKey)) k = shiftMap[k];
  if ((e.ctrlKey || e.metaKey) && /^Digit\d$/.test(e.code)) k = e.code.slice(5);
  return `${e.ctrlKey || e.metaKey ? 'ctrl+' : ''}${e.altKey ? 'alt+' : ''}${e.shiftKey && (e.ctrlKey || e.metaKey || e.altKey || e.key.length === 1) ? 'shift+' : ''}${k}`;
}
export function handleKey(e) {
  if (S.editingText || typing()) return false;
  if (document.querySelector('.modal-bg')) return false;
  if (e.key === ' ' && !spaceDown) { spaceDown = true; if (!held && S.tool !== 'hand') { tempTool = S.tool; T.setTool('hand'); } e.preventDefault(); return true; }
  // the active tool gets first chance (Enter/Esc for pen, arrows for shapes, Delete for artboards …)
  if (tool()?.key?.(e)) { e.preventDefault(); R.request(); return true; }
  const k = keyName(e);
  const sc = SHORTCUTS[k];
  if (sc) { e.preventDefault(); UI.run(...sc); return true; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); UI.run('delete'); return true; }
  if (e.key === 'Escape') { if (S.nodes.length) S.nodes = []; else if (S.sel.length) S.sel = []; S.overlay = {}; emit('selection'); R.request(); return true; }
  if (e.key.startsWith('Arrow') && !e.ctrlKey) {
    e.preventDefault();
    const st = (e.shiftKey ? 10 : 1) * (S.settings.nudge || 1) * (S.doc.units === 'mm' ? G.PT_PER.mm : 1);
    const d = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
    UI.run('nudge', d[0], d[1]); return true;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    const tk = T.TOOL_KEYS[e.key]; // shifted letters arrive uppercase (Shift+C → 'C')
    if (tk) { T.setTool(tk); return true; }
  }
  return false;
}
window.addEventListener('keydown', (e) => { handleKey(e); });
window.addEventListener('keyup', (e) => {
  if (e.key === ' ' && spaceDown) { spaceDown = false; if (tempTool && !held) { const t = tempTool; tempTool = null; T.setTool(t); } }
  if (!S.editingText && !typing()) tool()?.keyup?.(e);
});
window.addEventListener('blur', () => { spaceDown = false; });

// ---------------------------------------------------------------- drag & drop, paste images
wrap.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
wrap.addEventListener('drop', async (e) => {
  e.preventDefault();
  const sp = spOf(e), at = R.toDoc(sp[0], sp[1]);
  for (const f of e.dataTransfer.files) {
    const path = window.bla.pathForFile(f);
    if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name)) await placeImageBytes(new Uint8Array(await f.arrayBuffer()), path || f.name, at);
    else if (path) await openResult(await window.bla.openPath(path));
  }
});
window.addEventListener('paste', async (e) => {
  if (typing() || S.editingText) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (!item) return;
  e.preventDefault();
  const f = item.getAsFile();
  await placeImageBytes(new Uint8Array(await f.arrayBuffer()), 'clipboard.' + (item.type.split('/')[1] || 'png'));
});

// ---------------------------------------------------------------- extra commands
CMD.about = () => UI.modal(`BLA Vector ${S.version}`, [{ key: 'i', label: 'Aplikasi vektor BLA — diagram & presentasi', type: 'text', value: '.blav · SVG · PNG' }]);
CMD.shortcuts = () => {
  const lines = Object.entries(SHORTCUTS).map(([k, v]) => `${k.toUpperCase()}  ${v[0]}${v[1] ? ' ' + v[1] : ''}`).join('\n');
  const tl = Object.entries(T.TOOL_KEYS).map(([k, v]) => `${k === k.toUpperCase() && /[A-Z]/.test(k) ? 'Shift+' + k : k.toUpperCase()}  ${v}`).join('\n');
  const bg = UI.h('div', { class: 'modal-bg', onmousedown: (e) => { if (e.target === bg) bg.remove(); } },
    UI.h('div', { class: 'modal', style: { maxWidth: '640px' } }, UI.h('h2', {}, 'Shortcut'),
      UI.h('div', { class: 'mbody', style: { flexDirection: 'row', gap: '24px', maxHeight: '70vh', overflow: 'auto' } },
        UI.h('pre', { style: { margin: 0, fontSize: '11px' } }, tl), UI.h('pre', { style: { margin: 0, fontSize: '11px' } }, lines)),
      UI.h('div', { class: 'mfoot' }, UI.h('button', { class: 'btn primary', onclick: () => bg.remove() }, 'Tutup'))));
  document.body.append(bg);
};

// ---------------------------------------------------------------- bridge / test API
const A = {
  bridgeStatus: () => ({ name: S.name, path: S.path, dirty: S.dirty, version: S.version, artboards: S.doc.artboards.length, layers: S.doc.layers.length, objects: S.doc.layers.reduce((n, l) => n + l.children.length, 0), sel: S.sel.length, tool: S.tool }),
  bridgeArtboardPng: async (index = 0, scale = 1) => IO.artboardPng(index, scale),
  /** Simulates a pointer gesture in doc coordinates: pts = [[x,y], …] (down at first, up at last). */
  async drag(pts, mods = {}) {
    const ev = (sp) => ({ shiftKey: !!mods.shift, altKey: !!mods.alt, ctrlKey: !!mods.ctrl, button: 0, preventDefault() {}, detail: 1, clientX: sp[0], clientY: sp[1] });
    const sps = pts.map((p) => R.toScreen(p[0], p[1]));
    const t = tool();
    trackMouse(sps[0]); held = true; t.down?.(ev(sps[0]), pts[0], sps[0]);
    for (let i = 1; i < pts.length; i++) { trackMouse(sps[i]); t.move?.(ev(sps[i]), pts[i], true, sps[i]); }
    const last = pts.length - 1; held = false; t.up?.(ev(sps[last]), pts[last], sps[last]);
    R.request();
  },
  click(p, mods = {}) { return A.drag([p, p], mods); },
  dbl(p) { const sp = R.toScreen(p[0], p[1]); tool()?.dbl?.({ preventDefault() {}, shiftKey: false, altKey: false }, p, sp); },
  key(key, mods = {}) { return handleKey({ key, code: '', shiftKey: !!mods.shift, altKey: !!mods.alt, ctrlKey: !!mods.ctrl, metaKey: false, preventDefault() {} }); },
  wait: (ms = 50) => new Promise((r) => setTimeout(r, ms)),
  frame: () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
};
/** Runs one bridge eval. Whatever it changes in the document becomes ONE undo step ("Bridge"). */
async function bridgeRun(fn) {
  const n0 = S.undo.length, base = S.last;
  const finish = () => {
    M.commit('Bridge'); // records any uncommitted remainder and makes S.last current
    if (S.undo.length > n0 + 1) { const first = S.undo[n0]; S.undo.length = n0; S.undo.push({ ...first, s: base, label: 'Bridge' }); emit('change', { label: 'Bridge' }); }
    else if (S.undo.length === n0 + 1) S.undo[n0].label = 'Bridge';
    R.request();
  };
  try { const result = await fn({ S, M, G, A, R, T, IO, UI, CMD, V5, V6, V7, V8, V9, V10, V11, V12, V13, V14, V15, V16, V17, V18, V19, V20, V21, V22, V23, V24, V25, V26, V27, V28, V29, wait: A.wait }); finish(); return { ok: true, result }; }
  catch (e) { try { finish(); } catch { /* */ } return { ok: false, error: String(e?.stack || e) }; }
}
window.BLAV = { bridgeRun, S, M, G, A, CMD, T, IO, R, UI, SVG, PF, V3, V4, V5, V6, V7, V8, V9, V10, V11, V12, V13, V14, V15, V16, V17, V18, V19, V20, V21, V22, V23, V24, V25, V26, V27, V28, V29, register, emit, on };

// ---------------------------------------------------------------- boot
async function boot() {
  try { S.settings = (await window.bla.settings()) || {}; } catch { S.settings = {}; }
  if (S.settings.ui && !S.test) Object.assign(S.ui, S.settings.ui);
  document.documentElement.dataset.theme = S.ui.theme || 'dark';
  try { S.version = (await window.bla.version()) || S.version; } catch { /* */ }
  R.init(cv);
  IO.loadDoc(M.newDoc({ units: S.ui.units || 'mm' }), null, 'Untitled-1');
  UI.initUi();
  on('ui', () => { document.documentElement.dataset.theme = S.ui.theme || 'dark'; R.request(); });
  on('doc', () => R.request());
  on('selection', () => R.request());
  requestAnimationFrame(() => CMD.fitArtboard());
  for (const p of plugins) p.init?.(ctx());
  booted = true;
  if (!S.test) UI.loadFonts();
  window.bla.onOpenFile(async (p) => openResult(await window.bla.openPath(p)));
  window.bla.onCloseRequest(async () => { if (await confirmDiscard()) window.bla.closeNow(); else window.bla.closeCancelled?.(); });
  try { const pend = await window.bla.pendingOpen(); for (const p of pend || []) await openResult(await window.bla.openPath(p)); } catch { /* */ }
  UI.updateTitle();
  emit('booted');
  V6.afterBoot();
}
boot().catch((e) => { console.error(e); document.body.append(Object.assign(document.createElement('pre'), { textContent: 'Boot error: ' + e.stack, style: 'position:fixed;left:10px;top:60px;color:#f66;z-index:99' })); });
