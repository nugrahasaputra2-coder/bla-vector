// v0.4 importers: SVG (DOMParser) and PDF / Illustrator .ai (PDF-compatible) via a small content-stream interpreter
// on top of pdf-lib. Both return { pages: [{ w, h, objs }] } in pt, y-down, page origin at (0,0).
import * as G from './geom.js';
import * as M from './model.js';
import { S } from './state.js';

const { mul, ap, tr } = G;
const PX = 0.75;

// ---------------------------------------------------------------- shared helpers
const cvx = document.createElement('canvas').getContext('2d');
/** Any CSS colour → { hex, a } (null for none). */
export function cssColor(v) {
  if (v == null) return null;
  v = String(v).trim();
  if (!v || v === 'none' || v === 'transparent') return null;
  cvx.fillStyle = '#000000'; cvx.fillStyle = v;
  const s = cvx.fillStyle;
  if (s[0] === '#') return { hex: s, a: 1 };
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (!m) return { hex: '#000000', a: 1 };
  const p = m[1].split(',').map((x) => parseFloat(x));
  const hx = (n) => Math.round(n).toString(16).padStart(2, '0');
  return { hex: '#' + hx(p[0]) + hx(p[1]) + hx(p[2]), a: p[3] ?? 1 };
}
const hex3 = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
const cmyk = (c, m, y, k) => hex3((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k));

/** Arc (SVG endpoint parameterisation) → cubic segments [[c1x,c1y,c2x,c2y,x,y], …]. */
function arcToCubics(x0, y0, rx, ry, phi, large, sweep, x, y) {
  if (!rx || !ry) return [[x0, y0, x, y, x, y]];
  rx = Math.abs(rx); ry = Math.abs(ry);
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
  const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy;
  let L = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (L > 1) { L = Math.sqrt(L); rx *= L; ry *= L; }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  let k = Math.sqrt(Math.max(0, num / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
  if (large === sweep) k = -k;
  const cxp = (k * rx * y1) / ry, cyp = (-k * ry * x1) / rx;
  const cx = cp * cxp - sp * cyp + (x0 + x) / 2, cy = sp * cxp + cp * cyp + (y0 + y) / 2;
  const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
  const t1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
  let dt = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2)));
  const d = dt / n, h = (4 / 3) * Math.tan(d / 4);
  const pt = (t) => [cx + rx * Math.cos(t) * cp - ry * Math.sin(t) * sp, cy + rx * Math.cos(t) * sp + ry * Math.sin(t) * cp];
  const der = (t) => [-rx * Math.sin(t) * cp - ry * Math.cos(t) * sp, -rx * Math.sin(t) * sp + ry * Math.cos(t) * cp];
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = t1 + i * d, b = a + d;
    const p0 = pt(a), p1 = pt(b), d0 = der(a), d1 = der(b);
    out.push([p0[0] + h * d0[0], p0[1] + h * d0[1], p1[0] - h * d1[0], p1[1] - h * d1[1], p1[0], p1[1]]);
  }
  return out;
}

/** Builds subs from move/line/curve/close calls; all coordinates already in doc space. */
class SubBuilder {
  constructor() { this.subs = []; this.cur = null; }
  move(x, y) { this.cur = { closed: false, nodes: [G.N(x, y)] }; this.subs.push(this.cur); }
  ensure(x, y) { if (!this.cur || this.cur.closed) { const last = this.cur?.nodes[0]; this.move(last ? last.x : x, last ? last.y : y); } }
  line(x, y) { this.ensure(x, y); this.cur.nodes.push(G.N(x, y)); }
  curve(c1x, c1y, c2x, c2y, x, y) {
    this.ensure(c1x, c1y);
    const p = this.cur.nodes[this.cur.nodes.length - 1]; p.ox = c1x; p.oy = c1y;
    this.cur.nodes.push(G.N(x, y, c2x, c2y, x, y));
  }
  close() {
    const s = this.cur; if (!s) return;
    const n = s.nodes;
    if (n.length > 1) {
      const a = n[0], b = n[n.length - 1];
      if (Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6) { a.ix = b.ix; a.iy = b.iy; n.pop(); }
    }
    s.closed = true;
  }
  result() { return this.subs.filter((s) => s.nodes.length > 1 || s.closed); }
}

/** SVG path data → subs transformed by matrix m. */
export function parsePathD(d, m = G.I()) {
  const toks = String(d).match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || [];
  const B = new SubBuilder();
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, lcx = 0, lcy = 0, lq = null, prev = '';
  const num = () => parseFloat(toks[i++]);
  const flag = () => { // arc flags may be glued: "a1 1 0 01 10 10"
    const t = toks[i];
    if (t.length > 1 && (t[0] === '0' || t[0] === '1') && !t.includes('.')) { toks[i] = t.slice(1); return +t[0]; }
    i++; return +t;
  };
  const P = (px, py) => ap(m, px, py);
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++];
    else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase() && cmd !== 'z' ? true : cmd === 'z';
    const C = cmd.toUpperCase();
    const ox = rel && C !== 'Z' ? x : 0, oy = rel && C !== 'Z' ? y : 0;
    switch (C) {
      case 'M': { x = ox + num(); y = oy + num(); sx = x; sy = y; B.move(...P(x, y)); cmd = rel ? 'l' : 'L'; break; }
      case 'L': x = ox + num(); y = oy + num(); B.line(...P(x, y)); break;
      case 'H': x = (rel ? x : 0) + num(); B.line(...P(x, y)); break;
      case 'V': y = (rel ? y : 0) + num(); B.line(...P(x, y)); break;
      case 'C': { const a = ox + num(), b = oy + num(), c = ox + num(), e = oy + num(); x = ox + num(); y = oy + num(); B.curve(...P(a, b), ...P(c, e), ...P(x, y)); lcx = c; lcy = e; break; }
      case 'S': { const r = /[CS]/.test(prev); const a = r ? 2 * x - lcx : x, b = r ? 2 * y - lcy : y; const c = ox + num(), e = oy + num(); x = ox + num(); y = oy + num(); B.curve(...P(a, b), ...P(c, e), ...P(x, y)); lcx = c; lcy = e; break; }
      case 'Q': case 'T': {
        let qx, qy;
        if (C === 'Q') { qx = ox + num(); qy = oy + num(); } else { const r = /[QT]/.test(prev) && lq; qx = r ? 2 * x - lq[0] : x; qy = r ? 2 * y - lq[1] : y; }
        const nx = ox + num(), ny = oy + num();
        B.curve(...P(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y)), ...P(nx + (2 / 3) * (qx - nx), ny + (2 / 3) * (qy - ny)), ...P(nx, ny));
        lq = [qx, qy]; x = nx; y = ny; break;
      }
      case 'A': {
        const rx = num(), ry = num(), rotd = num(), la = flag(), sw = flag(); const nx = ox + num(), ny = oy + num();
        for (const c of arcToCubics(x, y, rx, ry, (rotd * Math.PI) / 180, la, sw, nx, ny)) B.curve(...P(c[0], c[1]), ...P(c[2], c[3]), ...P(c[4], c[5]));
        x = nx; y = ny; break;
      }
      case 'Z': B.close(); x = sx; y = sy; break;
      default: i++;
    }
    prev = C;
    if (C !== 'Q' && C !== 'T') lq = null;
  }
  return B.result();
}

// ================================================================ SVG
const LEN = { px: PX, pt: 1, mm: G.PT_PER.mm, cm: G.PT_PER.cm, in: 72, pc: 12, em: 12 * PX, ex: 6 * PX };
const len = (v, ref = 0, unit = 1) => {
  if (v == null || v === '') return null;
  const m = String(v).trim().match(/^([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)\s*([a-z%]*)$/i);
  if (!m) return null;
  const n = parseFloat(m[1]), u = m[2].toLowerCase();
  if (u === '%') return (n / 100) * ref;
  if (!u) return n * unit;
  return n * (LEN[u] ?? 1) / (unit === 1 ? 1 : PX) * (unit === 1 ? 1 : unit);
};
const ulen = (v, ref = 0) => { // length in SVG user units
  if (v == null || v === '') return null;
  const m = String(v).trim().match(/^([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)\s*([a-z%]*)$/i);
  if (!m) return null;
  const n = parseFloat(m[1]), u = m[2].toLowerCase();
  if (u === '%') return (n / 100) * ref;
  return u ? (n * (LEN[u] ?? PX)) / PX : n;
};
function parseTransform(s) {
  let m = G.I();
  if (!s) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let r;
  while ((r = re.exec(s))) {
    const a = (r[2].match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || []).map(Number);
    let t;
    switch (r[1]) {
      case 'matrix': t = a.length >= 6 ? a.slice(0, 6) : G.I(); break;
      case 'translate': t = tr(a[0] || 0, a[1] || 0); break;
      case 'scale': t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]; break;
      case 'rotate': t = G.rot(((a[0] || 0) * Math.PI) / 180, a[1] || 0, a[2] || 0); break;
      case 'skewX': t = [1, 0, Math.tan(((a[0] || 0) * Math.PI) / 180), 1, 0, 0]; break;
      case 'skewY': t = [1, Math.tan(((a[0] || 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    m = mul(m, t);
  }
  return m;
}
const INHERIT = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'visibility', 'color', 'letter-spacing'];
const OWN = ['opacity', 'display', 'transform', 'mix-blend-mode'];
function parseCss(text) {
  const rules = [];
  text = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^}]*)\}/g;
  let r;
  while ((r = re.exec(text))) {
    const decl = parseDecl(r[2]);
    for (const sel of r[1].split(',')) { const s = sel.trim(); if (s) rules.push({ s, decl }); }
  }
  return rules;
}
function parseDecl(t) {
  const o = {};
  for (const part of String(t || '').split(';')) { const k = part.indexOf(':'); if (k > 0) o[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim(); }
  return o;
}

export function parseSvg(text) {
  const dom = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = dom.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg' || dom.querySelector('parsererror')) throw new Error('SVG tidak valid');
  const ids = new Map();
  for (const el of dom.querySelectorAll('[id]')) ids.set(el.getAttribute('id'), el);
  const css = [];
  for (const st of dom.querySelectorAll('style')) css.push(...parseCss(st.textContent));
  const vb = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number).filter((v) => Number.isFinite(v));
  const W0 = len(root.getAttribute('width')), H0 = len(root.getAttribute('height'));
  let base, W, H;
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    W = W0 && !String(root.getAttribute('width')).includes('%') ? W0 * (/\d$/.test(root.getAttribute('width').trim()) ? PX : 1) : vb[2] * PX;
    H = H0 && !String(root.getAttribute('height')).includes('%') ? H0 * (/\d$/.test(root.getAttribute('height').trim()) ? PX : 1) : vb[3] * PX;
    const sx = W / vb[2], sy = H / vb[3], s = Math.min(sx, sy);
    base = [s, 0, 0, s, -vb[0] * s + (W - vb[2] * s) / 2, -vb[1] * s + (H - vb[3] * s) / 2];
  } else {
    W = (W0 ?? 300) * (/\d$/.test(root.getAttribute('width') || '0') ? PX : 1); H = (H0 ?? 150) * (/\d$/.test(root.getAttribute('height') || '0') ? PX : 1);
    base = [PX, 0, 0, PX, 0, 0];
  }
  const vbW = vb[2] || W / PX, vbH = vb[3] || H / PX;
  const images = {};

  const styleOfEl = (el, parent) => {
    const st = {};
    for (const k of INHERIT) if (parent[k] != null) st[k] = parent[k];
    for (const k of [...INHERIT, ...OWN]) { const v = el.getAttribute(k); if (v != null) st[k] = v; }
    const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean), id = el.getAttribute('id'), tag = el.nodeName.toLowerCase();
    for (const r of css) {
      const s = r.s;
      const hit = s === '*' || s === tag || (s[0] === '.' && s.slice(1).split('.').every((c) => cls.includes(c))) || (s[0] === '#' && s.slice(1) === id) || (s.includes('.') && s.split('.')[0] === tag && s.split('.').slice(1).every((c) => cls.includes(c)));
      if (hit) Object.assign(st, r.decl);
    }
    Object.assign(st, parseDecl(el.getAttribute('style')));
    for (const k in st) if (st[k] === 'inherit') st[k] = parent[k];
    return st;
  };
  const gradient = (id, ctm) => {
    let el = ids.get(id); if (!el) return null;
    const tag = el.nodeName.replace(/^.*:/, '');
    let stopsEl = el;
    for (let k = 0; k < 5 && !stopsEl.querySelector('stop'); k++) {
      const h = (stopsEl.getAttribute('href') || stopsEl.getAttribute('xlink:href') || '').slice(1);
      const nx = ids.get(h); if (!nx) break; stopsEl = nx;
    }
    const stops = [...stopsEl.querySelectorAll('stop')].map((s) => {
      const d = { ...parseDecl(s.getAttribute('style')) };
      const c = cssColor(d['stop-color'] ?? s.getAttribute('stop-color') ?? '#000');
      const off = s.getAttribute('offset') || '0';
      const a = parseFloat(d['stop-opacity'] ?? s.getAttribute('stop-opacity') ?? '1');
      const st = { o: Math.max(0, Math.min(1, off.endsWith('%') ? parseFloat(off) / 100 : parseFloat(off))), c: c?.hex || '#000000' };
      const aa = a * (c?.a ?? 1); if (aa < 1) st.a = aa;
      return st;
    });
    if (!stops.length) return null;
    if (stops.length === 1) return stops[0].c;
    if (tag === 'radialGradient') return { g: 'radial', stops };
    const g = (k, d) => { const v = el.getAttribute(k); if (v == null) return d; return v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v); };
    const x1 = g('x1', 0), y1 = g('y1', 0), x2 = g('x2', 1), y2 = g('y2', 0);
    let dx = x2 - x1, dy = y2 - y1;
    if (el.getAttribute('gradientUnits') === 'userSpaceOnUse') { const m = mul(ctm, parseTransform(el.getAttribute('gradientTransform'))); [dx, dy] = [m[0] * dx + m[2] * dy, m[1] * dx + m[3] * dy]; }
    return { g: 'linear', angle: Math.round((Math.atan2(-dy, dx) * 180) / Math.PI * 100) / 100, stops };
  };
  const paintOf = (v, st, ctm) => {
    if (v == null) return { p: null, a: 1 };
    v = String(v).trim();
    if (v.startsWith('url(')) { const id = v.match(/url\(\s*['"]?#([^'")]+)/)?.[1]; const g = id && gradient(id, ctm); return { p: g || '#000000', a: 1 }; }
    if (v === 'currentColor') v = st.color || '#000';
    const c = cssColor(v);
    return c ? { p: c.hex, a: c.a } : { p: null, a: 1 };
  };
  const styleProps = (st, ctm) => {
    const k = G.matScale(ctm);
    const f = paintOf(st.fill ?? '#000000', st, ctm), s = paintOf(st.stroke, st, ctm);
    const sw = (ulen(st['stroke-width'] ?? '1') ?? 1) * k;
    const fo = parseFloat(st['fill-opacity'] ?? 1) * f.a, so = parseFloat(st['stroke-opacity'] ?? 1) * s.a;
    const o = {
      fill: f.p, stroke: s.p && sw > 0 ? s.p : null, sw: s.p ? sw : 1,
      cap: st['stroke-linecap'] === 'round' ? 'round' : st['stroke-linecap'] === 'square' ? 'square' : 'butt',
      join: st['stroke-linejoin'] === 'round' ? 'round' : st['stroke-linejoin'] === 'bevel' ? 'bevel' : 'miter',
      miter: parseFloat(st['stroke-miterlimit'] ?? 4) || 4,
      opacity: Math.max(0, Math.min(1, parseFloat(st.opacity ?? 1) * (f.p ? fo : so))),
    };
    const da = st['stroke-dasharray'];
    if (da && da !== 'none') { const d = da.split(/[\s,]+/).map((x) => (ulen(x) ?? 0) * k).filter((x) => x >= 0); if (d.length && d.some((x) => x > 0)) o.dash = d.length % 2 ? [...d, ...d] : d; }
    if (st['mix-blend-mode'] && st['mix-blend-mode'] !== 'normal') o.blend = st['mix-blend-mode'];
    return o;
  };

  const walk = (el, ctm, pst, out, depth = 0) => {
    if (depth > 40) return;
    const tag = el.nodeName.replace(/^svg:/, '');
    if (['defs', 'style', 'title', 'desc', 'metadata', 'clipPath', 'mask', 'linearGradient', 'radialGradient', 'pattern', 'symbol', 'marker', 'filter', 'script'].includes(tag)) return;
    const st = styleOfEl(el, pst);
    if (st.display === 'none') return;
    const m = mul(ctm, parseTransform(el.getAttribute('transform')));
    const num = (k, ref = vbW) => ulen(el.getAttribute(k), ref) ?? 0;
    const name = el.getAttribute('id') || undefined;
    const pathObj = (subs) => {
      if (!subs.length) return;
      const o = M.makePath(subs, styleProps(st, m));
      o.fillRule = st['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero';
      if (name) o.name = name;
      if (st.visibility === 'hidden') o.hidden = true;
      out.push(o);
    };
    const xform = (subs) => { G.transformSubs(subs, m); return subs; };
    switch (tag) {
      case 'svg': case 'g': case 'a': case 'switch': {
        let mm = m;
        if (tag === 'svg' && depth > 0) mm = mul(m, tr(num('x'), num('y', vbH)));
        const kids = [];
        for (const c of el.children) walk(c, mm, st, kids, depth + 1);
        if (!kids.length) return;
        const op = parseFloat(st.opacity ?? 1);
        if (tag !== 'g' && kids.length === 1 && op === 1) { out.push(kids[0]); return; }
        const g = M.makeGroup(kids, { opacity: op });
        if (name) g.name = name;
        out.push(g);
        return;
      }
      case 'path': pathObj(parsePathD(el.getAttribute('d') || '', m)); return;
      case 'rect': {
        const w = num('width'), h = num('height', vbH); if (w <= 0 || h <= 0) return;
        let rx = ulen(el.getAttribute('rx')), ry = ulen(el.getAttribute('ry'));
        rx = rx ?? ry ?? 0; ry = ry ?? rx;
        rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
        let subs;
        if (rx > 0 && Math.abs(rx - ry) > 1e-6) subs = parsePathD(`M${num('x') + rx},${num('y', vbH)}h${w - 2 * rx}a${rx},${ry} 0 0 1 ${rx},${ry}v${h - 2 * ry}a${rx},${ry} 0 0 1 ${-rx},${ry}h${-(w - 2 * rx)}a${rx},${ry} 0 0 1 ${-rx},${-ry}v${-(h - 2 * ry)}a${rx},${ry} 0 0 1 ${rx},${-ry}z`, m);
        else subs = xform(G.rectSubs(num('x'), num('y', vbH), w, h, rx));
        pathObj(subs); return;
      }
      case 'circle': { const r = num('r'); if (r > 0) pathObj(xform(G.ellipseSubs(num('cx'), num('cy', vbH), r, r))); return; }
      case 'ellipse': { const rx = num('rx'), ry = num('ry', vbH); if (rx > 0 && ry > 0) pathObj(xform(G.ellipseSubs(num('cx'), num('cy', vbH), rx, ry))); return; }
      case 'line': { const s = { ...st }; if (!s.fill || true) s.fill = 'none'; const o0 = st; Object.assign(st, { fill: 'none' }); pathObj(xform(G.lineSubs(num('x1'), num('y1', vbH), num('x2'), num('y2', vbH)))); Object.assign(st, o0); return; }
      case 'polyline': case 'polygon': {
        const p = (el.getAttribute('points') || '').match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g)?.map(Number) || [];
        if (p.length < 4) return;
        let d = `M${p[0]},${p[1]}`; for (let k = 2; k + 1 < p.length; k += 2) d += `L${p[k]},${p[k + 1]}`;
        pathObj(parsePathD(d + (tag === 'polygon' ? 'z' : ''), m)); return;
      }
      case 'text': {
        const runs = [];
        let x = num('x'), y = num('y', vbH);
        const pushRun = (txt, rx, ry, rst) => { txt = txt.replace(/\s+/g, ' '); if (txt.trim()) runs.push({ txt: txt.replace(/^ /, ''), x: rx, y: ry, st: rst }); else if (txt && runs.length && !runs[runs.length - 1].txt.endsWith(' ')) runs[runs.length - 1].txt += ' '; };
        for (const node of el.childNodes) {
          if (node.nodeType === 3) pushRun(node.textContent, x, y, st);
          else if (node.nodeName.replace(/^svg:/, '') === 'tspan') {
            const tst = styleOfEl(node, st);
            const tx = node.getAttribute('x'), ty = node.getAttribute('y');
            const nx = tx != null ? ulen(tx.split(/[\s,]+/)[0], vbW) : x + 0, ny = ty != null ? ulen(ty.split(/[\s,]+/)[0], vbH) : y;
            const dx = ulen(node.getAttribute('dx')) || 0, dy = ulen(node.getAttribute('dy')) || 0;
            const prevRun = runs[runs.length - 1];
            if (tx == null && ty == null && !dx && !dy && prevRun && prevRun.y === ny) { prevRun.txt += node.textContent.replace(/\s+/g, ' '); continue; }
            x = nx + dx; y = ny + dy;
            pushRun(node.textContent, x, y, tst);
          }
        }
        for (const r of runs) {
          const rs = r.st;
          const size = ulen(rs['font-size'] ?? '16') ?? 16;
          const fam = String(rs['font-family'] || S.settings.font || 'Segoe UI').split(',')[0].replace(/['"]/g, '').trim();
          const wgt = rs['font-weight'] === 'bold' ? 700 : parseInt(rs['font-weight'], 10) || 400;
          const sp = styleProps(rs, m);
          const t = M.makeText(0, 0, r.txt.trim(), { fill: sp.fill, stroke: sp.stroke, sw: sp.sw, opacity: sp.opacity });
          t.font = fam; t.weight = wgt; t.italic = /italic|oblique/.test(rs['font-style'] || '');
          t.align = rs['text-anchor'] === 'middle' ? 'center' : rs['text-anchor'] === 'end' ? 'right' : 'left';
          const k = Math.hypot(m[0], m[1]) || 1;
          t.size = size;
          t.m = mul(m, tr(r.x, r.y));
          if (Math.abs(k - 1) > 1e-6) { t.size = size * k; t.m = mul(t.m, [1 / k, 0, 0, 1 / k, 0, 0]); }
          t.m = t.m.map((v) => +v.toFixed(6));
          if (name) t.name = name;
          out.push(t);
        }
        return;
      }
      case 'image': {
        const href = el.getAttribute('href') || el.getAttribute('xlink:href') || '';
        if (!href.startsWith('data:')) return;
        const w = num('width'), h = num('height', vbH); if (w <= 0 || h <= 0) return;
        const key = M.uid('img'); images[key] = href;
        const o = M.makeImage(key, w, h, 0, 0); o.m = mul(m, tr(num('x'), num('y', vbH)));
        o.opacity = parseFloat(st.opacity ?? 1);
        out.push(o); return;
      }
      case 'use': {
        const id = (el.getAttribute('href') || el.getAttribute('xlink:href') || '').slice(1);
        const ref = ids.get(id); if (!ref || ref === el) return;
        const um = mul(m, tr(num('x'), num('y', vbH)));
        const tag2 = ref.nodeName.replace(/^svg:/, '');
        if (tag2 === 'symbol') { const kids = []; for (const c of ref.children) walk(c, um, st, kids, depth + 1); if (kids.length) out.push(kids.length === 1 ? kids[0] : M.makeGroup(kids)); return; }
        walk(ref, um, st, out, depth + 1);
        return;
      }
    }
  };
  const objs = [];
  const rootSt = styleOfEl(root, {});
  for (const c of root.children) walk(c, base, rootSt, objs, 1);
  return { pages: [{ w: W, h: H, objs }], images };
}

// ================================================================ PDF
let pdfLibP = null;
export function pdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  return (pdfLibP ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = '../vendor/pdf-lib/pdf-lib.min.js';
    s.onload = () => res(window.PDFLib); s.onerror = () => rej(new Error('pdf-lib gagal dimuat'));
    document.head.append(s);
  }));
}

// -------- tokenizer for content streams / CMaps
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
class Lexer {
  constructor(bytes) { this.b = bytes; this.i = 0; }
  skip() {
    const b = this.b;
    for (;;) {
      while (this.i < b.length && WS.has(b[this.i])) this.i++;
      if (b[this.i] === 37) { while (this.i < b.length && b[this.i] !== 10 && b[this.i] !== 13) this.i++; continue; }
      break;
    }
  }
  /** Returns a token: number | {n:name} | {s:bytes} | array | dict | {op:string} | null at end. */
  next() {
    this.skip();
    const b = this.b;
    if (this.i >= b.length) return null;
    const c = b[this.i];
    if (c === 47) { // name
      let j = ++this.i; while (j < b.length && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
      let s = ''; for (let k = this.i; k < j; k++) s += String.fromCharCode(b[k]);
      this.i = j; return { n: s.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === 40) return { s: this.litString() };
    if (c === 60) {
      if (b[this.i + 1] === 60) { this.i += 2; return this.dict(); }
      return { s: this.hexString() };
    }
    if (c === 91) { this.i++; const a = []; for (;;) { this.skip(); if (b[this.i] === 93) { this.i++; break; } const t = this.next(); if (t === null) break; a.push(t); } return a; }
    if (c === 93 || c === 62 || c === 123 || c === 125 || c === 41) { this.i++; return { op: String.fromCharCode(c) }; }
    let j = this.i; while (j < b.length && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
    if (j === this.i) j++;
    let s = ''; for (let k = this.i; k < j; k++) s += String.fromCharCode(b[k]);
    this.i = j;
    if (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return parseFloat(s);
    return { op: s };
  }
  dict() {
    const d = {}; const b = this.b;
    for (;;) {
      this.skip();
      if (b[this.i] === 62 && b[this.i + 1] === 62) { this.i += 2; break; }
      const k = this.next(); if (k === null) break;
      const v = this.next();
      if (k && k.n != null) d[k.n] = v;
    }
    return { d };
  }
  litString() {
    const b = this.b; const out = []; let depth = 1; this.i++;
    while (this.i < b.length) {
      let c = b[this.i++];
      if (c === 92) {
        c = b[this.i++];
        const map = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
        if (map[c] != null) out.push(map[c]);
        else if (c >= 48 && c <= 55) { let v = c - 48; for (let k = 0; k < 2 && b[this.i] >= 48 && b[this.i] <= 55; k++) v = v * 8 + (b[this.i++] - 48); out.push(v & 255); }
        else if (c === 13) { if (b[this.i] === 10) this.i++; }
        else if (c === 10) { /* line continuation */ }
        else out.push(c);
        continue;
      }
      if (c === 40) depth++;
      else if (c === 41 && --depth === 0) break;
      out.push(c);
    }
    return out;
  }
  hexString() {
    const b = this.b; this.i++; let s = '';
    while (this.i < b.length && b[this.i] !== 62) { const c = b[this.i++]; if (!WS.has(c)) s += String.fromCharCode(c); }
    this.i++;
    if (s.length % 2) s += '0';
    const out = []; for (let k = 0; k < s.length; k += 2) out.push(parseInt(s.slice(k, k + 2), 16));
    return out;
  }
}
const bytesStr = (a) => { let s = ''; for (const c of a) s += String.fromCharCode(c); return s; };
const bytesInt = (a) => a.reduce((v, c) => v * 256 + c, 0);

/** ToUnicode CMap → { map: Map(code→string), bytes: code length }. */
function parseCMap(bytes) {
  const L = new Lexer(bytes); const map = new Map(); let bw = 1;
  const stack = [];
  const u16 = (a) => { let s = ''; for (let k = 0; k + 1 < a.length; k += 2) s += String.fromCharCode(a[k] * 256 + a[k + 1]); if (a.length % 2) s += String.fromCharCode(a[a.length - 1]); return s; };
  for (let t = L.next(); t !== null; t = L.next()) {
    if (t && t.op === 'endcodespacerange') { const lo = stack.find((x) => x && x.s); if (lo) bw = lo.s.length; stack.length = 0; }
    else if (t && t.op === 'endbfchar') { for (let k = 0; k + 1 < stack.length; k += 2) if (stack[k].s && stack[k + 1].s) map.set(bytesInt(stack[k].s), u16(stack[k + 1].s)); stack.length = 0; }
    else if (t && t.op === 'endbfrange') {
      for (let k = 0; k + 2 < stack.length; k += 3) {
        const lo = bytesInt(stack[k].s || []), hi = bytesInt(stack[k + 1].s || []), dst = stack[k + 2];
        if (Array.isArray(dst)) dst.forEach((d, j) => d.s && map.set(lo + j, u16(d.s)));
        else if (dst && dst.s) { const base = dst.s.slice(); for (let c = lo; c <= hi && c - lo < 65536; c++) { const v = base.slice(); v[v.length - 1] += c - lo; map.set(c, u16(v)); } }
      }
      stack.length = 0;
    } else if (t && (t.op === 'begincodespacerange' || t.op === 'beginbfchar' || t.op === 'beginbfrange')) stack.length = 0;
    else stack.push(t);
  }
  return { map, bytes: bw };
}

// WinAnsi bytes 0x80–0x9F that differ from Latin-1
const WINANSI = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ' };

/** Font family / weight / italic from a PDF BaseFont name. */
export function pdfFontName(base) {
  let s = String(base || 'Helvetica').replace(/^[A-Z]{6}\+/, '');
  const style = s.includes('-') ? s.slice(s.indexOf('-') + 1) : s.includes(',') ? s.slice(s.indexOf(',') + 1) : '';
  let fam = s.split(/[-,]/)[0].replace(/(PSMT|PS|MT)$/, '');
  const known = { Helvetica: 'Arial', Times: 'Times New Roman', TimesNewRoman: 'Times New Roman', Courier: 'Courier New', CourierNew: 'Courier New', ArialNarrow: 'Arial Narrow' };
  fam = known[fam] || fam.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  const all = s + ' ' + style;
  const weight = /Black|Heavy/i.test(all) ? 900 : /ExtraBold|UltraBold/i.test(all) ? 800 : /Bold/i.test(all) ? (/Semi|Demi/i.test(all) ? 600 : 700) : /Light/i.test(all) ? 300 : /Thin/i.test(all) ? 100 : /Medium/i.test(all) ? 500 : 400;
  return { family: fam, weight, italic: /Italic|Oblique/i.test(all) };
}

/**
 * Parses a PDF (or PDF-compatible .ai). opts: { pages: [indices] | null (all) }.
 * Returns { pages: [{ w, h, objs }], images }.
 */
// PDF writers (Chromium/Skia, Illustrator) emit one Tj per glyph run; join runs on one baseline back into words/lines.
export function mergeTextRuns(objs) {
  const same = (a, b) => a.font === b.font && a.weight === b.weight && !!a.italic === !!b.italic && Math.abs(a.size - b.size) < 0.05 && JSON.stringify(a.fill) === JSON.stringify(b.fill) && a.stroke === b.stroke && [0, 1, 2, 3].every((i) => Math.abs(a.m[i] - b.m[i]) < 1e-3);
  for (let i = 0; i < objs.length; i++) {
    const a = objs[i];
    if (a.type === 'group') { mergeTextRuns(a.children); continue; }
    if (a.type !== 'text' || !a._e) continue;
    while (i + 1 < objs.length) {
      const b = objs[i + 1];
      if (b.type !== 'text' || !b._s || !same(a, b)) break;
      const ux = a.m[0], uy = a.m[1], ul = Math.hypot(ux, uy) || 1;
      const dx = b._s[0] - a._e[0], dy = b._s[1] - a._e[1];
      const along = (dx * ux + dy * uy) / ul, across = Math.abs((-dx * uy + dy * ux) / ul);
      if (across > a.size * 0.2 || along < -a.size * 0.5 || along > a.size * 0.8) break;
      a.text += (along > a.size * 0.18 || a._sp || b._lsp ? ' ' : '') + b.text;
      a._e = b._e; a._sp = b._sp; objs.splice(i + 1, 1);
    }
  }
  for (const o of objs) if (o.type === 'text') { delete o._s; delete o._e; delete o._sp; delete o._lsp; }
}

export async function parsePdf(bytes, opts = {}) {
  const L = await pdfLib();
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, PDFRawStream, PDFStream, PDFString, PDFHexString, PDFRef, decodePDFRawStream } = L;
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const ctx = pdf.context;
  const R = (o) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const get = (d, k) => (d && d.get ? R(d.get(PDFName.of(k))) : undefined);
  const num = (o) => { o = R(o); return o instanceof PDFNumber ? o.asNumber() : typeof o?.asNumber === 'function' ? o.asNumber() : NaN; };
  const arr = (o) => { o = R(o); return o instanceof PDFArray ? o.asArray().map(R) : []; };
  const nm = (o) => { o = R(o); return o instanceof PDFName ? o.decodeText() : o?.decodeText ? o.decodeText() : String(o ?? ''); };
  const decode = (s) => {
    s = R(s);
    if (!s) return new Uint8Array();
    try { if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode(); } catch { /* unsupported filter */ }
    if (s.getContents) return s.getContents();
    return new Uint8Array();
  };
  const filters = (s) => { const f = get(s.dict, 'Filter'); return f instanceof PDFArray ? arr(f).map(nm) : f ? [nm(f)] : []; };
  const inherited = (node, key) => { for (let n = node, k = 0; n && k < 30; n = get(n, 'Parent'), k++) { const v = get(n, key); if (v) return v; } return undefined; };

  const fontCache = new Map();
  const fontOf = (fd) => {
    if (!fd) return { family: 'Arial', weight: 400, italic: false, two: false, widths: () => 500 };
    if (fontCache.has(fd)) return fontCache.get(fd);
    const sub = nm(get(fd, 'Subtype'));
    const two = sub === 'Type0';
    let base = nm(get(fd, 'BaseFont'));
    let desc = fd;
    if (two) { const df = arr(get(fd, 'DescendantFonts'))[0]; if (df) { desc = df; base = nm(get(df, 'BaseFont')) || base; } }
    const info = pdfFontName(base);
    let cmap = null;
    const tu = get(fd, 'ToUnicode');
    if (tu && tu instanceof PDFStream) { try { cmap = parseCMap(decode(tu)); } catch { cmap = null; } }
    let widths;
    if (two) {
      const W = arr(get(desc, 'W')); const dw = num(get(desc, 'DW')) || 1000; const map = new Map();
      for (let k = 0; k < W.length;) {
        const c0 = num(W[k]); const nx = W[k + 1];
        if (nx instanceof PDFArray) { arr(nx).forEach((w, j) => map.set(c0 + j, num(w))); k += 2; }
        else { const c1 = num(nx), w = num(W[k + 2]); for (let c = c0; c <= c1 && c - c0 < 65536; c++) map.set(c, w); k += 3; }
      }
      widths = (c) => map.get(c) ?? dw;
    } else {
      const fc = num(get(fd, 'FirstChar')) || 0; const W = arr(get(fd, 'Widths')).map(num);
      const fdsc = get(fd, 'FontDescriptor'); const mw = num(get(fdsc, 'MissingWidth')) || 500;
      widths = (c) => (c >= fc && c - fc < W.length ? W[c - fc] : mw);
    }
    const f = { ...info, two, cmap, widths, type3: sub === 'Type3', fm: sub === 'Type3' ? arr(get(fd, 'FontMatrix')).map(num) : null };
    fontCache.set(fd, f);
    return f;
  };
  const decodeText = (font, bytesArr) => {
    const codes = [];
    const two = font.two || (font.cmap && font.cmap.bytes === 2);
    for (let k = 0; k < bytesArr.length; k += two ? 2 : 1) codes.push(two ? (bytesArr[k] << 8) | (bytesArr[k + 1] ?? 0) : bytesArr[k]);
    let s = '';
    for (const c of codes) {
      let ch = font.cmap?.map.get(c);
      if (ch == null) ch = two ? '' : (WINANSI[c] || String.fromCharCode(c));
      s += ch;
    }
    return { s, codes, two };
  };

  const images = {};
  const imageXObject = (st) => {
    const W = num(get(st.dict, 'Width')), H = num(get(st.dict, 'Height'));
    if (!(W > 0 && H > 0)) return null;
    const fl = filters(st);
    if (fl.includes('DCTDecode') && fl.length === 1) {
      const raw = st.getContents();
      let s = ''; for (let k = 0; k < raw.length; k += 8192) s += String.fromCharCode.apply(null, raw.subarray(k, k + 8192));
      return { url: 'data:image/jpeg;base64,' + btoa(s), W, H };
    }
    const bpc = num(get(st.dict, 'BitsPerComponent')) || 8;
    if (bpc !== 8) return null;
    let cs = get(st.dict, 'ColorSpace'); let n = 3;
    const csn = cs instanceof PDFArray ? nm(arr(cs)[0]) : nm(cs);
    if (csn === 'DeviceGray' || csn === 'CalGray') n = 1; else if (csn === 'DeviceCMYK') n = 4;
    else if (csn === 'ICCBased') n = num(get(arr(cs)[1]?.dict, 'N')) || 3;
    else if (csn !== 'DeviceRGB' && csn !== 'CalRGB') return null;
    const data = decode(st);
    if (data.length < W * H * n) return null;
    let alpha = null;
    const sm = get(st.dict, 'SMask');
    if (sm instanceof PDFStream) { const a = decode(sm); if (a.length >= W * H) alpha = a; }
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const c2 = cv.getContext('2d'); const id = c2.createImageData(W, H); const px = id.data;
    for (let p = 0, q = 0; p < W * H; p++, q += n) {
      let r, g, b;
      if (n === 1) r = g = b = data[q];
      else if (n === 4) { const k = data[q + 3] / 255; r = 255 * (1 - data[q] / 255) * (1 - k); g = 255 * (1 - data[q + 1] / 255) * (1 - k); b = 255 * (1 - data[q + 2] / 255) * (1 - k); }
      else { r = data[q]; g = data[q + 1]; b = data[q + 2]; }
      px[p * 4] = r; px[p * 4 + 1] = g; px[p * 4 + 2] = b; px[p * 4 + 3] = alpha ? alpha[p] : 255;
    }
    c2.putImageData(id, 0, 0);
    return { url: cv.toDataURL('image/png'), W, H };
  };

  /** Colour from operands in colour space cs → { p, a }. */
  const shadingPaint = (sh, ctm) => {
    sh = R(sh); const d = sh instanceof PDFStream ? sh.dict : sh;
    if (!d) return '#888888';
    const type = num(get(d, 'ShadingType'));
    let fn = get(d, 'Function'); if (fn instanceof PDFArray) fn = arr(fn)[0];
    const fd = fn instanceof PDFStream ? fn.dict : fn;
    const csn = (() => { const c = get(d, 'ColorSpace'); return c instanceof PDFArray ? nm(arr(c)[0]) : nm(c); })();
    const col = (a) => (a.length === 1 ? hex3(a[0], a[0], a[0]) : a.length === 4 ? cmyk(...a) : hex3(a[0], a[1], a[2]));
    const stops = [];
    const addFn = (f, t0, t1) => {
      const dd = f instanceof PDFStream ? f.dict : f; if (!dd) return;
      const ft = num(get(dd, 'FunctionType'));
      if (ft === 2) { const c0 = arr(get(dd, 'C0')).map(num), c1 = arr(get(dd, 'C1')).map(num); stops.push({ o: t0, c: col(c0.length ? c0 : [0]) }, { o: t1, c: col(c1.length ? c1 : [1]) }); }
      else if (ft === 3) { const fs = arr(get(dd, 'Functions')); const bounds = [0, ...arr(get(dd, 'Bounds')).map(num), 1]; fs.forEach((g, k) => addFn(g, bounds[k], bounds[k + 1])); }
    };
    if (fd) addFn(fn, 0, 1);
    const st = [];
    for (const s of stops) if (!st.length || Math.abs(st[st.length - 1].o - s.o) > 1e-6 || st[st.length - 1].c !== s.c) st.push(s);
    if (st.length < 2) return st[0]?.c || '#888888';
    void csn;
    if (type === 3) return { g: 'radial', stops: st };
    const co = arr(get(d, 'Coords')).map(num);
    let dx = (co[2] ?? 1) - (co[0] ?? 0), dy = (co[3] ?? 0) - (co[1] ?? 0);
    [dx, dy] = [ctm[0] * dx + ctm[2] * dy, ctm[1] * dx + ctm[3] * dy];
    return { g: 'linear', angle: Math.round((Math.atan2(-dy, dx) * 180) / Math.PI * 100) / 100, stops: st };
  };

  const pageList = pdf.getPages();
  const want = opts.pages || pageList.map((_, i) => i);
  const outPages = [];
  for (const pi of want) {
    const page = pageList[pi]; if (!page) continue;
    const node = page.node;
    const box = (() => { const cb = inherited(node, 'CropBox') || inherited(node, 'MediaBox'); const a = arr(cb).map(num); return a.length === 4 ? [Math.min(a[0], a[2]), Math.min(a[1], a[3]), Math.max(a[0], a[2]), Math.max(a[1], a[3])] : [0, 0, 612, 792]; })();
    const rotate = ((num(inherited(node, 'Rotate')) || 0) % 360 + 360) % 360;
    let W = box[2] - box[0], H = box[3] - box[1];
    let base = [1, 0, 0, -1, -box[0], box[3]];
    if (rotate === 90) { base = mul([0, 1, -1, 0, H, 0], base); [W, H] = [H, W]; }
    else if (rotate === 180) base = mul([-1, 0, 0, -1, W, H], base);
    else if (rotate === 270) { base = mul([0, -1, 1, 0, 0, W], base); [W, H] = [H, W]; }
    const objs = [];
    const contents = R(node.get(PDFName.of('Contents')));
    const parts = contents instanceof PDFArray ? arr(contents) : contents ? [contents] : [];
    const chunks = parts.map(decode);
    const total = chunks.reduce((s, c) => s + c.length + 1, 0);
    const all = new Uint8Array(total); let off = 0;
    for (const c of chunks) { all.set(c, off); off += c.length; all[off++] = 10; }
    run(all, inherited(node, 'Resources'), base, objs, 0);
    mergeTextRuns(objs);
    outPages.push({ w: W, h: H, objs });
  }
  return { pages: outPages, images };

  function run(bytes, res, ctm0, out, depth) {
    if (depth > 12) return;
    const lex = new Lexer(bytes);
    const gs = {
      ctm: ctm0, fill: '#000000', stroke: '#000000', fa: 1, sa: 1, lw: 1, cap: 'butt', join: 'miter', miter: 10, dash: null,
      fcs: 1, scs: 1, fpat: false, spat: false, font: null, size: 12, Tc: 0, Tw: 0, Tz: 100, TL: 0, Ts: 0, Tr: 0,
    };
    const stack = [];
    let B = new SubBuilder();
    let Tm = G.I(), Tlm = G.I();
    let ops = [];
    let cx = 0, cy = 0;
    const P = (x, y) => ap(gs.ctm, x, y);
    const resGet = (cat, name) => get(get(res, cat), name);
    const csInfo = (name) => {
      if (['DeviceGray', 'G', 'CalGray'].includes(name)) return { n: 1 };
      if (['DeviceRGB', 'RGB', 'CalRGB'].includes(name)) return { n: 3 };
      if (['DeviceCMYK', 'CMYK'].includes(name)) return { n: 4 };
      if (name === 'Pattern') return { n: 0, pat: true };
      const c = resGet('ColorSpace', name);
      if (c instanceof PDFArray) {
        const a = arr(c); const k = nm(a[0]);
        if (k === 'ICCBased') return { n: num(get(a[1]?.dict, 'N')) || 3 };
        if (k === 'Separation') {
          // tint transform: Type 2 (exponential) functions are evaluated, anything else falls back to grey
          const fn = a[3], alt = nm(a[2]), info = { n: 1, sep: true, name: nm(a[1]) };
          const ft = fn && (fn.dict || fn) && num(get(fn.dict || fn, 'FunctionType'));
          if (ft === 2) { const d = fn.dict || fn; const c0 = arr(get(d, 'C0')).map(num), c1 = arr(get(d, 'C1')).map(num); info.alt = { cs: alt, c0: c0.length ? c0 : [0], c1: c1.length ? c1 : [1], N: num(get(d, 'N')) || 1 }; }
          return info;
        }
        if (k === 'DeviceN') return { n: arr(a[1]).length || 1, sep: true };
        if (k === 'Pattern') return { n: 0, pat: true };
        if (k === 'Indexed') return { n: 1, idx: true };
        if (k === 'CalRGB' || k === 'Lab') return { n: 3 };
        if (k === 'CalGray') return { n: 1 };
      }
      return { n: 3 };
    };
    const colorFrom = (vals, info) => {
      const v = vals.filter((x) => typeof x === 'number');
      if (info && info.sep && info.alt) {
        const t = Math.pow(Math.max(0, Math.min(1, v[0] ?? 1)), info.alt.N), { c0, c1 } = info.alt;
        const c = c1.map((x, i) => (c0[i] ?? 0) + t * (x - (c0[i] ?? 0)));
        if (c.length === 4) return cmyk(...c);
        if (c.length === 3) return hex3(c[0], c[1], c[2]);
        return hex3(c[0], c[0], c[0]);
      }
      if (info && info.sep) { const t = v[0] ?? 1; return hex3(1 - t, 1 - t, 1 - t); }
      if (v.length === 1) return hex3(v[0], v[0], v[0]);
      if (v.length === 4) return cmyk(...v);
      if (v.length >= 3) return hex3(v[0], v[1], v[2]);
      return '#000000';
    };
    const paint = (fill, stroke, evenodd) => {
      const subs = B.result(); B = new SubBuilder();
      if (!subs.length || (!fill && !stroke)) return;
      const k = G.matScale(gs.ctm);
      const o = M.makePath(subs, {
        fill: fill ? gs.fill : null, stroke: stroke ? gs.stroke : null, sw: Math.max(0.01, (gs.lw || 0) * k || 0.25),
        cap: gs.cap, join: gs.join, miter: gs.miter, dash: gs.dash && gs.dash.length ? gs.dash.map((d) => d * k) : null,
        opacity: fill ? gs.fa : gs.sa,
      });
      if (stroke && !gs.lw) o.sw = Math.max(0.25, k * 0.1);
      o.fillRule = evenodd ? 'evenodd' : 'nonzero';
      out.push(o);
    };
    const showText = (items) => {
      const f = gs.font || fontOf(null);
      let txt = '', adv = 0;
      for (const it of items) {
        if (typeof it === 'number') { const d = (-it / 1000) * gs.size; adv += d * (gs.Tz / 100); if (it < -180 && txt && !txt.endsWith(' ')) txt += ' '; continue; }
        const dt = decodeText(f, it);
        txt += dt.s;
        for (const c of dt.codes) {
          const w0 = f.type3 && f.fm ? f.widths(c) * f.fm[0] * 1000 : f.widths(c);
          adv += ((w0 / 1000) * gs.size + gs.Tc + (!dt.two && c === 32 ? gs.Tw : 0)) * (gs.Tz / 100);
        }
      }
      const Trm = mul(gs.ctm, mul(Tm, [1, 0, 0, 1, 0, gs.Ts]));
      if (txt.trim() && gs.Tr !== 3 && gs.Tr !== 7) {
        const lead = txt.length - txt.trimStart().length;
        let m = mul(Trm, [1, 0, 0, -1, 0, 0]);
        if (lead) { const per = adv / Math.max(1, txt.length); m = mul(m, tr(per * lead, 0)); }
        const k = Math.hypot(m[0], m[1]) || 1, ky = Math.hypot(m[2], m[3]) || 1;
        const t = M.makeText(0, 0, txt.trim(), { fill: gs.Tr === 1 ? null : gs.fill, stroke: gs.Tr === 1 || gs.Tr === 2 ? gs.stroke : null, sw: gs.lw * k || 1, opacity: gs.fa });
        t.font = f.family; t.weight = f.weight; t.italic = f.italic;
        t.size = +(gs.size * ky).toFixed(3);
        t.m = mul(m, [1 / ky, 0, 0, 1 / ky, 0, 0]).map((v) => +v.toFixed(6));
        if (Math.abs(gs.Tz - 100) > 0.5) t.m = mul(t.m, [gs.Tz / 100, 0, 0, 1, 0, 0]);
        t._s = ap(Trm, 0, 0); t._e = ap(Trm, adv, 0); t._sp = /\s$/.test(txt); t._lsp = /^\s/.test(txt);
        out.push(t);
      }
      Tm = mul(Tm, tr(adv, 0));
    };
    for (let t = lex.next(); t !== null; t = lex.next()) {
      if (!(t && t.op !== undefined) || ['[', ']', '{', '}', ')', '>'].includes(t.op)) { ops.push(t); continue; }
      const op = t.op, a = ops; ops = [];
      const n = (k) => (typeof a[k] === 'number' ? a[k] : 0);
      switch (op) {
        case 'q': stack.push({ ...gs }); break;
        case 'Q': if (stack.length) Object.assign(gs, stack.pop()); break;
        case 'cm': gs.ctm = mul(gs.ctm, [n(0), n(1), n(2), n(3), n(4), n(5)]); break;
        case 'w': gs.lw = n(0); break;
        case 'J': gs.cap = ['butt', 'round', 'square'][n(0)] || 'butt'; break;
        case 'j': gs.join = ['miter', 'round', 'bevel'][n(0)] || 'miter'; break;
        case 'M': gs.miter = n(0) || 10; break;
        case 'd': gs.dash = Array.isArray(a[0]) ? a[0].filter((x) => typeof x === 'number') : null; if (gs.dash && !gs.dash.some((x) => x > 0)) gs.dash = null; break;
        case 'gs': {
          const e = resGet('ExtGState', a[0]?.n);
          if (e) { const ca = num(get(e, 'ca')), CA = num(get(e, 'CA')), lw = num(get(e, 'LW')); if (Number.isFinite(ca)) gs.fa = ca; if (Number.isFinite(CA)) gs.sa = CA; if (Number.isFinite(lw)) gs.lw = lw; }
          break;
        }
        case 'm': cx = n(0); cy = n(1); B.move(...P(cx, cy)); break;
        case 'l': cx = n(0); cy = n(1); B.line(...P(cx, cy)); break;
        case 'c': B.curve(...P(n(0), n(1)), ...P(n(2), n(3)), ...P(n(4), n(5))); cx = n(4); cy = n(5); break;
        case 'v': B.curve(...P(cx, cy), ...P(n(0), n(1)), ...P(n(2), n(3))); cx = n(2); cy = n(3); break;
        case 'y': B.curve(...P(n(0), n(1)), ...P(n(2), n(3)), ...P(n(2), n(3))); cx = n(2); cy = n(3); break;
        case 'h': B.close(); break;
        case 're': { const x = n(0), y = n(1), w = n(2), h = n(3); B.move(...P(x, y)); B.line(...P(x + w, y)); B.line(...P(x + w, y + h)); B.line(...P(x, y + h)); B.close(); cx = x; cy = y; break; }
        case 'f': case 'F': paint(true, false, false); break;
        case 'f*': paint(true, false, true); break;
        case 'S': paint(false, true, false); break;
        case 's': B.close(); paint(false, true, false); break;
        case 'B': paint(true, true, false); break;
        case 'B*': paint(true, true, true); break;
        case 'b': B.close(); paint(true, true, false); break;
        case 'b*': B.close(); paint(true, true, true); break;
        case 'n': B = new SubBuilder(); break;
        case 'W': case 'W*': break;
        case 'g': gs.fill = colorFrom([n(0)]); gs.fpat = false; break;
        case 'G': gs.stroke = colorFrom([n(0)]); break;
        case 'rg': gs.fill = colorFrom([n(0), n(1), n(2)]); gs.fpat = false; break;
        case 'RG': gs.stroke = colorFrom([n(0), n(1), n(2)]); break;
        case 'k': gs.fill = colorFrom([n(0), n(1), n(2), n(3)]); gs.fpat = false; break;
        case 'K': gs.stroke = colorFrom([n(0), n(1), n(2), n(3)]); break;
        case 'cs': gs.fcs = csInfo(a[0]?.n); gs.fill = gs.fcs.n === 1 ? (gs.fcs.sep ? hex3(0, 0, 0) : '#000000') : '#000000'; break;
        case 'CS': gs.scs = csInfo(a[0]?.n); gs.stroke = '#000000'; break;
        case 'sc': case 'scn': {
          const pn = a.find((x) => x && x.n);
          if (pn) { const pat = resGet('Pattern', pn.n); const sh = pat && (get(pat instanceof PDFStream ? pat.dict : pat, 'Shading')); gs.fill = sh ? shadingPaint(sh, gs.ctm) : '#888888'; gs.fpat = true; }
          else gs.fill = colorFrom(a, gs.fcs);
          break;
        }
        case 'SC': case 'SCN': {
          const pn = a.find((x) => x && x.n);
          if (pn) { const pat = resGet('Pattern', pn.n); const sh = pat && get(pat instanceof PDFStream ? pat.dict : pat, 'Shading'); const p = sh ? shadingPaint(sh, gs.ctm) : '#888888'; gs.stroke = typeof p === 'string' ? p : p.stops[0].c; }
          else gs.stroke = colorFrom(a, gs.scs);
          break;
        }
        case 'sh': {
          // paint the shading over the current clip: approximate with the page box of this content
          break;
        }
        case 'BT': Tm = G.I(); Tlm = G.I(); break;
        case 'ET': break;
        case 'Tf': { const fd = resGet('Font', a[0]?.n); gs.font = fontOf(fd instanceof PDFDict ? fd : null); gs.size = n(1); break; }
        case 'Tc': gs.Tc = n(0); break;
        case 'Tw': gs.Tw = n(0); break;
        case 'Tz': gs.Tz = n(0); break;
        case 'TL': gs.TL = n(0); break;
        case 'Ts': gs.Ts = n(0); break;
        case 'Tr': gs.Tr = n(0); break;
        case 'Td': Tlm = mul(Tlm, tr(n(0), n(1))); Tm = Tlm.slice(); break;
        case 'TD': gs.TL = -n(1); Tlm = mul(Tlm, tr(n(0), n(1))); Tm = Tlm.slice(); break;
        case 'Tm': Tlm = [n(0), n(1), n(2), n(3), n(4), n(5)]; Tm = Tlm.slice(); break;
        case 'T*': Tlm = mul(Tlm, tr(0, -gs.TL)); Tm = Tlm.slice(); break;
        case 'Tj': if (a[0]?.s) showText([a[0].s]); break;
        case "'": Tlm = mul(Tlm, tr(0, -gs.TL)); Tm = Tlm.slice(); if (a[0]?.s) showText([a[0].s]); break;
        case '"': gs.Tw = n(0); gs.Tc = n(1); Tlm = mul(Tlm, tr(0, -gs.TL)); Tm = Tlm.slice(); if (a[2]?.s) showText([a[2].s]); break;
        case 'TJ': if (Array.isArray(a[0])) showText(a[0].map((x) => (x && x.s ? x.s : x))); break;
        case 'Do': {
          const xo = resGet('XObject', a[0]?.n);
          if (!(xo instanceof PDFStream)) break;
          const st = nm(get(xo.dict, 'Subtype'));
          if (st === 'Form') {
            const fm = arr(get(xo.dict, 'Matrix')).map(num);
            const sub = [];
            run(decode(xo), get(xo.dict, 'Resources') || res, fm.length === 6 ? mul(gs.ctm, fm) : gs.ctm, sub, depth + 1);
            if (sub.length > 1 && get(xo.dict, 'Group')) out.push(M.makeGroup(sub, { opacity: gs.fa }));
            else out.push(...sub);
          } else if (st === 'Image') {
            if (get(xo.dict, 'ImageMask')) break;
            const im = imageXObject(xo); if (!im) break;
            const key = M.uid('img'); images[key] = im.url;
            const o = M.makeImage(key, im.W, im.H, 0, 0);
            o.m = mul(gs.ctm, [1 / im.W, 0, 0, -1 / im.H, 0, 1]).map((v) => +v.toFixed(6));
            o.opacity = gs.fa;
            out.push(o);
          }
          break;
        }
        case 'BI': { // inline image: skip to EI
          const b = lex.b; let k = lex.i;
          while (k < b.length - 2 && !(b[k] === 69 && b[k + 1] === 73 && WS.has(b[k + 2]) && WS.has(b[k - 1]))) k++;
          lex.i = k + 2; break;
        }
        default: break;
      }
    }
  }
}

/** Drops redundant full-page white rectangles that PDF writers put behind content. */
export function stripPageBackground(page) {
  const o = page.objs[0];
  if (o && o.type === 'path' && o.fill && /^#fff(fff)?$/i.test(o.fill) && !o.stroke && o.subs.length === 1) {
    const b = G.subsBox(o.subs);
    if (b[0] <= 0.5 && b[1] <= 0.5 && b[2] >= page.w - 0.5 && b[3] >= page.h - 0.5) page.objs.shift();
  }
  return page;
}
