// UI: menubar, control bar, toolbar (with fill/stroke box), dockable panels, status bar, toast and dialogs.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import * as T from './tools.js';
import { CMD, saveUi } from './cmd.js';
import { S, on, emit } from './state.js';
import { icon } from './icons.js';
import { ARROWS, DASH_PRESETS, BLEND_MODES } from './paint.js';

// ---------------------------------------------------------------- DOM helpers
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const $ = (s) => document.querySelector(s);
const U = () => G.PT_PER[S.doc?.units] || G.PT_PER.mm;
const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
/** Parses "12", "12mm", "1/2in", "10+5" into pt. */
/** Tiny arithmetic evaluator (+ - * / parentheses); CSP forbids eval. */
function calc(src) {
  const t = src.match(/\d*\.?\d+|[-+*/()]/g) || []; let i = 0;
  const num = () => { const k = t[i++]; if (k === '(') { const v = add(); i++; return v; } if (k === '-') return -num(); if (k === '+') return num(); return parseFloat(k); };
  const mulx = () => { let v = num(); while (t[i] === '*' || t[i] === '/') { const op = t[i++]; const r = num(); v = op === '*' ? v * r : v / r; } return v; };
  const add = () => { let v = mulx(); while (t[i] === '+' || t[i] === '-') { const op = t[i++]; const r = mulx(); v = op === '+' ? v + r : v - r; } return v; };
  const v = add(); return i === t.length ? v : NaN;
}
export function parseLen(str, unit = S.doc.units) {
  const s = String(str).trim().toLowerCase().replace(',', '.');
  const m = /^([-+*/().\d\s]+)\s*(mm|cm|m|pt|px|in)?$/.exec(s);
  if (!m) return NaN;
  if (!/^[-+*/().\d\s]+$/.test(m[1])) return NaN;
  const v = calc(m[1]); if (!Number.isFinite(v)) return NaN;
  return v * (G.PT_PER[m[2] || unit] || 1);
}
const fmtLen = (pt) => (pt == null || Number.isNaN(pt) ? '' : String(round(pt / U(), 2)));

/** Number field. get() → pt value (or plain number when opts.plain), set(v) on Enter/blur. */
export function numField(label, value, set, opts = {}) {
  const inp = h('input', { value: value == null ? '' : opts.plain ? String(round(value, opts.dec ?? 2)) : fmtLen(value), title: opts.title || '' });
  const commit = () => {
    const v = opts.plain ? Number(String(inp.value).replace(',', '.')) : parseLen(inp.value);
    if (!Number.isFinite(v) || inp.value === '') return;
    set(opts.min != null ? Math.max(opts.min, v) : v);
  };
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { commit(); inp.select(); }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const step = (e.shiftKey ? 10 : 1) * (opts.step || 1) * (e.key === 'ArrowUp' ? 1 : -1);
      const cur = opts.plain ? Number(inp.value) || 0 : parseLen(inp.value) / U() || 0;
      inp.value = String(round(cur + step, 2)); commit();
    }
    if (e.key === 'Escape') inp.blur();
  });
  inp.addEventListener('change', commit);
  return h('label', { class: 'field ' + (opts.cls || '') }, label ? h('span', {}, label) : null, inp, opts.suffix ? h('span', {}, opts.suffix) : null);
}
function select(options, value, onChange, cls = 'sel') {
  const s = h('select', { class: cls, onchange: (e) => onChange(e.target.value), onkeydown: (e) => e.stopPropagation() });
  for (const o of options) { const [v, t] = Array.isArray(o) ? o : [o, o]; const op = h('option', { value: v ?? '' }, t); if (String(v ?? '') === String(value ?? '')) op.selected = true; s.append(op); }
  return s;
}
const ib = (name, title, fn, on = false) => h('button', { class: 'ibtn' + (on ? ' on' : ''), title, onclick: fn }, icon(name, 15));

export function paintCss(p) {
  p = M.resolvePaint(p);
  if (!p) return null;
  if (typeof p === 'string') return p;
  const st = p.stops.map((s) => `${s.c} ${Math.round(s.o * 100)}%`).join(',');
  return p.g === 'radial' ? `radial-gradient(${st})` : `linear-gradient(${90 - (p.angle || 0)}deg, ${st})`;
}
function setChip(el, p) { const c = paintCss(p); el.classList.toggle('none', !c); el.style.background = c || ''; }

// ---------------------------------------------------------------- toast & modal
let toastT;
export function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200); }
/** fields: [{ key, label, type:'len'|'num'|'text'|'select'|'check', value, options }] → Promise<values|null> */
export function modal(title, fields, okText = 'OK') {
  return new Promise((res) => {
    const vals = {};
    const body = h('div', { class: 'mbody' });
    const inputs = {};
    for (const f of fields) {
      let inp;
      if (f.type === 'select') inp = select(f.options, f.value, () => {});
      else if (f.type === 'check') inp = h('input', { type: 'checkbox' }), inp.checked = !!f.value;
      else if (f.type === 'area') { inp = h('textarea', { class: 'txt grow', rows: f.rows || 8, spellcheck: false, style: { fontFamily: 'Consolas, monospace', fontSize: '12px', minWidth: '340px', resize: 'vertical' } }); inp.value = f.value ?? ''; }
      else inp = h('input', { class: 'txt grow', value: f.type === 'len' ? fmtLen(f.value) : f.value ?? '' });
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (f.type !== 'area' || e.ctrlKey)) { e.preventDefault(); ok(); } if (e.key === 'Escape') close(null); });
      inputs[f.key] = inp;
      body.append(h('div', { class: 'row' }, h('label', {}, f.label), inp, f.type === 'len' ? h('span', { class: 'muted' }, S.doc.units) : null));
    }
    const bg = h('div', { class: 'modal-bg' });
    const close = (v) => { bg.remove(); res(v); };
    const ok = () => {
      for (const f of fields) {
        const i = inputs[f.key];
        vals[f.key] = f.type === 'len' ? parseLen(i.value) : f.type === 'num' ? Number(i.value) : f.type === 'check' ? i.checked : i.value;
      }
      close(vals);
    };
    bg.append(h('div', { class: 'modal' }, h('h2', {}, title), body, h('div', { class: 'mfoot' }, h('button', { class: 'btn', onclick: () => close(null) }, 'Batal'), h('button', { class: 'btn primary', onclick: ok }, okText))));
    bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(null); });
    document.body.append(bg);
    setTimeout(() => { const f = body.querySelector('input,select,textarea'); f?.focus(); if (f?.tagName !== 'TEXTAREA') f?.select?.(); }, 0);
  });
}

// ---------------------------------------------------------------- menus
export const MENUS = [];
export const KEYS = {}; // shortcut label → cmd (filled by app.js for display)
const it = (label, cmd, key, opt = {}) => ({ label, cmd, key, ...opt });
const sep = { sep: true };
export function buildMenus() {
  MENUS.length = 0;
  MENUS.push(
    { label: 'File', items: [
      it('New…', 'newDoc', 'Ctrl+N'), it('Baru dari Templat Birka…', 'newFromTemplateDialog'), it('Open…', 'open', 'Ctrl+O'), { label: 'Open Recent', sub: 'recent' }, it('Pulihkan Dokumen…', 'recoveryDialog'), sep,
      it('Save', 'save', 'Ctrl+S'), it('Save As…', 'saveAs', 'Ctrl+Shift+S'), sep,
      it('Place…', 'place', 'Ctrl+Shift+P'), sep,
      it('Export PNG (2×)', 'exportPng', 'Ctrl+Alt+E'), it('Export PNG transparan', 'exportPngTransparent'), it('Export SVG…', 'exportSvg', 'Ctrl+Alt+S'), it('Export PDF…', 'exportPdf', 'Ctrl+Alt+P'), it('Ekspor PDF Cetak (CMYK)…', 'exportPrintPdfDialog', 'Ctrl+Alt+Shift+P'), it('Preflight…', 'preflightDialog'), it('Pengaturan Cetak…', 'printSettingsDialog'), it('Export DXF…', 'exportDxfDialog', 'Ctrl+Alt+D'),
      it('Simpan SVG pendamping (BLA Layout)', 'toggleLinkSvg', null, { chk: () => S.doc?.linkSvg }), sep,
      it('Isi Data Kop / Templat…', 'fillFieldsDialog'), it('Tambah Lembar Kop', 'addKopSheet'), it('Nomori Ulang Lembar', 'numberSheets'), it('Simpan sebagai Templat Tim…', 'saveTeamTemplateDialog'), it('Simpan Otomatis…', 'autosaveDialog'),
    ] },
    { label: 'Edit', items: [
      it('Undo', 'undo', 'Ctrl+Z', { label2: () => (S.undo.length ? 'Undo ' + (S.undo[S.undo.length - 1].label || '') : 'Undo'), en: () => S.undo.length }),
      it('Redo', 'redo', 'Ctrl+Shift+Z', { en: () => S.redo.length }), sep,
      it('Cut', 'cut', 'Ctrl+X'), it('Copy', 'copy', 'Ctrl+C'), it('Paste', 'paste', 'Ctrl+V'),
      it('Paste in Front', 'pasteInFront', 'Ctrl+F'), it('Paste in Back', 'pasteInBack', 'Ctrl+B'), it('Paste in Place', 'pasteInPlace', 'Ctrl+Shift+V'),
      it('Duplicate', 'duplicate', 'Ctrl+J'), it('Clear', 'delete', 'Del'), sep,
      it('Swap Fill/Stroke', 'swapFillStroke', 'Shift+X'), it('Default Fill/Stroke', 'defaultFillStroke', 'D'),
    ] },
    { label: 'Object', items: [
      { label: 'Transform', items: [
        it('Transform Again', 'transformAgain', 'Ctrl+D'), sep,
        it('Rotate 90° CW', 'rotateBy', null, { args: [-90] }), it('Rotate 90° CCW', 'rotateBy', null, { args: [90] }),
        it('Flip Horizontal', 'flip', null, { args: ['h'] }), it('Flip Vertical', 'flip', null, { args: ['v'] }),
      ] },
      { label: 'Arrange', items: [
        it('Bring to Front', 'arrange', 'Ctrl+Shift+]', { args: ['front'] }), it('Bring Forward', 'arrange', 'Ctrl+]', { args: ['forward'] }),
        it('Send Backward', 'arrange', 'Ctrl+[', { args: ['backward'] }), it('Send to Back', 'arrange', 'Ctrl+Shift+[', { args: ['back'] }),
      ] },
      { label: 'Align', items: [
        it('Left', 'align', null, { args: ['left'] }), it('Horizontal Center', 'align', null, { args: ['hcenter'] }), it('Right', 'align', null, { args: ['right'] }),
        it('Top', 'align', null, { args: ['top'] }), it('Vertical Center', 'align', null, { args: ['vcenter'] }), it('Bottom', 'align', null, { args: ['bottom'] }),
      ] }, sep,
      it('Group', 'group', 'Ctrl+G'), it('Ungroup', 'ungroup', 'Ctrl+Shift+G'), sep,
      { label: 'Path', items: [it('Offset Path…', 'offsetPathDialog'), it('Outline Stroke', 'outlineStroke')] },
      { label: 'Pathfinder', items: [
        it('Unite', 'pathfinder', null, { args: ['unite'] }), it('Minus Front', 'pathfinder', null, { args: ['minusFront'] }), it('Minus Back', 'pathfinder', null, { args: ['minusBack'] }),
        it('Intersect', 'pathfinder', null, { args: ['intersect'] }), it('Exclude', 'pathfinder', null, { args: ['exclude'] }), sep,
        it('Divide', 'pathfinder', null, { args: ['divide'] }), it('Trim', 'pathfinder', null, { args: ['trim'] }), it('Merge', 'pathfinder', null, { args: ['merge'] }), it('Crop', 'pathfinder', null, { args: ['crop'] }),
      ] },
      { label: 'Blend', items: [it('Make', 'makeBlend', 'Ctrl+Alt+B'), it('Release', 'releaseBlend', 'Ctrl+Alt+Shift+B'), it('Expand', 'expandBlend'), it('Blend Options…', 'blendDialog')] },
      { label: 'Dimensi', items: [it('Dimension Tool', 'setTool', null, { args: ['dimension'] }), it('Dimensi Sudut', 'setTool', null, { args: ['dimAngle'] }), it('Dimensi Radius/Diameter', 'setTool', null, { args: ['dimRadius'] }), sep, it('Dimensi Otomatis', 'autoDimension'), it('Label Luas', 'addAreaLabel'), it('Lepas dari Objek', 'releaseDimension'), sep, it('Gaya Dimensi…', 'dimStyleDialog')] },
      { label: 'Konektor', items: [it('Konektor Tool', 'setTool', null, { args: ['connector'] }), it('Konektor Kurva', 'setTool', null, { args: ['connectorCurve'] }), sep, it('Hubungkan Objek Terpilih', 'connectSelected'), it('Bentuk Berikut → Kanan', 'addConnectedShape', null, { args: ['right'] }), it('Bentuk Berikut ↓ Bawah', 'addConnectedShape', null, { args: ['down'] }), sep, it('Rute Siku', 'setConnectorRoute', null, { args: ['elbow'] }), it('Rute Lurus', 'setConnectorRoute', null, { args: ['straight'] }), it('Rute Kurva', 'setConnectorRoute', null, { args: ['curve'] }), it('Hindari Objek', 'setConnectorAvoid', null, { args: [true] }), it('Rute Biasa (Tembus)', 'setConnectorAvoid', null, { args: [false] }), sep, it('Label…', 'connectorLabelDialog'), it('Balik Arah', 'reverseConnector'), it('Pilih Konektor Objek', 'selectConnectors'), it('Lepas dari Objek', 'detachConnector'), sep, it('Gaya Konektor…', 'connectorStyleDialog')] },
      { label: 'Bentuk Diagram', items: [it('Panel Bentuk', 'showPanel', null, { args: ['shapes'] }), it('Flowchart dari Teks…', 'flowchartTextDialog'), sep, it('Ganti Bentuk…', 'changeShapeDialog'), it('Teks Bentuk…', 'shapeTextDialog'), sep, it('Tata Letak Otomatis…', 'autoLayoutDialog'), it('Rapikan ↓ Bawah', 'autoLayout', null, { args: [{ dir: 'down' }] }), it('Rapikan → Kanan', 'autoLayout', null, { args: [{ dir: 'right' }] })] },
      { label: 'Pustaka Saya', items: [it('Panel Pustaka Saya', 'showPanel', null, { args: ['userlib'] }), it('Simpan Pilihan ke Pustaka…', 'saveToLibraryDialog'), sep, it('Ekspor Pustaka…', 'exportLibrary'), it('Impor Pustaka…', 'importLibraryDialog')] },
      { label: 'Tabel & Grafik', items: [it('Panel Tabel & Grafik', 'showPanel', null, { args: ['data'] }), sep, it('Tabel Baru…', 'tableDialog'), it('Tempel sebagai Tabel', 'pasteAsTable'), it('Impor CSV…', 'importCsvDialog'), it('Ubah Tabel…', 'editTableDialog'), sep, it('Tambah Baris', 'tableRow', null, { args: ['add'] }), it('Hapus Baris', 'tableRow', null, { args: ['del'] }), it('Tambah Kolom', 'tableCol', null, { args: ['add'] }), it('Hapus Kolom', 'tableCol', null, { args: ['del'] }), sep, it('Grafik Baru…', 'chartDialog'), it('Grafik dari Tabel', 'chartFromTable'), it('Tabel dari Grafik', 'tableFromChart'), it('Ubah Grafik…', 'editChartDialog'), sep, it('Baris Total', 'tableTotalRow'), it('Tautkan Data (CSV / Excel)…', 'linkDataDialog'), it('Perbarui Tautan', 'refreshLinks'), it('Perbarui Semua Tautan', 'refreshLinks', null, { args: [{ all: true }] }), it('Lepas Tautan', 'unlinkData'), sep, it('Format Kolom…', 'colFormatDialog'), it('Gaya Tabel…', 'tableStyleDialog'), it('Gabung Sel…', 'mergeDialog'), it('Lepas Semua Gabung Sel', 'unmergeCells'), it('Urutkan Baris…', 'sortDialog'), sep, it('Format Bersyarat…', 'condFormatDialog'), it('Hapus Format Bersyarat', 'clearCondFormat'), it('Filter Baris…', 'filterDialog'), it('Hapus Filter', 'clearFilter'), it('Pecah Tabel per Artboard…', 'splitTableDialog'), it('Gabung Tabel Terpecah', 'joinTables'), it('Ekspor Tabel (Excel / CSV)…', 'exportTableDialog'), it('Ekspor Semua Tabel ke Excel…', 'exportTablesDialog'), sep, it('Ikon Sel…', 'iconDialog'), it('Hapus Ikon Sel', 'clearIcons'), it('Lepas Grafik dari Tabel', 'unlinkChart'), sep, it('Tabel Pivot…', 'pivotDialog'), it('Perbarui Pivot', 'refreshPivots'), it('Sparkline…', 'sparklineDialog'), it('Hapus Sparkline', 'clearSparklines'), it('Impor Workbook Excel (semua sheet)…', 'importWorkbookDialog'), sep, it('Peta Panas Tabel…', 'heatmapDialog'), it('Hapus Peta Panas', 'clearHeatmap'), it('Gaya Grafik…', 'chartStyleDialog'), sep, it('Gantt dari Jadwal…', 'ganttDialog'), it('Kurva S dari Jadwal…', 'scurveDialog'), it('Time Schedule & Kurva S (RAB)…', 'timeScheduleDialog'), it('Tabel Kurva S Mingguan', 'timeTableFromTable'), it('Simpan Baseline Gantt', 'setBaseline'), it('Hapus Baseline Gantt', 'clearBaseline'), it('Ekspor Jadwal (Excel / CSV)…', 'exportScheduleDialog'), it('Kalender Kerja…', 'calendarDialog'), it('Libur dari Tabel Terpilih', 'holidaysFromTable'), it('Hapus Kalender Kerja', 'clearCalendar'), it('Histogram Tenaga Kerja…', 'manpowerDialog'), it('Kurva S Biaya & Arus Kas Termin…', 'cashFlowDialog'), it('Impor MS Project (XML)…', 'importMsProjectDialog'), it('Perataan Sumber Daya (batas regu)…', 'levelDialog'), it('Realisasi Biaya dari Opname…', 'costActualDialog'), it('Impor Primavera XER…', 'importXerDialog'), it('Ekspor Primavera XER…', 'exportXer'), it('Laporan Mingguan (PDF)…', 'weeklyReportDialog'), it('Diagram Jaringan (PDM)…', 'networkDialog'), it('Analisis Risiko (Monte Carlo)…', 'riskDialog'), it('Catat Progres Mingguan…', 'recordProgressDialog'), it('Tabel Riwayat Progres', 'progressLogTable'), it('Hapus Riwayat Progres', 'clearProgress'), it('Prakiraan Selesai (Earned Schedule)', 'scheduleForecast'), it('Jadwal Look-ahead…', 'lookaheadDialog'), it('Register Risiko', 'riskRegisterTable'), it('Matriks Risiko', 'riskMatrixFromTable'), it('Tornado Sensitivitas', 'tornadoFromTable'), it('Baseline Jadwal…', 'baselineDialog'), it('Dashboard Proyek…', 'projectDashboardDialog'), it('Impor Opname Lapangan', 'importProgress'), it('Perbarui Grafik Jadwal', 'refreshSchedules'), it('Lepas Grafik Jadwal dari Tabel', 'unlinkSchedule'), it('Grafik Peluru (target)', 'insertBullet'), it('Gauge (meter)', 'insertGauge'), sep, it('Gaya Tabel Saya…', 'tableStylesDialog'), it('Bagikan Gaya (ekspor / impor)…', 'stylesShareDialog'), it('Ekspor Gaya ke Berkas…', 'exportStyles'), it('Impor Gaya dari Berkas…', 'importStyles')] },
      { label: 'Image Trace', items: [it('Make…', 'imageTraceDialog', 'Ctrl+Alt+T'), it('Make (6 warna)', 'imageTrace', null, { args: [{ preset: 'c6' }] }), it('Make (Hitam-putih)', 'imageTrace', null, { args: [{ preset: 'bw' }] })] },
      { label: 'Cetak', items: [it('Warna CMYK…', 'cmykDialog'), it('Tint…', 'tintDialog'), it('Swatch Spot Baru…', 'spotSwatchDialog'), it('Swatch CMYK Baru…', 'spotSwatchDialog', null, { args: [false] }), sep, it('Konversi Pilihan ke CMYK', 'convertToCmyk'), it('Konversi Dokumen ke CMYK', 'convertToCmyk', null, { args: [{ scope: 'doc' }] }), sep, it('Overprint Isi', 'toggleOverprint', null, { args: ['fill'] }), it('Overprint Garis', 'toggleOverprint', null, { args: ['stroke'] }), sep, it('Perluas ke Bleed', 'extendToBleed'), it('Buat Tanda Potong', 'makeCropMarks'), sep, it('Preflight…', 'preflightDialog'), it('Pengaturan Cetak…', 'printSettingsDialog'), sep, it('Pratinjau Overprint', 'toggleOverprintPreview'), it('Panel Separasi', 'showPanel', null, { args: ['sep'] }), sep, it('Soft-proof', 'toggleSoftProof'), it('Peringatan Gamut', 'toggleGamutWarning'), it('Pengaturan Soft-proof…', 'softProofDialog'), it('Panel Soft-proof', 'showPanel', null, { args: ['proof'] }), sep, it('Periksa PDF Cetak (PDF/X)', 'checkPrintPdf', null, { args: [{ show: true }] }), it('Periksa File PDF/X…', 'checkPdfXFile'), sep, it('Validasi PDF Cetak dengan Alat Luar…', 'validatePdfExternal'), it('Validasi File PDF dengan Alat Luar…', 'validatePdfExternalFile'), it('Atur Alat Validasi Luar…', 'pdfxToolDialog'), it('Preset Alat Validasi…', 'pdfxPresetDialog')] },
      { label: 'Compound Path', items: [it('Make', 'makeCompound', 'Ctrl+8'), it('Release', 'releaseCompound', 'Ctrl+Alt+Shift+8')] },
      { label: 'Clipping Mask', items: [it('Make', 'makeClip', 'Ctrl+7'), it('Release', 'releaseClip', 'Ctrl+Alt+7')] }, sep,
      { label: 'Symbol', items: [it('New Symbol…', 'newSymbolDialog', 'F8'), it('Break Link', 'breakSymbolLink'), it('Panel Symbols', 'showPanel', null, { args: ['symbols'] })] },
      { label: 'Appearance', items: [it('Add New Fill', 'addAppearance', null, { args: ['fill'] }), it('Add New Stroke', 'addAppearance', null, { args: ['stroke'] }), it('Clear Appearance', 'clearAppearance'), it('Panel Appearance', 'showPanel', null, { args: ['appear'] })] },
      { label: 'Graphic Style', items: [it('Save Graphic Style…', 'saveGraphicStyleDialog'), it('Panel Graphic Styles', 'showPanel', null, { args: ['gstyles'] })] }, sep,
      it('Lock Selection', 'lock', 'Ctrl+2'), it('Unlock All', 'unlockAll', 'Ctrl+Alt+2'),
      it('Hide Selection', 'hide', 'Ctrl+3'), it('Show All', 'showAll', 'Ctrl+Alt+3'), sep,
      { label: 'Artboards', items: [it('New Artboard', 'newArtboard'), it('Fit to Selected Art', 'fitArtboardToSelection'), it('Rearrange All', 'rearrangeArtboards'), it('Delete Artboard', 'deleteArtboard')] },
    ] },
    { label: 'Type', items: [
      { label: 'Type on a Path', items: [it('Type on a Path', 'typeOnPath'), it('Release', 'releaseTypePath'), it('Flip', 'flipTypePath'), it('Options…', 'showPanel', null, { args: ['typepath'] })] }, sep,
      it('Create Outlines', 'createOutlines', 'Ctrl+Shift+O'),
    ] },
    { label: 'Select', items: [
      it('All', 'selectAll', 'Ctrl+A'), it('All on Active Artboard', 'selectArtboard', 'Ctrl+Alt+A'), it('Deselect', 'deselect', 'Ctrl+Shift+A'), it('Inverse', 'inverse'), sep,
      { label: 'Same', items: [it('Fill Color', 'selectSame', null, { args: ['fill'] }), it('Stroke Color', 'selectSame', null, { args: ['stroke'] }), it('Stroke Weight', 'selectSame', null, { args: ['sw'] }), it('Appearance', 'selectSame', null, { args: ['appearance'] })] },
    ] },
    { label: 'Effect', items: [
      it('Drop Shadow…', 'effectDialog', null, { args: ['shadow'] }), it('Outer Glow…', 'effectDialog', null, { args: ['glow'] }), it('Feather…', 'effectDialog', null, { args: ['feather'] }), sep,
      it('Round Corners…', 'effectDialog', null, { args: ['round'] }), it('Offset Path…', 'effectDialog', null, { args: ['offset'] }),
      { label: 'Distort', items: [it('Zig Zag…', 'effectDialog', null, { args: ['zigzag'] }), it('Roughen…', 'effectDialog', null, { args: ['roughen'] })] }, sep,
      it('Expand Appearance', 'expandAppearance'), it('Clear Effects', 'clearEffects'),
    ] },
    { label: 'Slide', items: [
      it('Mulai Tayangan', 'startSlideshow', 'F5'), it('Tayang dari Slide Ini', 'startSlideshowCurrent', 'Ctrl+F5'), sep,
      it('Slide Baru', 'newSlide'), it('Slide Baru 16:9', 'newSlide', null, { args: [{ wide: true }] }), it('Duplikat Slide', 'duplicateSlide'), it('Hapus Slide', 'deleteArtboard'), sep,
      it('Naikkan Urutan', 'moveSlide', null, { args: [undefined, -1] }), it('Turunkan Urutan', 'moveSlide', null, { args: [undefined, 1] }), it('Sembunyikan/Tampilkan Slide', 'toggleSlideHidden'), sep,
      it('Presentasi Baru (16:9)', 'newPresentation'), sep,
      it('Ekspor Slide ke PDF…', 'exportSlidesPdf'), it('Ekspor Catatan Pembicara…', 'exportSlideNotes'),
    ] },
    { label: 'View', items: [
      it('Outline', 'toggleOutline', 'Ctrl+Y', { chk: () => S.ui.outline }), sep,
      it('Zoom In', 'zoomIn', 'Ctrl+='), it('Zoom Out', 'zoomOut', 'Ctrl+-'), it('Fit Artboard in Window', 'fitArtboard', 'Ctrl+0'), it('Fit All in Window', 'fitAll', 'Ctrl+Alt+0'), it('Actual Size', 'actualSize', 'Ctrl+1'), sep,
      it('Rulers', 'toggleRulers', 'Ctrl+R', { chk: () => S.ui.rulers }), it('Grid', 'toggleGrid', "Ctrl+'", { chk: () => S.ui.grid }),
      it('Snap to Grid', 'toggleSnapGrid', "Ctrl+Shift+'", { chk: () => S.ui.snapGrid }), it('Snap to Point', 'toggleSnapPoint', 'Ctrl+Alt+\'', { chk: () => S.ui.snapPoint }),
      it('Smart Guides', 'toggleSmart', 'Ctrl+U', { chk: () => S.ui.smart }), sep,
      it('Use Preview Bounds', 'togglePreviewBounds', null, { chk: () => S.ui.previewBounds }), it('Scale Strokes & Effects', 'toggleScaleStrokes', null, { chk: () => S.ui.scaleStrokes }), sep,
      it('Skala Gambar…', 'drawingScaleDialog'), it('Tampilkan Bleed', 'toggleBleed'), sep,
      it('Pratinjau Overprint', 'toggleOverprintPreview', 'Ctrl+Alt+Shift+Y', { chk: () => !!S.sepView?.op }), it('Pratinjau Separasi', 'toggleSepPreview', null, { chk: () => !!S.sepView?.on }), it('Panel Separasi', 'showPanel', null, { args: ['sep'] }), sep,
      it('Tema Terang/Gelap', 'toggleTheme'),
    ] },
    { label: 'Window', items: [] },
    { label: 'Help', items: [it('Panduan Singkat', 'quickGuide'), it('Laporkan Masalah…', 'reportDialog'), it('Buka Folder Log', 'openLogFolder'), sep, it('Tentang BLA Vector', 'about'), it('Periksa Pembaruan…', 'checkUpdates'), it('Shortcut', 'shortcuts', 'F1')] },
  );
  emit('menus', MENUS);
  renderMenubar();
}
let openMenu = null;
function closeMenus() { document.querySelectorAll('.menu-top.open').forEach((m) => m.classList.remove('open')); openMenu = null; }
function menuItems(items) {
  const drop = h('div', { class: 'menu-drop' });
  for (const m of items) {
    if (m.sep) { drop.append(h('div', { class: 'menu-sep' })); continue; }
    if (m.items || m.sub) {
      const el = h('div', { class: 'menu-item sub' }, m.label);
      const sub = m.items ? menuItems(m.items) : h('div', { class: 'menu-drop' });
      if (m.sub === 'recent') el.addEventListener('mouseenter', async () => {
        sub.innerHTML = '';
        const list = (await window.bla.recent?.()) || [];
        if (!list.length) sub.append(h('div', { class: 'menu-item disabled' }, '(kosong)'));
        for (const p of list.slice(0, 12)) sub.append(h('div', { class: 'menu-item', onclick: async () => { closeMenus(); const { openResult } = await import('./cmd.js'); openResult(await window.bla.openPath(p)); } }, p.split(/[\\/]/).pop()));
      });
      el.append(sub); drop.append(el); continue;
    }
    const en = m.en ? m.en() : !!CMD[m.cmd];
    const el = h('div', { class: 'menu-item' + (en ? '' : ' disabled') + (m.chk && m.chk() ? ' checked' : '') }, m.label2 ? m.label2() : m.label, m.key ? h('span', { class: 'k' }, m.key) : null);
    el.addEventListener('mouseup', () => { closeMenus(); run(m.cmd, ...(m.args || [])); });
    drop.append(el);
  }
  return drop;
}
export function run(cmd, ...args) {
  const f = CMD[cmd];
  if (!f) { toast('Belum tersedia: ' + cmd); return; }
  try { const r = f(...args); if (r?.catch) r.catch((e) => { console.error(e); toast('Error: ' + e.message); }); } catch (e) { console.error(e); toast('Error: ' + e.message); }
}
function renderMenubar() {
  const bar = $('#menubar'); bar.innerHTML = '';
  bar.append(h('img', { class: 'logo', src: '../assets/logo.svg', alt: '' }));
  for (const m of MENUS) {
    if (!m.items.length && m.label !== 'Window') continue;
    const top = h('div', { class: 'menu-top' }, m.label);
    const open = () => { closeMenus(); top.classList.add('open'); openMenu = top; top.querySelector('.menu-drop')?.remove(); top.append(menuItems(m.label === 'Window' ? windowItems() : m.items)); };
    top.addEventListener('mousedown', (e) => { if (e.target !== top) return; if (top.classList.contains('open')) closeMenus(); else open(); e.stopPropagation(); });
    top.addEventListener('mouseenter', () => { if (openMenu && openMenu !== top) open(); });
    bar.append(top);
  }
  bar.append(h('div', { class: 'doc-title', id: 'doc-title' }));
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.menu-top')) closeMenus(); if (!e.target.closest('.flyout') && !e.target.closest('.tool')) closeFlyout(); });

// ---------------------------------------------------------------- toolbar
let flyout = null;
const closeFlyout = () => { flyout?.remove(); flyout = null; };
const groupChoice = {}; // group head id → currently shown tool id
export function buildToolbar() {
  const tb = $('#toolbar'); tb.innerHTML = '';
  const seps = new Set(['pencil', 'rect', 'scale', 'eyedropper', 'artboard']);
  for (const t of T.TOOL_LIST) {
    const shown = t.group ? [t, ...t.group].find((x) => x.id === (groupChoice[t.id] || t.id)) : t;
    const active = S.tool === shown.id || (t.group && [t, ...t.group].some((x) => x.id === S.tool));
    const shownNow = active && t.group ? [t, ...t.group].find((x) => x.id === S.tool) : shown;
    const b = h('button', { class: 'tool' + (active ? ' active' : '') + (t.group ? ' has-group' : ''), title: `${shownNow.name}${shownNow.key ? ` (${shownNow.key})` : ''}` }, icon(shownNow.icon, 18));
    let holdT;
    b.addEventListener('mousedown', (e) => {
      if (t.group) { holdT = setTimeout(() => showFlyout(b, t), 350); if (e.button === 2) { clearTimeout(holdT); showFlyout(b, t); } }
    });
    b.addEventListener('mouseup', () => clearTimeout(holdT));
    b.addEventListener('click', () => { if (flyout) return; T.setTool(shownNow.id); });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    tb.append(b);
    if (seps.has(t.id)) tb.append(h('div', { class: 'tool-sep' }));
  }
  // fill / stroke box
  const box = h('div', { class: 'fs-box' + (S.focusStroke ? ' stroke-front' : '') });
  const f = h('div', { class: 'sw fill', title: 'Fill (X)' }), s = h('div', { class: 'sw stroke', title: 'Stroke (X)' });
  const cur = currentStyle();
  setChip(f, cur.fill); setChip(s, cur.stroke);
  f.addEventListener('click', () => { S.focusStroke = false; emit('style'); });
  s.addEventListener('click', () => { S.focusStroke = true; emit('style'); });
  f.addEventListener('dblclick', () => pickColor('fill')); s.addEventListener('dblclick', () => pickColor('stroke'));
  box.append(f, s);
  tb.append(box, h('div', { class: 'fs-mini' },
    h('button', { title: 'Default (D)', onclick: () => run('defaultFillStroke') }, '◩'),
    h('button', { title: 'Swap (Shift+X)', onclick: () => run('swapFillStroke') }, '⇄'),
    h('button', { title: 'None (/)', onclick: () => run('noneFocused') }, '⊘')));
}
function showFlyout(btn, t) {
  closeFlyout();
  const r = btn.getBoundingClientRect();
  flyout = h('div', { class: 'flyout', style: { left: r.right + 4 + 'px', top: r.top + 'px' } });
  for (const x of [t, ...t.group]) flyout.append(h('button', { class: 'tool' + (S.tool === x.id ? ' active' : ''), onclick: () => { groupChoice[t.id] = x.id; closeFlyout(); T.setTool(x.id); } }, icon(x.icon, 16), `${x.name}${x.key ? ` (${x.key})` : ''}`));
  document.body.append(flyout);
}
function pickColor(which) {
  const cur = M.resolvePaint(currentStyle()[which]);
  const inp = h('input', { type: 'color', value: typeof cur === 'string' ? cur : '#000000', style: { position: 'fixed', left: '-100px' } });
  document.body.append(inp);
  inp.addEventListener('input', () => CMD.setStyle(which, inp.value, { commit: false }));
  inp.addEventListener('change', () => { CMD.setStyle(which, inp.value); inp.remove(); });
  inp.click();
}
/** The style shown in the fill/stroke box: first selected leaf, else the default style. */
export function currentStyle() {
  const l = S.doc ? M.leaves(M.selected(), (o) => o.type !== 'image')[0] : null;
  return l || S.style;
}

// ---------------------------------------------------------------- panels
export const PANELS = [];
/** p = { id, title, icon, events: [...], render(body), closed? } */
export function addPanel(p, before = null) {
  const i = before ? PANELS.findIndex((x) => x.id === before) : -1;
  if (i >= 0) PANELS.splice(i, 0, p); else PANELS.push(p);
  if (mounted) mountPanels();
}
let mounted = false;
const dirtyPanels = new Set();
function mountPanels() {
  mounted = true;
  const host = $('#panels'); host.innerHTML = '';
  const closed = new Set(S.settings.closedPanels || ['artboards']);
  for (const p of PANELS) {
    const body = h('div', { class: 'body' });
    const el = h('section', { class: 'panel' + (closed.has(p.id) ? ' closed' : ''), 'data-id': p.id },
      h('h3', { onclick: () => { el.classList.toggle('closed'); const list = PANELS.filter((x) => document.querySelector(`.panel[data-id="${x.id}"]`)?.classList.contains('closed')).map((x) => x.id); S.settings.closedPanels = list; if (!S.test) window.bla.saveSettings({ closedPanels: list }); if (!el.classList.contains('closed')) refresh(p); } },
        h('span', { class: 'chev' }, icon('chevron-down', 12)), p.title), body);
    p.el = el; p.body = body;
    host.append(el);
    refresh(p);
  }
}
function refresh(p) {
  if (!p.body || p.el.classList.contains('closed')) { dirtyPanels.add(p); return; }
  if (p.body.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') {
    dirtyPanels.add(p);
    document.activeElement.addEventListener('blur', () => setTimeout(() => { if (dirtyPanels.has(p)) { dirtyPanels.delete(p); refresh(p); } }, 0), { once: true });
    return;
  }
  dirtyPanels.delete(p);
  p.body.innerHTML = '';
  try { p.render(p.body); } catch (e) { console.error(e); p.body.append(h('div', { class: 'muted' }, 'Panel error: ' + e.message)); }
}
let pending = new Set(), raf = 0;
export function refreshPanels(ev) {
  for (const p of PANELS) if (!ev || !p.events || p.events.includes(ev)) pending.add(p);
  if (raf) return;
  raf = requestAnimationFrame(() => { raf = 0; const list = [...pending]; pending.clear(); list.forEach(refresh); });
}
function windowItems() {
  return [...PANELS.map((p) => ({ label: p.title, cmd: '__panel', chk: () => !p.el.classList.contains('closed'), en: () => true, args: [p.id] })),
    sep, { label: 'Utilities', items: [it('Local Bridge', 'toggleBridge', null, { chk: () => S.bridgeOn })] }];
}
CMD.__panel = (id) => { const p = PANELS.find((x) => x.id === id); if (!p) return; p.el.classList.toggle('closed'); if (!p.el.classList.contains('closed')) { refresh(p); p.el.scrollIntoView({ block: 'nearest' }); } };

const leavesSel = () => M.leaves(M.selected());
const first = () => leavesSel()[0];

// Properties / Transform
addPanel({ id: 'transform', title: 'Transform', events: ['selection', 'change', 'ui', 'doc'], render(b) {
  const box = M.selBox();
  if (!box) {
    const ab = S.doc.artboards[S.abIndex || 0];
    b.append(h('div', { class: 'muted' }, 'Tidak ada seleksi — artboard aktif:'),
      h('div', { class: 'grid2' },
        numField('W', ab.w, (v) => { ab.w = Math.max(1, v); M.commit('Artboard'); emit('artboards'); R.request(); }),
        numField('H', ab.h, (v) => { ab.h = Math.max(1, v); M.commit('Artboard'); emit('artboards'); R.request(); })),
      h('div', { class: 'row' }, h('label', {}, 'Satuan'), select(['mm', 'cm', 'pt', 'px', 'in'], S.doc.units, (u) => run('setUnits', u))));
    return;
  }
  const ab = S.doc.artboards[S.abIndex || 0];
  const ref = S.ui.refPoint || 'tl';
  const rx = ref.includes('l') ? 0 : ref.includes('r') ? 1 : 0.5, ry = ref.includes('t') ? 0 : ref.includes('b') ? 1 : 0.5;
  const w = box[2] - box[0], hh = box[3] - box[1];
  const X = box[0] + w * rx - ab.x, Y = box[1] + hh * ry - ab.y;
  const refGrid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3,9px)', gap: '3px', marginRight: '6px' } });
  for (const r of ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br']) refGrid.append(h('div', { title: r, style: { width: '9px', height: '9px', border: '1px solid var(--text-subtle)', background: r === ref ? 'var(--accent)' : 'transparent', cursor: 'pointer' }, onclick: () => { S.ui.refPoint = r; refreshPanels(); } }));
  let lock = S.ui.lockWH;
  b.append(h('div', { class: 'row' }, refGrid,
    h('div', { class: 'grid2 grow' },
      numField('X', X, (v) => run('setBox', 'x', v + ab.x, ref)), numField('W', w, (v) => run('setBox', lock ? 'wh' : 'w', lock ? [v, (hh * v) / (w || 1)] : v, ref)),
      numField('Y', Y, (v) => run('setBox', 'y', v + ab.y, ref)), numField('H', hh, (v) => run('setBox', lock ? 'wh' : 'h', lock ? [(w * v) / (hh || 1), v] : v, ref))),
    ib(lock ? 'lock' : 'lock-open', 'Kunci proporsi W/H', () => { S.ui.lockWH = !S.ui.lockWH; refreshPanels(); }, lock)));
  b.append(h('div', { class: 'grid2' },
    numField('∠', 0, (v) => run('setBox', 'rot', v, ref), { plain: true, suffix: '°', title: 'Putar (CCW)' }),
    numField('⧄', 0, (v) => run('setBox', 'shear', v, ref), { plain: true, suffix: '°', title: 'Shear' })));
  b.append(h('div', { class: 'row' },
    ib('flip-horizontal-2', 'Flip horizontal', () => run('flip', 'h')), ib('rotate-cw', 'Putar 90° CW', () => run('rotateBy', -90)),
    h('label', { class: 'row muted', style: { marginLeft: 'auto' } }, h('input', { type: 'checkbox', checked: S.ui.scaleStrokes || null, onchange: (e) => { S.ui.scaleStrokes = e.target.checked; saveUi(); } }), 'Skala stroke')));
  const o = first(); const n = S.sel.length;
  b.append(h('div', { class: 'muted' }, n === 1 ? (M.get(S.sel[0])?.type === 'group' ? `Grup · ${M.get(S.sel[0]).children.length} objek` : M.get(S.sel[0])?.type) : `${n} objek`));
  void o;
} });

// Appearance-lite: fill, stroke, opacity
addPanel({ id: 'appearance', title: 'Fill · Stroke · Opacity', events: ['selection', 'change', 'style', 'doc'], render(b) {
  const o = currentStyle();
  const chip = (which) => { const c = h('div', { class: 'chip', title: 'Klik: pilih warna · ' + which }); setChip(c, o[which]); c.addEventListener('click', () => pickColor(which)); return c; };
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Fill'), chip('fill'), ib('x', 'None', () => run('setStyle', 'fill', null)),
    h('label', { style: { minWidth: '44px', marginLeft: '8px' } }, 'Stroke'), chip('stroke'), ib('x', 'None', () => run('setStyle', 'stroke', null))));
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Opacity'),
    h('input', { type: 'range', min: 0, max: 100, value: Math.round((o.opacity ?? 1) * 100), class: 'grow', oninput: (e) => CMD.setStyle('opacity', e.target.value / 100, { commit: false }), onchange: (e) => run('setStyle', 'opacity', e.target.value / 100) }),
    h('span', { class: 'muted', style: { width: '34px', textAlign: 'right' } }, Math.round((o.opacity ?? 1) * 100) + '%')));
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Blend'), select(BLEND_MODES, o.blend || 'normal', (v) => run('setStyle', 'blend', v), 'sel grow')));
} });

// Stroke
addPanel({ id: 'stroke', title: 'Stroke', events: ['selection', 'change', 'style', 'doc', 'ui'], render(b) {
  const o = currentStyle();
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Tebal'),
    numField('', o.sw ?? 1, (v) => run('setStyle', 'sw', v), { plain: true, suffix: 'pt', min: 0, step: 0.25, cls: 'grow' })));
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Ujung'),
    ...['butt', 'round', 'square'].map((c) => h('button', { class: 'ibtn' + ((o.cap || 'butt') === c ? ' on' : ''), title: 'Cap ' + c, onclick: () => run('setStyle', 'cap', c) }, { butt: '▕', round: '◖', square: '■' }[c])),
    ...['miter', 'round', 'bevel'].map((j) => h('button', { class: 'ibtn' + ((o.join || 'miter') === j ? ' on' : ''), title: 'Join ' + j, onclick: () => run('setStyle', 'join', j) }, { miter: '⌜', round: '◜', bevel: '◸' }[j]))));
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Align'),
    ...['center', 'inside', 'outside'].map((a) => h('button', { class: 'btn' + ((o.salign || 'center') === a ? ' primary' : ''), style: { padding: '0 6px' }, onclick: () => run('setStyle', 'salign', a) }, { center: 'Tengah', inside: 'Dalam', outside: 'Luar' }[a]))));
  const dashIdx = DASH_PRESETS.findIndex((d) => JSON.stringify(d.dash) === JSON.stringify(o.dash || null));
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Dash'),
    select(DASH_PRESETS.map((d, i) => [i, d.name]).concat(dashIdx < 0 ? [[-1, 'Custom']] : []), dashIdx, (i) => { const d = DASH_PRESETS[i]; if (!d) return; if (d.cap) CMD.setStyle('cap', d.cap, { commit: false }); run('setStyle', 'dash', d.dash); }, 'sel grow'),
    h('input', { class: 'txt', style: { width: '80px' }, value: (o.dash || []).join(' '), placeholder: 'mis. 4 2', title: 'Dash/gap (pt)', onkeydown: (e) => e.stopPropagation(), onchange: (e) => { const v = e.target.value.trim().split(/[\s,]+/).map(Number).filter((x) => Number.isFinite(x) && x >= 0); run('setStyle', 'dash', v.length ? v : null); } })));
  const arr = (k) => select(ARROWS.map((a) => [a.id ?? '', a.name]), o[k] ?? '', (v) => run('setStyle', k, v || null), 'sel grow');
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Panah'), arr('arrowS'), h('span', { class: 'muted' }, '→'), arr('arrowE')));
  b.append(h('div', { class: 'row' }, h('label', { style: { minWidth: '44px' } }, 'Skala'),
    numField('', o.arrowScale ?? 100, (v) => run('setStyle', 'arrowScale', v), { plain: true, suffix: '%', min: 10, step: 10, cls: 'grow' }),
    ib('arrow-right-left', 'Tukar panah awal/akhir', () => { const s = o.arrowS ?? null, e = o.arrowE ?? null; CMD.setStyle('arrowS', e, { commit: false }); run('setStyle', 'arrowE', s); })));
} });

// Character
addPanel({ id: 'character', title: 'Character', events: ['selection', 'change', 'style', 'doc', 'fonts'], render(b) {
  const t = M.leaves(M.selected(), (x) => x.type === 'text')[0];
  const o = t || { font: S.style.font || S.settings.font || 'Segoe UI', size: S.style.fontSize || 12, weight: S.style.weight || 400, leading: 1.2, tracking: 0, align: 'left' };
  const set = (k, v) => { if (!t) { S.style[k === 'size' ? 'fontSize' : k] = v; return; } run('setText', k, v); };
  const fam = h('input', { class: 'txt grow', value: o.font, list: 'font-list', onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') e.target.blur(); }, onchange: (e) => set('font', e.target.value.trim() || 'Segoe UI') });
  b.append(h('div', { class: 'row' }, fam));
  b.append(h('div', { class: 'row' },
    select([[100, 'Thin'], [300, 'Light'], [400, 'Regular'], [500, 'Medium'], [600, 'Semibold'], [700, 'Bold'], [900, 'Black']], o.weight || 400, (v) => set('weight', Number(v)), 'sel grow'),
    h('button', { class: 'ibtn' + (o.italic ? ' on' : ''), title: 'Italic', onclick: () => set('italic', !o.italic) }, h('i', {}, 'I'))));
  b.append(h('div', { class: 'grid2' },
    numField('pt', o.size, (v) => set('size', Math.max(1, v)), { plain: true, step: 1, title: 'Ukuran' }),
    numField('↕', o.leading ?? 1.2, (v) => set('leading', Math.max(0.5, v)), { plain: true, step: 0.05, title: 'Leading (× ukuran)' }),
    numField('VA', o.tracking ?? 0, (v) => set('tracking', v), { plain: true, step: 10, title: 'Tracking (1/1000 em)' })));
  b.append(h('div', { class: 'row' }, ...['left', 'center', 'right'].map((a) => ib({ left: 'align-start-vertical', center: 'align-center-vertical', right: 'align-end-vertical' }[a], 'Rata ' + a, () => set('align', a), (o.align || 'left') === a))));
  if (!t) b.append(h('div', { class: 'muted' }, 'Bawaan untuk teks baru'));
} });

// Swatches
addPanel({ id: 'swatches', title: 'Swatches', events: ['doc', 'swatches', 'change'], render(b) {
  const grid = h('div', { class: 'swatches' });
  grid.append(h('div', { class: 'swatch none', title: 'None', onclick: () => run('setStyle', S.focusStroke ? 'stroke' : 'fill', null) }));
  for (const s of S.doc.swatches) {
    const el = h('div', { class: 'swatch' + (s.spot || s.reg ? ' spot' : s.cmyk ? ' cmyk' : ''), title: s.name + (s.cmyk ? `  (C${s.cmyk[0]} M${s.cmyk[1]} Y${s.cmyk[2]} K${s.cmyk[3]}${s.spot ? ', spot' : ''})` : '') });
    el.style.background = paintCss(s.grad || M.resolvePaint({ sw: s.id }) || s.color);
    el.addEventListener('click', (e) => run('setStyle', e.shiftKey !== S.focusStroke ? 'stroke' : 'fill', s.grad ? JSON.parse(JSON.stringify(s.grad)) : s.cmyk || s.spot || s.reg ? { sw: s.id } : s.color));
    el.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      const r = await modal('Swatch', [{ key: 'name', label: 'Nama', value: s.name }, { key: 'color', label: 'Warna (hex)', value: s.color || '' }, ...(s.grad ? [] : [{ key: 'cmyk', label: 'CMYK % (kosong = RGB)', value: s.cmyk ? s.cmyk.join(' ') : '' }, { key: 'spot', label: 'Warna spot (tinta khusus)', type: 'check', value: !!s.spot }]), { key: 'del', label: 'Hapus', type: 'check' }]);
      if (!r) return;
      if (r.del) S.doc.swatches.splice(S.doc.swatches.indexOf(s), 1);
      else {
        s.name = r.name;
        const cm = String(r.cmyk || '').split(/[\s,;/]+/).filter(Boolean).map(Number);
        if (!s.grad && cm.length === 4 && cm.every((x) => x >= 0 && x <= 100)) { s.cmyk = cm; s.color = M.resolvePaint({ cmyk: cm }); }
        else { if (!s.reg) delete s.cmyk; if (s.color && /^#[0-9a-f]{6}$/i.test(r.color)) s.color = r.color.toLowerCase(); }
        if (!s.grad && !s.reg) { if (r.spot) s.spot = true; else delete s.spot; }
      }
      M.commit('Swatch'); emit('swatches'); R.request();
    });
    grid.append(el);
  }
  b.append(grid, h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => { const p = M.resolvePaint(currentStyle()[S.focusStroke ? 'stroke' : 'fill']); if (!p) return; S.doc.swatches.push(typeof p === 'string' ? { id: M.uid('sw'), name: p, color: p } : { id: M.uid('sw'), name: 'Gradient', grad: JSON.parse(JSON.stringify(p)) }); M.commit('New swatch'); emit('swatches'); } }, icon('plus', 13), 'Tambah dari seleksi'),
    h('span', { class: 'muted' }, 'Shift: stroke')));
} });

// Align
addPanel({ id: 'align', title: 'Align', events: ['selection', 'ui'], render(b) {
  const A = (kind, ic, t) => ib(ic, t, () => run('align', kind));
  b.append(h('div', { class: 'row' },
    A('left', 'align-start-vertical', 'Rata kiri'), A('hcenter', 'align-center-vertical', 'Tengah horizontal'), A('right', 'align-end-vertical', 'Rata kanan'),
    A('top', 'align-start-horizontal', 'Rata atas'), A('vcenter', 'align-center-horizontal', 'Tengah vertikal'), A('bottom', 'align-end-horizontal', 'Rata bawah')));
  b.append(h('div', { class: 'row' },
    A('hdist', 'align-horizontal-distribute-center', 'Distribusi tengah horizontal'), A('vdist', 'align-vertical-distribute-center', 'Distribusi tengah vertikal'),
    h('button', { class: 'btn', style: { padding: '0 6px' }, title: 'Jarak sama horizontal', onclick: () => run('align', 'hspace') }, '↔ jarak'),
    h('button', { class: 'btn', style: { padding: '0 6px' }, title: 'Jarak sama vertikal', onclick: () => run('align', 'vspace') }, '↕ jarak')));
  b.append(h('div', { class: 'row' }, h('label', {}, 'Ke'), select([['selection', 'Seleksi'], ['artboard', 'Artboard'], ['key', 'Key object']], S.ui.alignTo || 'selection', (v) => { S.ui.alignTo = v; if (v === 'key') toast('Klik objek terseleksi dengan Alt untuk jadikan key object'); }, 'sel grow')));
} });

// Layers
addPanel({ id: 'layers', title: 'Layers', events: ['selection', 'change', 'doc', 'layers'], render(b) {
  const list = h('div', { class: 'layers' });
  const open = (S.ui.openLayers ||= {});
  const selSet = new Set(S.sel);
  const objRow = (o, depth, layer) => {
    const name = o.name || ({ path: o.shape?.kind ? o.shape.kind[0].toUpperCase() + o.shape.kind.slice(1) : '<Path>', text: (o.text || '').slice(0, 24) || '<Text>', image: '<Image>', group: o.clip ? '<Clip Group>' : '<Group>', symbol: '<Symbol>' })[o.type];
    const row = h('div', { class: 'lrow' + (selSet.has(o.id) ? ' sel' : '') },
      h('div', { class: 'tag', style: { background: layer.color } }),
      ib(o.hidden ? 'eye-off' : 'eye', 'Tampil/sembunyi', () => { o.hidden = !o.hidden; M.commit('Visibility'); R.request(); refreshPanels('layers'); }),
      ib(o.locked ? 'lock' : 'lock-open', 'Kunci', () => { o.locked = !o.locked; if (o.locked) S.sel = S.sel.filter((x) => x !== o.id); M.commit('Lock'); emit('selection'); R.request(); }),
      h('span', { style: { width: depth * 12 + 'px', flex: 'none' } }),
      o.type === 'group' ? h('button', { class: 'ibtn', style: { width: '16px' }, onclick: () => { open[o.id] = !open[o.id]; refreshPanels('layers'); } }, icon(open[o.id] ? 'chevron-down' : 'chevron-right', 12)) : h('span', { style: { width: '16px', flex: 'none' } }),
      h('span', { class: 'name', title: name, ondblclick: async () => { const r = await modal('Nama objek', [{ key: 'n', label: 'Nama', value: o.name || '' }]); if (r) { o.name = r.n || undefined; M.commit('Rename'); refreshPanels('layers'); } } }, name),
      h('div', { class: 'dotsel' }));
    row.addEventListener('click', (e) => {
      if (e.target.closest('.ibtn')) return;
      if (o.hidden || o.locked) return;
      const id = depth ? o.id : o.id;
      S.layer = layer.id;
      S.sel = e.shiftKey || e.ctrlKey ? (selSet.has(id) ? S.sel.filter((x) => x !== id) : [...S.sel, id]) : [id];
      if (depth && S.tool === 'select') T.setTool('direct');
      emit('selection'); R.request();
    });
    list.append(row);
    if (o.type === 'group' && open[o.id]) for (const c of [...o.children].reverse()) objRow(c, depth + 1, layer);
  };
  for (const l of [...S.doc.layers].reverse()) {
    const lopen = open[l.id] ?? true;
    const row = h('div', { class: 'lrow' + (S.layer === l.id ? ' active' : '') },
      h('div', { class: 'tag', style: { background: l.color } }),
      ib(l.visible ? 'eye' : 'eye-off', 'Tampil/sembunyi layer', () => { l.visible = !l.visible; M.commit('Layer visibility'); R.request(); refreshPanels('layers'); }),
      ib(l.locked ? 'lock' : 'lock-open', 'Kunci layer', () => { l.locked = !l.locked; M.commit('Layer lock'); refreshPanels('layers'); }),
      h('button', { class: 'ibtn', style: { width: '16px' }, onclick: () => { open[l.id] = !lopen; refreshPanels('layers'); } }, icon(lopen ? 'chevron-down' : 'chevron-right', 12)),
      h('span', { class: 'name', style: { fontWeight: 600 }, ondblclick: async () => {
        const r = await modal('Opsi layer', [{ key: 'n', label: 'Nama', value: l.name }, { key: 'c', label: 'Warna', value: l.color }, { key: 't', label: 'Template', type: 'check', value: l.template }]);
        if (r) { l.name = r.n || l.name; if (/^#[0-9a-f]{6}$/i.test(r.c)) l.color = r.c; l.template = r.t || undefined; M.commit('Layer options'); refreshPanels('layers'); R.request(); }
      } }, l.name + (l.template ? ' (template)' : '')),
      h('span', { class: 'muted', style: { fontSize: '10px' } }, l.children.length || ''));
    row.addEventListener('click', (e) => { if (e.target.closest('.ibtn')) return; S.layer = l.id; refreshPanels('layers'); });
    list.append(row);
    if (lopen) for (const o of [...l.children].reverse()) objRow(o, 0, l);
  }
  b.append(list, h('div', { class: 'row' },
    ib('plus', 'Layer baru', () => run('newLayer')), ib('trash-2', 'Hapus layer aktif', () => run('deleteLayer')),
    ib('arrow-up-right', 'Pindahkan seleksi ke layer aktif', () => run('moveToLayer', S.layer)),
    h('span', { class: 'muted', style: { marginLeft: 'auto' } }, `${S.doc.layers.length} layer`)));
} });

// Artboards
addPanel({ id: 'artboards', title: 'Artboards', events: ['doc', 'artboards', 'change'], render(b) {
  const list = h('div', { class: 'layers' });
  S.doc.artboards.forEach((a, i) => {
    list.append(h('div', { class: 'lrow' + (i === (S.abIndex || 0) ? ' active' : ''), onclick: () => { S.abIndex = i; run('fitArtboard'); refreshPanels('artboards'); R.request(); } },
      h('span', { style: { width: '22px', textAlign: 'center' }, class: 'muted' }, i + 1),
      h('span', { class: 'name', ondblclick: async () => { const r = await modal('Nama artboard', [{ key: 'n', label: 'Nama', value: a.name }]); if (r?.n) { a.name = r.n; M.commit('Rename artboard'); refreshPanels('artboards'); R.request(); } } }, a.name),
      h('span', { class: 'muted', style: { fontSize: '10px' } }, `${round(a.w / U(), 1)}×${round(a.h / U(), 1)}`)));
  });
  const a = S.doc.artboards[S.abIndex || 0];
  const presets = Object.keys(M.PAPER);
  b.append(list,
    h('div', { class: 'row' }, select([['', 'Ukuran…'], ...presets.map((p) => [p, p])], '', (p) => { const [w, hh] = M.PAPER[p]; const land = a.w > a.h; a.w = M.mm(land ? Math.max(w, hh) : w); a.h = M.mm(land ? Math.min(w, hh) : hh); M.commit('Artboard size'); emit('artboards'); R.request(); }, 'sel grow'),
      ib('repeat-2', 'Putar orientasi', () => { [a.w, a.h] = [a.h, a.w]; M.commit('Orientation'); emit('artboards'); R.request(); }),
      ib('plus', 'Artboard baru', () => run('newArtboard')), ib('trash-2', 'Hapus artboard', () => run('deleteArtboard'))),
    h('div', { class: 'row' }, h('label', {}, 'Latar'), h('input', { type: 'color', value: a.bg || '#ffffff', onchange: (e) => { a.bg = e.target.value; M.commit('Artboard bg'); R.request(); } }),
      h('button', { class: 'btn', onclick: () => run('rearrangeArtboards') }, 'Susun ulang')));
} });

// ---------------------------------------------------------------- control bar & status
export function buildCtrlbar() {
  const c = $('#ctrlbar'); c.innerHTML = '';
  const t = T.TOOL_LIST.flatMap((x) => [x, ...(x.group || [])]).find((x) => x.id === S.tool);
  c.append(h('span', { style: { fontWeight: 600 } }, t?.name || S.tool));
  if (S.tool === 'polygon') c.append(h('div', { class: 'grp' }, h('span', { class: 'lbl' }, 'Sisi'), numField('', T.shapeOpts.sides, (v) => { T.shapeOpts.sides = Math.max(3, Math.round(v)); }, { plain: true, min: 3 })));
  if (S.tool === 'star') c.append(h('div', { class: 'grp' }, h('span', { class: 'lbl' }, 'Titik'), numField('', T.shapeOpts.points, (v) => { T.shapeOpts.points = Math.max(3, Math.round(v)); }, { plain: true, min: 3 }),
    h('span', { class: 'lbl' }, 'Rasio dalam'), numField('', T.shapeOpts.inner * 100, (v) => { T.shapeOpts.inner = Math.min(0.99, Math.max(0.05, v / 100)); }, { plain: true, suffix: '%' })));
  if (S.tool === 'rrect') c.append(h('div', { class: 'grp' }, h('span', { class: 'lbl' }, 'Radius'), numField('', T.shapeOpts.radius || 12, (v) => { T.shapeOpts.radius = v; })));
  const hints = {
    select: 'Drag: pindah · Alt+drag: duplikat · Shift: kunci sumbu/proporsi · tepi kotak: putar · dobel-klik: edit',
    direct: 'Klik titik/segmen · drag handle (Alt: patahkan) · Shift: tambah ke seleksi',
    pen: 'Klik: sudut · drag: kurva · klik titik awal: tutup · Enter/Esc: selesai · Alt: patahkan handle',
    type: 'Klik: teks titik · drag: teks area · Esc: selesai',
    rotate: 'Alt+klik: pindah titik pusat · Shift: 45° · Alt saat drag: salin', reflect: 'Alt+klik: pindah titik pusat · Shift: 45°', scale: 'Alt+klik: titik pusat · Shift: proporsional',
    line: 'Shift: 45° · Alt: dari tengah', rect: 'Shift: persegi · Alt: dari tengah · klik: ukuran pasti', ellipse: 'Shift: lingkaran · Alt: dari tengah',
    polygon: '↑/↓: jumlah sisi', star: '↑/↓: jumlah titik', artboard: 'Drag: artboard baru · drag artboard: pindah (Alt: tanpa isi) · Del: hapus',
  };
  c.append(h('span', { class: 'lbl', style: { marginLeft: 'auto' } }, hints[S.tool] || ''));
}
export function buildStatus() {
  const st = $('#status'); st.innerHTML = '';
  const zoom = select([[0.25, '25%'], [0.5, '50%'], [1, '100%'], [2, '200%'], [4, '400%'], [8, '800%'], ['fit', 'Fit']].map(([v, t]) => [v, t]), '', (v) => { if (v === 'fit') run('fitArtboard'); else { const { w, h: H } = R.size(); T.zoomAt(w / 2, H / 2, Number(v) / 0.75); } });
  zoom.prepend(h('option', { value: '', selected: true }, Math.round(S.view.z * 75) + '%'));
  const abSel = select(S.doc.artboards.map((a, i) => [i, `${i + 1} - ${a.name}`]), S.abIndex || 0, (i) => { S.abIndex = Number(i); run('fitArtboard'); emit('artboards'); });
  st.append(zoom, abSel,
    h('span', { id: 'st-pos' }), h('span', { id: 'st-sel' }, S.sel.length ? `${S.sel.length} terpilih` : ''),
    h('span', { style: { marginLeft: 'auto' } }, S.ui.smart ? 'Smart guides' : ''), h('span', {}, S.ui.snapGrid ? 'Snap grid' : ''),
    (S.doc.dxfScale || 1) !== 1 ? h('span', { id: 'st-scale', title: 'Skala gambar (klik untuk ubah)', style: { cursor: 'pointer' }, onclick: () => run('drawingScaleDialog') }, `1:${S.doc.dxfScale}`) : '',
    S.bridgeOn ? h('span', { id: 'st-bridge', title: 'Local Bridge aktif — klik untuk mematikan', style: { cursor: 'pointer', color: '#4caf50' }, onclick: () => run('toggleBridge') }, '● Bridge') : '',
    S.updateAvail ? h('span', { id: 'st-update', title: 'Versi baru tersedia — klik untuk memasang', style: { cursor: 'pointer', color: '#fa8c3c' }, onclick: () => run('checkUpdates') }, `Update ${S.updateAvail}`) : '',
    h('span', {}, `BLA Vector ${S.version}`));
}
export function updatePos() {
  const el = $('#st-pos'); if (!el || !S.doc) return;
  const ab = S.doc.artboards[S.abIndex || 0];
  el.textContent = `X ${round((S.mouse.dx - ab.x) / U(), 1)}  Y ${round((S.mouse.dy - ab.y) / U(), 1)} ${S.doc.units}`;
}
export function updateTitle() {
  const t = `${S.name}${S.dirty ? ' *' : ''} @ ${Math.round(S.view.z * 75)}%`;
  const el = $('#doc-title'); if (el) el.textContent = t;
  try { window.bla.setTitle(`${t} — BLA Vector`); } catch { /* */ }
}

// ---------------------------------------------------------------- fonts
export async function loadFonts() {
  let names = ['Segoe UI', 'Arial', 'Calibri', 'Cambria', 'Consolas', 'Georgia', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
  try { if (window.queryLocalFonts) { const f = await window.queryLocalFonts(); names = [...new Set(f.map((x) => x.family))].sort(); } } catch { /* permission */ }
  let dl = $('#font-list'); if (!dl) { dl = h('datalist', { id: 'font-list' }); document.body.append(dl); }
  dl.innerHTML = ''; for (const n of names) dl.append(h('option', { value: n }));
  emit('fonts');
}

// ---------------------------------------------------------------- wiring
export function initUi() {
  buildMenus(); buildToolbar(); buildCtrlbar(); buildStatus(); mountPanels();
  on('tool', () => { buildToolbar(); buildCtrlbar(); });
  on('style', () => { buildToolbar(); refreshPanels('style'); });
  on('selection', () => { buildToolbar(); refreshPanels('selection'); const s = $('#st-sel'); if (s) s.textContent = S.sel.length ? `${S.sel.length} terpilih` : ''; });
  on('change', () => { refreshPanels('change'); updateTitle(); });
  on('doc', () => { buildToolbar(); refreshPanels('doc'); buildStatus(); updateTitle(); });
  on('doc-change', () => refreshPanels());
  for (const ev of ['layers', 'artboards', 'swatches', 'fonts']) on(ev, () => { refreshPanels(ev); if (ev === 'artboards') buildStatus(); });
  on('ui', () => { refreshPanels('ui'); buildStatus(); });
  on('view', () => { updateTitle(); const z = document.querySelector('#status select option'); if (z) z.textContent = Math.round(S.view.z * 75) + '%'; if (S.editingText) T.placeTextArea(); });
  on('title', updateTitle);
  on('toast', toast);
  on('cursor', (c) => { $('#cv').style.cursor = c; });
  on('ask', async (kind, data, res) => {
    if (kind === 'new-doc') {
      const r = await modal('Dokumen baru', [
        { key: 'preset', label: 'Ukuran', type: 'select', value: 'A4', options: Object.keys(M.PAPER) },
        { key: 'orient', label: 'Orientasi', type: 'select', value: 'land', options: [['land', 'Landscape'], ['port', 'Portrait']] },
        { key: 'count', label: 'Jumlah artboard', type: 'num', value: 1 },
        { key: 'units', label: 'Satuan', type: 'select', value: S.ui.units || 'mm', options: ['mm', 'cm', 'pt', 'px', 'in'] }], 'Buat');
      if (!r) return res(null);
      const [a, bb] = M.PAPER[r.preset];
      const land = r.orient === 'land';
      res({ w: M.mm(land ? Math.max(a, bb) : Math.min(a, bb)), h: M.mm(land ? Math.min(a, bb) : Math.max(a, bb)), units: r.units, count: Math.max(1, Math.min(50, r.count || 1)) });
    } else res(null);
  });
  on('shape-dialog', async ({ kind, at }) => {
    const d = kind === 'polygon' || kind === 'star' ? 50 : 40;
    const r = await modal(kind[0].toUpperCase() + kind.slice(1), [{ key: 'w', label: 'Lebar', type: 'len', value: M.mm(d) }, { key: 'h', label: 'Tinggi', type: 'len', value: M.mm(d) }]);
    if (r && r.w > 0) T.createShapeExact(kind, at, r.w, r.h > 0 ? r.h : r.w);
  });
}
