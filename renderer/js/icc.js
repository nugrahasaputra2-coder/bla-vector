// 0.19: a small ICC reader for soft-proofing — CMYK output profiles with lut8 / lut16 (mft1 / mft2) tags, which is
// what the press profiles in Windows' colour folder use (FOGRA, GRACoL, Japan Color, SNAP). Pure functions, no DOM.
// A2B1 (CMYK → Lab, relative colorimetric) gives the printed colour, 'wtpt' the paper white, 'gamt' the gamut tag.

const D50 = [0.9642, 1, 0.8249];

/** Parses an ICC profile (Uint8Array). Returns { cs, pcs, desc, white, a2b, gamt } or throws. */
export function parseIcc(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 132) throw new Error('Profil ICC terlalu pendek');
  const str = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
  if (str(36, 4) !== 'acsp') throw new Error('Bukan profil ICC');
  const cs = str(16, 4).trim(), pcs = str(20, 4).trim();
  const tags = {};
  const n = dv.getUint32(128);
  for (let i = 0; i < n; i++) { const o = 132 + i * 12; tags[str(o, 4)] = { off: dv.getUint32(o + 4), size: dv.getUint32(o + 8) }; }
  const s15 = (o) => dv.getInt32(o) / 65536;
  let white = D50.slice();
  if (tags.wtpt) { const o = tags.wtpt.off; if (str(o, 4) === 'XYZ ') white = [s15(o + 8), s15(o + 12), s15(o + 16)]; }
  let desc = '';
  if (tags.desc) {
    const o = tags.desc.off, t = str(o, 4);
    if (t === 'desc') { const len = dv.getUint32(o + 8); desc = str(o + 12, Math.max(0, len - 1)); }
    else if (t === 'mluc') { const cnt = dv.getUint32(o + 8), len = dv.getUint32(o + 20), so = o + dv.getUint32(o + 24); let s = ''; for (let i = 0; i < len / 2 && cnt; i++) s += String.fromCharCode(dv.getUint16(so + i * 2)); desc = s; }
  }
  const lut = (sig) => (tags[sig] ? readLut(b, dv, tags[sig].off) : null);
  return { cs, pcs, desc, white, a2b: lut('A2B1') || lut('A2B0'), a2b0: lut('A2B0'), gamt: lut('gamt') };
}

function readLut(b, dv, off) {
  const type = String.fromCharCode(...b.subarray(off, off + 4));
  if (type !== 'mft1' && type !== 'mft2') return null;   // mAB / mBA not needed for the press profiles we ship against
  const nin = b[off + 8], nout = b[off + 9], g = b[off + 10];
  const wide = type === 'mft2';
  let p = off + 48, inN = 256, outN = 256;
  if (wide) { inN = dv.getUint16(p); outN = dv.getUint16(p + 2); p += 4; }
  const rd = wide ? (i) => dv.getUint16(i) / 65535 : (i) => b[i] / 255, step = wide ? 2 : 1;
  const inT = [];
  for (let i = 0; i < nin; i++) { const t = new Float32Array(inN); for (let j = 0; j < inN; j++) { t[j] = rd(p); p += step; } inT.push(t); }
  const nClut = g ** nin * nout, clut = new Float32Array(nClut);
  for (let i = 0; i < nClut; i++) { clut[i] = rd(p); p += step; }
  const outT = [];
  for (let i = 0; i < nout; i++) { const t = new Float32Array(outN); for (let j = 0; j < outN; j++) { t[j] = rd(p); p += step; } outT.push(t); }
  return { nin, nout, g, inT, clut, outT, wide };
}
const curve = (t, x) => {
  const n = t.length - 1, f = (x < 0 ? 0 : x > 1 ? 1 : x) * n, i = Math.min(n - 1, Math.floor(f)), r = f - i;
  return n <= 0 ? t[0] : t[i] + (t[i + 1] - t[i]) * r;
};
/** Evaluates a lut with inputs in 0–1; returns outputs in 0–1. Multilinear interpolation on the grid. */
export function evalLut(L, input) {
  const { nin, nout, g, inT, clut, outT } = L;
  const idx = new Array(nin), fr = new Array(nin);
  for (let i = 0; i < nin; i++) {
    const v = curve(inT[i], input[i]) * (g - 1);
    const k = Math.min(g - 2, Math.max(0, Math.floor(v)));
    idx[i] = k; fr[i] = Math.min(1, Math.max(0, v - k));
  }
  const out = new Array(nout).fill(0);
  const corners = 1 << nin;
  for (let c = 0; c < corners; c++) {
    let w = 1, pos = 0;
    for (let i = 0; i < nin; i++) {
      const bit = (c >> (nin - 1 - i)) & 1;
      w *= bit ? fr[i] : 1 - fr[i];
      pos = pos * g + idx[i] + bit;
    }
    if (w === 0) continue;
    const base = pos * nout;
    for (let o = 0; o < nout; o++) out[o] += w * clut[base + o];
  }
  for (let o = 0; o < nout; o++) out[o] = curve(outT[o], out[o]);
  return out;
}
/** Lab (PCS encoding of the lut) → [L, a, b]. */
export const decodeLab = (L, y) => (L.wide
  ? [y[0] * 65535 / 65280 * 100, y[1] * 65535 / 256 - 128, y[2] * 65535 / 256 - 128]
  : [y[0] * 100, y[1] * 255 - 128, y[2] * 255 - 128]);
export const encodeLab = (L, lab) => (L.wide
  ? [lab[0] / 100 * 65280 / 65535, (lab[1] + 128) * 256 / 65535, (lab[2] + 128) * 256 / 65535]
  : [lab[0] / 100, (lab[1] + 128) / 255, (lab[2] + 128) / 255]);

// ---------------------------------------------------------------- colour maths (D50 PCS ↔ sRGB)
const fInv = (t) => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29));
const fFwd = (t) => (t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29);
export function labToXyz([L, a, b2]) {
  const fy = (L + 16) / 116;
  return [D50[0] * fInv(fy + a / 500), D50[1] * fInv(fy), D50[2] * fInv(fy - b2 / 200)];
}
export function xyzToLab([X, Y, Z]) {
  const fx = fFwd(X / D50[0]), fy = fFwd(Y / D50[1]), fz = fFwd(Z / D50[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const gam = (v) => { v = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055; return v < 0 ? 0 : v > 1 ? 1 : v; };
const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** XYZ (D50) → sRGB 0–255 (Bradford-adapted to D65), clipped. */
export function xyzToRgb([X, Y, Z]) {
  const r = 3.1338561 * X - 1.6168667 * Y - 0.4906146 * Z;
  const g = -0.9787684 * X + 1.9161415 * Y + 0.0334540 * Z;
  const b = 0.0719453 * X - 0.2289914 * Y + 1.4052427 * Z;
  return [gam(r) * 255, gam(g) * 255, gam(b) * 255];
}
export function rgbToXyz([r, g, b]) {
  const R = lin(r / 255), G = lin(g / 255), B = lin(b / 255);
  return [0.4360747 * R + 0.3850649 * G + 0.1430804 * B, 0.2225045 * R + 0.7168786 * G + 0.0606169 * B, 0.0139322 * R + 0.0971045 * G + 0.7141733 * B];
}
export const rgbToLab = (rgb) => xyzToLab(rgbToXyz(rgb));
export const deltaE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** CMYK (0–1 ×4) → Lab through the profile; paper = true simulates the paper white (absolute colorimetric). */
export function cmykToLab(P, cmyk, paper = true) {
  let lab = decodeLab(P.a2b, evalLut(P.a2b, cmyk));
  if (paper) {
    const xyz = labToXyz(lab).map((v, i) => v * P.white[i] / D50[i]);
    lab = xyzToLab(xyz);
  }
  return lab;
}
export const cmykToRgb = (P, cmyk, paper = true) => xyzToRgb(labToXyz(cmykToLab(P, cmyk, paper)));
/** Is the Lab colour inside the press gamut (profile 'gamt' tag)? null when the profile has none. */
export function labInGamut(P, lab) {
  if (!P.gamt) return null;
  return evalLut(P.gamt, encodeLab(P.gamt, lab))[0] < 0.5;
}
