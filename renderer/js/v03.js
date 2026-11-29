// v0.3: Type on a Path, Create Outlines (opentype.js + system fonts), Appearance (extra fills/strokes),
// Symbols (with a built-in diagram library) and Graphic Styles (with built-in Birka diagram styles).
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { layoutText, fontCss, measure, trackPx } from './text.js';
import { mixHex, stopColor, hexToRgb } from './paint.js';
import { svgHooks } from './svg.js';

const done = (label) => { M.commit(label); emit('selection'); R.request(); };
const toast = (m) => emit('toast', m);
const clone = (v) => JSON.parse(JSON.stringify(v));

// ================================================================ Type on a Path
const plCache = new Map();
/** Polyline of a sub with cumulative lengths. */
function polyOf(sub) {
  const pts = G.flattenSub(sub, 0.15);
  if (sub.closed && pts.length) pts.push(pts[0].slice());
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + G.dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
  return { pts, cum, L: cum[cum.length - 1] || 0, closed: sub.closed };
}
function pointAt(pl, d) {
  const { pts, cum, L } = pl;
  if (pts.length < 2) return { x: pts[0]?.[0] || 0, y: pts[0]?.[1] || 0, a: 0 };
  if (pl.closed) d = ((d % L) + L) % L;
  let lo = 0, hi = cum.length - 1;
  if (d <= 0) { lo = 0; } else if (d >= L) { lo = cum.length - 2; } else { while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; } }
  const a = pts[lo], b = pts[lo + 1], seg = cum[lo + 1] - cum[lo] || 1e-9, t = (d - cum[lo]) / seg;
  return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, a: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}
/** Glyph placements for text on a path: [{ ch, x, y, a, w, i }] in document space (baseline centre of each glyph). */
export function pathLayout(o) {
  const op = o.onPath;
  if (!op || !op.subs?.length || !op.subs[0].nodes.length) return { glyphs: [], L: 0, W: 0 };
  const key = JSON.stringify([o.text, o.font, o.size, o.weight, o.italic, o.tracking, o.align, op]);
  let r = plCache.get(key);
  if (r) return r;
  let sub = op.subs[0];
  if (op.flip) { sub = G.cloneSubs([sub])[0]; G.reverseSub(sub); }
  const pl = polyOf(sub);
  const chars = [...String(o.text ?? '').replace(/\n/g, ' ')];
  const xs = [0];
  let acc = '';
  for (const ch of chars) { acc += ch; xs.push(measure(o, acc)); }
  const W = xs[xs.length - 1] || 0;
  const off = op.offset || 0;
  const start = off + (o.align === 'center' ? (pl.L - W) / 2 : o.align === 'right' ? pl.L - W : 0);
  const shift = op.shift || 0;
  const glyphs = [];
  chars.forEach((ch, i) => {
    const w = xs[i + 1] - xs[i];
    const d = start + xs[i] + (w - trackPx(o)) / 2;
    if (!pl.closed && (d < -0.01 || d > pl.L + 0.01)) return; // overflow is hidden, like Illustrator
    const p = pointAt(pl, d);
    glyphs.push({ ch, i, w, a: p.a, x: p.x + shift * Math.sin(p.a), y: p.y - shift * Math.cos(p.a) });
  });
  r = { glyphs, L: pl.L, W, overflow: glyphs.length < chars.length };
  if (plCache.size > 200) plCache.clear();
  plCache.set(key, r);
  return r;
}
/** Solid colour for glyph i of n when the paint is a gradient (glyphs are drawn one by one). */
function glyphColor(p, i, n) {
  if (!p) return null;
  if (typeof p === 'string') return p;
  const st = (p.stops || []).slice().sort((a, b) => a.o - b.o);
  if (!st.length) return '#000000';
  const t = n > 1 ? i / (n - 1) : 0;
  if (t <= st[0].o) return stopColor(st[0]);
  for (let k = 1; k < st.length; k++) if (t <= st[k].o) { const a = st[k - 1], b = st[k]; return mixHex(a.c, b.c, (t - a.o) / Math.max(1e-6, b.o - a.o)); }
  return stopColor(st[st.length - 1]);
}
function strokeSetupText(c, sw, o, k) {
  c.lineWidth = sw / k; c.lineJoin = o.join || 'round'; c.lineCap = o.cap || 'butt'; c.miterLimit = o.miter || 10;
  c.setLineDash(o.dash && o.dash.length ? o.dash.map((d) => d / k) : []);
}
R.setHook('textOnPath', (c, o, doc) => {
  const { glyphs } = pathLayout(o);
  if (!glyphs.length) return;
  const k = (o.size || 12) / 100;
  const fill = R.RP(o.fill, doc, o, 'fill'), stroke = R.RP(o.stroke, doc, o, 'stroke');
  const n = glyphs.length;
  const each = (fn) => { for (const g of glyphs) { c.save(); c.translate(g.x, g.y); c.rotate(g.a); c.scale(k, k); fn(g); c.restore(); } };
  c.save();
  c.font = fontCss(o, 100); c.letterSpacing = '0px'; c.textBaseline = 'alphabetic'; c.textAlign = 'center';
  const pass = (pos) => {
    for (const e of o.extra || []) {
      if ((e.pos || 'middle') !== pos || e.off) continue;
      const p = R.RP(e.paint, doc, o, e.kind); if (!p) continue;
      c.save(); if (e.opacity != null && e.opacity < 1) c.globalAlpha *= e.opacity;
      if (e.kind === 'fill') each((g) => { c.fillStyle = glyphColor(p, g.i, n); c.fillText(g.ch, 0, 0); });
      else each((g) => { strokeSetupText(c, e.sw || 1, { ...o, join: e.join || 'round', dash: e.dash }, k); c.strokeStyle = glyphColor(p, g.i, n); c.strokeText(g.ch, 0, 0); });
      c.restore();
    }
  };
  pass('bottom');
  if (fill) each((g) => { c.fillStyle = glyphColor(fill, g.i, n); c.fillText(g.ch, 0, 0); });
  pass('middle');
  if (stroke && o.sw) { c.shadowColor = 'transparent'; each((g) => { strokeSetupText(c, o.sw, o, k); c.strokeStyle = glyphColor(stroke, g.i, n); c.strokeText(g.ch, 0, 0); }); }
  pass('top');
  c.restore();
});

// SVG: one <text> per glyph, rotated along the path (exact match with the canvas, incl. flip/align/overflow).
svgHooks.textOnPath = (o, style, paintA, f, esc) => {
  const { glyphs } = pathLayout(o);
  style = style.replace(/ letter-spacing="[^"]*"/, '');
  const grad = /fill="url\(#/.test(paintA);
  const pa = grad ? paintA.replace(/fill="url\([^)]*\)"/,'fill="' + glyphColor(M.resolvePaint(o.fill), 0, 1) + '"') : paintA;
  const t = glyphs.map((g) => `<text transform="translate(${f(g.x)} ${f(g.y)}) rotate(${f((g.a * 180) / Math.PI)})" text-anchor="middle">${esc(g.ch)}</text>`).join('');
  return `<g${style}${pa}>${t}</g>`;
};

/** Puts text on a path. Selection: one path (+ optionally one text). The path becomes the text's baseline. */
CMD.typeOnPath = (text) => {
  const sel = M.selectedInOrder();
  const path = sel.find((o) => o.type === 'path');
  if (!path) { toast('Pilih path (dan opsional satu teks) dulu'); return null; }
  let t = sel.find((o) => o.type === 'text');
  const subs = G.cloneSubs([path.subs[0]]);
  if (t) {
    t.onPath = { subs, offset: 0 }; delete t.area;
    if (text != null) t.text = text;
  } else {
    t = M.makeText(0, 0, text ?? 'Ketik di sepanjang path', { size: 14 });
    t.onPath = { subs, offset: 0 };
    const loc = M.locate(path.id); loc.arr.splice(loc.index + 1, 0, t);
  }
  if (t.align !== 'center' && t.align !== 'right') t.align = 'left';
  M.removeIds([path.id]);
  S.sel = [t.id];
  done('Type on a Path');
  return t;
};
/** Releases text from its path: the path comes back (thin stroke), the text becomes point text at the path start. */
CMD.releaseTypePath = () => {
  const ts = M.leaves(M.selected(), (o) => o.type === 'text' && o.onPath);
  if (!ts.length) { toast('Pilih teks pada path'); return; }
  const sel = [];
  for (const t of ts) {
    const g = pathLayout(t).glyphs[0];
    const p = M.makePath(G.cloneSubs(t.onPath.subs), { fill: null, stroke: '#999999', sw: 0.5 });
    const loc = M.locate(t.id); loc.arr.splice(loc.index, 0, p);
    const n0 = t.onPath.subs[0].nodes[0];
    t.m = [1, 0, 0, 1, g ? g.x - g.w / 2 : n0.x, g ? g.y : n0.y];
    delete t.onPath; t.align = 'left';
    sel.push(p.id, t.id);
  }
  S.sel = sel; done('Release Type on Path');
};
CMD.flipTypePath = () => {
  const ts = M.leaves(M.selected(), (o) => o.type === 'text' && o.onPath); if (!ts.length) return;
  for (const t of ts) t.onPath = { ...t.onPath, flip: !t.onPath.flip };
  done('Flip Type on Path');
};
CMD.setTypePath = (patch) => {
  const ts = M.leaves(M.selected(), (o) => o.type === 'text' && o.onPath); if (!ts.length) return;
  for (const t of ts) t.onPath = { ...t.onPath, ...patch };
  done('Type on a Path Options');
};

// ================================================================ Create Outlines
let otMod = null;
async function opentype() { if (!otMod) { const m = await import('../../vendor/opentype/opentype.mjs'); otMod = m.parse ? m : m.default; } return otMod; }
const fontCache = new Map();
const WEIGHT_WORDS = [[/thin|hairline/, 100], [/extra ?light|ultra ?light/, 200], [/semi ?light|demi ?light/, 350], [/light/, 300], [/medium/, 500], [/semi ?bold|demi ?bold/, 600], [/extra ?bold|ultra ?bold/, 800], [/black|heavy/, 900], [/bold/, 700]];
const weightOf = (style) => { const s = String(style || '').toLowerCase(); for (const [re, w] of WEIGHT_WORDS) if (re.test(s)) return w; return 400; };
// Fallback when queryLocalFonts is unavailable: common Windows font files.
const WINFONTS = {
  'segoe ui': { 400: 'segoeui.ttf', 700: 'segoeuib.ttf', '400i': 'segoeuii.ttf', '700i': 'segoeuiz.ttf', 300: 'segoeuil.ttf', 600: 'seguisb.ttf', 900: 'seguibl.ttf' },
  arial: { 400: 'arial.ttf', 700: 'arialbd.ttf', '400i': 'ariali.ttf', '700i': 'arialbi.ttf', 900: 'ariblk.ttf' },
  calibri: { 400: 'calibri.ttf', 700: 'calibrib.ttf', '400i': 'calibrii.ttf', '700i': 'calibriz.ttf', 300: 'calibril.ttf' },
  tahoma: { 400: 'tahoma.ttf', 700: 'tahomabd.ttf' }, verdana: { 400: 'verdana.ttf', 700: 'verdanab.ttf', '400i': 'verdanai.ttf', '700i': 'verdanaz.ttf' },
  'times new roman': { 400: 'times.ttf', 700: 'timesbd.ttf', '400i': 'timesi.ttf', '700i': 'timesbi.ttf' },
  georgia: { 400: 'georgia.ttf', 700: 'georgiab.ttf', '400i': 'georgiai.ttf', '700i': 'georgiaz.ttf' },
  consolas: { 400: 'consola.ttf', 700: 'consolab.ttf', '400i': 'consolai.ttf', '700i': 'consolaz.ttf' },
  'courier new': { 400: 'cour.ttf', 700: 'courbd.ttf', '400i': 'couri.ttf', '700i': 'courbi.ttf' },
  bahnschrift: { 400: 'bahnschrift.ttf' }, 'trebuchet ms': { 400: 'trebuc.ttf', 700: 'trebucbd.ttf', '400i': 'trebucit.ttf', '700i': 'trebucbi.ttf' },
};
let localFonts = null;
async function fontBytes(family, weight, italic) {
  // 1) Local Font Access (permission granted by main)
  try {
    if (window.queryLocalFonts) {
      localFonts ||= await window.queryLocalFonts();
      const fam = String(family).toLowerCase();
      const cands = localFonts.filter((f) => f.family.toLowerCase() === fam);
      if (cands.length) {
        const score = (f) => Math.abs(weightOf(f.style) - weight) + ((/italic|oblique/i.test(f.style) !== !!italic) ? 1000 : 0);
        const best = cands.slice().sort((a, b) => score(a) - score(b))[0];
        return new Uint8Array(await (await best.blob()).arrayBuffer());
      }
    }
  } catch { /* fall back to the Fonts folder */ }
  // 2) Windows Fonts folder
  const map = WINFONTS[String(family).toLowerCase()];
  if (map) {
    const keys = Object.keys(map).filter((k) => k.endsWith('i') === !!italic);
    const pick = (keys.length ? keys : Object.keys(map)).sort((a, b) => Math.abs(parseInt(a, 10) - weight) - Math.abs(parseInt(b, 10) - weight))[0];
    const b = await window.bla.fs.read('C:\\Windows\\Fonts\\' + map[pick]);
    if (b) return b;
  }
  return null;
}
export async function loadFont(family = 'Segoe UI', weight = 400, italic = false) {
  const key = `${family}|${weight}|${italic}`;
  if (fontCache.has(key)) return fontCache.get(key);
  const ot = await opentype();
  let font = null;
  for (const fam of [family, 'Segoe UI', 'Arial']) {
    try {
      const bytes = await fontBytes(fam, weight, italic);
      if (!bytes) continue;
      font = ot.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      if (font && font.unitsPerEm) break;
    } catch { font = null; }
  }
  fontCache.set(key, font);
  return font;
}
/** opentype path commands → our subs, each point mapped by tf(x, y). */
export function commandsToSubs(cmds, tf) {
  const subs = []; let cur = null, lx = 0, ly = 0;
  const close = () => {
    if (!cur || !cur.nodes.length) return;
    const ns = cur.nodes, a = ns[0], b = ns[ns.length - 1];
    if (ns.length > 1 && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6) { a.ix = b.ix; a.iy = b.iy; ns.pop(); }
  };
  for (const c of cmds) {
    if (c.type === 'M') { close(); cur = { closed: false, nodes: [] }; subs.push(cur); const [x, y] = tf(c.x, c.y); cur.nodes.push(G.N(x, y)); lx = c.x; ly = c.y; }
    else if (!cur) continue;
    else if (c.type === 'L') { const [x, y] = tf(c.x, c.y); cur.nodes.push(G.N(x, y)); lx = c.x; ly = c.y; }
    else if (c.type === 'Q' || c.type === 'C') {
      let c1x, c1y, c2x, c2y;
      if (c.type === 'Q') { c1x = lx + (2 / 3) * (c.x1 - lx); c1y = ly + (2 / 3) * (c.y1 - ly); c2x = c.x + (2 / 3) * (c.x1 - c.x); c2y = c.y + (2 / 3) * (c.y1 - c.y); }
      else { c1x = c.x1; c1y = c.y1; c2x = c.x2; c2y = c.y2; }
      const prev = cur.nodes[cur.nodes.length - 1];
      const [ox, oy] = tf(c1x, c1y), [ix, iy] = tf(c2x, c2y), [x, y] = tf(c.x, c.y);
      prev.ox = ox; prev.oy = oy;
      cur.nodes.push(G.N(x, y, ix, iy, x, y)); lx = c.x; ly = c.y;
    } else if (c.type === 'Z') { close(); cur.closed = true; }
  }
  close();
  return subs.filter((s) => s.nodes.length > 1);
}
/** Glyph runs for one line: [{ glyph, x }] and the line width, in pt at o.size. */
function runLine(font, o, str) {
  const scale = o.size / font.unitsPerEm, tk = trackPx(o);
  const gs = font.stringToGlyphs(str);
  const out = []; let x = 0;
  gs.forEach((g, i) => {
    out.push({ g, x });
    x += (g.advanceWidth || 0) * scale + tk;
    if (i < gs.length - 1 && font.getKerningValue) x += font.getKerningValue(g, gs[i + 1]) * scale;
  });
  return { run: out, w: x - (gs.length ? tk : 0) };
}
/** Outline subs for a text object, in document space. */
export async function textOutlineSubs(o) {
  const font = await loadFont(o.font || 'Segoe UI', o.weight || 400, !!o.italic);
  if (!font) return null;
  const subs = [];
  if (o.onPath) {
    for (const g of pathLayout(o).glyphs) {
      const { run, w } = runLine(font, { ...o, tracking: 0 }, g.ch);
      if (!run.length) continue;
      const ca = Math.cos(g.a), sa = Math.sin(g.a);
      const p = run[0].g.getPath(-w / 2, 0, o.size);
      subs.push(...commandsToSubs(p.commands, (x, y) => [g.x + x * ca - y * sa, g.y + x * sa + y * ca]));
    }
    return subs;
  }
  const L = layoutText(o);
  for (const l of L.lines) {
    const { run, w } = runLine(font, o, l.t);
    let x0;
    if (o.area) x0 = o.align === 'center' ? (o.area.w - w) / 2 : o.align === 'right' ? o.area.w - w : 0;
    else x0 = o.align === 'center' ? -w / 2 : o.align === 'right' ? -w : 0;
    for (const r of run) {
      const p = r.g.getPath(x0 + r.x, l.y, o.size);
      subs.push(...commandsToSubs(p.commands, (x, y) => G.ap(o.m, x, y)));
    }
  }
  return subs;
}
CMD.createOutlines = async () => {
  const sel = M.selected();
  const texts = M.leaves(sel, (o) => o.type === 'text' && String(o.text || '').trim());
  if (!texts.length) { toast('Pilih objek teks dulu'); return []; }
  const out = [];
  for (const t of texts) {
    const subs = await textOutlineSubs(t);
    if (!subs || !subs.length) { toast('Font tidak bisa dibaca: ' + t.font); continue; }
    const p = M.makePath(subs, {});
    for (const k of M.STYLE_KEYS) if (t[k] !== undefined) p[k] = clone(t[k]);
    p.fillRule = 'nonzero'; p.compound = subs.length > 1; p.name = String(t.text).slice(0, 32);
    const loc = M.locate(t.id); if (!loc) continue;
    loc.arr.splice(loc.index, 1, p);
    out.push(p);
  }
  if (!out.length) return out;
  const gone = new Set(texts.map((t) => t.id));
  S.sel = [...S.sel.filter((id) => !gone.has(id)), ...out.map((p) => p.id)].filter((id) => M.get(id));
  done('Create Outlines');
  return out;
};

// ================================================================ Appearance (extra fills / strokes)
const appTargets = () => M.leaves(M.selected(), (o) => o.type === 'path' || o.type === 'text');
CMD.addAppearance = (kind = 'stroke', props = {}) => {
  const ts = appTargets(); if (!ts.length) { toast('Pilih path atau teks'); return; }
  for (const o of ts) {
    const e = kind === 'fill' ? { kind: 'fill', paint: '#000000', pos: 'bottom', opacity: 0.25 } : { kind: 'stroke', paint: '#ffffff', sw: (o.sw || 1) + 4, pos: 'bottom', join: 'round' };
    o.extra = [...(o.extra || []), { ...e, ...props }];
  }
  done('Add ' + (kind === 'fill' ? 'Fill' : 'Stroke'));
};
CMD.setAppearance = (i, patch) => {
  for (const o of appTargets()) if (o.extra && o.extra[i]) o.extra[i] = { ...o.extra[i], ...patch };
  done('Appearance');
};
CMD.removeAppearance = (i) => {
  for (const o of appTargets()) if (o.extra && o.extra[i]) o.extra = o.extra.filter((_, j) => j !== i);
  done('Remove Appearance');
};
CMD.clearAppearance = () => { for (const o of appTargets()) o.extra = []; done('Clear Appearance'); };

// ================================================================ Symbols
const P = (subs, o) => M.makePath(subs, { stroke: null, sw: 1, ...o });
const poly = (pts, closed = true) => [{ closed, nodes: pts.map(([x, y]) => G.N(x, y)) }];
function libText(x, y, t, o) { const tx = M.makeText(x, y, t, { size: 9, weight: 700, align: 'center', fill: '#2b2b2b', ...o }); tx.font = 'Segoe UI'; return tx; }
/** Built-in diagram symbols. Drawn around (0, 0) in pt. */
export const SYMBOL_LIB = {
  orang: { name: 'Orang', make: () => [
    P(G.ellipseSubs(0, -22, 5, 5), { fill: '#2b2b2b' }),
    P(G.rectSubs(-7.5, -15.5, 15, 21, 5), { fill: '#2b2b2b' }),
    P(G.rectSubs(-6.5, 3, 5.5, 22, 2.5), { fill: '#2b2b2b' }), P(G.rectSubs(1, 3, 5.5, 22, 2.5), { fill: '#2b2b2b' }),
    P(G.rectSubs(-11.5, -14, 3.6, 17, 1.8), { fill: '#2b2b2b' }), P(G.rectSubs(7.9, -14, 3.6, 17, 1.8), { fill: '#2b2b2b' }),
  ] },
  orang2: { name: 'Orang (denah)', make: () => [
    P(G.ellipseSubs(0, 0, 11, 6), { fill: '#7f7f7f' }), P(G.ellipseSubs(0, 0, 4.5, 4.5), { fill: '#2b2b2b' }),
  ] },
  pohon: { name: 'Pohon', make: () => [
    P(G.rectSubs(-2.2, 2, 4.4, 24, 1), { fill: '#8a6a45' }),
    P(G.ellipseSubs(-9, 0, 10, 10), { fill: '#7a8450' }), P(G.ellipseSubs(9, 0, 10, 10), { fill: '#7a8450' }),
    P(G.ellipseSubs(0, -9, 13, 13), { fill: '#9cc47a' }),
  ] },
  pohonDenah: { name: 'Pohon (denah)', make: () => {
    const rays = []; for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4; rays.push({ closed: false, nodes: [G.N(0, 0), G.N(Math.cos(a) * 16, Math.sin(a) * 16)] }); }
    return [P(G.ellipseSubs(0, 0, 20, 20), { fill: '#9cc47a', opacity: 0.85, stroke: '#7a8450', sw: 0.75 }), P(rays, { fill: null, stroke: '#7a8450', sw: 0.5 }), P(G.ellipseSubs(0, 0, 1.6, 1.6), { fill: '#7a8450' })];
  } },
  mobil: { name: 'Mobil', make: () => [
    P(poly([[-17, -8], [-10, -18], [12, -18], [20, -8]]), { fill: '#8fc6e8', stroke: '#1f2a44', sw: 0.75 }),
    P(G.rectSubs(-30, -9, 60, 14, 4), { fill: '#2f6fdb' }),
    P(G.ellipseSubs(-17, 6, 6, 6), { fill: '#2b2b2b' }), P(G.ellipseSubs(17, 6, 6, 6), { fill: '#2b2b2b' }),
    P(G.ellipseSubs(-17, 6, 2.4, 2.4), { fill: '#cccccc' }), P(G.ellipseSubs(17, 6, 2.4, 2.4), { fill: '#cccccc' }),
  ] },
  mobilDenah: { name: 'Mobil (denah)', make: () => [
    P(G.rectSubs(-12, -24, 24, 48, 7), { fill: '#d9d9d9', stroke: '#2b2b2b', sw: 0.75 }),
    P(G.rectSubs(-9, -12, 18, 7, 2), { fill: '#8fc6e8' }), P(G.rectSubs(-9, 10, 18, 5, 2), { fill: '#8fc6e8' }),
  ] },
  panah: { name: 'Panah', make: () => [P(poly([[-24, -5], [6, -5], [6, -13], [24, 0], [6, 13], [6, 5], [-24, 5]]), { fill: '#c0603a' })] },
  utara: { name: 'Arah Utara', make: () => [
    P(G.ellipseSubs(0, 0, 16, 16), { fill: null, stroke: '#2b2b2b', sw: 0.75 }),
    P(poly([[0, -14], [7, 9], [0, 4], [-7, 9]]), { fill: '#2b2b2b' }),
    libText(0, -19, 'U'),
  ] },
  matahari: { name: 'Matahari', make: () => {
    const rays = []; for (let i = 0; i < 12; i++) { const a = (i * Math.PI) / 6; rays.push({ closed: false, nodes: [G.N(Math.cos(a) * 11, Math.sin(a) * 11), G.N(Math.cos(a) * 17, Math.sin(a) * 17)] }); }
    return [P(G.ellipseSubs(0, 0, 8, 8), { fill: '#f7c948' }), P(rays, { fill: null, stroke: '#f28c28', sw: 1.5, cap: 'round' })];
  } },
  angin: { name: 'Angin', make: () => {
    const w = (y, L) => ({ closed: false, nodes: [G.N(-20, y), G.N(L, y, L, y, L + 6, y), G.N(L + 6, y - 6, L + 9, y - 1, L + 3, y - 10)] });
    return [P([w(-6, 10), w(2, 4), w(10, -2)], { fill: null, stroke: '#1fa2a6', sw: 1.5, cap: 'round' })];
  } },
};
function libDef(key) {
  const id = 'lib-' + key;
  let d = M.symbolDef(id);
  if (!d) { const L = SYMBOL_LIB[key]; if (!L) return null; d = { id, name: L.name, lib: key, children: L.make() }; S.doc.symbols.push(d); emit('symbols'); }
  return d;
}
function viewCentre() {
  const ab = S.doc.artboards[S.abIndex || 0];
  return ab ? [ab.x + ab.w / 2, ab.y + ab.h / 2] : [0, 0];
}
export function makeInstance(sym, x, y) { return { id: M.uid(), type: 'symbol', sym, m: [1, 0, 0, 1, x, y], opacity: 1, blend: 'normal', effects: [] }; }
/** Places an instance of a document symbol (or a library key) at (x, y) or the artboard centre. */
CMD.placeSymbol = (idOrKey, at) => {
  const d = M.symbolDef(idOrKey) || libDef(String(idOrKey).replace(/^lib-/, ''));
  if (!d) { toast('Simbol tidak ditemukan'); return null; }
  const [x, y] = at || viewCentre();
  const inst = M.addObject(makeInstance(d.id, x, y));
  S.sel = [inst.id]; done('Place Symbol');
  return inst;
};
function normalizedClones(objs) {
  const b = M.selBox(objs, false);
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const kids = objs.map((o) => { const c = M.cloneObj(o); M.transformObj(c, G.tr(-cx, -cy)); return c; });
  return { kids, cx, cy };
}
/** New Symbol (F8): selection → symbol definition, replaced by one instance in place. */
CMD.defineSymbol = (name) => {
  const objs = M.selectedInOrder().filter((o) => !(o.type === 'symbol' && objsLen(o) === 0));
  if (!objs.length) { toast('Pilih objek untuk dijadikan simbol'); return null; }
  const { kids, cx, cy } = normalizedClones(objs);
  const d = { id: M.uid('sy'), name: name || `Simbol ${S.doc.symbols.length + 1}`, children: kids };
  S.doc.symbols.push(d);
  const top = objs[objs.length - 1], loc = M.locate(top.id);
  const inst = makeInstance(d.id, cx, cy);
  loc.arr.splice(loc.index + 1, 0, inst);
  M.removeIds(objs.map((o) => o.id));
  S.sel = [inst.id];
  done('New Symbol'); emit('symbols');
  return d;
};
const objsLen = () => 1;
/** Redefine: replace a symbol's artwork with the selection (all instances update). */
CMD.redefineSymbol = (id) => {
  const d = M.symbolDef(id); const objs = M.selectedInOrder().filter((o) => !(o.type === 'symbol' && o.sym === id));
  if (!d || !objs.length) { toast('Pilih objek baru untuk simbol ini'); return; }
  const { kids, cx, cy } = normalizedClones(objs);
  d.children = kids; delete d.lib;
  const top = objs[objs.length - 1], loc = M.locate(top.id);
  const inst = makeInstance(d.id, cx, cy); loc.arr.splice(loc.index + 1, 0, inst);
  M.removeIds(objs.map((o) => o.id));
  S.sel = [inst.id]; done('Redefine Symbol'); emit('symbols');
};
/** Break Link: instance → editable group. */
CMD.breakSymbolLink = () => {
  const insts = M.selected().filter((o) => o.type === 'symbol');
  if (!insts.length) { toast('Pilih instance simbol'); return []; }
  const out = [];
  for (const o of insts) {
    const d = M.symbolDef(o.sym); if (!d) continue;
    const kids = d.children.map((c) => { const k = M.cloneObj(c); M.transformObj(k, o.m); return k; });
    const g = M.makeGroup(kids, { opacity: o.opacity ?? 1, blend: o.blend || 'normal', name: d.name });
    const loc = M.locate(o.id); loc.arr.splice(loc.index, 1, g);
    out.push(g);
  }
  S.sel = out.map((g) => g.id); done('Break Link to Symbol');
  return out;
};
/** Deletes a symbol definition; its instances are expanded first so artwork is kept. */
CMD.deleteSymbol = (id) => {
  const d = M.symbolDef(id); if (!d) return;
  const insts = []; M.walk(S.doc, (o) => { if (o.type === 'symbol' && o.sym === id) insts.push(o.id); });
  if (insts.length) { S.sel = insts; CMD.breakSymbolLink(); }
  S.doc.symbols = S.doc.symbols.filter((s) => s.id !== id);
  done('Delete Symbol'); emit('symbols');
};
CMD.renameSymbol = (id, name) => { const d = M.symbolDef(id); if (!d || !name) return; d.name = name; done('Rename Symbol'); emit('symbols'); };
export function symbolThumb(children, size = 40, doc = S.doc) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size * 2;
  const c = cv.getContext('2d');
  let b = G.emptyBox(); for (const ch of children) b = G.boxUnion(b, M.objBox(ch, doc, true));
  if (!G.boxOk(b)) return cv;
  const w = Math.max(1, b[2] - b[0]), hh = Math.max(1, b[3] - b[1]), k = (size * 2 - 8) / Math.max(w, hh);
  c.setTransform(k, 0, 0, k, size - ((b[0] + b[2]) / 2) * k, size - ((b[1] + b[3]) / 2) * k);
  for (const ch of children) R.drawObject(c, ch, { doc });
  return cv;
}

// ================================================================ Graphic Styles
const STYLE_PICK = M.STYLE_KEYS;
export function styleOf(o) { const s = {}; for (const k of STYLE_PICK) if (o[k] !== undefined) s[k] = clone(o[k]); return s; }
const base = { fill: null, stroke: null, sw: 1, cap: 'butt', join: 'miter', miter: 10, dash: null, salign: 'center', arrowS: null, arrowE: null, arrowScale: 100, opacity: 1, blend: 'normal', effects: [], extra: [] };
export const BUILTIN_GSTYLES = [
  { id: 'gs-zona-terracotta', name: 'Birka · Zona Terracotta', style: { ...base, fill: '#c0603a', opacity: 0.85 } },
  { id: 'gs-zona-sand', name: 'Birka · Zona Sand', style: { ...base, fill: '#d9c7a7', stroke: '#2b2b2b', sw: 0.5 } },
  { id: 'gs-area-hijau', name: 'Birka · Area Hijau', style: { ...base, fill: '#9cc47a', opacity: 0.8, stroke: '#7a8450', sw: 0.75, dash: [2, 2] } },
  { id: 'gs-air', name: 'Birka · Air', style: { ...base, fill: { g: 'linear', angle: 90, stops: [{ o: 0, c: '#8fc6e8' }, { o: 1, c: '#e8f5fc' }] }, stroke: '#5a9ec9', sw: 0.5 } },
  { id: 'gs-sirkulasi', name: 'Birka · Garis Sirkulasi', style: { ...base, stroke: '#c0603a', sw: 2, dash: [6, 3], cap: 'butt', arrowE: 'triangle' } },
  { id: 'gs-panah-aksen', name: 'Birka · Panah Aksen', style: { ...base, stroke: '#2b2b2b', sw: 1.5, cap: 'round', join: 'round', arrowE: 'stealth' } },
  { id: 'gs-label', name: 'Birka · Kotak Label', style: { ...base, fill: '#ffffff', stroke: '#2b2b2b', sw: 0.75, effects: [{ type: 'shadow', dx: 1.5, dy: 1.5, blur: 3, color: '#000000', opacity: 0.25 }] } },
  { id: 'gs-halo', name: 'Birka · Halo', style: { ...base, fill: '#7a8450', stroke: '#2b2b2b', sw: 0.75, extra: [{ kind: 'stroke', paint: '#ffffff', sw: 6, pos: 'bottom', join: 'round' }] } },
  { id: 'gs-batas', name: 'Birka · Batas Lahan', style: { ...base, stroke: '#e5322d', sw: 1, dash: [8, 2, 1, 2] } },
  { id: 'gs-bayang', name: 'Birka · Massa + Bayangan', style: { ...base, fill: '#bdbab3', stroke: '#2b2b2b', sw: 0.5, extra: [{ kind: 'fill', paint: '#000000', opacity: 0.18, pos: 'bottom' }], effects: [{ type: 'shadow', dx: 4, dy: 4, blur: 0, color: '#000000', opacity: 0.2 }] } },
];
export const findGStyle = (id) => (S.doc.gstyles || []).find((g) => g.id === id) || BUILTIN_GSTYLES.find((g) => g.id === id) || null;
CMD.saveGraphicStyle = (name) => {
  const o = M.leaves(M.selected(), (x) => x.type !== 'group')[0];
  if (!o) { toast('Pilih objek sumber gaya'); return null; }
  S.doc.gstyles ||= [];
  const gs = { id: M.uid('gs'), name: name || `Gaya ${S.doc.gstyles.length + 1}`, style: styleOf(o) };
  S.doc.gstyles.push(gs);
  M.commit('New Graphic Style'); emit('gstyles');
  return gs;
};
CMD.applyGraphicStyle = (idOrStyle) => {
  const gs = typeof idOrStyle === 'string' ? findGStyle(idOrStyle) : { style: idOrStyle };
  if (!gs) return;
  const ts = M.leaves(M.selected(), (o) => o.type === 'path' || o.type === 'text' || o.type === 'symbol' || o.type === 'image');
  if (!ts.length) { toast('Pilih objek dulu'); return; }
  for (const o of ts) {
    const st = clone(gs.style);
    if (o.type === 'text') { if (!st.fill) delete st.fill; delete st.arrowS; delete st.arrowE; }
    if (o.type === 'symbol' || o.type === 'image') { for (const k of Object.keys(st)) if (!['opacity', 'blend', 'effects'].includes(k)) delete st[k]; }
    Object.assign(o, st);
  }
  done('Graphic Style');
};
CMD.deleteGraphicStyle = (id) => { S.doc.gstyles = (S.doc.gstyles || []).filter((g) => g.id !== id); M.commit('Delete Graphic Style'); emit('gstyles'); };
export function styleThumb(style, size = 34) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size * 2;
  const c = cv.getContext('2d'); c.setTransform(2, 0, 0, 2, 0, 0);
  const line = style.fill == null && style.stroke;
  const o = line ? M.makePath([{ closed: false, nodes: [G.N(6, size - 8), G.N(size - 8, 8)] }], {}) : M.makePath(G.rectSubs(7, 7, size - 14, size - 14, 3), {});
  Object.assign(o, clone(style));
  R.drawObject(c, o, {});
  return cv;
}

export { hexToRgb };
