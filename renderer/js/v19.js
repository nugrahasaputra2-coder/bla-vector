// v0.19: proofing and checking. Soft-proof on screen through the real ICC profile of the print condition (CMYK → Lab →
// screen, with paper white), a gamut warning for RGB colours the press cannot reach, and an internal PDF/X checker
// (X-1a / X-4) for exported or outside PDF files. Two-level pivots live in v18.js, scatter / bubble charts in v12.js,
// linked .ods files in v13.js.
import * as R from './render.js';
import * as M from './model.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal, addPanel } from './ui.js';
import { INKS, hexToCmyk, hexToRgb, rgbToHex } from './paint.js';
import * as V17 from './v17.js';
import * as ICC from './icc.js';
export { ICC };

const toast = (m) => emit('toast', m);

// ================================================================ profiles
const profiles = new Map();   // condition id → profile | null (missing)
const pending = new Map();
/** Loads (once) the ICC profile of a print condition. Resolves to the parsed profile or null when the file is missing. */
export function loadProfile(cond = V17.printOf().condition) {
  if (profiles.has(cond)) return Promise.resolve(profiles.get(cond));
  if (pending.has(cond)) return pending.get(cond);
  const info = V17.CONDITIONS[cond];
  const pr = (async () => {
    let P = null;
    try {
      const path = V17.ICC_DIR + info.file;
      if (info && (await window.bla.fs.exists(path))) { const b = await window.bla.fs.read(path); if (b) { P = ICC.parseIcc(b); if (!P.a2b || P.cs !== 'CMYK') P = null; } }
    } catch (e) { console.error(e); P = null; }
    profiles.set(cond, P); pending.delete(cond);
    return P;
  })();
  pending.set(cond, pr);
  return pr;
}
export const profileNow = (cond) => (profiles.has(cond) ? profiles.get(cond) : undefined);

// ================================================================ soft-proof state
export function proofState() {
  S.proof ||= { on: false, cond: null, paper: true, gamut: false, always: false };
  return S.proof;
}
const condOf = () => proofState().cond || V17.printOf().condition;
const active = () => { const v = S.proof; return !!(v && (v.on || v.gamut) && (v.always || R.onScreen())); };
export const GAMUT_COLOR = '#8f8f8f';   // grey, like the usual gamut warning
// simple model when no profile is installed: process inks multiplied on a slightly warm paper, plus a little dot gain
const PAPER_FALLBACK = [246, 244, 238];
function fallbackRgb(cmyk, paper) {
  const base = paper ? PAPER_FALLBACK : [255, 255, 255], out = base.map((v) => v / 255);
  ['c', 'm', 'y', 'k'].forEach((id, i) => {
    let a = cmyk[i]; if (a <= 0) return;
    a = Math.min(1, a + 0.15 * 4 * a * (1 - a));   // ~15 % gain at 50 %
    for (let j = 0; j < 3; j++) out[j] *= 1 - a * (1 - INKS[id][j] / 255);
  });
  return out.map((v) => v * 255);
}
const cache = new Map();
/** Screen colour of a CMYK ink (0–1 ×4) under the proof condition: { hex, lab, model: 'icc' | 'fallback' }. */
export function proofCmyk(cmyk, opts = {}) {
  const cond = opts.cond || condOf(), paper = opts.paper ?? proofState().paper;
  const key = cond + '|' + (paper ? 1 : 0) + '|' + cmyk.map((x) => Math.round(x * 1000)).join(',');
  const hit = cache.get(key); if (hit) return hit;
  const P = profileNow(cond);
  let res;
  if (P) { const lab = ICC.cmykToLab(P, cmyk, paper); res = { hex: rgbToHex(...ICC.xyzToRgb(ICC.labToXyz(lab))), lab, model: 'icc' }; }
  else { const rgb = fallbackRgb(cmyk, paper); res = { hex: rgbToHex(...rgb), lab: ICC.rgbToLab(rgb), model: 'fallback' }; }
  if (cache.size > 4000) cache.clear();
  if (P || P === null) cache.set(key, res);   // don't cache while the profile is still loading
  return res;
}
/** Is an sRGB hex colour out of the press gamut? Uses the profile's gamut tag, else ΔE to its CMYK rendering. */
export function outOfGamut(hex, cond = condOf()) {
  const P = profileNow(cond);
  const src = ICC.rgbToLab(hexToRgb(hex));
  if (P && P.gamt) return ICC.labInGamut(P, src) === false;
  const pr = proofCmyk(hexToCmyk(hex).map((x) => x / 100), { cond, paper: false });
  return ICC.deltaE(src, pr.lab) > 12;
}
const inkCmyk = (ink) => (ink.cs === 'cmyk' ? ink.v : ink.reg ? [ink.t, ink.t, ink.t, ink.t] : ink.alt.map((x) => x * ink.t));
/** Proof colour of a paint (string hex / swatch / CMYK / gradient), or null to leave it. */
export function proofPaint(p, doc = S.doc) {
  const v = proofState(), ink = V17.inkOf(p, doc); if (!ink) return null;
  if (ink.grad) {
    const g = ink.grad;
    const stops = g.stops.map((st, i) => {
      const c = st.c;
      if (v.gamut && !v.on) return { ...st, c: c && outOfGamut(c) && !st.cmyk ? GAMUT_COLOR : c };
      return { ...st, c: v.gamut && !st.cmyk && c && outOfGamut(c) ? GAMUT_COLOR : proofCmyk(ink.stops[i].v).hex };
    });
    return { ...g, stops };
  }
  if (v.gamut && ink.cs === 'cmyk' && ink.rgb && ink.hex && outOfGamut(ink.hex)) return GAMUT_COLOR;
  if (!v.on) return null;
  return proofCmyk(inkCmyk(ink)).hex;
}
const prevPaint = R.getHook('paint');
R.setHook('paint', (p, doc, o, kind) => {
  const base = prevPaint ? prevPaint(p, doc, o, kind) : M.resolvePaint(p, doc);
  if (!p || !active() || S.sepView?.on) return base;   // separation preview wins: it shows plates, not the print
  try { const r = proofPaint(p, doc); return r ?? base; } catch (e) { console.error(e); return base; }
});
// images: a 17³ sRGB → proof lookup table (same RGB → CMYK split as the export), applied per pixel
const luts = new Map(), imgCache = new Map();
const N = 17;
function lutFor(cond, paper, gamut) {
  const key = cond + '|' + paper + '|' + gamut;
  if (luts.has(key)) return luts.get(key);
  const t = new Uint8ClampedArray(N * N * N * 3);
  for (let r = 0; r < N; r++) for (let g = 0; g < N; g++) for (let b = 0; b < N; b++) {
    const hx = rgbToHex(r * 255 / (N - 1), g * 255 / (N - 1), b * 255 / (N - 1));
    let out;
    if (gamut && outOfGamut(hx, cond)) out = hexToRgb(GAMUT_COLOR);
    else out = S.proof.on ? hexToRgb(proofCmyk(hexToCmyk(hx).map((x) => x / 100), { cond, paper }).hex) : hexToRgb(hx);
    t.set(out, ((r * N + g) * N + b) * 3);
  }
  if (profileNow(cond) !== undefined) luts.set(key, t);
  return t;
}
export function proofImage(im, o) {
  const v = S.proof;
  if (!active() || S.sepView?.on) return null;
  const cond = condOf(), lk = cond + '|' + (v.on ? 1 : 0) + (v.paper ? 1 : 0) + (v.gamut ? 1 : 0);
  const key = o.key + '#' + lk;
  if (imgCache.has(key)) return imgCache.get(key);
  const w0 = im.naturalWidth || im.width, h0 = im.naturalHeight || im.height;
  if (!w0 || (im.complete === false)) return null;
  const k = Math.min(1, 1024 / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * k)), hh = Math.max(1, Math.round(h0 * k));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = hh;
  const cx = cv.getContext('2d'); cx.drawImage(im, 0, 0, w, hh);
  const d = cx.getImageData(0, 0, w, hh), px = d.data;
  const T = lutFor(cond, !!v.paper, !!v.gamut), s = (N - 1) / 255;
  for (let i = 0; i < px.length; i += 4) {
    const fr = px[i] * s, fg = px[i + 1] * s, fb = px[i + 2] * s;
    const r0 = Math.min(N - 2, fr | 0), g0 = Math.min(N - 2, fg | 0), b0 = Math.min(N - 2, fb | 0);
    const dr = fr - r0, dg = fg - g0, db = fb - b0;
    for (let c = 0; c < 3; c++) {
      const at = (r, g, b) => T[((r * N + g) * N + b) * 3 + c];
      const c00 = at(r0, g0, b0) * (1 - db) + at(r0, g0, b0 + 1) * db, c01 = at(r0, g0 + 1, b0) * (1 - db) + at(r0, g0 + 1, b0 + 1) * db;
      const c10 = at(r0 + 1, g0, b0) * (1 - db) + at(r0 + 1, g0, b0 + 1) * db, c11 = at(r0 + 1, g0 + 1, b0) * (1 - db) + at(r0 + 1, g0 + 1, b0 + 1) * db;
      px[i + c] = (c00 * (1 - dg) + c01 * dg) * (1 - dr) + (c10 * (1 - dg) + c11 * dg) * dr;
    }
  }
  cx.putImageData(d, 0, 0);
  if (imgCache.size > 60) imgCache.clear();
  if (profileNow(cond) !== undefined) imgCache.set(key, cv);
  return cv;
}
// paper: a white artboard shows the simulated paper colour while soft-proof + paper simulation are on
R.setHook('paper', (ab) => {
  const v = S.proof;
  if (!v || !v.on || !v.paper || !active() || S.sepView?.on) return null;
  const bg = (ab.bg || '#ffffff').toLowerCase();
  if (bg !== '#ffffff' && bg !== '#fff') return null;
  return proofCmyk([0, 0, 0, 0]).hex;
});
const prevImage = R.getHook('image');
R.setHook('image', (im, o) => {
  const a = prevImage ? prevImage(im, o) : null;
  try { return proofImage(a || im, o) || a; } catch (e) { console.error(e); return a; }
});

const redraw = () => { emit('proof'); R.request(); };
async function ensure() {
  const cond = condOf(), had = profileNow(cond) !== undefined;
  const P = await loadProfile(cond);
  if (!had) { cache.clear(); luts.clear(); imgCache.clear(); }
  if (!P) toast(`Profil ${V17.CONDITIONS[cond]?.file || cond} tidak ada — soft-proof memakai model sederhana`);
  return P;
}
/** Soft-proof on / off (toggle when `on` is null). Resolves once the profile is loaded. */
CMD.toggleSoftProof = async (on = null) => {
  const v = proofState(); v.on = on == null ? !v.on : !!on;
  if (v.on) await ensure();
  redraw(); if (on == null) toast(v.on ? `Soft-proof: ${V17.CONDITIONS[condOf()]?.label || condOf()}` : 'Soft-proof mati');
  return v.on;
};
CMD.toggleGamutWarning = async (on = null) => {
  const v = proofState(); v.gamut = on == null ? !v.gamut : !!on;
  if (v.gamut) await ensure();
  imgCache.clear(); redraw(); return v.gamut;
};
/** { cond, paper, gamut, on, always } — any subset. */
CMD.setSoftProof = async (opts = {}) => {
  const v = proofState();
  if (opts.cond !== undefined) v.cond = opts.cond && V17.CONDITIONS[opts.cond] ? opts.cond : null;
  for (const k of ['paper', 'gamut', 'on', 'always']) if (opts[k] !== undefined) v[k] = !!opts[k];
  imgCache.clear();
  if (v.on || v.gamut) await ensure();
  redraw();
  return { ...v };
};
CMD.softProofDialog = async () => {
  const v = proofState();
  const r = await modal('Soft-proof (Pratinjau Cetak)', [
    { key: 'on', label: 'Soft-proof aktif', type: 'check', value: v.on || !v.gamut },
    { key: 'cond', label: 'Kondisi cetak', type: 'select', value: v.cond || '', options: [['', `Sesuai dokumen (${V17.printOf().condition})`], ...Object.values(V17.CONDITIONS).map((c) => [c.id, c.label])] },
    { key: 'paper', label: 'Simulasikan warna kertas', type: 'check', value: v.paper },
    { key: 'gamut', label: 'Peringatan gamut (abu-abu = di luar jangkauan cetak)', type: 'check', value: v.gamut },
  ]);
  if (!r) return null;
  return CMD.setSoftProof({ on: r.on, cond: r.cond || null, paper: r.paper, gamut: r.gamut });
};
/** Report of the selection's colours under the proof: [{ name, kind, src, proof, deltaE, out }]. */
export function proofReport(objs = M.leaves(M.selected())) {
  const out = [];
  for (const o of objs.slice(0, 12)) for (const kind of ['fill', 'stroke']) {
    const ink = V17.inkOf(o[kind]); if (!ink || ink.grad) continue;
    const pr = proofCmyk(inkCmyk(ink), { paper: false });
    const src = ink.hex || (typeof o[kind] === 'string' ? o[kind] : null);
    const de = src ? ICC.deltaE(ICC.rgbToLab(hexToRgb(src)), pr.lab) : null;
    out.push({ name: o.name || (o.type === 'text' ? 'Teks' : 'Objek'), kind, src, proof: pr.hex, deltaE: de == null ? null : Math.round(de * 10) / 10, out: !!(src && ink.rgb && outOfGamut(src)) });
  }
  return out;
}
addPanel({ id: 'proof', title: 'Soft-proof', events: ['proof', 'selection', 'doc'], closed: true, render(b) {
  const v = proofState(), cond = condOf(), P = profileNow(cond);
  const chk = (label, val, fn, title) => h('label', { class: 'row', style: { gap: '6px', fontSize: '11.5px' }, title: title || '' },
    h('input', { type: 'checkbox', checked: !!val, onchange: (e) => fn(e.target.checked) }), label);
  b.append(chk('Soft-proof', v.on, (x) => CMD.toggleSoftProof(x)));
  b.append(chk('Simulasikan kertas', v.paper, (x) => CMD.setSoftProof({ paper: x })));
  b.append(chk('Peringatan gamut', v.gamut, (x) => CMD.toggleGamutWarning(x), 'Warna RGB di luar jangkauan cetak ditampilkan abu-abu'));
  b.append(h('div', { class: 'muted', style: { fontSize: '10.5px', margin: '4px 0' } },
    `${V17.CONDITIONS[cond]?.label || cond} · ${P ? 'profil ICC' : P === null ? 'profil tidak ada, model sederhana' : 'profil belum dimuat'}`));
  b.append(h('button', { class: 'btn', onclick: () => CMD.softProofDialog() }, 'Pengaturan…'));
  const rep = proofReport();
  if (rep.length) {
    const tbl = h('div', { style: { fontSize: '10.5px', marginTop: '6px', display: 'grid', gap: '3px' } });
    for (const r of rep) {
      const box = (c) => h('span', { style: { display: 'inline-block', width: '14px', height: '12px', border: '1px solid #0003', background: c, verticalAlign: 'middle' } });
      tbl.append(h('div', { style: { color: r.out ? '#d93025' : '' } }, `${r.name} ${r.kind === 'fill' ? 'isi' : 'garis'} `, r.src ? box(r.src) : '', ' → ', box(r.proof),
        r.deltaE != null ? ` ΔE ${r.deltaE}` : '', r.out ? ' · di luar gamut' : ''));
    }
    b.append(tbl);
  }
} });

// ================================================================ PDF/X checker (internal — not a certified validator)
const boxOf = (a) => { const v = a.map((x) => x.asNumber?.() ?? +x); return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])]; };
const inside = (a, b, tol = 0.01) => a[0] >= b[0] - tol && a[1] >= b[1] - tol && a[2] <= b[2] + tol && a[3] <= b[3] + tol;
const fmtBox = (b) => b.map((x) => Math.round(x * 10) / 10).join(' ');
/**
 * Checks a PDF against PDF/X-1a:2001 or PDF/X-4 rules that can be read from the file.
 * Returns { ok, standard, version, errors: [text], warns: [text], info: { pages, fonts, ... } }.
 */
export async function checkPdfX(bytes, opts = {}) {
  const L = await V17.pdfLib();
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, PDFStream, PDFString, PDFHexString, PDFNumber, PDFRef, decodePDFRawStream } = L;
  const errors = [], warns = [], info = {};
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const head = String.fromCharCode(...b.subarray(0, 16));
  const hv = /%PDF-(\d)\.(\d)/.exec(head);
  const version = hv ? +hv[1] + +hv[2] / 10 : 0;
  if (!hv) errors.push('Header %PDF tidak ditemukan');
  let pdf;
  try { pdf = await PDFDocument.load(b, { ignoreEncryption: true, updateMetadata: false }); }
  catch (e) { return { ok: false, standard: null, version, errors: ['Gagal membaca PDF: ' + (e.message || e)], warns, info }; }
  const ctx = pdf.context, N = (s) => PDFName.of(s);
  const look = (d, k) => (d && d.lookup ? d.lookup(N(k)) : undefined);
  const txt = (v) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : v instanceof PDFName ? v.decodeText() : v == null ? null : String(v));
  const nm = (v) => (v instanceof PDFName ? v.decodeText() : null);
  if (pdf.isEncrypted) errors.push('PDF terenkripsi — tidak diizinkan di PDF/X');
  // ---------- which standard
  const infoD = ctx.lookup(ctx.trailerInfo.Info);
  const gx = txt(look(infoD, 'GTS_PDFXVersion')), gc = txt(look(infoD, 'GTS_PDFXConformance'));
  let std = opts.standard || null;
  if (!std) std = /PDF\/X-4/.test(gx || '') ? 'x4' : /PDF\/X-1a/.test(gc || '') || /PDF\/X-1/.test(gx || '') ? 'x1a' : null;
  info.gts = gx; info.conformance = gc;
  if (!std) { errors.push('Bukan PDF/X: GTS_PDFXVersion tidak ada di Info'); std = 'x1a'; }
  else if (std === 'x1a' && !/PDF\/X-1a/.test(gc || '')) errors.push('GTS_PDFXConformance harus "PDF/X-1a:2001"');
  else if (std === 'x4' && !/PDF\/X-4/.test(gx || '')) errors.push('GTS_PDFXVersion harus "PDF/X-4"');
  const maxV = std === 'x1a' ? 1.4 : 1.6;
  if (version > maxV + 1e-9) errors.push(`Versi PDF ${version.toFixed(1)} terlalu tinggi (maks ${maxV.toFixed(1)} untuk ${std === 'x1a' ? 'X-1a' : 'X-4'})`);
  // ---------- Info / trailer
  if (!infoD) errors.push('Kamus Info tidak ada');
  else {
    if (!txt(look(infoD, 'Title'))) errors.push('Judul (Title) kosong');
    if (!txt(look(infoD, 'CreationDate'))) errors.push('CreationDate tidak ada');
    if (!txt(look(infoD, 'ModDate'))) errors.push('ModDate tidak ada');
    const tr = nm(look(infoD, 'Trapped'));
    if (tr !== 'True' && tr !== 'False') errors.push('Trapped harus True atau False' + (tr ? ` (sekarang ${tr})` : ''));
  }
  if (!ctx.trailerInfo.ID) errors.push('ID file (trailer /ID) tidak ada');
  if (std === 'x4' && !look(pdf.catalog, 'Metadata')) errors.push('Metadata XMP tidak ada (wajib untuk X-4)');
  // ---------- output intent
  const ois = look(pdf.catalog, 'OutputIntents');
  let oi = null;
  if (ois instanceof PDFArray) for (let i = 0; i < ois.size(); i++) { const d = ois.lookup(i); if (d instanceof PDFDict && nm(look(d, 'S')) === 'GTS_PDFX') oi = d; }
  if (!oi) errors.push('Output intent GTS_PDFX tidak ada');
  else {
    info.condition = txt(look(oi, 'OutputConditionIdentifier'));
    if (!info.condition) errors.push('OutputConditionIdentifier kosong');
    const prof = look(oi, 'DestOutputProfile');
    if (!prof) (std === 'x4' ? errors : warns).push('DestOutputProfile (profil ICC) tidak disematkan' + (std === 'x1a' ? ' — boleh bila kondisi terdaftar, tapi sebaiknya disematkan' : ''));
    else { const n = look(prof.dict || prof, 'N'); info.profileN = n?.asNumber?.(); if (info.profileN && info.profileN !== 4 && info.profileN !== 1) warns.push(`Profil output intent ${info.profileN} kanal (biasanya CMYK)`); }
  }
  // ---------- pages / boxes
  const pages = pdf.getPages(); info.pages = pages.length;
  pages.forEach((pg, i) => {
    const node = pg.node, tag = `Halaman ${i + 1}`;
    const media = boxOf(pg.getMediaBox() ? [pg.getMediaBox().x, pg.getMediaBox().y, pg.getMediaBox().x + pg.getMediaBox().width, pg.getMediaBox().y + pg.getMediaBox().height] : [0, 0, 0, 0]);
    const raw = (k) => { const a = node.lookup(N(k)); return a instanceof PDFArray ? boxOf(a.asArray().map((x) => ctx.lookup(x))) : null; };
    const trim = raw('TrimBox'), art = raw('ArtBox'), bleed = raw('BleedBox');
    if (!trim && !art) errors.push(`${tag}: TrimBox / ArtBox tidak ada`);
    if (trim && art) errors.push(`${tag}: TrimBox dan ArtBox tidak boleh bersamaan`);
    const t = trim || art;
    if (bleed && !inside(bleed, media)) errors.push(`${tag}: BleedBox (${fmtBox(bleed)}) melewati MediaBox (${fmtBox(media)})`);
    if (t && !inside(t, bleed || media)) errors.push(`${tag}: ${trim ? 'TrimBox' : 'ArtBox'} (${fmtBox(t)}) melewati ${bleed ? 'BleedBox' : 'MediaBox'}`);
    if (t && bleed && Math.min(t[0] - bleed[0], t[1] - bleed[1], bleed[2] - t[2], bleed[3] - t[3]) < 0.5) warns.push(`${tag}: tanpa bleed`);
    if (i === 0 && t) info.trim = fmtBox(t);
    const grp = look(node, 'Group');
    if (std === 'x1a' && grp && nm(look(grp, 'S')) === 'Transparency') errors.push(`${tag}: grup transparansi (tidak boleh di X-1a)`);
  });
  // ---------- walk every object
  const fonts = [], seenErr = new Set();
  const once = (list, msg) => { if (!seenErr.has(msg)) { seenErr.add(msg); list.push(msg); } };
  const contentStreams = [];
  const contentRefs = new Set();
  for (const pg of pages) {
    const c = pg.node.get(N('Contents'));
    if (c instanceof PDFRef) contentRefs.add(c.toString());
    const ca = pg.node.lookup(N('Contents'));
    if (ca instanceof PDFArray) ca.asArray().forEach((r) => r instanceof PDFRef && contentRefs.add(r.toString()));
  }
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    const d = obj instanceof PDFDict ? obj : obj instanceof PDFStream || obj instanceof PDFRawStream ? obj.dict : null;
    if (!d) { if (obj instanceof PDFArray) scanArr(obj); continue; }
    const type = nm(look(d, 'Type')), sub = nm(look(d, 'Subtype'));
    // fonts
    if (type === 'Font' && sub !== 'Type3' && obj instanceof PDFDict) {
      const name = nm(look(d, 'BaseFont')) || '?';
      let fd = look(d, 'FontDescriptor');
      if (sub === 'Type0') { const df = look(d, 'DescendantFonts'); const f0 = df instanceof PDFArray ? df.lookup(0) : null; fd = f0 ? look(f0, 'FontDescriptor') : null; }
      if (sub !== 'CIDFontType0' && sub !== 'CIDFontType2') {
        const emb = !!(fd && (look(fd, 'FontFile') || look(fd, 'FontFile2') || look(fd, 'FontFile3')));
        fonts.push({ name, embedded: emb });
        if (!emb) errors.push(`Font tidak disematkan: ${name}`);
      }
    }
    // actions
    const s = nm(look(d, 'S'));
    if (s === 'JavaScript' || s === 'Launch') once(errors, `Aksi ${s} tidak diizinkan`);
    if (look(d, 'JS')) once(errors, 'JavaScript tidak diizinkan');
    // transparency (X-1a)
    if (std === 'x1a') {
      const CA = look(d, 'CA'), ca = look(d, 'ca'), sm = look(d, 'SMask'), bm = look(d, 'BM');
      if ((CA instanceof PDFNumber && CA.asNumber() < 1) || (ca instanceof PDFNumber && ca.asNumber() < 1)) once(errors, 'Transparansi (opasitas < 100 %) tidak boleh di X-1a');
      if (sm && nm(sm) !== 'None') once(errors, 'Soft mask (SMask) tidak boleh di X-1a');
      if (bm) { const bn = nm(bm) || (bm instanceof PDFArray ? nm(bm.lookup(0)) : null); if (bn && bn !== 'Normal' && bn !== 'Compatible') once(errors, `Blend mode ${bn} tidak boleh di X-1a`); }
      const g = look(d, 'Group'); if (g && nm(look(g, 'S')) === 'Transparency') once(errors, 'Grup transparansi tidak boleh di X-1a');
    }
    // colour spaces held directly
    const cs = look(d, 'ColorSpace');
    if (cs) checkCs(cs);
    if (cs instanceof PDFDict) for (const [, v] of cs.entries()) checkCs(ctx.lookup(v));
    for (const [, v] of d.entries()) { const vv = ctx.lookup(v); if (vv instanceof PDFArray) scanArr(vv); }
    // content streams (pages and form XObjects)
    const isContent = contentRefs.has(ref.toString()) || (type === 'XObject' || !type) && sub === 'Form';
    if (isContent && obj instanceof PDFRawStream) contentStreams.push(obj);
  }
  function checkCs(v) {
    const n = nm(v);
    if (n === 'DeviceRGB') once(errors, `Ruang warna DeviceRGB tidak boleh di ${std === 'x1a' ? 'X-1a' : 'X-4'}`);
    if (v instanceof PDFArray) scanArr(v);
  }
  function scanArr(a) {
    const f = nm(a.lookup(0));
    if (f === 'ICCBased') {
      const st = a.lookup(1), n = look(st?.dict || st, 'N')?.asNumber?.();
      if (std === 'x1a') once(errors, 'Ruang warna ICCBased tidak boleh di X-1a');
    } else if (f === 'CalRGB' || f === 'Lab') { if (std === 'x1a') once(errors, `Ruang warna ${f} tidak boleh di X-1a`); }
    else if (f === 'DeviceRGB' || f === 'Indexed' && nm(a.lookup(1)) === 'DeviceRGB') once(errors, `Ruang warna DeviceRGB tidak boleh di ${std === 'x1a' ? 'X-1a' : 'X-4'}`);
    else if ((f === 'Separation' || f === 'DeviceN') && nm(a.lookup(2)) === 'DeviceRGB') once(errors, `Alternatif ${f} DeviceRGB tidak boleh`);
  }
  let ops = 0;
  for (const st of contentStreams) {
    let text = '';
    try { const u = decodePDFRawStream(st).decode(); text = new TextDecoder('latin1').decode(u); } catch { continue; }
    ops++;
    if (/(?:^|[\s\]])(rg|RG)(?=[\s\[/]|$)/m.test(text)) once(errors, `Operator warna RGB (rg/RG) di konten — tidak boleh di ${std === 'x1a' ? 'X-1a' : 'X-4'}`);
    if (/\/DeviceRGB\s+(cs|CS)\b/.test(text)) once(errors, 'DeviceRGB dipakai di konten');
    if (/\bBI\b[\s\S]*?\/(CS|ColorSpace)\s*\/(RGB|DeviceRGB)\b/.test(text)) once(errors, 'Gambar inline RGB');
  }
  info.fonts = fonts.length; info.contentStreams = ops;
  const names = look(pdf.catalog, 'Names'); if (names && look(names, 'JavaScript')) once(errors, 'JavaScript tidak diizinkan');
  return { ok: errors.length === 0, standard: std, version, errors, warns, info };
}
export function pdfxText(r) {
  const label = r.standard === 'x4' ? 'PDF/X-4' : 'PDF/X-1a:2001';
  const L = [`${r.ok ? 'LULUS' : 'TIDAK LULUS'} — pemeriksaan internal ${label} (bukan validator bersertifikat; untuk kepastian pakai Acrobat Preflight / PitStop)`, ''];
  L.push(`Versi PDF ${r.version ? r.version.toFixed(1) : '?'} · ${r.info.pages ?? '?'} halaman · ${r.info.fonts ?? 0} font · kondisi ${r.info.condition || '—'}${r.info.trim ? ' · trim ' + r.info.trim : ''}`, '');
  if (r.errors.length) { L.push(`Galat (${r.errors.length}):`); r.errors.forEach((e) => L.push('  ✗ ' + e)); L.push(''); }
  if (r.warns.length) { L.push(`Peringatan (${r.warns.length}):`); r.warns.forEach((e) => L.push('  ! ' + e)); }
  if (!r.errors.length && !r.warns.length) L.push('Tidak ada masalah yang terdeteksi.');
  return L.join('\n');
}
const showPdfx = async (r, title) => { await modal(`${title} — ${r.errors.length} galat, ${r.warns.length} peringatan`, [{ key: 'rep', label: 'Hasil', type: 'area', rows: 14, value: pdfxText(r) }]); return r; };
/** Builds this document's print PDF (current settings) in memory and checks it. */
CMD.checkPrintPdf = async (opts = {}) => {
  const { bytes } = await CMD.exportPrintPdf({ ...opts, bytesOnly: true });
  const r = await checkPdfX(bytes);
  if (opts.show) await showPdfx(r, 'Periksa PDF Cetak');
  return r;
};
/** Checks a PDF file (path, or asks for one). */
CMD.checkPdfXFile = async (path = null, opts = {}) => {
  if (!path) { path = await window.bla.openAnyDialog?.({ filters: [{ name: 'PDF', extensions: ['pdf'] }] }); if (!path) return null; }
  const b = await window.bla.fs.read(path); if (!b) { toast('Gagal membaca ' + path); return null; }
  const r = await checkPdfX(b, opts);
  r.path = path;
  if (opts.show !== false) await showPdfx(r, 'Periksa PDF/X: ' + path.split(/[\\/]/).pop());
  return r;
};
