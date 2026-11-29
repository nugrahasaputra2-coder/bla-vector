// BLA Vector 0.28 — team-ready: autosave snapshots with crash recovery, error log to the team Drive (BLA Vector\Log),
// Birka templates (kop gambar A3 / A4, presentation slides, weekly report) with fillable fields, team templates in
// Drive (BLA Vector\Templat) and the short team guide (Help › Panduan Singkat).
import * as M from './model.js';
import * as G from './geom.js';
import * as R from './render.js';
import * as IO from './io.js';
import { CMD, confirmDiscard } from './cmd.js';
import { S, emit, on } from './state.js';
import { h, modal } from './ui.js';
import { SLIDE_16x9 } from './v08.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;
const api = () => window.bla;
const z2 = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${z2(d.getDate())}/${z2(d.getMonth() + 1)}/${d.getFullYear()}`; };
const countObjects = (doc = S.doc) => { let n = 0; M.walk(doc, () => { n++; }); return n; };
const hhmm = (t) => { const d = new Date(t); return `${z2(d.getHours())}:${z2(d.getMinutes())}`; };
const dateTime = (t) => { const d = new Date(t); return `${z2(d.getDate())}/${z2(d.getMonth() + 1)}/${d.getFullYear()} ${hhmm(t)}`; };

// ================================================================ error log
/** Sends one error to main (local log + Drive BLA Vector\Log). Never throws. */
export function logError(source, e, detail = '') {
  try {
    const message = e?.message || String(e ?? 'Unknown error');
    api()?.log?.error({ source, message, stack: e?.stack || '', detail: String(detail || '') });
    return true;
  } catch { return false; }
}
window.addEventListener('error', (e) => logError('js', e.error || { message: e.message, stack: `${e.filename}:${e.lineno}:${e.colno}` }));
window.addEventListener('unhandledrejection', (e) => logError('promise', e.reason));
{
  // errors the app catches itself (console.error(e) in hooks, listeners, commands) are logged too
  const orig = console.error.bind(console);
  console.error = (...a) => { orig(...a); const e = a.find((x) => x instanceof Error); if (e) logError('caught', e); };
}
CMD.openLogFolder = async () => { const d = await api().log.open(); if (d) toast('Folder log: ' + d); return d; };

// ================================================================ autosave + recovery
export const AS = { rev: 0, lastRev: -1, lastAt: Date.now(), busy: false, count: 0, ms: 0, size: 0, timer: null, error: null };
export const autosaveMin = () => { const v = S.settings?.autosaveMin; return v == null || v === '' || isNaN(+v) ? 3 : Math.max(0, +v); };
on('change', (e) => { if (!e?.same) AS.rev++; });
on('doc', () => { AS.lastRev = -1; AS.lastAt = Date.now(); api()?.recovery?.dropCurrent?.().catch?.(() => {}); });
on('saved', () => { AS.lastRev = AS.rev; AS.lastAt = Date.now(); api()?.recovery?.dropCurrent?.().catch?.(() => {}); });

/** Writes a recovery snapshot of the open document (only when dirty and changed since the last one, unless forced). */
export async function snapshotNow(force = false) {
  if (AS.busy) return null;
  if (!force && (!S.dirty || AS.rev === AS.lastRev)) return null;
  AS.busy = true;
  const t0 = performance.now();
  try {
    const entries = IO.docEntries(S.doc, { preview: false, text: true });
    AS.msEntries = Math.round(performance.now() - t0);
    const meta = { name: S.name, path: S.path, objects: countObjects(), artboards: S.doc.artboards.length, units: S.doc.units };
    const p = api().recovery.write(meta, entries); AS.msSync = Math.round(performance.now() - t0);
    const r = await p;
    AS.lastRev = AS.rev; AS.lastAt = Date.now(); AS.count++; AS.ms = Math.round(performance.now() - t0); AS.size = r?.size || 0; AS.error = null;
    emit('autosave', r);
    return r;
  } catch (e) { AS.error = String(e?.message || e); logError('autosave', e); return null; }
  finally { AS.busy = false; }
}
export function autosaveTick(now = Date.now()) {
  const min = autosaveMin();
  if (min > 0 && S.dirty && AS.rev !== AS.lastRev && now - AS.lastAt >= min * 60000) return snapshotNow();
  return null;
}
export function startAutosave() { if (AS.timer) clearInterval(AS.timer); AS.timer = setInterval(() => autosaveTick(), 20000); }

CMD.autosaveDialog = async () => {
  const opts = [['0', 'Mati'], ['1', 'Tiap 1 menit'], ['2', 'Tiap 2 menit'], ['3', 'Tiap 3 menit (bawaan)'], ['5', 'Tiap 5 menit'], ['10', 'Tiap 10 menit']];
  const info = AS.count ? `Cadangan terakhir ${hhmm(AS.lastAt)} (${Math.max(1, Math.round(AS.size / 1024))} KB, ${AS.ms} ms)` : 'Belum ada cadangan di sesi ini';
  const r = await modal('Simpan Otomatis', [
    { key: 'min', label: 'Cadangan otomatis', type: 'select', options: opts, value: String(autosaveMin()) },
    { key: 'i', label: 'Status', type: 'text', value: info },
  ]);
  if (!r) return null;
  const min = +r.min;
  S.settings.autosaveMin = min;
  try { await api().saveSettings({ autosaveMin: min }); } catch { /* */ }
  toast(min ? `Simpan otomatis tiap ${min} menit (cadangan pemulihan, berkas asli tidak ditimpa)` : 'Simpan otomatis dimatikan');
  return min;
};

/** Loads a recovery snapshot as the open document (dirty, original path kept so Ctrl+S saves it back). */
export async function restoreSnapshot(item) {
  const r = await api().recovery.read(item.id);
  if (!r || r.error) { toast('Gagal memulihkan: ' + (r?.error || 'tidak terbaca')); return false; }
  if (!(await confirmDiscard())) return false;
  const name = item.name || 'Pulihan';
  IO.loadDoc(IO.docFromParts(r.doc, r.files), item.path || null, item.path ? null : name);
  M.setDirty(true);
  CMD.fitArtboard?.();
  await api().recovery.drop(item.id);
  toast(`Dipulihkan: ${S.name} (cadangan ${dateTime(item.savedAt)}) — tekan Ctrl+S untuk menyimpan`);
  return true;
}

/** Lists leftover snapshots (from a crash / forced shutdown) and offers to restore or discard each. */
CMD.recoveryDialog = async ({ quiet = false } = {}) => {
  const list = (await api().recovery.list()) || [];
  if (!list.length) { if (!quiet) toast('Tidak ada dokumen untuk dipulihkan'); return list; }
  if (S.test) return list;
  const bg = h('div', { class: 'modal-bg' });
  const body = h('div', { class: 'mbody', style: { maxHeight: '60vh', overflow: 'auto', minWidth: '460px' } },
    h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'BLA Vector tidak ditutup dengan benar (crash / listrik padam). Cadangan otomatis berikut belum tersimpan:'));
  const close = () => bg.remove();
  const rowFor = (it) => {
    const row = h('div', { class: 'row', style: { gap: '6px', alignItems: 'center', borderTop: '1px solid var(--line, #444)', padding: '5px 0' } },
      h('div', { style: { flex: 1 } }, h('b', {}, it.name || 'Tanpa nama'),
        h('div', { class: 'muted', style: { fontSize: '11px' } }, `${dateTime(it.savedAt)} · ${it.objects ?? '?'} objek · ${it.artboards ?? '?'} artboard${it.path ? ' · ' + it.path : ' · belum pernah disimpan'}`)),
      h('button', { class: 'btn primary', onclick: async () => { close(); await restoreSnapshot(it); } }, 'Pulihkan'),
      h('button', { class: 'btn', onclick: async () => { await api().recovery.drop(it.id); row.remove(); if (!body.querySelector('.btn.primary')) close(); } }, 'Buang'));
    return row;
  };
  for (const it of list) body.append(rowFor(it));
  bg.append(h('div', { class: 'modal' }, h('h2', {}, 'Pulihkan Dokumen'), body,
    h('div', { class: 'mfoot' }, h('button', { class: 'btn', onclick: close }, 'Nanti saja'))));
  document.body.append(bg);
  return list;
};

on('booted', () => {
  if (S.test) return;
  startAutosave();
  setTimeout(() => CMD.recoveryDialog({ quiet: true }).catch((e) => logError('recovery', e)), 600);
});

// ================================================================ Birka templates
export const FIRM = 'PT. BIRKA LOCI ARSITEK';
const INK = '#1d1d1f', GREY = '#6b7280', LINE = '#1d1d1f', SOFT = '#f3f4f6', ACCENT = '#8c6a3f';
export const FIELD_LABELS = {
  proyek: 'Nama proyek', lokasi: 'Lokasi', pemilik: 'Pemilik / klien', judul: 'Judul gambar', skala: 'Skala', tanggal: 'Tanggal',
  digambar: 'Digambar', diperiksa: 'Diperiksa', disetujui: 'Disetujui', kode: 'Kode gambar', lembar: 'No. lembar', tahap: 'Tahap',
  kontraktor: 'Kontraktor', minggu: 'Minggu ke-', periode: 'Periode', subjudul: 'Sub judul', presenter: 'Disampaikan oleh',
  rencana: 'Progres rencana (%)', realisasi: 'Progres realisasi (%)', deviasi: 'Deviasi (%)',
};
/** Fields filled once for the whole document (the rest can differ per sheet). */
const DOC_FIELDS = ['proyek', 'lokasi', 'pemilik', 'tahap', 'digambar', 'diperiksa', 'disetujui', 'kontraktor', 'minggu', 'periode', 'presenter', 'tanggal', 'subjudul', 'rencana', 'realisasi', 'deviasi'];

/** Small builder that places objects relative to an artboard (mm) into a layer. */
function builder(ab, layer, made = []) {
  const X = (x) => ab.x + x * MM, Y = (y) => ab.y + y * MM;
  const push = (o) => { layer.children.push(o); made.push(o); return o; };
  return {
    made,
    text: (x, y, s, o = {}) => { const t = M.makeText(X(x), Y(y), s, { font: 'Arial', size: 8, fill: INK, ...o }); return push(t); },
    field: (x, y, key, s, o = {}) => { const t = M.makeText(X(x), Y(y), s, { font: 'Arial', size: 8, fill: INK, ...o }); t.field = key; t.name = 'Isian: ' + (FIELD_LABELS[key] || key); return push(t); },
    rect: (x, y, w, hh, o = {}) => push(M.makePath(G.rectSubs(X(x), Y(y), w * MM, hh * MM, (o.r || 0) * MM), { fill: null, stroke: LINE, sw: 0.5, ...o, r: undefined })),
    line: (x0, y0, x1, y1, o = {}) => push(M.makePath(G.lineSubs(X(x0), Y(y0), X(x1), Y(y1)), { fill: null, stroke: LINE, sw: 0.5, ...o })),
  };
}
function templateLayers(doc, frameName) {
  const frame = { id: M.uid('ly'), name: frameName, color: '#9aa0a6', visible: true, locked: true, children: [] };
  const work = { id: M.uid('ly'), name: 'Gambar', color: '#4f9bff', visible: true, locked: false, children: [] };
  doc.layers = [frame, work];
  return { frame, work };
}
const frameLayer = () => S.doc.layers.find((l) => l.tplFrame) || S.doc.layers[0];

/** Kop gambar (drawing frame + right-hand title block) on one artboard. size: 'A3' | 'A4' (landscape). */
export function drawKop(ab, layer, { size = 'A3', sheet = 1, sheets = 1, values = {} } = {}) {
  const big = size === 'A3';
  const W = ab.w / MM, H = ab.h / MM;
  const mL = big ? 20 : 15, m = big ? 10 : 7, cw = big ? 72 : 56;
  const b = builder(ab, layer);
  const f = (k, d) => values[k] ?? d;
  const x1 = W - m, x0 = x1 - cw, y0 = m, y1 = H - m, pad = big ? 2.5 : 2;
  const ls = big ? 5.2 : 4.6, vs = big ? 8 : 7;          // label / value font sizes (pt)
  b.rect(mL, y0, W - m - mL, H - 2 * m, { sw: 1.2, name: 'Bingkai' });
  b.line(x0, y0, x0, y1, { sw: 0.9 });
  let y = y0;
  // firm block
  const firmH = big ? 30 : 22;
  b.rect(x0, y, cw, firmH, { fill: INK, stroke: null, name: 'Blok firma' });
  b.text(x0 + pad, y + firmH * 0.42, 'BIRKA', { size: big ? 18 : 14, weight: 700, fill: '#ffffff', tracking: 120 });
  b.text(x0 + pad, y + firmH * 0.62, 'LOCI ARSITEK', { size: big ? 8 : 6.5, weight: 700, fill: '#d9c7a7', tracking: 200 });
  b.text(x0 + pad, y + firmH * 0.86, FIRM, { size: ls, fill: '#d1d5db' });
  y += firmH;
  const cell = (label, key, hh, o = {}) => {
    b.line(x0, y + hh, x1, y + hh, { sw: 0.5 });
    b.text(x0 + pad, y + ls * 0.45 + 1.2, label, { size: ls, fill: GREY });
    b.field(x0 + pad, y + hh - (o.vb ?? 2.2), key, f(key, o.def ?? '—'), { size: o.vs || vs, weight: o.w || 400 });
    y += hh;
  };
  const cell2 = (lab1, k1, lab2, k2, hh, o = {}) => {
    const xm = x0 + cw / 2;
    b.line(x0, y + hh, x1, y + hh); b.line(xm, y, xm, y + hh);
    b.text(x0 + pad, y + ls * 0.45 + 1.2, lab1, { size: ls, fill: GREY });
    b.text(xm + pad, y + ls * 0.45 + 1.2, lab2, { size: ls, fill: GREY });
    b.field(x0 + pad, y + hh - 2.2, k1, f(k1, o.d1 ?? '—'), { size: o.vs || vs, weight: o.w || 400 });
    b.field(xm + pad, y + hh - 2.2, k2, f(k2, o.d2 ?? '—'), { size: o.vs || vs, weight: o.w || 400 });
    y += hh;
  };
  const rh = big ? 13 : 10.5;
  cell('PROYEK', 'proyek', rh + 2, { def: 'Nama Proyek', w: 700 });
  cell('LOKASI', 'lokasi', rh, { def: 'Alamat proyek' });
  cell('PEMILIK / KLIEN', 'pemilik', rh, { def: 'Nama pemilik' });
  cell('TAHAP', 'tahap', rh, { def: 'Desain Skematik' });
  // revisions table fills the free height
  const bottomH = (rh * 2 + (big ? 22 : 17) + rh + (big ? 20 : 16));
  const revH = Math.max(big ? 30 : 18, y1 - y - bottomH);
  b.text(x0 + pad, y + ls * 0.45 + 1.2, 'REVISI', { size: ls, fill: GREY });
  const HD = big ? 9 : 8;   // header: REVISI label line + column titles
  const rows = Math.max(2, Math.min(8, Math.floor((revH - HD) / (big ? 5.5 : 4.6))));
  const rowH = (revH - HD) / rows, c1 = x0 + 8, c2 = x0 + (big ? 26 : 22);
  b.line(x0, y + HD, x1, y + HD, { sw: 0.35 });
  b.text(x0 + 1.2, y + HD - 0.9, 'No', { size: ls * 0.85, fill: GREY }); b.text(c1 + 1.2, y + HD - 0.9, 'Tanggal', { size: ls * 0.85, fill: GREY }); b.text(c2 + 1.2, y + HD - 0.9, 'Keterangan', { size: ls * 0.85, fill: GREY });
  for (let i = 1; i < rows; i++) b.line(x0, y + HD + i * rowH, x1, y + HD + i * rowH, { sw: 0.25, stroke: '#9ca3af' });
  b.line(c1, y + HD, c1, y + revH, { sw: 0.25 }); b.line(c2, y + HD, c2, y + revH, { sw: 0.25 });
  y += revH; b.line(x0, y, x1, y, { sw: 0.5 });
  cell2('DIGAMBAR', 'digambar', 'DIPERIKSA', 'diperiksa', rh, { d1: '—', d2: '—' });
  cell2('SKALA', 'skala', 'TANGGAL', 'tanggal', rh, { d1: '1 : 100', d2: today() });
  cell('JUDUL GAMBAR', 'judul', big ? 22 : 17, { def: 'DENAH LANTAI 1', vs: big ? 11 : 9, w: 700, vb: big ? 4 : 3 });
  cell('DISETUJUI', 'disetujui', rh, { def: ' ' });
  // code + sheet number
  const kh = y1 - y, xm = x0 + cw * 0.6;
  b.line(xm, y, xm, y1);
  b.text(x0 + pad, y + ls * 0.45 + 1.2, 'KODE GAMBAR', { size: ls, fill: GREY });
  b.text(xm + pad, y + ls * 0.45 + 1.2, 'LEMBAR', { size: ls, fill: GREY });
  b.field(x0 + pad, y + kh - 3, 'kode', f('kode', 'A-101'), { size: big ? 13 : 10.5, weight: 700 });
  b.field(xm + pad, y + kh - 3, 'lembar', f('lembar', `${z2(sheet)} / ${z2(sheets)}`), { size: big ? 11 : 9, weight: 700, fill: ACCENT });
  for (const o of b.made) o.kop = size;
  return b.made;
}

/** New document with n kop-gambar sheets (A3 or A4 landscape). */
CMD.templateKop = async ({ size = 'A3', sheets = 1, values = {}, discard = false } = {}) => {
  if (!discard && !(await confirmDiscard())) return null;
  const [w, hh] = size === 'A3' ? [420, 297] : [297, 210];
  const n = Math.max(1, Math.min(60, Math.round(+sheets) || 1));
  const doc = M.newDoc({ w: w * MM, h: hh * MM, units: 'mm', count: n });
  doc.artboards.forEach((a, i) => { a.name = `Lembar ${z2(i + 1)}`; });
  const { frame } = templateLayers(doc, `Kop Gambar ${size}`);
  frame.tplFrame = true;
  const prev = S.doc; S.doc = doc;   // makeText reads S.settings only; builder pushes into the given layer
  try { doc.artboards.forEach((a, i) => drawKop(a, frame, { size, sheet: i + 1, sheets: n, values: { ...values, kode: values.kode ? `${values.kode}` : `A-${101 + i}` } })); }
  finally { S.doc = prev; }
  doc.template = { kind: 'kop', size };
  IO.loadDoc(doc, null, `Kop Gambar ${size}`);
  S.layer = doc.layers[1].id;
  CMD.fitArtboard?.();
  return doc;
};

/** Adds one more kop sheet (same size) after the last artboard; the document-wide fields are copied. */
CMD.addKopSheet = () => {
  const size = S.doc.template?.size || (S.doc.artboards[0].w / MM > 350 ? 'A3' : 'A4');
  const last = S.doc.artboards[S.doc.artboards.length - 1];
  const ab = { id: M.uid('ab'), name: `Lembar ${z2(S.doc.artboards.length + 1)}`, x: last.x + last.w + 20 * MM, y: last.y, w: last.w, h: last.h };
  S.doc.artboards.push(ab);
  const vals = fieldValues();
  const kodes = fieldObjects().filter((o) => o.field === 'kode').map((o) => o.text);
  const lastKode = kodes[kodes.length - 1] || 'A-100';
  const nextKode = lastKode.replace(/(\d+)(?!.*\d)/, (d) => String(+d + 1).padStart(d.length, '0'));
  const keep = {}; for (const k of DOC_FIELDS) if (vals[k] != null) keep[k] = vals[k];
  drawKop(ab, frameLayer(), { size, sheet: S.doc.artboards.length, sheets: S.doc.artboards.length, values: { ...keep, kode: nextKode } });
  numberSheets(false);
  S.abIndex = S.doc.artboards.length - 1; emit('artboards');
  M.commit('Tambah lembar kop'); R.request();
  return ab;
};

// ---------------------------------------------------------------- fields (fill once, applied to every sheet)
export const fieldObjects = (doc = S.doc) => { const out = []; M.walk(doc, (o) => { if (o.field) out.push(o); }); return out; };
/** Artboard index that contains an object's origin (text anchor). */
const abOf = (o) => { const b = M.objBox(o), cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2; return S.doc.artboards.findIndex((a) => cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h); };
export function fieldValues(doc = S.doc) { const v = {}; for (const o of fieldObjects(doc)) if (v[o.field] == null) v[o.field] = o.text; return v; }
/** Sets field texts. Document-wide fields go to every sheet; per-sheet fields (judul, skala, kode) only to `artboard` when given. */
export function setFields(values, { artboard = null } = {}) {
  let n = 0;
  for (const o of fieldObjects()) {
    if (!(o.field in values) || values[o.field] == null) continue;
    const perSheet = !DOC_FIELDS.includes(o.field) && o.field !== 'lembar';
    if (perSheet && artboard != null && abOf(o) !== artboard) continue;
    const s = String(values[o.field]);
    if (o.text !== s) { o.text = s; n++; }
  }
  return n;
}
/** Renumbers the 'lembar' fields as "01 / NN" in artboard order. */
export function numberSheets(commit = true) {
  const nAb = S.doc.artboards.length; let n = 0;
  for (const o of fieldObjects().filter((x) => x.field === 'lembar')) {
    const i = abOf(o); if (i < 0) continue;
    const s = `${z2(i + 1)} / ${z2(nAb)}`; if (o.text !== s) { o.text = s; n++; }
  }
  if (commit && n) { M.commit('Nomori lembar'); R.request(); }
  return n;
}
CMD.numberSheets = () => { const n = numberSheets(true); toast(n ? `${n} nomor lembar diperbarui` : 'Nomor lembar sudah urut'); return n; };

CMD.fillFieldsDialog = async () => {
  const objs = fieldObjects();
  if (!objs.length) { toast('Dokumen ini tidak punya isian templat (buat dari File › Baru dari Templat Birka)'); return null; }
  const cur = S.abIndex || 0;
  const keys = [...new Set(objs.map((o) => o.field))].filter((k) => k !== 'lembar');
  const vals = {};
  for (const k of keys) {
    const here = objs.find((o) => o.field === k && abOf(o) === cur);
    vals[k] = (here || objs.find((o) => o.field === k)).text;
  }
  const order = Object.keys(FIELD_LABELS);
  keys.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const r = await modal(`Isi Data Templat — ${S.doc.artboards[cur]?.name || 'lembar ' + (cur + 1)}`, keys.map((k) => ({ key: k, label: (FIELD_LABELS[k] || k) + (DOC_FIELDS.includes(k) ? '' : ' *'), type: 'text', value: vals[k] })), 'Terapkan');
  if (!r) return null;
  const n = setFields(r, { artboard: cur });
  numberSheets(false);
  M.commit('Isi data templat'); R.request();
  toast(`${n} isian diperbarui (* = hanya lembar ini, lainnya semua lembar)`);
  return n;
};

// ---------------------------------------------------------------- presentation slides (16:9)
export function drawSlides(doc, layer, { values = {} } = {}) {
  const [W, H] = SLIDE_16x9; const w = W / MM, hh = H / MM;
  const f = (k, d) => values[k] ?? d;
  const ab = (i, name, bg) => { const a = { id: M.uid('ab'), name, x: i * (W + 20 * MM), y: 0, w: W, h: H, transition: 'fade' }; if (bg) a.bg = bg; doc.artboards.push(a); return a; };
  doc.artboards = [];
  const footer = (b, n) => {
    b.line(18, hh - 14, w - 18, hh - 14, { stroke: '#d1d5db', sw: 0.5 });
    b.text(18, hh - 8, 'BIRKA LOCI ARSITEK', { size: 9, weight: 700, fill: GREY, tracking: 150 });
    b.field(w / 2, hh - 8, 'proyek', f('proyek', 'Nama Proyek'), { size: 9, fill: GREY, align: 'center' });
    b.text(w - 18, hh - 8, String(n), { size: 9, fill: GREY, align: 'right' });
  };
  // 1 cover
  { const a = ab(0, 'Sampul', INK), b = builder(a, layer);
    b.rect(0, hh * 0.62, w, 1.2, { fill: ACCENT, stroke: null });
    b.text(28, 46, 'BIRKA', { size: 44, weight: 700, fill: '#ffffff', tracking: 160 });
    b.text(30, 60, 'LOCI ARSITEK', { size: 14, weight: 700, fill: '#d9c7a7', tracking: 300 });
    b.field(28, hh * 0.62 - 26, 'proyek', f('proyek', 'Nama Proyek'), { size: 34, weight: 700, fill: '#ffffff' });
    b.field(28, hh * 0.62 - 10, 'subjudul', f('subjudul', 'Presentasi Desain Skematik'), { size: 16, fill: '#d1d5db' });
    b.field(28, hh * 0.62 + 18, 'lokasi', f('lokasi', 'Lokasi proyek'), { size: 12, fill: '#9ca3af' });
    b.field(28, hh * 0.62 + 30, 'tanggal', f('tanggal', today()), { size: 12, fill: '#9ca3af' });
    b.field(w - 28, hh - 16, 'presenter', f('presenter', FIRM), { size: 11, fill: '#9ca3af', align: 'right' }); }
  // 2 agenda
  { const a = ab(1, 'Agenda'), b = builder(a, layer);
    b.text(28, 40, 'Agenda', { size: 30, weight: 700 });
    b.rect(28, 46, 24, 1.2, { fill: ACCENT, stroke: null });
    ['Latar belakang & kebutuhan', 'Analisis tapak', 'Konsep desain', 'Denah, tampak & potongan', 'Perkiraan biaya & jadwal', 'Langkah berikutnya'].forEach((s, i) => {
      b.text(30, 68 + i * 15, z2(i + 1), { size: 16, weight: 700, fill: ACCENT });
      b.text(46, 68 + i * 15, s, { size: 16 });
    });
    footer(b, 2); }
  // 3 section divider
  { const a = ab(2, 'Bagian', SOFT), b = builder(a, layer);
    b.text(28, hh / 2 - 12, '01', { size: 40, weight: 700, fill: ACCENT });
    b.text(28, hh / 2 + 6, 'Konsep Desain', { size: 32, weight: 700 });
    b.text(28, hh / 2 + 20, 'Ganti dengan judul bagian', { size: 14, fill: GREY });
    footer(b, 3); }
  // 4 content: image + text
  { const a = ab(3, 'Isi — Gambar & Teks'), b = builder(a, layer);
    b.text(28, 34, 'Judul halaman', { size: 24, weight: 700 });
    const ph = b.rect(28, 44, w * 0.56, hh - 70, { fill: '#e5e7eb', stroke: '#c4c8ce', sw: 0.5 }); ph.name = 'Tempat gambar';
    b.text(28 + w * 0.28, 44 + (hh - 70) / 2, 'Tempatkan gambar / render (File › Place…)', { size: 11, fill: GREY, align: 'center' });
    const tx = 28 + w * 0.56 + 14;
    b.text(tx, 52, 'Poin utama', { size: 14, weight: 700 });
    b.text(tx, 64, '• Penjelasan singkat poin pertama\n• Poin kedua\n• Poin ketiga', { size: 12, leading: 1.6, fill: '#374151' });
    footer(b, 4); }
  // 5 content: two columns comparison
  { const a = ab(4, 'Isi — Dua Kolom'), b = builder(a, layer);
    b.text(28, 34, 'Perbandingan alternatif', { size: 24, weight: 700 });
    const cw = (w - 56 - 12) / 2;
    for (const [k, t] of [[0, 'Alternatif A'], [1, 'Alternatif B']]) {
      const x = 28 + k * (cw + 12);
      b.rect(x, 46, cw, 52, { fill: '#e5e7eb', stroke: null });
      b.text(x + cw / 2, 74, 'Gambar', { size: 11, fill: GREY, align: 'center' });
      b.text(x, 110, t, { size: 14, weight: 700 });
      b.text(x, 121, '• Kelebihan\n• Kekurangan\n• Perkiraan biaya', { size: 11, leading: 1.6, fill: '#374151' });
    }
    footer(b, 5); }
  // 6 closing
  { const a = ab(5, 'Penutup', INK), b = builder(a, layer);
    b.text(w / 2, hh / 2 - 4, 'Terima kasih', { size: 40, weight: 700, fill: '#ffffff', align: 'center' });
    b.text(w / 2, hh / 2 + 12, 'Diskusi & tanya jawab', { size: 16, fill: '#d1d5db', align: 'center' });
    b.text(w / 2, hh - 18, FIRM, { size: 11, fill: '#9ca3af', align: 'center', tracking: 100 }); }
}
CMD.templateSlides = async ({ values = {}, discard = false } = {}) => {
  if (!discard && !(await confirmDiscard())) return null;
  const doc = M.newDoc({ units: 'mm' });
  const { frame } = templateLayers(doc, 'Templat Slide');
  frame.locked = false; frame.name = 'Slide';   // slides are edited directly
  drawSlides(doc, frame, { values });
  doc.layers = [frame];
  doc.template = { kind: 'slides' };
  IO.loadDoc(doc, null, 'Presentasi Birka');
  CMD.fitArtboard?.();
  return doc;
};

// ---------------------------------------------------------------- weekly report (A4 portrait, 2 pages)
export function drawWeekly(doc, layer, { values = {} } = {}) {
  const W = 210 * MM, H = 297 * MM;
  const f = (k, d) => values[k] ?? d;
  doc.artboards = [0, 1].map((i) => ({ id: M.uid('ab'), name: i ? 'Laporan — Dokumentasi' : 'Laporan — Progres', x: i * (W + 20 * MM), y: 0, w: W, h: H }));
  const head = (b, page) => {
    b.rect(0, 0, 210, 26, { fill: INK, stroke: null });
    b.text(15, 12, 'BIRKA', { size: 16, weight: 700, fill: '#ffffff', tracking: 140 });
    b.text(15, 18.5, 'LOCI ARSITEK', { size: 6.5, weight: 700, fill: '#d9c7a7', tracking: 220 });
    b.text(195, 12, 'LAPORAN MINGGUAN', { size: 13, weight: 700, fill: '#ffffff', align: 'right' });
    b.field(195, 19, 'minggu', f('minggu', 'Minggu ke-1'), { size: 8.5, fill: '#d1d5db', align: 'right' });
    b.text(15, 289, FIRM, { size: 6.5, fill: GREY });
    b.text(195, 289, `Halaman ${page} / 2`, { size: 6.5, fill: GREY, align: 'right' });
    b.line(15, 284, 195, 284, { stroke: '#d1d5db', sw: 0.4 });
  };
  // page 1
  { const b = builder(doc.artboards[0], layer);
    head(b, 1);
    const info = [['Proyek', 'proyek', 'Nama Proyek'], ['Lokasi', 'lokasi', 'Alamat proyek'], ['Pemilik', 'pemilik', 'Nama pemilik'], ['Kontraktor', 'kontraktor', 'Nama kontraktor'], ['Periode', 'periode', `${today()} – …`]];
    info.forEach(([lab, k, d], i) => {
      const y = 36 + i * 7;
      b.text(15, y, lab, { size: 8, fill: GREY });
      b.text(42, y, ':', { size: 8, fill: GREY });
      b.field(45, y, k, f(k, d), { size: 8.5, weight: k === 'proyek' ? 700 : 400 });
    });
    // KPI boxes
    [['RENCANA', 'rencana', '0,00 %'], ['REALISASI', 'realisasi', '0,00 %'], ['DEVIASI', 'deviasi', '0,00 %']].forEach(([lab, k, d], i) => {
      const x = 15 + i * 61;
      b.rect(x, 74, 58, 20, { fill: SOFT, stroke: '#d1d5db', sw: 0.4, r: 1.5 });
      b.text(x + 4, 80.5, 'PROGRES ' + lab, { size: 6.5, fill: GREY });
      b.field(x + 4, 90, k, f(k, d), { size: 14, weight: 700, fill: k === 'deviasi' ? ACCENT : INK });
    });
    // progress table
    b.text(15, 104, 'Pekerjaan minggu ini', { size: 10, weight: 700 });
    const cols = [[15, 'No'], [25, 'Uraian pekerjaan'], [115, 'Rencana %'], [140, 'Realisasi %'], [165, 'Keterangan']];
    const ty = 108, rh = 8, nR = 10;
    b.rect(15, ty, 180, rh, { fill: INK, stroke: null });
    for (const [x, t] of cols) b.text(x + 2, ty + 5.4, t, { size: 7, weight: 700, fill: '#ffffff' });
    for (let r = 1; r <= nR; r++) {
      if (r % 2 === 0) b.rect(15, ty + r * rh, 180, rh, { fill: '#f9fafb', stroke: null });
      b.line(15, ty + (r + 1) * rh, 195, ty + (r + 1) * rh, { stroke: '#d1d5db', sw: 0.3 });
      b.text(17, ty + r * rh + 5.4, String(r), { size: 7, fill: GREY });
    }
    for (const [x] of cols.slice(1)) b.line(x, ty + rh, x, ty + (nR + 1) * rh, { stroke: '#e5e7eb', sw: 0.3 });
    b.text(15, ty + (nR + 1) * rh + 5, 'Ketik di atas baris, atau ganti dengan tabel jadwal (Objek › Tabel & Grafik › Laporan Mingguan).', { size: 6, fill: GREY });
    // issues
    const iy = ty + (nR + 1) * rh + 14;
    b.text(15, iy, 'Kendala & tindak lanjut', { size: 10, weight: 700 });
    b.rect(15, iy + 3, 180, 30, { stroke: '#d1d5db', sw: 0.4, r: 1.5 });
    b.text(19, iy + 10, '1. …\n2. …', { size: 8, leading: 1.6, fill: '#374151' });
    b.text(15, iy + 43, 'Rencana minggu depan', { size: 10, weight: 700 });
    b.rect(15, iy + 46, 180, 22, { stroke: '#d1d5db', sw: 0.4, r: 1.5 });
    b.text(19, iy + 53, '• …', { size: 8, fill: '#374151' }); }
  // page 2
  { const b = builder(doc.artboards[1], layer);
    head(b, 2);
    b.text(15, 38, 'Dokumentasi lapangan', { size: 10, weight: 700 });
    for (let i = 0; i < 6; i++) {
      const x = 15 + (i % 2) * 92, y = 42 + Math.floor(i / 2) * 64;
      const ph = b.rect(x, y, 88, 52, { fill: '#e5e7eb', stroke: null }); ph.name = 'Tempat foto ' + (i + 1);
      b.text(x + 44, y + 28, 'Foto (File › Place…)', { size: 7, fill: GREY, align: 'center' });
      b.text(x, y + 57, `Foto ${i + 1}: keterangan`, { size: 7, fill: '#374151' });
    }
    const sy = 240;
    [['Dibuat oleh', 'digambar'], ['Diperiksa oleh', 'diperiksa'], ['Disetujui oleh', 'disetujui']].forEach(([lab, k], i) => {
      const x = 15 + i * 61;
      b.text(x + 29, sy, lab, { size: 7.5, fill: GREY, align: 'center' });
      b.line(x + 6, sy + 24, x + 52, sy + 24, { sw: 0.4 });
      b.field(x + 29, sy + 29, k, f(k, '( ………………… )'), { size: 7.5, align: 'center' });
    }); }
}
CMD.templateWeekly = async ({ values = {}, discard = false } = {}) => {
  if (!discard && !(await confirmDiscard())) return null;
  const doc = M.newDoc({ units: 'mm' });
  const { frame } = templateLayers(doc, 'Laporan');
  frame.locked = false;
  drawWeekly(doc, frame, { values });
  doc.layers = [frame];
  doc.template = { kind: 'weekly' };
  IO.loadDoc(doc, null, 'Laporan Mingguan');
  CMD.fitArtboard?.();
  return doc;
};

// ---------------------------------------------------------------- template picker (built-in + team Drive)
export const BUILTIN = [
  { id: 'kopA3', label: 'Kop Gambar A3 (lanskap)', run: (o) => CMD.templateKop({ size: 'A3', ...o }) },
  { id: 'kopA4', label: 'Kop Gambar A4 (lanskap)', run: (o) => CMD.templateKop({ size: 'A4', ...o }) },
  { id: 'slides', label: 'Presentasi 16:9 (6 slide)', run: (o) => CMD.templateSlides(o) },
  { id: 'weekly', label: 'Laporan Mingguan A4 (2 halaman)', run: (o) => CMD.templateWeekly(o) },
];
CMD.newFromTemplateDialog = async () => {
  let team = { dir: null, items: [] };
  try { team = (await api().templates.list()) || team; } catch { /* offline */ }
  const options = [...BUILTIN.map((b) => [b.id, b.label]), ...team.items.map((t, i) => ['team' + i, 'Tim: ' + t.name])];
  const r = await modal('Baru dari Templat', [
    { key: 't', label: 'Templat', type: 'select', options, value: 'kopA3' },
    { key: 'n', label: 'Jumlah lembar (kop)', type: 'num', value: 1 },
    { key: 'p', label: 'Nama proyek', type: 'text', value: '' },
    { key: 'i', label: 'Templat tim', type: 'text', value: team.dir ? team.dir : 'Folder Drive tidak ditemukan' },
  ], 'Buat');
  if (!r) return null;
  const values = r.p ? { proyek: r.p } : {};
  if (String(r.t).startsWith('team')) return openTeamTemplate(team.items[+String(r.t).slice(4)], values);
  return BUILTIN.find((b) => b.id === r.t)?.run({ sheets: r.n, values });
};
export async function openTeamTemplate(item, values = {}) {
  if (!item) return null;
  const r = await api().templates.read(item.path);
  if (!r || r.error) { toast('Templat gagal dibuka: ' + (r?.error || '')); return null; }
  if (!(await confirmDiscard())) return null;
  IO.loadDoc(IO.docFromParts(r.doc, r.files), null, item.name);
  if (Object.keys(values).length) { setFields(values); M.resetHistory(); }
  CMD.fitArtboard?.();
  return S.doc;
}
CMD.saveTeamTemplateDialog = async () => {
  const dir = await api().templates.dir().catch(() => null);
  if (!dir) { toast('Folder templat tim di Drive tidak ditemukan (perlu folder BLA Vector di Google Drive)'); return null; }
  const r = await modal('Simpan sebagai Templat Tim', [{ key: 'n', label: 'Nama templat', type: 'text', value: S.name }, { key: 'i', label: 'Folder', type: 'text', value: dir }], 'Simpan');
  if (!r || !r.n) return null;
  const res = await api().templates.save(r.n, IO.docEntries(S.doc, { text: true }));
  if (res?.error) { toast(res.error); return null; }
  toast('Templat tim tersimpan: ' + r.n);
  return res;
};

// ================================================================ team guide
CMD.quickGuide = async () => {
  let html = '';
  try { html = await (await fetch('../assets/panduan.html')).text(); } catch (e) { logError('guide', e); }
  const doc = new DOMParser().parseFromString(html || '<p>Panduan tidak ditemukan.</p>', 'text/html');
  const content = h('div', { class: 'guide', style: { maxHeight: '72vh', overflow: 'auto', fontSize: '12.5px', lineHeight: '1.5', padding: '0 4px' } });
  for (const s of doc.querySelectorAll('style')) content.append(s.cloneNode(true));
  content.append(...[...(doc.querySelector('main') || doc.body).childNodes].map((n) => document.importNode(n, true)));
  const bg = h('div', { class: 'modal-bg', onmousedown: (e) => { if (e.target === bg) bg.remove(); } },
    h('div', { class: 'modal', style: { maxWidth: '760px', width: '90vw' } }, h('h2', {}, 'Panduan Singkat BLA Vector'), content,
      h('div', { class: 'mfoot' }, h('button', { class: 'btn', onclick: () => CMD.openLogFolder() }, 'Folder Log'), h('button', { class: 'btn primary', onclick: () => bg.remove() }, 'Tutup'))));
  if (!S.test) document.body.append(bg);
  return { length: html.length, sections: doc.querySelectorAll('h2').length };
};
