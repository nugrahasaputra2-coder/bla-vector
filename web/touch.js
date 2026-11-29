// BLA Vector web — touch & Apple Pencil layer for iPad. Web build only; the desktop app never loads it.
// It sits in front of the app's own pointer handlers on #cv (capture phase) and:
//   • two fingers: pan + pinch zoom (sent to the app as wheel events, the same path as a trackpad)
//   • two-finger tap: undo, three-finger tap: redo
//   • one finger: draws with the active tool, unless an Apple Pencil has been used, then one finger pans
//   • double tap: dblclick (edit text, enter a group)
// A single finger is held back ~90 ms so a second finger can turn it into a gesture without a stray mark.

const HOLD_MS = 90, TAP_MS = 260, TAP_MOVE = 12;
const passed = new WeakSet();           // synthetic events we let through to the app
let cv = null, pencilSeen = false, fingerPans = false;
const touches = new Map();              // pointerId → {x, y, x0, y0, t0}
let pending = null;                     // held-back single touch: {down, moves, timer}
let drawing = null;                     // pointerId of a finger currently drawing in the app
let gesture = null;                     // {cx, cy, d, t0, n, moved}
let lastTap = null;

const clone = (type, e, extra = {}) => {
  const ev = new PointerEvent(type, {
    bubbles: true, cancelable: true, composed: true, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: true,
    clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    pressure: e.pressure || 0.5, width: e.width, height: e.height, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, ...extra,
  });
  passed.add(ev);
  return ev;
};
const send = (ev) => cv.dispatchEvent(ev);
const wheel = (cx, cy, opts) => { const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, deltaMode: 0, ...opts }); passed.add(ev); cv.dispatchEvent(ev); };
// a panel field left focused would swallow Ctrl+Z, so drop focus first (the canvas has no keyboard of its own on iPad)
const blurField = () => { const a = document.activeElement; if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !window.BLAV?.S?.editingText) a.blur(); };
const key = (k, shift = false) => {
  blurField();
  const C = window.BLAV?.CMD;
  if (k === 'z' && C?.undo && C?.redo) { (shift ? C.redo : C.undo)(); return; }
  window.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: 'Key' + k.toUpperCase(), ctrlKey: true, shiftKey: shift, bubbles: true }));
};
const centroid = () => { let x = 0, y = 0; for (const t of touches.values()) { x += t.x; y += t.y; } const n = touches.size || 1; return [x / n, y / n]; };
const spread = () => { const a = [...touches.values()]; if (a.length < 2) return 0; return Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); };
const usePan = () => pencilSeen || fingerPans;

function startGesture() {
  if (pending) { clearTimeout(pending.timer); pending = null; }
  if (drawing != null) { const t = touches.get(drawing); send(clone('pointerup', { pointerId: drawing, pointerType: 'touch', clientX: t?.x || 0, clientY: t?.y || 0 })); drawing = null; }
  const [cx, cy] = centroid();
  gesture = { cx, cy, d: spread(), t0: gesture?.t0 || performance.now(), n: Math.max(gesture?.n || 0, touches.size), moved: gesture?.moved || false };
}
function moveGesture() {
  const [cx, cy] = centroid(), d = spread();
  const dx = cx - gesture.cx, dy = cy - gesture.cy;
  if (Math.abs(dx) + Math.abs(dy) > 0.5) wheel(cx, cy, { deltaX: -dx, deltaY: -dy });
  if (gesture.d > 0 && d > 0 && touches.size >= 2) {
    const f = d / gesture.d;
    if (Math.abs(f - 1) > 0.002) wheel(cx, cy, { ctrlKey: true, deltaY: -Math.log(f) / Math.log(1.0015) });
  }
  for (const t of touches.values()) if (Math.hypot(t.x - t.x0, t.y - t.y0) > TAP_MOVE) gesture.moved = true;
  gesture.cx = cx; gesture.cy = cy; gesture.d = d;
}
function flushPending() {
  if (!pending) return;
  const p = pending; pending = null; clearTimeout(p.timer);
  drawing = p.down.pointerId;
  send(clone('pointerdown', p.down));
  if (p.last) send(clone('pointermove', p.last));
}

function onDown(e) {
  if (passed.has(e) || e.target !== cv) return;
  if (e.pointerType === 'pen') { blurField(); if (!pencilSeen) { pencilSeen = true; document.documentElement.classList.add('bla-pencil'); } return; }
  if (e.pointerType !== 'touch') return;
  e.stopImmediatePropagation(); e.preventDefault();
  blurField();
  try { cv.setPointerCapture(e.pointerId); } catch { /* */ }
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now() });
  document.documentElement.classList.add('bla-touch');
  if (touches.size >= 2 || gesture) { startGesture(); return; }
  if (usePan()) { startGesture(); return; }
  pending = { down: e, last: null, timer: setTimeout(flushPending, HOLD_MS) };
}
function onMove(e) {
  if (passed.has(e) || e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
  e.stopImmediatePropagation(); e.preventDefault();
  const t = touches.get(e.pointerId); t.x = e.clientX; t.y = e.clientY;
  if (gesture) { moveGesture(); return; }
  if (pending) { pending.last = e; if (Math.hypot(t.x - t.x0, t.y - t.y0) > TAP_MOVE) flushPending(); return; }
  if (drawing === e.pointerId) send(clone('pointermove', e));
}
function onUp(e) {
  if (passed.has(e) || e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
  e.stopImmediatePropagation(); e.preventDefault();
  const t = touches.get(e.pointerId);
  touches.delete(e.pointerId);
  if (gesture) {
    if (!touches.size) {
      const quick = performance.now() - gesture.t0 < TAP_MS * 1.5 && !gesture.moved;
      if (quick && gesture.n === 2) key('z');
      else if (quick && gesture.n >= 3) key('z', true);
      else if (quick && gesture.n === 1 && usePan()) tapSelect(e, t);
      gesture = null;
    } else { const [cx, cy] = centroid(); gesture.cx = cx; gesture.cy = cy; gesture.d = spread(); }
    return;
  }
  if (pending) flushPending();
  if (drawing === e.pointerId) {
    send(clone(e.type === 'pointercancel' ? 'pointercancel' : 'pointerup', e));
    drawing = null;
    const now = performance.now();
    if (now - t.t0 < TAP_MS && Math.hypot(t.x - t.x0, t.y - t.y0) < TAP_MOVE) {
      if (lastTap && now - lastTap.t < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24) {
        cv.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
        lastTap = null;
      } else lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
  }
}
// with the Pencil in use, a quick one-finger tap still selects (tap = down+up through the app's tool)
function tapSelect(e, t) {
  const ev = { pointerId: e.pointerId, pointerType: 'touch', clientX: t.x0, clientY: t.y0 };
  send(clone('pointerdown', ev)); send(clone('pointerup', ev));
}

function toolbar() {
  const bar = document.createElement('div');
  bar.className = 'bla-touchbar';
  const btn = (txt, title, fn) => { const b = document.createElement('button'); b.textContent = txt; b.title = title; b.addEventListener('click', (ev) => { ev.preventDefault(); fn(b); }); bar.append(b); return b; };
  btn('↶', 'Undo (atau ketuk dua jari)', () => key('z'));
  btn('↷', 'Redo (atau ketuk tiga jari)', () => key('z', true));
  btn('✋', 'Jari untuk menggeser layar (Pencil tetap menggambar)', (b) => { fingerPans = !fingerPans; b.classList.toggle('on', fingerPans); });
  btn('☰', 'Tampilkan / sembunyikan panel', () => { document.documentElement.classList.toggle('panels-open'); window.dispatchEvent(new Event('resize')); });
  document.body.append(bar);
}

function init() {
  cv = document.getElementById('cv');
  if (!cv) { requestAnimationFrame(init); return; }
  // listen on the parent in the capture phase so these run before the app's own handlers on #cv
  const host = cv.parentElement || window;
  for (const [t, fn] of [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onUp]]) host.addEventListener(t, fn, { capture: true, passive: false });
  // Safari: stop the page itself from scrolling / zooming under the canvas
  cv.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  toolbar();
  if (matchMedia('(pointer: coarse)').matches) document.documentElement.classList.add('bla-touch');
}
init();
window.blaTouch = { get pencilSeen() { return pencilSeen; }, get fingerPans() { return fingerPans; }, set fingerPans(v) { fingerPans = !!v; } };
