// Geometry: matrices, cubic beziers, shape generators, bounds, hit testing, flattening.
// Path model: { subs: [{ closed, nodes: [{ x, y, ix, iy, ox, oy }] }] } with ABSOLUTE handle positions.
// A handle equal to its anchor means "no handle" (corner / straight segment).

export const PT_PER = { pt: 1, mm: 72 / 25.4, cm: 72 / 2.54, m: 72 / 0.0254, in: 72, px: 0.75 };
export const KAPPA = 0.5522847498307936;
export const EPS = 1e-6;

// ---------------------------------------------------------------- matrices [a b c d e f]: x' = a x + c y + e
export const I = () => [1, 0, 0, 1, 0, 0];
export const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
export function inv(m) {
  const d = m[0] * m[3] - m[1] * m[2] || EPS;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
export const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const tr = (dx, dy) => [1, 0, 0, 1, dx, dy];
export const sc = (sx, sy, cx = 0, cy = 0) => [sx, 0, 0, sy, cx - sx * cx, cy - sy * cy];
export function rot(rad, cx = 0, cy = 0) {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
}
export const shear = (kx, ky, cx = 0, cy = 0) => mul(tr(cx, cy), mul([1, ky, kx, 1, 0, 0], tr(-cx, -cy)));
export const isIdent = (m) => Math.abs(m[0] - 1) < EPS && Math.abs(m[1]) < EPS && Math.abs(m[2]) < EPS && Math.abs(m[3] - 1) < EPS && Math.abs(m[4]) < EPS && Math.abs(m[5]) < EPS;
export const matScale = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
export const matAngle = (m) => Math.atan2(m[1], m[0]);

// ---------------------------------------------------------------- nodes
export const N = (x, y, ix = x, iy = y, ox = x, oy = y) => ({ x, y, ix, iy, ox, oy });
export const hasIn = (n) => Math.abs(n.ix - n.x) > EPS || Math.abs(n.iy - n.y) > EPS;
export const hasOut = (n) => Math.abs(n.ox - n.x) > EPS || Math.abs(n.oy - n.y) > EPS;
export const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);

/** Iterates segments of a sub: cb(p0x,p0y,c1x,c1y,c2x,c2y,p3x,p3y, index) */
export function eachSeg(sub, cb) {
  const ns = sub.nodes, n = ns.length;
  const last = sub.closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const a = ns[i], b = ns[(i + 1) % n];
    cb(a.x, a.y, a.ox, a.oy, b.ix, b.iy, b.x, b.y, i);
  }
}
export const isLine = (x0, y0, x1, y1, x2, y2, x3, y3) => Math.abs(x1 - x0) + Math.abs(y1 - y0) < EPS && Math.abs(x2 - x3) + Math.abs(y2 - y3) < EPS;

export function bez(t, a, b, c, d) { const u = 1 - t; return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d; }
export function bezD(t, a, b, c, d) { const u = 1 - t; return 3 * u * u * (b - a) + 6 * u * t * (c - b) + 3 * t * t * (d - c); }

/** de Casteljau split of a cubic at t → [left 8, right 8] */
export function splitCubic(x0, y0, x1, y1, x2, y2, x3, y3, t) {
  const L = (a, b) => a + (b - a) * t;
  const ax = L(x0, x1), ay = L(y0, y1), bx = L(x1, x2), by = L(y1, y2), cx = L(x2, x3), cy = L(y2, y3);
  const dx = L(ax, bx), dy = L(ay, by), ex = L(bx, cx), ey = L(by, cy);
  const fx = L(dx, ex), fy = L(dy, ey);
  return [[x0, y0, ax, ay, dx, dy, fx, fy], [fx, fy, ex, ey, cx, cy, x3, y3]];
}

function cubicExtrema(a, b, c, d) {
  // roots of derivative
  const A = -a + 3 * b - 3 * c + d, B = 2 * (a - 2 * b + c), C = b - a;
  const out = [];
  if (Math.abs(A) < 1e-12) { if (Math.abs(B) > 1e-12) out.push(-C / B); }
  else {
    const disc = B * B - 4 * A * C;
    if (disc >= 0) { const s = Math.sqrt(disc); out.push((-B + s) / (2 * A), (-B - s) / (2 * A)); }
  }
  return out.filter((t) => t > 0 && t < 1);
}
export function cubicBox(x0, y0, x1, y1, x2, y2, x3, y3, box) {
  const add = (x, y) => { if (x < box[0]) box[0] = x; if (y < box[1]) box[1] = y; if (x > box[2]) box[2] = x; if (y > box[3]) box[3] = y; };
  add(x0, y0); add(x3, y3);
  for (const t of cubicExtrema(x0, x1, x2, x3)) add(bez(t, x0, x1, x2, x3), bez(t, y0, y1, y2, y3));
  for (const t of cubicExtrema(y0, y1, y2, y3)) add(bez(t, x0, x1, x2, x3), bez(t, y0, y1, y2, y3));
}
export const emptyBox = () => [Infinity, Infinity, -Infinity, -Infinity];
export const boxOk = (b) => b && b[0] <= b[2] && b[1] <= b[3];
export function boxUnion(a, b) { if (!boxOk(b)) return a; if (!boxOk(a)) return b.slice(); return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]; }
export function boxOfPoints(pts) { const b = emptyBox(); for (const [x, y] of pts) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); } return b; }
export const boxHit = (b, x, y, pad = 0) => x >= b[0] - pad && x <= b[2] + pad && y >= b[1] - pad && y <= b[3] + pad;
export const boxInside = (inner, outer) => inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
export const boxIntersects = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
export const boxTransform = (b, m) => boxOfPoints([ap(m, b[0], b[1]), ap(m, b[2], b[1]), ap(m, b[2], b[3]), ap(m, b[0], b[3])]);

export function subsBox(subs) {
  const box = emptyBox();
  for (const s of subs) {
    if (s.nodes.length === 1) { const n = s.nodes[0]; cubicBox(n.x, n.y, n.x, n.y, n.x, n.y, n.x, n.y, box); }
    eachSeg(s, (...a) => cubicBox(...a.slice(0, 8), box));
  }
  return box;
}

// ---------------------------------------------------------------- shape generators (all return subs)
export function rectSubs(x, y, w, h, r = 0) {
  if (w < 0) { x += w; w = -w; } if (h < 0) { y += h; h = -h; }
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (r < EPS) return [{ closed: true, nodes: [N(x, y), N(x + w, y), N(x + w, y + h), N(x, y + h)] }];
  const k = r * (1 - KAPPA);
  return [{ closed: true, nodes: [
    N(x + r, y, x + k, y, x + r, y), N(x + w - r, y, x + w - r, y, x + w - k, y),
    N(x + w, y + r, x + w, y + k, x + w, y + r), N(x + w, y + h - r, x + w, y + h - r, x + w, y + h - k),
    N(x + w - r, y + h, x + w - k, y + h, x + w - r, y + h), N(x + r, y + h, x + r, y + h, x + k, y + h),
    N(x, y + h - r, x, y + h - k, x, y + h - r), N(x, y + r, x, y + r, x, y + k),
  ] }];
}
export function ellipseSubs(cx, cy, rx, ry) {
  rx = Math.abs(rx); ry = Math.abs(ry);
  const kx = rx * KAPPA, ky = ry * KAPPA;
  return [{ closed: true, nodes: [
    N(cx, cy - ry, cx - kx, cy - ry, cx + kx, cy - ry),
    N(cx + rx, cy, cx + rx, cy - ky, cx + rx, cy + ky),
    N(cx, cy + ry, cx + kx, cy + ry, cx - kx, cy + ry),
    N(cx - rx, cy, cx - rx, cy + ky, cx - rx, cy - ky),
  ] }];
}
export function polygonSubs(cx, cy, r, sides = 6, angle = -Math.PI / 2) {
  const nodes = [];
  for (let i = 0; i < sides; i++) { const a = angle + (i * 2 * Math.PI) / sides; nodes.push(N(cx + r * Math.cos(a), cy + r * Math.sin(a))); }
  return [{ closed: true, nodes }];
}
export function starSubs(cx, cy, r1, r2, points = 5, angle = -Math.PI / 2) {
  const nodes = [];
  for (let i = 0; i < points * 2; i++) { const r = i % 2 ? r2 : r1; const a = angle + (i * Math.PI) / points; nodes.push(N(cx + r * Math.cos(a), cy + r * Math.sin(a))); }
  return [{ closed: true, nodes }];
}
/** Arc from (x0,y0) to (x1,y1) bulging like Illustrator's Arc tool (quarter ellipse). */
export function arcSubs(x0, y0, x1, y1, convex = true) {
  const cx = convex ? x0 : x1, cy = convex ? y1 : y0;
  const a = N(x0, y0), b = N(x1, y1);
  a.ox = x0 + (cx - x0) * KAPPA; a.oy = y0 + (cy - y0) * KAPPA;
  b.ix = x1 + (cx - x1) * KAPPA; b.iy = y1 + (cy - y1) * KAPPA;
  return [{ closed: false, nodes: [a, b] }];
}
export function lineSubs(x0, y0, x1, y1) { return [{ closed: false, nodes: [N(x0, y0), N(x1, y1)] }]; }

// ---------------------------------------------------------------- transforms
export function transformNode(n, m) {
  const [x, y] = ap(m, n.x, n.y), [ix, iy] = ap(m, n.ix, n.iy), [ox, oy] = ap(m, n.ox, n.oy);
  n.x = x; n.y = y; n.ix = ix; n.iy = iy; n.ox = ox; n.oy = oy;
}
export function transformSubs(subs, m) { for (const s of subs) for (const n of s.nodes) transformNode(n, m); }
export const cloneSubs = (subs) => subs.map((s) => ({ closed: s.closed, nodes: s.nodes.map((n) => ({ ...n })) }));
export function reverseSub(s) { s.nodes.reverse(); for (const n of s.nodes) { const ix = n.ix, iy = n.iy; n.ix = n.ox; n.iy = n.oy; n.ox = ix; n.oy = iy; } }

// ---------------------------------------------------------------- Path2D
export function subsToPath2D(subs, p = new Path2D()) {
  for (const s of subs) {
    const ns = s.nodes;
    if (!ns.length) continue;
    p.moveTo(ns[0].x, ns[0].y);
    eachSeg(s, (x0, y0, x1, y1, x2, y2, x3, y3) => {
      if (isLine(x0, y0, x1, y1, x2, y2, x3, y3)) p.lineTo(x3, y3); else p.bezierCurveTo(x1, y1, x2, y2, x3, y3);
    });
    if (s.closed) p.closePath();
  }
  return p;
}
export function subsToSvgD(subs, f = (v) => +v.toFixed(3)) {
  let d = '';
  for (const s of subs) {
    const ns = s.nodes;
    if (!ns.length) continue;
    d += `M${f(ns[0].x)} ${f(ns[0].y)}`;
    eachSeg(s, (x0, y0, x1, y1, x2, y2, x3, y3) => {
      d += isLine(x0, y0, x1, y1, x2, y2, x3, y3) ? `L${f(x3)} ${f(y3)}` : `C${f(x1)} ${f(y1)} ${f(x2)} ${f(y2)} ${f(x3)} ${f(y3)}`;
    });
    if (s.closed) d += 'Z';
  }
  return d;
}

// ---------------------------------------------------------------- flatten / nearest point / length
export function flattenSeg(x0, y0, x1, y1, x2, y2, x3, y3, tol = 0.25, out = []) {
  if (isLine(x0, y0, x1, y1, x2, y2, x3, y3)) { out.push([x3, y3]); return out; }
  const len = dist(x0, y0, x1, y1) + dist(x1, y1, x2, y2) + dist(x2, y2, x3, y3);
  const n = Math.max(2, Math.min(256, Math.ceil(Math.sqrt(len / Math.max(tol, 1e-3)) * 1.2)));
  for (let i = 1; i <= n; i++) { const t = i / n; out.push([bez(t, x0, x1, x2, x3), bez(t, y0, y1, y2, y3)]); }
  return out;
}
export function flattenSub(s, tol = 0.25) {
  const ns = s.nodes;
  if (!ns.length) return [];
  const pts = [[ns[0].x, ns[0].y]];
  eachSeg(s, (x0, y0, x1, y1, x2, y2, x3, y3) => flattenSeg(x0, y0, x1, y1, x2, y2, x3, y3, tol, pts));
  if (s.closed && pts.length > 1) { const a = pts[0], b = pts[pts.length - 1]; if (dist(a[0], a[1], b[0], b[1]) < 1e-9) pts.pop(); }
  return pts;
}
export function segLength(x0, y0, x1, y1, x2, y2, x3, y3) {
  if (isLine(x0, y0, x1, y1, x2, y2, x3, y3)) return dist(x0, y0, x3, y3);
  let L = 0, px = x0, py = y0;
  for (let i = 1; i <= 24; i++) { const t = i / 24; const x = bez(t, x0, x1, x2, x3), y = bez(t, y0, y1, y2, y3); L += dist(px, py, x, y); px = x; py = y; }
  return L;
}
export function subLength(s) { let L = 0; eachSeg(s, (...a) => { L += segLength(...a.slice(0, 8)); }); return L; }

/** Nearest point on subs to (x,y): { si, seg, t, x, y, d } */
export function nearestOnSubs(subs, x, y) {
  let best = null;
  subs.forEach((s, si) => eachSeg(s, (x0, y0, x1, y1, x2, y2, x3, y3, seg) => {
    let bt = 0, bd = Infinity;
    const steps = 40;
    for (let i = 0; i <= steps; i++) { const t = i / steps; const d = dist(x, y, bez(t, x0, x1, x2, x3), bez(t, y0, y1, y2, y3)); if (d < bd) { bd = d; bt = t; } }
    let lo = Math.max(0, bt - 1 / steps), hi = Math.min(1, bt + 1 / steps);
    for (let k = 0; k < 20; k++) {
      const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
      const da = dist(x, y, bez(a, x0, x1, x2, x3), bez(a, y0, y1, y2, y3)), db = dist(x, y, bez(b, x0, x1, x2, x3), bez(b, y0, y1, y2, y3));
      if (da < db) hi = b; else lo = a;
    }
    const t = (lo + hi) / 2, px = bez(t, x0, x1, x2, x3), py = bez(t, y0, y1, y2, y3), d = dist(x, y, px, py);
    if (!best || d < best.d) best = { si, seg, t, x: px, y: py, d };
  }));
  return best;
}

/** Inserts an anchor in sub si at segment seg / parameter t (keeps the curve shape). Returns the new node index. */
export function insertNode(subs, si, seg, t) {
  const s = subs[si], ns = s.nodes, a = ns[seg], b = ns[(seg + 1) % ns.length];
  const [L, R] = splitCubic(a.x, a.y, a.ox, a.oy, b.ix, b.iy, b.x, b.y, t);
  a.ox = L[2]; a.oy = L[3];
  const nn = N(L[6], L[7], L[4], L[5], R[2], R[3]);
  b.ix = R[4]; b.iy = R[5];
  ns.splice(seg + 1, 0, nn);
  return seg + 1;
}

/** Point and unit tangent at the start/end of an open sub (for arrowheads). Tangent points outward. */
export function endTangent(s, atEnd) {
  const ns = s.nodes;
  if (ns.length < 2) return null;
  if (!atEnd) {
    const a = ns[0], b = ns[1];
    let tx = a.ox, ty = a.oy;
    if (!hasOut(a)) { tx = b.ix; ty = b.iy; if (dist(tx, ty, a.x, a.y) < EPS) { tx = b.x; ty = b.y; } }
    const L = dist(a.x, a.y, tx, ty) || 1;
    return { x: a.x, y: a.y, dx: (a.x - tx) / L, dy: (a.y - ty) / L };
  }
  const a = ns[ns.length - 1], b = ns[ns.length - 2];
  let tx = a.ix, ty = a.iy;
  if (!hasIn(a)) { tx = b.ox; ty = b.oy; if (dist(tx, ty, a.x, a.y) < EPS) { tx = b.x; ty = b.y; } }
  const L = dist(a.x, a.y, tx, ty) || 1;
  return { x: a.x, y: a.y, dx: (a.x - tx) / L, dy: (a.y - ty) / L };
}

/** Signed area of a flattened closed sub (positive = clockwise in screen coords). */
export function subArea(s) {
  const p = flattenSub(s, 0.5); let a = 0;
  for (let i = 0; i < p.length; i++) { const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length]; a += x0 * y1 - x1 * y0; }
  return a / 2;
}

export function snapAngle(dx, dy, stepDeg = 45) {
  const a = Math.atan2(dy, dx), st = (stepDeg * Math.PI) / 180, r = Math.hypot(dx, dy);
  const s = Math.round(a / st) * st;
  return [Math.cos(s) * r, Math.sin(s) * r];
}

/** Smooth a node: make in/out handles collinear (keeps lengths). */
export function smoothNode(n, prev, next) {
  let dx, dy;
  if (prev && next) { dx = next.x - prev.x; dy = next.y - prev.y; } else if (next) { dx = next.x - n.x; dy = next.y - n.y; } else if (prev) { dx = n.x - prev.x; dy = n.y - prev.y; } else return;
  const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
  const li = prev ? dist(n.x, n.y, prev.x, prev.y) / 3 : 0, lo = next ? dist(n.x, n.y, next.x, next.y) / 3 : 0;
  n.ix = n.x - dx * li; n.iy = n.y - dy * li; n.ox = n.x + dx * lo; n.oy = n.y + dy * lo;
}
