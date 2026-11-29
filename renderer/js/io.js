// File I/O: .blav (zip of document.json + images/ + preview.svg), PNG/SVG export.
import * as M from './model.js';
import * as R from './render.js';
import { S, emit } from './state.js';
import { toSvg } from './svg.js';

const enc = new TextEncoder();
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };

export function dataUrlToBytes(u) {
  const [head, b64] = u.split(',');
  const mime = /data:([^;,]+)/.exec(head)?.[1] || 'application/octet-stream';
  if (!/;base64/.test(head)) return { mime, bytes: enc.encode(decodeURIComponent(b64)) };
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return { mime, bytes: out };
}
export function bytesToDataUrl(bytes, mime) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return `data:${mime};base64,${btoa(s)}`;
}
const extOf = (mime) => Object.entries(MIME).find(([, m]) => m === mime)?.[0] || 'bin';

/** Serialises the document into zip entries. */
export function docEntries(doc = S.doc, { preview = true, text = false } = {}) {
  const entries = [];
  const images = {};
  for (const [k, u] of Object.entries(doc.images || {})) {
    if (!u) continue;
    const { mime, bytes } = dataUrlToBytes(u);
    const name = `images/${k}.${extOf(mime)}`;
    images[k] = name;
    entries.push({ name, data: bytes });
  }
  const json = JSON.stringify({ ...doc, images, app: 'BLA Vector', appVersion: S.version }, null, 0);
  entries.unshift({ name: 'document.json', data: text ? json : enc.encode(json) });   // text: a string crosses the IPC bridge much faster than a big Uint8Array
  if (preview) try { entries.push({ name: 'preview.svg', data: enc.encode(toSvg({ artboard: 0, doc })) }); } catch { /* preview optional */ }
  return entries;
}
/** Builds a document from the parts returned by main (readOpenable kind 'blav'). */
export function docFromParts(json, files = {}) {
  const d = JSON.parse(json);
  const images = {};
  for (const [k, name] of Object.entries(d.images || {})) {
    const bytes = files[name];
    if (bytes) images[k] = bytesToDataUrl(bytes, MIME[name.split('.').pop().toLowerCase()] || 'application/octet-stream');
  }
  d.images = images;
  delete d.app; delete d.appVersion;
  d.swatches ||= M.defaultSwatches(); d.symbols ||= []; d.gstyles ||= [];
  for (const l of d.layers) { l.visible ??= true; l.locked ??= false; l.children ||= []; }
  return d;
}

export function loadDoc(doc, path = null, name = null) {
  S.doc = doc; S.path = path;
  S.name = name || (path ? path.split(/[\\/]/).pop().replace(/\.blav$/i, '') : 'Untitled-1');
  S.sel = []; S.nodes = []; S.layer = null; S.abIndex = 0; S.editingText = null; S.overlay = {};
  M.activeLayer();
  M.resetHistory();
  M.setDirty(false);
  R.preloadImages(doc).then(() => R.request());
  emit('doc');
  emit('title');
}

export async function save(saveAs = false) {
  const r = await window.bla.saveDoc({ path: saveAs ? null : S.path, name: S.name + '.blav', saveAs: saveAs || !S.path, entries: docEntries(S.doc, { text: true }) });
  if (!r || r.canceled) return false;
  if (r.error) { emit('toast', 'Gagal menyimpan: ' + r.error); return false; }
  S.path = r.path; S.name = r.path.split(/[\\/]/).pop().replace(/\.blav$/i, '');
  if (S.doc.linkSvg) await writeCompanionSvg(r.path);
  M.setDirty(false); emit('title'); emit('saved', r.path);
  emit('toast', 'Tersimpan: ' + S.name + '.blav');
  return true;
}

/** Writes <name>.svg (artboard 1) and <name>-2.svg … beside the .blav, so BLA Layout can Place Linked and pick up updates. */
export async function writeCompanionSvg(blavPath, doc = S.doc) {
  const base = blavPath.replace(/\.blav$/i, '');
  const out = [];
  for (let i = 0; i < doc.artboards.length; i++) {
    const p = base + (i ? `-${i + 1}` : '') + '.svg';
    await window.bla.fs.write(p, toSvg({ artboard: i, doc }));
    out.push(p);
  }
  return out;
}

/** Renders one artboard to a canvas. scale = pixels per pt * 0.75 (1 → 96 dpi). */
export function renderArtboard(index = 0, scale = 1, { transparent = false, doc = S.doc } = {}) {
  const ab = doc.artboards[index];
  const k = scale / 0.75;
  const w = Math.max(1, Math.round(ab.w * k)), h = Math.max(1, Math.round(ab.h * k));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const c = cv.getContext('2d');
  if (!transparent) { c.fillStyle = R.paperFill(ab); c.fillRect(0, 0, w, h); }
  c.setTransform(k, 0, 0, k, -ab.x * k, -ab.y * k);
  R.drawLayers(c, { ...doc, layers: doc.layers.filter((l) => !l.template) }, { doc });
  return cv;
}
export function artboardPng(index = 0, scale = 1, opts) { return renderArtboard(index, scale, opts).toDataURL('image/png'); }

export async function exportPng(index = S.abIndex || 0, scale = 2, transparent = false) {
  await R.preloadImages(S.doc);
  const u = renderArtboard(index, scale, { transparent }).toDataURL('image/png');
  const ab = S.doc.artboards[index];
  const r = await window.bla.exportFile({ defaultPath: `${S.name}-${ab.name}.png`, filters: [{ name: 'PNG', extensions: ['png'] }], data: dataUrlToBytes(u).bytes });
  if (r?.path) emit('toast', 'Diekspor: ' + r.path.split(/[\\/]/).pop());
  return r;
}
export async function exportSvg(index = S.abIndex || 0) {
  const ab = S.doc.artboards[index];
  const svg = toSvg({ artboard: index, unit: 'mm' });
  const r = await window.bla.exportFile({ defaultPath: `${S.name}-${ab.name}.svg`, filters: [{ name: 'SVG', extensions: ['svg'] }], data: enc.encode(svg) });
  if (r?.path) emit('toast', 'Diekspor: ' + r.path.split(/[\\/]/).pop());
  return r;
}
