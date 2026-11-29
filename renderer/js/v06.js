// v0.6: Local Bridge switch (Window > Utilities), self-update from the team's Drive Installer folder (Help),
// drawing scale 1:N (View > Skala Gambar…) and the Measure tool (Alt on release = dimension line).
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as T from './tools.js';
import { CMD } from './cmd.js';
import { S, emit } from './state.js';
import { h, modal, addPanel } from './ui.js';

const toast = (m) => emit('toast', m);
const api = () => window.bla || {};

// ================================================================ Local Bridge
S.bridgeOn = false;
CMD.toggleBridge = async (on) => {
  const want = typeof on === 'boolean' ? on : !S.bridgeOn;
  try {
    const r = await api().bridge.set(want);
    S.bridgeOn = !!(r && r.on);
    toast(S.bridgeOn ? `Local Bridge aktif (port ${r.port}). Alat di komputer ini bisa membaca & mengubah dokumen.` : 'Local Bridge dimatikan');
  } catch (e) { toast('Local Bridge gagal: ' + (e?.message || e)); }
  emit('ui');
  return S.bridgeOn;
};
async function syncBridge() { try { const r = await api().bridge.status(); S.bridgeOn = !!(r && r.on); emit('ui'); } catch { /* */ } }

// ================================================================ self-update
S.updateAvail = null;
const STATUS_TEXT = {
  available: (r) => `Versi ${r.version} tersedia (terpasang ${r.current}).`,
  current: (r) => `BLA Vector ${r.current} sudah versi terbaru.`,
  nofolder: () => 'Folder pembaruan tidak ditemukan. Pastikan Google Drive for desktop berjalan dan folder BLA Vector\\Installer tersinkron.',
  error: (r) => `Gagal memeriksa pembaruan: ${r.message || 'kesalahan tidak dikenal'}`,
};
CMD.checkUpdates = async ({ silent = false } = {}) => {
  let r;
  try { r = await api().update.check(); } catch (e) { r = { status: 'error', message: e?.message || String(e) }; }
  S.updateAvail = r && r.status === 'available' ? r.version : null;
  emit('ui');
  if (silent) { if (S.updateAvail) toast(`BLA Vector ${r.version} tersedia — Help › Periksa Pembaruan…`); return r; }
  updateDialog(r);
  return r;
};
function updateDialog(r) {
  const bg = h('div', { class: 'modal-bg' });
  const close = () => bg.remove();
  const msg = h('div', { style: { whiteSpace: 'pre-wrap', lineHeight: 1.45 } }, (STATUS_TEXT[r.status] || STATUS_TEXT.error)(r));
  const body = h('div', { class: 'mbody' }, msg);
  if (r.notes) body.append(h('div', { class: 'muted', style: { whiteSpace: 'pre-wrap', fontSize: '11px', maxHeight: '160px', overflow: 'auto' } }, r.notes));
  if (r.status === 'available' && !r.canInstall) body.append(h('div', { class: 'muted' }, r.blocker));
  const foot = h('div', { class: 'mfoot' });
  if (r.folder) foot.append(h('button', { class: 'btn', onclick: () => api().update.openFolder().catch((e) => toast(e.message)) }, 'Buka folder'));
  foot.append(h('button', { class: 'btn', onclick: close }, 'Tutup'));
  if (r.status === 'available' && r.canInstall) {
    const go = h('button', { class: 'btn primary' }, 'Pasang & mulai ulang');
    go.onclick = async () => {
      go.disabled = true; msg.textContent = 'Menyalin installer dari Google Drive dan memeriksa file…';
      try { await CMD.installUpdate(); close(); } catch (e) { msg.textContent = 'Gagal: ' + (e?.message || e); go.disabled = false; }
    };
    foot.append(go);
  }
  bg.append(h('div', { class: 'modal', style: { maxWidth: '520px' } }, h('h2', {}, 'Pembaruan BLA Vector'), body, foot));
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  document.body.append(bg);
}
/** Copies + verifies the installer, then closes the app (unsaved work is asked about) and runs it silently. */
CMD.installUpdate = async () => {
  const plan = await api().update.install();
  toast(`Installer ${plan.version} siap — aplikasi akan ditutup lalu dibuka lagi`);
  return api().update.restart();
};

// ================================================================ drawing scale
/** Real length (drawing units × scale) of a doc distance in pt, as text in the doc's unit. */
export function realLen(pt, scale = S.doc?.dxfScale || 1) {
  const u = S.doc?.units || 'mm';
  const v = (pt / (G.PT_PER[u] || 1)) * scale;
  const r = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
  return `${r} ${u}`;
}
CMD.setDrawingScale = (n) => {
  const v = Number(n);
  if (!(v > 0)) return false;
  S.doc.dxfScale = v;
  M.commit('Skala gambar');
  emit('ui'); emit('measure');
  return true;
};
CMD.drawingScaleDialog = async () => {
  const r = await modal('Skala Gambar', [
    { key: 'n', label: 'Skala 1 :', type: 'num', value: S.doc.dxfScale || 1 },
  ]);
  if (r && !CMD.setDrawingScale(r.n)) toast('Skala harus lebih dari 0');
};

// ================================================================ dimension line
/**
 * Makes an architectural dimension (group "Dimensi"): dimension line offset from p0→p1, extension lines, 45° ticks
 * and the real length as text above the line. off = signed offset in pt: positive = left side of p0→p1 as seen on screen (up for left→right, right for top→bottom).
 */
export function makeDimension(p0, p1, { off = 0, scale, color = '#1d1d1f', sw = 0.5, size = 8, label, dir = null, tick = 'slash', font = 'Arial', fmt } = {}) {
  const [x0, y0] = p0, [x1, y1] = p1;
  const dx = x1 - x0, dy = y1 - y0;
  // dir: null = aligned to p0→p1, 'h' = horizontal distance only, 'v' = vertical distance only
  let ux, uy;
  if (dir === 'h') { ux = dx < 0 ? -1 : 1; uy = 0; } else if (dir === 'v') { ux = 0; uy = dy < 0 ? -1 : 1; } else { const l = Math.hypot(dx, dy); if (l < G.EPS) return null; ux = dx / l; uy = dy / l; }
  const L = dx * ux + dy * uy;
  if (L < G.EPS) return null;
  const nx = uy, ny = -ux; // left normal (up for a left→right line, y down)
  const a = [x0 + nx * off, y0 + ny * off], b = [a[0] + ux * L, a[1] + uy * L];
  const st = { fill: null, stroke: color, sw };
  const parts = [M.makePath(G.lineSubs(a[0], a[1], b[0], b[1]), st)];
  const ext = 2 * sw + 2;
  for (const [p, q] of [[p0, a], [p1, b]]) {
    const d = (q[0] - p[0]) * nx + (q[1] - p[1]) * ny;
    if (Math.abs(d) <= 0.5) continue;
    const sg = Math.sign(d), gap = Math.min(2, Math.abs(d));
    parts.push(M.makePath(G.lineSubs(p[0] + nx * gap * sg, p[1] + ny * gap * sg, q[0] + nx * ext * sg, q[1] + ny * ext * sg), st));
  }
  parts.push(...dimTicks(a, b, ux, uy, tick, color, sw));
  // text reads left→right / bottom→top
  let tx = ux, ty = uy;
  if (tx < -G.EPS || (Math.abs(tx) <= G.EPS && ty > 0)) { tx = -tx; ty = -ty; }
  const tnx = ty, tny = -tx;
  const mx = (a[0] + b[0]) / 2 + tnx * 1.5, my = (a[1] + b[1]) / 2 + tny * 1.5;
  const t = M.makeText(0, 0, label || (fmt ? fmt(L) : realLen(L, scale)), { size, align: 'center', fill: color, font });
  t.m = [tx, ty, -ty, tx, mx, my];
  const g = M.makeGroup(parts.concat([t]), { name: 'Dimensi' });
  g.dim = { p0: [x0, y0], p1: [x1, y1], off };
  if (dir) g.dim.dir = dir;
  return g;
}
/** End marks of a dimension line a→b (unit direction ux,uy): 'slash' 45° tick, 'arrow' filled arrowheads, 'dot', 'none'. */
export function dimTicks(a, b, ux, uy, tick, color, sw) {
  const nx = uy, ny = -ux, out = [];
  if (tick === 'none') return out;
  if (tick === 'arrow') {
    const len = 2.2 + sw * 4, wd = len * 0.32;
    for (const [p, s] of [[a, 1], [b, -1]]) {
      const bx = p[0] + ux * len * s, by = p[1] + uy * len * s;
      out.push(M.makePath([{ closed: true, nodes: [G.N(p[0], p[1]), G.N(bx + nx * wd, by + ny * wd), G.N(bx - nx * wd, by - ny * wd)] }], { fill: color, stroke: null, sw: 0 }));
    }
    return out;
  }
  if (tick === 'dot') { const r = 0.9 + sw; for (const p of [a, b]) out.push(M.makePath(G.ellipseSubs(p[0], p[1], r, r), { fill: color, stroke: null, sw: 0 })); return out; }
  const tk = 3, tx = (ux + nx) * tk / Math.SQRT2, ty = (uy + ny) * tk / Math.SQRT2;
  for (const p of [a, b]) out.push(M.makePath(G.lineSubs(p[0] - tx, p[1] - ty, p[0] + tx, p[1] + ty), { fill: null, stroke: color, sw: sw * 2 }));
  return out;
}
CMD.addDimension = (p0, p1, opts = {}) => {
  const g = makeDimension(p0, p1, { off: S.measureOff ?? 0, ...opts });
  if (!g) return null;
  M.addObject(g);
  S.sel = [g.id];
  M.commit('Dimensi'); emit('selection'); R.request();
  return g;
};

// ================================================================ Measure tool
S.measure = null; // { p0, p1, d, dx, dy, angle }
function setMeasure(p0, p1) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
  const ang = Math.round((Math.atan2(-dy, dx) * 180) / Math.PI * 10) / 10;
  S.measure = { p0, p1, d: Math.hypot(dx, dy), dx, dy, angle: ang };
  S.overlay.measure = [p0[0], p0[1], p1[0], p1[1]];
  S.overlay.tip = `D ${realLen(S.measure.d)}   ${ang}°\nΔX ${realLen(Math.abs(dx))}   ΔY ${realLen(Math.abs(dy))}${(S.doc.dxfScale || 1) !== 1 ? `\nskala 1:${S.doc.dxfScale}` : ''}`;
  emit('measure');
}
T.TOOLS.measure = {
  cursor: 'crosshair',
  on() { if (S.measure) S.overlay.measure = [...S.measure.p0, ...S.measure.p1]; },
  off() { S.overlay.measure = null; },
  down(e, p) { this.p0 = T.snapPoint(p, { noSnap: e.ctrlKey }); setMeasure(this.p0, this.p0); R.request(); },
  move(e, p, held) {
    if (!held || !this.p0) { T.snapPoint(p, { noSnap: e.ctrlKey }); R.request(); return; }
    let q = T.snapPoint(p, { noSnap: e.ctrlKey });
    if (e.shiftKey) q = constrain45(this.p0, q);
    setMeasure(this.p0, q); R.request();
  },
  up(e, p) {
    if (!this.p0) return;
    let q = T.snapPoint(p, { noSnap: e.ctrlKey });
    if (e.shiftKey) q = constrain45(this.p0, q);
    setMeasure(this.p0, q);
    S.overlay.guides = null; S.overlay.snapPt = null;
    if (e.altKey && S.measure.d > 1) CMD.addDimension(this.p0, q);
    this.p0 = null; R.request();
  },
};
function constrain45(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy);
  const t = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return [a[0] + Math.cos(t) * d, a[1] + Math.sin(t) * d];
}
const eye = T.TOOL_LIST.find((t) => t.id === 'eyedropper');
if (eye && !(eye.group || []).some((t) => t.id === 'measure')) eye.group = [...(eye.group || []), { id: 'measure', icon: 'ruler', name: 'Measure (Alt saat lepas: garis dimensi)' }];

// Info panel: last measurement + drawing scale (later versions append sections via infoExtras)
export const infoExtras = [];
addPanel({ id: 'info', title: 'Info', events: ['measure', 'ui', 'doc', 'selection', 'change'], closed: true, render(b) {
  const sc = S.doc.dxfScale || 1;
  b.append(h('div', { class: 'row' }, h('label', {}, 'Skala'), h('span', {}, `1 : ${sc}`),
    h('button', { class: 'btn', style: { marginLeft: 'auto' }, onclick: () => CMD.drawingScaleDialog() }, 'Ubah…')));
  for (const f of infoExtras) { try { f(b); } catch (e) { console.error(e); } }
  const m = S.measure;
  if (!m) { b.append(h('div', { class: 'muted' }, 'Pakai Measure tool (di grup Eyedropper) untuk mengukur. Alt saat melepas = garis dimensi.')); return; }
  for (const [k, v] of [['Jarak', realLen(m.d)], ['ΔX', realLen(Math.abs(m.dx))], ['ΔY', realLen(Math.abs(m.dy))], ['Sudut', `${m.angle}°`]]) b.append(h('div', { class: 'row' }, h('label', {}, k), h('span', {}, v)));
  b.append(h('button', { class: 'btn', onclick: () => CMD.addDimension(m.p0, m.p1) }, 'Jadikan garis dimensi'));
} });

// ================================================================ boot hook
export async function afterBoot() {
  await syncBridge();
  if (S.test) return;
  try {
    const last = await api().update.last();
    if (last && last.ok) toast(`BLA Vector diperbarui ke ${last.to}`);
    else if (last && !last.ok) toast(`Pembaruan ke ${last.to} belum terpasang — coba lagi dari Help › Periksa Pembaruan…`);
  } catch { /* */ }
  setTimeout(() => CMD.checkUpdates({ silent: true }), 8000);
}
