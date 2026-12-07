// window.bla for the WEB build of BLA Vector (iPad / iPhone / Mac in Safari, Chrome, Edge).
// Same surface as app/main/preload.js. Loaded as a module BEFORE js/app.js (scripts/build-web.ps1 injects it).
//
// Files live in a small virtual file system of forward-slash paths:
//   /Opened/<name>     a file the user picked or dropped
//   /Saved/<name>      a file saved through showSaveFilePicker (Chrome / Edge desktop: written in place on Ctrl+S)
//   /Downloads/<name>  everywhere else (Safari / iPad): saving DOWNLOADS the file (iPad: Files › Downloads)
// Recent files, autosave (recovery) and templates are kept in IndexedDB on this device.

const APP_VERSION = '0.29.0'; // replaced by build-web.ps1
const MAX_RECENT = 12;
const MAX_RECENT_BYTES = 80 * 1024 * 1024;
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'];
const OPEN_EXT = ['blav', 'svg', 'pdf', 'ai', 'dxf'];
const SESSION_ID = 'web-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);

const simulateSafari = new URLSearchParams(location.search).has('safari');
const hasSavePicker = !simulateSafari && typeof window.showSaveFilePicker === 'function';
const isApple = /Mac|iPhone|iPad|iPod/.test(navigator.platform || '') || (navigator.userAgent.includes('Mac') && navigator.maxTouchPoints > 1);
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Mac') && navigator.maxTouchPoints > 1) || simulateSafari;
const enc = new TextEncoder(), dec = new TextDecoder();

// ------------------------------------------------------------------ helpers
const basename = (p) => String(p).split(/[\\/]+/).filter(Boolean).pop() || '';
const extOf = (p) => (basename(p).match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
const key = (p) => String(p).replace(/\\/g, '/').toLowerCase();
const toBytes = (d) => (typeof d === 'string' ? enc.encode(d) : d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : enc.encode(String(d)));
const safeName = (n) => String(n || 'Untitled').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 120) || 'Untitled';
function toast(msg) { try { const t = document.getElementById('toast'); if (!t) return; t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 3200); } catch { /* */ } }

// ------------------------------------------------------------------ zip (deflate-raw via Compression Streams)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const canDeflate = typeof CompressionStream === 'function';
async function pipeBytes(u8, stream) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer()); }
async function buildZip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name), data = toBytes(e.data), crc = crc32(data);
    let method = 0, body = data;
    if (canDeflate && !/\.(png|jpe?g|webp|gif)$/i.test(e.name)) { try { body = await pipeBytes(data, new CompressionStream('deflate-raw')); method = 8; } catch { body = data; method = 0; } }
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
    lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, method, true);
    ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    parts.push(new Uint8Array(lh.buffer), name, body); central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const cdLen = central.reduce((s, b) => s + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, cdLen, true); end.setUint32(16, offset, true);
  return new Uint8Array(await new Blob([...parts, ...central, new Uint8Array(end.buffer)]).arrayBuffer());
}
async function readZip(u8) {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Berkas ini bukan dokumen BLA Vector yang valid.');
  const count = v.getUint16(eocd + 10, true); let p = v.getUint32(eocd + 16, true);
  const out = {};
  for (let k = 0; k < count; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true), lo = v.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const ds = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true);
    const raw = u8.slice(ds, ds + csize);
    out[name] = method === 0 ? raw : await pipeBytes(raw, new DecompressionStream('deflate-raw'));
  }
  return out;
}

// ------------------------------------------------------------------ IndexedDB (recent, recovery, templates)
let dbP = null;
function db() {
  dbP ||= new Promise((res, rej) => {
    const r = indexedDB.open('bla-vector', 1);
    r.onupgradeneeded = () => { for (const s of ['recent', 'recovery', 'templates']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbP;
}
async function idb(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const tx = d.transaction(store, mode), q = fn(tx.objectStore(store)); tx.oncomplete = () => res(q?.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
}
const idbGet = (s, id) => idb(s, 'readonly', (o) => o.get(id)).catch(() => null);
const idbAll = (s) => idb(s, 'readonly', (o) => o.getAll()).catch(() => []);
const idbPut = (s, v) => idb(s, 'readwrite', (o) => o.put(v));
const idbDel = (s, id) => idb(s, 'readwrite', (o) => o.delete(id)).catch(() => {});

// ------------------------------------------------------------------ virtual files
/** key → { path, bytes, mtime, handle? } */
const files = new Map();
function putFile(path, bytes, extra = {}) { const f = { path, bytes: toBytes(bytes), mtime: Date.now(), ...extra }; files.set(key(path), f); return f; }
function uniquePath(dir, name) { let p = `${dir}/${name}`, n = 2; const m = name.match(/^(.*?)(\.[^.]*)?$/); while (files.has(key(p)) && files.get(key(p)).bytes && dir === '/Opened') p = `${dir}/${m[1]} (${n++})${m[2] || ''}`; return p; }
async function getBytes(p) {
  const f = files.get(key(p));
  if (f) return f.bytes;
  const r = await idbGet('recent', key(p));
  if (r?.bytes) { putFile(r.path, r.bytes); return r.bytes; }
  return null;
}
async function addRecent(path, bytes) {
  try {
    await idbPut('recent', { id: key(path), path, bytes: bytes.length < MAX_RECENT_BYTES ? bytes : null, time: Date.now() });
    const all = (await idbAll('recent')).sort((a, b) => b.time - a.time);
    for (const r of all.slice(MAX_RECENT)) await idbDel('recent', r.id);
  } catch { /* storage full or private mode */ }
}

// ------------------------------------------------------------------ pickers
function extsOf(filters) { const s = new Set(); for (const f of filters || []) for (const e of f.extensions || []) if (e !== '*') s.add(e.toLowerCase()); return [...s]; }
/** <input type=file>. Resolves [] when cancelled. On iPad, unknown types (.blav, .dxf…) are only selectable with no accept filter. */
function pickFiles({ exts = [], multiple = false } = {}) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.multiple = multiple; inp.style.display = 'none';
    const known = exts.every((e) => [...IMAGE_EXT, 'pdf', 'svg', 'csv', 'txt', 'xml', 'json', 'xlsx'].includes(e));
    if (exts.length && (!isApple || known)) inp.accept = exts.map((e) => '.' + e).join(',');
    let done = false;
    const finish = (list) => { if (done) return; done = true; inp.remove(); window.removeEventListener('focus', onFocus); resolve(list); };
    const onFocus = () => setTimeout(() => { if (!inp.files?.length) finish([]); }, 1500);
    inp.addEventListener('change', () => finish([...(inp.files || [])]));
    inp.addEventListener('cancel', () => finish([]));
    document.body.append(inp);
    window.addEventListener('focus', onFocus);
    inp.click();
  });
}
async function registerFile(f) { const bytes = new Uint8Array(await f.arrayBuffer()); const p = uniquePath('/Opened', f.name); putFile(p, bytes, { mtime: f.lastModified || Date.now() }); return { path: p, bytes }; }
function checkExt(name, exts) { if (exts.length && !exts.includes(extOf(name))) throw new Error(`Jenis berkas tidak didukung: ${name} (perlu ${exts.map((e) => '.' + e).join(', ')})`); }

// ------------------------------------------------------------------ writing files out
const dlQueue = []; let dlBusy = false;
function download(name, bytes, mime = 'application/octet-stream') {
  dlQueue.push([name, bytes, mime]);
  if (dlBusy) return;
  dlBusy = true;
  const next = () => {
    const it = dlQueue.shift(); if (!it) { dlBusy = false; return; }
    const url = URL.createObjectURL(new Blob([it[1]], { type: it[2] }));
    const a = Object.assign(document.createElement('a'), { href: url, download: it[0] });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setTimeout(next, 350);
  };
  next();
}
const MIME = { pdf: 'application/pdf', png: 'image/png', svg: 'image/svg+xml', jpg: 'image/jpeg', txt: 'text/plain', csv: 'text/csv', json: 'application/json', xml: 'application/xml' };
/** Save bytes under a name: save picker (Chrome) or download. Returns the virtual path, or null if cancelled. */
async function writeOut(name, bytes, { filters, handle, ask = true } = {}) {
  name = safeName(name);
  if (handle) { try { const w = await handle.createWritable(); await w.write(bytes); await w.close(); putFile(`/Saved/${handle.name}`, bytes, { handle }); return `/Saved/${handle.name}`; } catch (e) { console.warn('write handle', e); } }
  if (hasSavePicker && ask) {
    try {
      const exts = extsOf(filters).length ? extsOf(filters) : [extOf(name)].filter(Boolean);
      const types = exts.length ? [{ description: filters?.[0]?.name || exts[0].toUpperCase(), accept: { [MIME[exts[0]] || 'application/octet-stream']: exts.map((e) => '.' + e) } }] : undefined;
      const h = await window.showSaveFilePicker({ suggestedName: name, types });
      const w = await h.createWritable(); await w.write(bytes); await w.close();
      putFile(`/Saved/${h.name}`, bytes, { handle: h });
      return `/Saved/${h.name}`;
    } catch (e) { if (e?.name === 'AbortError') return null; console.warn('save picker', e); }
  }
  download(name, bytes, MIME[extOf(name)]);
  putFile(`/Downloads/${name}`, bytes);
  return `/Downloads/${name}`;
}

// ------------------------------------------------------------------ openable payloads (same shapes as main.js readOpenable)
async function openable(path, bytes) {
  const ext = extOf(path);
  if (ext === 'blav') {
    const z = await readZip(bytes);
    if (!z['document.json']) throw new Error('Berkas ini bukan dokumen BLA Vector yang valid.');
    const fl = {};
    for (const [k, v] of Object.entries(z)) if (k.startsWith('images/') || k.startsWith('fonts/')) fl[k] = v;
    return { path, kind: 'blav', doc: dec.decode(z['document.json']), files: fl };
  }
  if (ext === 'svg') return { path, kind: 'svg', text: dec.decode(bytes) };
  if (ext === 'dxf') return { path, kind: 'dxf', text: new TextDecoder('latin1').decode(bytes) };
  if (ext === 'pdf' || ext === 'ai') return { path, kind: 'pdf', bytes };
  throw new Error('Jenis berkas tidak didukung: .' + ext);
}
async function openPath(p) {
  try {
    const bytes = await getBytes(p);
    if (!bytes) return { path: p, error: 'Berkas tidak tersedia lagi di perangkat ini. Buka ulang lewat File › Open.' };
    const r = await openable(p, bytes); addRecent(p, bytes); return r;
  } catch (e) { return { path: p, error: String(e.message || e) }; }
}

// ------------------------------------------------------------------ settings & log (localStorage)
const LS_SET = 'bla-vector.settings', LS_LOG = 'bla-vector.log';
function readSettings() { try { return JSON.parse(localStorage.getItem(LS_SET) || '{}'); } catch { return {}; } }
function writeSettings(patch) { const s = { ...readSettings(), ...(patch || {}) }; delete s.recent; try { localStorage.setItem(LS_SET, JSON.stringify(s)); } catch { /* */ } return s; }
function logLines() { try { return JSON.parse(localStorage.getItem(LS_LOG) || '[]'); } catch { return []; } }
function logError(rec) {
  const lines = logLines();
  lines.push({ t: new Date().toISOString(), v: APP_VERSION, ua: navigator.userAgent.slice(0, 120), ...(rec || {}) });
  try { localStorage.setItem(LS_LOG, JSON.stringify(lines.slice(-200))); } catch { /* */ }
}

// ------------------------------------------------------------------ confirm dialog
function confirmDialog({ message, detail, buttons = ['OK', 'Batal'] }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'bla-web-confirm';
    back.innerHTML = '<div class="box" role="dialog" aria-modal="true"><div class="msg"></div><div class="det"></div><div class="btns"></div></div>';
    back.querySelector('.msg').textContent = message || '';
    back.querySelector('.det').textContent = detail || '';
    const row = back.querySelector('.btns');
    const done = (i) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(i); };
    buttons.forEach((b, i) => { const el = document.createElement('button'); el.textContent = b; if (i === 0) el.className = 'primary'; el.onclick = () => done(i); row.append(el); });
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(buttons.length - 1); } else if (e.key === 'Enter') { e.stopPropagation(); done(0); } };
    document.addEventListener('keydown', onKey, true);
    document.body.append(back);
    row.firstChild?.focus();
  });
}

// ------------------------------------------------------------------ PDF (raster on the web; vector PDF stays on the desktop app)
let pdfLibP = null;
function pdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  pdfLibP ||= new Promise((res, rej) => { const s = document.createElement('script'); s.src = '../vendor/pdf-lib/pdf-lib.min.js'; s.onload = () => res(window.PDFLib); s.onerror = () => rej(new Error('pdf-lib gagal dimuat')); document.head.append(s); });
  return pdfLibP;
}
function svgToCanvas(svg, wPx, hPx) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); c.width = wPx; c.height = hPx; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, wPx, hPx); g.drawImage(img, 0, 0, wPx, hPx); URL.revokeObjectURL(url); res(c); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Halaman gagal digambar untuk PDF')); };
    img.src = url;
  });
}
async function renderPdf(pages) {
  const { PDFDocument } = await pdfLib();
  const out = await PDFDocument.create();
  const MAX_PX = isIOS ? 16e6 : 40e6;
  for (const pg of pages || []) {
    let s = 200 / 72;                                   // ~200 dpi
    if (pg.w * pg.h * s * s > MAX_PX) s = Math.sqrt(MAX_PX / (pg.w * pg.h));
    const c = await svgToCanvas(pg.svg, Math.max(1, Math.round(pg.w * s)), Math.max(1, Math.round(pg.h * s)));
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
    c.width = c.height = 0;
    out.addPage([pg.w, pg.h]).drawImage(img, { x: 0, y: 0, width: pg.w, height: pg.h });
  }
  return out.save();
}

// ------------------------------------------------------------------ dirty state / leaving
let dirty = false;
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('pagehide', () => { if (!dirty) idbDel('recovery', SESSION_ID); });

// ------------------------------------------------------------------ the API
window.bla = {
  async openDialog() {
    const picked = await pickFiles({ exts: OPEN_EXT, multiple: true });
    const out = [];
    for (const f of picked) { try { checkExt(f.name, OPEN_EXT); const { path, bytes } = await registerFile(f); out.push(await openable(path, bytes)); addRecent(path, bytes); } catch (e) { out.push({ path: f.name, error: String(e.message || e) }); } }
    return out;
  },
  openPath,
  async placeDialog() {
    const [f] = await pickFiles({ exts: [...IMAGE_EXT, 'svg', 'pdf', 'ai', 'dxf'] });
    if (!f) return null;
    try {
      const { path, bytes } = await registerFile(f);
      if (IMAGE_EXT.includes(extOf(f.name))) return { path, kind: 'image', bytes, mtime: f.lastModified || Date.now(), size: bytes.length };
      return await openable(path, bytes);
    } catch (e) { return { path: f.name, error: String(e.message || e) }; }
  },
  async saveDoc({ path, name, saveAs, entries }) {
    const zip = await buildZip(entries);
    const prev = path ? files.get(key(path)) : null;
    const fname = (basename(path || name || 'Untitled')).replace(/\.[a-z]+$/i, '') + '.blav';
    const target = await writeOut(fname, zip, { filters: [{ name: 'BLA Vector Document', extensions: ['blav'] }], handle: !saveAs ? prev?.handle : null });
    if (!target) return { canceled: true };
    addRecent(target, zip);
    if (target.startsWith('/Downloads/')) toast(isIOS ? 'Tersimpan ke Files › Unduhan (Downloads)' : 'Tersimpan ke folder Unduhan');
    return { path: target };
  },
  async exportFile({ defaultPath, filters, data }) {
    const p = await writeOut(basename(defaultPath || 'export'), toBytes(data), { filters });
    return p ? { path: p } : { canceled: true };
  },
  async openTextDialog({ filters } = {}) {
    const exts = extsOf(filters);
    const [f] = await pickFiles({ exts });
    if (!f) return null;
    checkExt(f.name, exts);
    const { path, bytes } = await registerFile(f);
    return { path, text: dec.decode(bytes) };
  },
  async openAnyDialog({ filters } = {}) {
    const exts = extsOf(filters);
    const [f] = await pickFiles({ exts });
    if (!f) return null;
    checkExt(f.name, exts);
    return (await registerFile(f)).path;
  },
  async openDataDialog() {
    const exts = ['xlsx', 'xlsm', 'ods', 'csv', 'tsv', 'txt'];
    const [f] = await pickFiles({ exts });
    if (!f) return null;
    checkExt(f.name, exts);
    return (await registerFile(f)).path;
  },
  async runTool() { return { code: null, error: 'Alat luar hanya tersedia di BLA Vector desktop (Windows)' }; },
  async findTool() { return []; },
  async readData(p) {
    try {
      const f = files.get(key(p)); const bytes = await getBytes(p);
      if (!bytes) return { error: 'Berkas data tidak tersedia di perangkat ini: ' + basename(p) };
      const mtime = f?.mtime || Date.now();
      if (/\.xls[xm]$/i.test(p)) {
        const z = await readZip(bytes), out = {};
        for (const [n, d] of Object.entries(z)) if (/^xl\/(workbook\.xml|sharedStrings\.xml|styles\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/i.test(n)) out[n] = dec.decode(d);
        return { kind: 'xlsx', files: out, mtime };
      }
      if (/\.ods$/i.test(p)) { const z = await readZip(bytes), out = {}; if (z['content.xml']) out['content.xml'] = dec.decode(z['content.xml']); return { kind: 'ods', files: out, mtime }; }
      return { kind: 'text', text: dec.decode(bytes), mtime };
    } catch (e) { return { error: String(e.message || e) }; }
  },
  renderPdf,
  fs: {
    async read(p) { return (await getBytes(p)) || null; },
    async stat(p) { const f = files.get(key(p)); return f ? { mtime: f.mtime, size: f.bytes.length } : null; },
    async write(p, data) { const b = toBytes(data); const n = basename(p); download(n, b, MIME[extOf(n)]); putFile(p, b); return true; },
    async exists(p) { return files.has(key(p)); },
  },
  bridge: { async set() { return { on: false }; }, async status() { return { on: false }; } },
  update: {
    async check() { return { status: 'current', current: APP_VERSION, version: APP_VERSION }; },
    async install() { location.reload(); return true; },
    async restart() { location.reload(); return true; },
    async openFolder() { return null; },
    async last() { return null; },
  },
  log: {
    error(rec) { logError(rec); },
    async info() { return { localDir: '(browser)', teamDir: null, count: logLines().length }; },
    async open() {
      const lines = logLines();
      if (!lines.length) { toast('Belum ada error tercatat di perangkat ini'); return '(kosong)'; }
      const n = `BLA-Vector-web-log-${new Date().toISOString().slice(0, 10)}.txt`;
      download(n, enc.encode(lines.map((l) => JSON.stringify(l)).join('\n')), 'text/plain');
      return 'Unduhan / ' + n;
    },
  },
  // 0.29: the web version has no Drive — the report is downloaded as one .json file to send to the team (WA / email)
  report: {
    async capture() { return { ok: false }; },
    async recent() { return logLines().slice(-8).map((l) => JSON.stringify(l)); },
    async pendingCrash() { return null; },
    async clearCrash() { return true; },
    async paths() { return { inbox: null, outbox: '(unduhan)' }; },
    async flush() { return 0; },
    async testCrash() { return false; },
    async send(r) {
      const d = new Date(), z = (n) => String(n).padStart(2, '0');
      const id = [d.getFullYear(), z(d.getMonth() + 1), z(d.getDate()), '-', z(d.getHours()), z(d.getMinutes()), z(d.getSeconds()), '-BLA-Vector-web'].join('');
      const { doc, ...rest } = r || {};
      const body = { id, app: 'BLA Vector (web)', version: APP_VERSION, at: d.toISOString(), userAgent: navigator.userAgent, ...rest, recentErrors: logLines().slice(-20) };
      const n = 'Laporan-' + id + '.json';
      download(n, enc.encode(JSON.stringify(body, null, 2)), 'application/json');
      return { ok: true, id, dir: 'Unduhan / ' + n, where: 'download', files: [n] };
    },
  },
  recovery: {
    async write(meta, entries) {
      const t0 = performance.now();
      const zip = await buildZip(entries);
      await idbPut('recovery', { ...(meta || {}), id: SESSION_ID, savedAt: Date.now(), size: zip.length, version: APP_VERSION, bytes: zip });
      return { id: SESSION_ID, size: zip.length, ms: Math.round(performance.now() - t0) };
    },
    async dropCurrent() { await idbDel('recovery', SESSION_ID); return true; },
    async list() {
      return (await idbAll('recovery')).filter((r) => r.id !== SESSION_ID && r.bytes).map(({ bytes, ...m }) => m).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    },
    async read(id) {
      const r = await idbGet('recovery', id);
      if (!r?.bytes) return { error: 'Cadangan tidak ditemukan' };
      try { return { ...(await openable('recovery.blav', r.bytes)), path: null }; } catch (e) { return { error: String(e.message || e) }; }
    },
    async drop(id) { await idbDel('recovery', id); return true; },
  },
  templates: {
    async dir() { return 'Perangkat ini (browser)'; },
    async list() { const items = (await idbAll('templates')).map((t) => ({ name: t.name, path: 'tpl:' + t.id, mtime: t.mtime })).sort((a, b) => a.name.localeCompare(b.name)); return { dir: 'Perangkat ini (browser)', items }; },
    async save(name, entries) {
      const n = safeName(name || 'Templat').slice(0, 80);
      try { await idbPut('templates', { id: n.toLowerCase(), name: n, mtime: Date.now(), bytes: await buildZip(entries) }); return { path: 'tpl:' + n.toLowerCase() }; } catch (e) { return { error: String(e.message || e) }; }
    },
    async read(p) {
      const t = await idbGet('templates', String(p).replace(/^tpl:/, ''));
      if (!t?.bytes) return { error: 'Templat tidak ditemukan' };
      try { return { ...(await openable('templat.blav', t.bytes)), path: null }; } catch (e) { return { error: String(e.message || e) }; }
    },
  },
  closeCancelled() {},
  async settings() { return readSettings(); },
  async saveSettings(s) { return writeSettings(s); },
  async recent() { return (await idbAll('recent')).filter((r) => r.bytes || files.has(r.id)).sort((a, b) => b.time - a.time).map((r) => r.path); },
  async pendingOpen() { return []; },
  async reveal() { return false; },
  async version() { return APP_VERSION; },
  confirm: (args) => confirmDialog(args || {}),
  setDirty(v) { dirty = !!v; },
  setTitle(t) { document.title = t; },
  closeNow() {},
  onCloseRequest() {},
  onOpenFile(fn) {
    // Chrome/Edge installed PWA: files opened from the OS (manifest file_handlers)
    if ('launchQueue' in window) window.launchQueue.setConsumer(async (lp) => { for (const h of lp.files || []) { try { const f = await h.getFile(); const { path } = await registerFile(f); files.get(key(path)).handle = h; fn(path); } catch (e) { console.warn(e); } } });
  },
  pathForFile(f) {
    // drag & drop: register the File and hand back a virtual path (bytes are read asynchronously, openPath waits for them)
    const p = uniquePath('/Opened', f.name);
    const pending = f.arrayBuffer().then((b) => { putFile(p, new Uint8Array(b), { mtime: f.lastModified || Date.now() }); });
    pendingReads.set(key(p), pending);
    return p;
  },
};
const pendingReads = new Map();
// openPath must wait for a dropped file still being read
const _openPath = window.bla.openPath;
window.bla.openPath = async (p) => { const w = pendingReads.get(key(p)); if (w) { await w; pendingReads.delete(key(p)); } return _openPath(p); };

window.blaWeb = { isWeb: true, isIOS, isApple, version: APP_VERSION, sessionId: SESSION_ID, _files: files, _buildZip: buildZip, _readZip: readZip };
document.documentElement.classList.add('bla-web');
if (isApple) document.documentElement.classList.add('is-apple');
if (isIOS) document.documentElement.classList.add('is-ios');

// service worker (offline use); updates apply on the next launch
if ('serviceWorker' in navigator && location.protocol !== 'file:' && !new URLSearchParams(location.search).has('nosw')) {
  navigator.serviceWorker.register('../sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => { const w = reg.installing; w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) toast('Versi baru BLA Vector siap: tutup lalu buka lagi aplikasinya'); }); });
  }).catch((e) => console.warn('sw', e));
}
