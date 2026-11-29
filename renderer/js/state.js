// Shared application state and a tiny event bus.
export const S = {
  doc: null,          // the open document (see model.js)
  path: null,         // file path of the open .blav (null = never saved)
  name: 'Untitled-1',
  dirty: false,
  sel: [],            // selected object ids (top-level selection units)
  nodes: [],          // direct-selected anchors: [{ id, si, ni }]
  tool: 'select',
  prevTool: null,
  view: { x: 40, y: 40, z: 1 },   // screen = doc * z + (x, y)  (CSS px)
  layer: null,        // active layer id
  style: { fill: '#ffffff', stroke: '#1d1d1f', sw: 1 }, // default style for new objects
  focusStroke: false, // fill/stroke box: which one is in front
  undo: [], redo: [], last: null,
  ui: { outline: false, smart: true, rulers: true, grid: false, snapGrid: false, snapPoint: true, gridStep: 10, theme: 'dark', units: 'mm', previewBounds: false, scaleStrokes: false },
  clipboard: null,
  hover: null,        // hovered object id
  overlay: {},        // tool overlays (marquee, pen preview, guides …)
  mouse: { x: 0, y: 0, dx: 0, dy: 0 },
  editingText: null,
  settings: {},
  version: '0.23.0',
  test: /[?&]test=1/.test(location.search),
};

const listeners = {};
export function on(ev, fn) { (listeners[ev] ||= []).push(fn); }
export function emit(ev, ...a) { for (const fn of listeners[ev] || []) { try { fn(...a); } catch (e) { console.error(e); } } }
