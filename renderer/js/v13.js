// v0.13: live data. Simple formulas in table cells (=SUM(B2:B5), =B2*C2, =RATA(…), =JIKA(…)) shown as values,
// refs shift when rows / columns are inserted or deleted, an automatic "Total" row; tables / charts linked to a
// CSV or XLSX file (sheet + range) that refresh in one click and keep their styles and placement.
import * as G from './geom.js';
import * as M from './model.js';
import * as R from './render.js';
import { CMD } from './cmd.js';
import { S, emit, on } from './state.js';
import { h, modal } from './ui.js';
import * as V12 from './v12.js';

const toast = (m) => emit('toast', m);
const MM = G.PT_PER.mm;

// ================================================================ cell refs
export const colName = (c) => { let s = ''; c += 1; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
export const colIndex = (s) => { let n = 0; for (const ch of String(s).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
/** "B3" → [2, 1] (row, col; 0-based). null if not a ref. */
export function parseRef(s) {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(String(s).trim());
  return m ? [+m[2] - 1, colIndex(m[1])] : null;
}
export const refName = (r, c) => colName(c) + (r + 1);

// ================================================================ formula engine
class FErr { constructor(code) { this.code = code; } }
const fail = (code) => { throw new FErr(code); };
const FUNCS = {};
const nums = (args) => { const out = []; for (const a of args) { if (a && a.range) { for (const v of a.vals) if (typeof v === 'number') out.push(v); else if (v instanceof FErr) throw v; } else out.push(toNum(a)); } return out; };
const def = (names, fn) => { for (const n of names) FUNCS[n] = fn; };
def(['SUM', 'JUMLAH'], (a) => nums(a).reduce((s, v) => s + v, 0));
def(['AVERAGE', 'AVG', 'RATA', 'RATARATA', 'RATA2'], (a) => { const v = nums(a); if (!v.length) fail('#DIV/0!'); return v.reduce((s, x) => s + x, 0) / v.length; });
def(['MIN'], (a) => { const v = nums(a); return v.length ? Math.min(...v) : 0; });
def(['MAX'], (a) => { const v = nums(a); return v.length ? Math.max(...v) : 0; });
def(['COUNT', 'HITUNG'], (a) => nums(a).length);
def(['ROUND', 'BULATKAN'], (a) => { const x = toNum(a[0]), d = a.length > 1 ? toNum(a[1]) : 0; const f = 10 ** d; return Math.round(x * f) / f; });
def(['ABS'], (a) => Math.abs(toNum(a[0])));
def(['IF', 'JIKA'], (a) => (truthy(a[0]) ? (a.length > 1 ? a[1] : true) : (a.length > 2 ? a[2] : false)));

function toNum(v) {
  if (v instanceof FErr) throw v;
  if (v && v.range) fail('#NILAI!');
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v == null || v === '') return 0;
  const n = V12.parseNum(v);
  if (!Number.isFinite(n)) fail('#NILAI!');
  return n;
}
const truthy = (v) => { if (typeof v === 'string' && !V12.isNum(v)) return v !== ''; return toNum(v) !== 0; };

function tokenize(src) {
  const semi = src.includes(';');
  const dec = semi || !src.includes('(') ? ',' : '.';        // "=A1*1,5" (no call) and ";"-style use a decimal comma
  const sep = semi ? ';' : ',';
  const out = []; let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (src.startsWith('#REF!', i)) fail('#REF!');
    const num = new RegExp(`^(\\d+(\\${dec}\\d+)?|\\${dec}\\d+)`).exec(src.slice(i));
    if (num && !/[A-Za-z]/.test(src[i - 1] || '')) { out.push({ k: 'n', v: Number(num[0].replace(dec, '.')) }); i += num[0].length; continue; }
    if (ch === '.' && dec === ',') fail('#ERR');
    const id = /^\$?[A-Za-z_][A-Za-z0-9_.]*\$?\d*/.exec(src.slice(i));
    if (id) {
      const w = id[0]; i += w.length;
      if (parseRef(w)) out.push({ k: 'ref', v: parseRef(w) });
      else out.push({ k: 'id', v: w.replace(/\$/g, '').toUpperCase() });
      continue;
    }
    if (ch === '"') { const j = src.indexOf('"', i + 1); if (j < 0) fail('#ERR'); out.push({ k: 's', v: src.slice(i + 1, j) }); i = j + 1; continue; }
    const two = src.slice(i, i + 2);
    if (['<=', '>=', '<>'].includes(two)) { out.push({ k: 'op', v: two }); i += 2; continue; }
    if (ch === sep) { out.push({ k: 'sep' }); i++; continue; }
    if ('+-*/^%&()=<>:'.includes(ch)) { out.push({ k: 'op', v: ch }); i++; continue; }
    fail('#ERR');
  }
  return out;
}

/** Evaluates one formula (text after '='). get(r, c) gives a cell's value (number | string | FErr). */
export function evalFormula(src, get) {
  const tk = tokenize(src); let p = 0;
  const peek = () => tk[p], isOp = (v) => tk[p] && tk[p].k === 'op' && tk[p].v === v;
  const eat = (v) => { if (!isOp(v)) fail('#ERR'); p++; };
  const cmp = () => {
    let a = add();
    while (tk[p] && tk[p].k === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(tk[p].v)) {
      const op = tk[p++].v, b = add();
      const bothNum = (x) => typeof x === 'number' || typeof x === 'boolean' || V12.isNum(x) || x === '';
      const [x, y] = bothNum(a) && bothNum(b) ? [toNum(a), toNum(b)] : [String(a).toLowerCase(), String(b).toLowerCase()];
      a = op === '=' ? x === y : op === '<>' ? x !== y : op === '<' ? x < y : op === '>' ? x > y : op === '<=' ? x <= y : x >= y;
    }
    return a;
  };
  const add = () => {
    let a = mul();
    while (isOp('+') || isOp('-') || isOp('&')) {
      const op = tk[p++].v, b = mul();
      if (op === '&') { if (a instanceof FErr) throw a; if (b instanceof FErr) throw b; a = show(a) + show(b); }
      else a = op === '+' ? toNum(a) + toNum(b) : toNum(a) - toNum(b);
    }
    return a;
  };
  const mul = () => {
    let a = pow();
    while (isOp('*') || isOp('/')) {
      const op = tk[p++].v, b = pow();
      if (op === '*') a = toNum(a) * toNum(b);
      else { const d = toNum(b); if (d === 0) fail('#DIV/0!'); a = toNum(a) / d; }
    }
    return a;
  };
  const pow = () => { const a = unary(); if (isOp('^')) { p++; return toNum(a) ** toNum(pow()); } return a; };
  const unary = () => { if (isOp('-')) { p++; return -toNum(unary()); } if (isOp('+')) { p++; return toNum(unary()); } return post(); };
  const post = () => { let a = prim(); while (isOp('%')) { p++; a = toNum(a) / 100; } return a; };
  const prim = () => {
    const t = peek(); if (!t) fail('#ERR');
    if (t.k === 'n') { p++; return t.v; }
    if (t.k === 's') { p++; return t.v; }
    if (t.k === 'ref') {
      p++;
      if (isOp(':')) {
        p++; const e = peek(); if (!e || e.k !== 'ref') fail('#ERR'); p++;
        const [r0, r1] = [Math.min(t.v[0], e.v[0]), Math.max(t.v[0], e.v[0])], [c0, c1] = [Math.min(t.v[1], e.v[1]), Math.max(t.v[1], e.v[1])];
        const vals = [];
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) vals.push(get(r, c));
        return { range: true, vals };
      }
      const v = get(t.v[0], t.v[1]);
      if (v instanceof FErr) throw v;
      return v;
    }
    if (t.k === 'id') {
      p++;
      if (t.v === 'TRUE' || t.v === 'BENAR') return true;
      if (t.v === 'FALSE' || t.v === 'SALAH') return false;
      const fn = FUNCS[t.v]; if (!fn || !isOp('(')) fail('#NAMA?');
      p++;
      const args = [];
      if (!isOp(')')) { args.push(cmp()); while (peek() && peek().k === 'sep') { p++; args.push(cmp()); } }
      eat(')');
      return fn(args);
    }
    if (isOp('(')) { p++; const v = cmp(); eat(')'); return v; }
    fail('#ERR');
  };
  const v = cmp();
  if (p < tk.length) fail('#ERR');
  if (v && v.range) fail('#NILAI!');
  return v;
}
const show = (v) => (typeof v === 'number' ? V12.fmtNum(v, 2) : typeof v === 'boolean' ? (v ? 'BENAR' : 'SALAH') : String(v ?? ''));
export const isFormula = (s) => typeof s === 'string' && s.length > 1 && s[0] === '=';

/** Displayed grid: formulas replaced by their results (numbers in Indonesian format, errors as #KODE). */
export function evalGrid(rows) {
  if (!rows.some((r) => r.some(isFormula))) return rows;
  const memo = new Map(), busy = new Set();
  const get = (r, c) => {
    if (r < 0 || c < 0 || r >= rows.length) return '';
    const raw = rows[r][c];
    if (raw == null || raw === '') return '';
    if (!isFormula(raw)) { const n = V12.parseNum(raw); return Number.isFinite(n) && !/^\d{4}-\d\d/.test(raw) ? n : raw; }
    const key = r * 100000 + c;
    if (memo.has(key)) return memo.get(key);
    if (busy.has(key)) return new FErr('#SIKLUS!');
    busy.add(key);
    let v;
    try { v = evalFormula(raw.slice(1), get); if (v === '') v = 0; } catch (e) { v = e instanceof FErr ? e : new FErr('#ERR'); }
    busy.delete(key);
    if (v instanceof FErr && v.code === '#SIKLUS!') { /* the whole loop shows the cycle error */ }
    memo.set(key, v);
    return v;
  };
  return rows.map((row, r) => row.map((raw, c) => {
    if (!isFormula(raw)) return raw;
    const v = get(r, c);
    return v instanceof FErr ? v.code : show(v);
  }));
}

// ================================================================ ref shifting on insert / delete
const REF_RX = /(?<![\w$"])(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![\w(])/gi;
/** Moves the refs of one formula after inserting (d > 0) or deleting (d = -1) a row ('r') / column ('c') at index `at`. */
export function shiftFormula(f, axis, at, d) {
  if (!isFormula(f)) return f;
  const parts = f.split('"');       // leave string literals alone
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(REF_RX, (all, d1, c1, d2, r1, d3, c2, d4, r2) => {
      const get = (c, r) => (axis === 'r' ? +r - 1 : colIndex(c));
      const put = (c, r, v) => (axis === 'r' ? [c, String(v + 1)] : [colName(v), r]);
      const a = get(c1, r1);
      if (c2 == null) {
        let v = a;
        if (d > 0) { if (v >= at) v += d; }
        else { if (v === at) return '#REF!'; if (v > at) v -= 1; }
        const [cc, rr] = put(c1, r1, v);
        return d1 + cc + d2 + rr;
      }
      let s = a, e = get(c2, r2);
      if (d > 0) { if (s >= at) s += d; if (e >= at) e += d; }
      else {
        if (s === at && e === at) return '#REF!';
        if (e >= at && e > s) e -= 1; else if (e > at) e -= 1;
        if (s > at) s -= 1;
      }
      const [sc, sr] = put(c1, r1, s), [ec, er] = put(c2, r2, e);
      return d1 + sc + d2 + sr + ':' + d3 + ec + d4 + er;
    });
  }
  return parts.join('"');
}
function shiftTable(t, axis, at, d) {
  for (const row of t.rows) for (let c = 0; c < row.length; c++) if (isFormula(row[c])) row[c] = shiftFormula(row[c], axis, at, d);
  if (t.totalRow != null && axis === 'r') {
    if (d < 0 && t.totalRow === at) t.totalRow = null;
    else if (t.totalRow >= at) t.totalRow += d;
  }
}
V12.tableHooks.values = evalGrid;
V12.tableHooks.shift = shiftTable;

// ================================================================ total row
const selOf = (test) => S.sel.map(M.get).filter(test);
const numericCols = (t) => {
  const vals = evalGrid(t.rows), out = [];
  const nC = Math.max(1, ...t.rows.map((r) => r.length));
  for (let c = 0; c < nC; c++) {
    if (/^(date|text)/.test(t.fmt?.[c]?.kind || '')) continue;
    const body = vals.slice(t.header ?? 1).filter((_, i) => (t.header ?? 1) + i !== t.totalRow).map((r) => r[c]).filter((s) => String(s ?? '').trim());
    if (body.length && body.filter((s) => V12.isNum(s)).length >= body.length * 0.6) out.push(c);
  }
  return out;
};
function addTotal(t) {
  const nC = Math.max(1, ...t.rows.map((r) => r.length)), hd = t.header ?? 1;
  const last = t.rows.length;   // the new row's index
  const cols = numericCols(t).filter((c) => c > 0 || nC === 1);
  const row = new Array(nC).fill('');
  if (!cols.includes(0)) row[0] = 'Total';
  for (const c of cols) row[c] = last > hd ? `=SUM(${colName(c)}${hd + 1}:${colName(c)}${last})` : '0';
  t.rows.push(row);
  t.totalRow = last;
  t.cellStyle = t.cellStyle || {};
  for (let c = 0; c < nC; c++) { const s = { ...(t.cellStyle[`${last},${c}`] || {}), weight: 700 }; const bg = t.totalFill !== undefined ? t.totalFill : '#e3e9f0'; if (bg) s.bg = bg; if (t.totalInk) s.fill = t.totalInk; t.cellStyle[`${last},${c}`] = s; }
}
function removeTotal(t) {
  const i = t.totalRow; if (i == null || i >= t.rows.length) { t.totalRow = null; return; }
  t.rows.splice(i, 1);
  for (const k of Object.keys(t.cellStyle || {})) if (+k.split(',')[0] === i) delete t.cellStyle[k];
  t.totalRow = null;
}
/** Adds (or removes, when present) a bold "Total" row with =SUM of every numeric column of the selected tables. */
CMD.tableTotalRow = (on = null) => {
  const gs = selOf(V12.isTable); if (!gs.length) { toast('Pilih tabel dulu'); return 0; }
  for (const g of gs) {
    const t = g.tbl, has = t.totalRow != null;
    const want = on == null ? !has : !!on;
    if (has) removeTotal(t);
    if (want) addTotal(t);
    if (g.link) g.link.total = want;
    V12.rebuildTable(g);
  }
  M.commit('Baris Total'); emit('selection'); R.request();
  return gs.length;
};

// ================================================================ XLSX (sheet XML from the main process)
const xmlDoc = (s) => new DOMParser().parseFromString(s || '<x/>', 'application/xml');
const tags = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));
const attrLocal = (el, local) => { for (const a of Array.from(el.attributes)) if (a.localName === local && a.name.includes(':')) return a.value; return el.getAttribute(local); };
function xlNum(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  const r = Math.round(n * 1e10) / 1e10;
  return Number.isInteger(r) && Math.abs(r) < 10000 ? String(r) : V12.fmtNum(r, 4);
}
/** Excel serial day (1900 system) → dd/mm/yyyy. */
export function serialToDate(n) {
  const v = Number(n); if (!Number.isFinite(v)) return String(n);
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400000));
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}
/** Indexes of cellXfs styles that show a date (built-in ids 14–22, 45–47 or a custom code with d / m / y). */
export function dateStyles(stylesXml) {
  const out = new Set(); if (!stylesXml) return out;
  const doc = xmlDoc(stylesXml), custom = {};
  for (const n of tags(doc, 'numFmt')) custom[+n.getAttribute('numFmtId')] = n.getAttribute('formatCode') || '';
  const isDateCode = (code) => { const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''); return /[dy]/i.test(bare) || (/m/i.test(bare) && !/[hs]/i.test(bare)); };
  const xfs = tags(doc, 'cellXfs')[0];
  if (!xfs) return out;
  Array.from(xfs.children).filter((x) => x.localName === 'xf').forEach((x, i) => {
    const id = +(x.getAttribute('numFmtId') || 0);
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (custom[id] != null && isDateCode(custom[id]))) out.add(i);
  });
  return out;
}
const cellNum = (c, v, dates) => (dates.has(+(c.getAttribute('s') || -1)) && Number(v) > 0 ? serialToDate(v) : xlNum(v));
/** { sheets: [{ name, rows }] } from { 'xl/workbook.xml': text, … }. */
export function parseXlsx(files) {
  const get = (p) => files[p] ?? files[Object.keys(files).find((k) => k.toLowerCase() === p.toLowerCase())];
  const wb = xmlDoc(get('xl/workbook.xml'));
  const rels = {};
  for (const r of tags(xmlDoc(get('xl/_rels/workbook.xml.rels')), 'Relationship')) {
    let tg = r.getAttribute('Target') || '';
    tg = tg.startsWith('/') ? tg.slice(1) : 'xl/' + tg.replace(/^\.\//, '');
    rels[r.getAttribute('Id')] = tg;
  }
  const shared = tags(xmlDoc(get('xl/sharedStrings.xml')), 'si').map((si) => tags(si, 't').map((t) => t.textContent).join(''));
  const dates = dateStyles(get('xl/styles.xml'));
  const sheets = [];
  tags(wb, 'sheet').forEach((sh, i) => {
    const name = sh.getAttribute('name') || `Sheet${i + 1}`;
    const target = rels[attrLocal(sh, 'id')] || `xl/worksheets/sheet${i + 1}.xml`;
    const xml = get(target); if (xml == null) return;
    const grid = [];
    for (const c of tags(xmlDoc(xml), 'c')) {
      const ref = parseRef(c.getAttribute('r') || ''); if (!ref) continue;
      const t = c.getAttribute('t') || 'n';
      const vEl = tags(c, 'v')[0], v = vEl ? vEl.textContent : '';
      let s = '';
      if (t === 's') s = shared[+v] ?? '';
      else if (t === 'inlineStr') s = tags(c, 't').map((x) => x.textContent).join('');
      else if (t === 'str' || t === 'e') s = v;
      else if (t === 'b') s = v === '1' ? 'BENAR' : 'SALAH';
      else s = v === '' ? '' : cellNum(c, v, dates);
      if (s === '') continue;
      (grid[ref[0]] ||= [])[ref[1]] = s;
    }
    sheets.push({ name, rows: tidy(grid) });
  });
  return { sheets };
}
/** 0.19: { sheets: [{ name, rows, raw }] } from an OpenDocument spreadsheet's { 'content.xml': text }. */
export function parseOds(files) {
  const doc = xmlDoc(files['content.xml']);
  const sheets = [];
  tags(doc, 'table').forEach((tb, i) => {
    if (tb.parentNode && tb.parentNode.localName === 'table-cell') return;   // nested (rare) — skip
    const name = attrLocal(tb, 'name') || `Sheet${i + 1}`;
    const grid = [];
    let r = 0;
    for (const row of tags(tb, 'table-row')) {
      let up = row.parentNode; while (up && up.localName !== 'table') up = up.parentNode;
      if (up !== tb) continue;
      const rrep = Math.min(+(attrLocal(row, 'number-rows-repeated') || 1), 100000);
      const cells = []; let c = 0, any = false;
      for (const cell of Array.from(row.children)) {
        if (cell.localName !== 'table-cell' && cell.localName !== 'covered-table-cell') continue;
        const crep = Math.min(+(attrLocal(cell, 'number-columns-repeated') || 1), 100000);
        const vt = attrLocal(cell, 'value-type');
        let s = '';
        if (vt === 'float' || vt === 'currency') s = xlNum(attrLocal(cell, 'value'));
        else if (vt === 'percentage') s = xlNum(String(+attrLocal(cell, 'value') * 100)) + '%';
        else if (vt === 'date') { const d = /^(\d{4})-(\d\d)-(\d\d)/.exec(attrLocal(cell, 'date-value') || ''); s = d ? `${d[3]}/${d[2]}/${d[1]}` : ''; }
        else if (vt === 'boolean') s = attrLocal(cell, 'boolean-value') === 'true' ? 'BENAR' : 'SALAH';
        else s = tags(cell, 'p').map((p) => p.textContent).join('\n');
        if (s !== '') { any = true; for (let k = 0; k < Math.min(crep, 1000); k++) cells[c + k] = s; }
        c += crep;
      }
      if (any) for (let k = 0; k < Math.min(rrep, 1000); k++) grid[r + k] = cells.slice();
      r += rrep;
    }
    sheets.push({ name, raw: grid, rows: tidy(grid) });
  });
  return { sheets };
}
/** Dense string grid, empty edges trimmed. */
function tidy(grid) {
  const rows = Array.from({ length: grid.length }, (_, r) => Array.from(grid[r] || [], (x) => x ?? ''));
  while (rows.length && !rows[rows.length - 1].some((x) => String(x).trim())) rows.pop();
  let lead = 0; while (lead < rows.length && !rows[lead].some((x) => String(x).trim())) lead++;
  const body = rows.slice(lead);
  const nC = Math.max(0, ...body.map((r) => { let n = r.length; while (n && !String(r[n - 1]).trim()) n--; return n; }));
  let c0 = 0; while (c0 < nC && body.every((r) => !String(r[c0] ?? '').trim())) c0++;
  return body.map((r) => Array.from({ length: nC - c0 }, (_, i) => String(r[c0 + i] ?? '')));
}
/** Crops a grid to "B2:D9" (sheet coordinates, before trimming is not tracked — the range is applied to the raw sheet). */
export function cropRange(rows, range) {
  const m = /^\s*([A-Z]{1,3}\d+)\s*:\s*([A-Z]{1,3}\d+)\s*$/i.exec(range || '');
  if (!m) return rows;
  const a = parseRef(m[1]), b = parseRef(m[2]);
  const [r0, r1, c0, c1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  const out = [];
  for (let r = r0; r <= r1; r++) { const row = []; for (let c = c0; c <= c1; c++) row.push(String(rows[r]?.[c] ?? '')); out.push(row); }
  return tidy(out);
}

// ================================================================ paths
const isAbs = (p) => /^([a-z]:[\\/]|[\\/]{2}|\/)/i.test(p || '');
const splitP = (p) => String(p).split(/[\\/]+/).filter((x, i) => x || i === 0);
const dirOf = (p) => String(p).replace(/[\\/][^\\/]*$/, '');
export const baseName = (p) => String(p || '').split(/[\\/]/).pop();
/** Path of `to` relative to the folder `fromDir` (null on another drive). */
export function relPath(fromDir, to) {
  const a = splitP(fromDir), b = splitP(to);
  if (!a.length || !b.length || a[0].toLowerCase() !== b[0].toLowerCase()) return null;
  let i = 0; while (i < a.length && i < b.length && a[i].toLowerCase() === b[i].toLowerCase()) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}
export function resolvePath(dir, rel) {
  if (isAbs(rel)) return rel;
  const sep = String(dir).includes('\\') ? '\\' : '/';
  const out = splitP(dir);
  for (const part of String(rel).split(/[\\/]+/)) { if (!part || part === '.') continue; if (part === '..') out.pop(); else out.push(part); }
  return out.join(sep);
}

// ================================================================ reading a data file
/** Reads a CSV / TSV / TXT / XLSX(M) file: { rows, sheets: [names], sheet, mtime }. Throws a friendly Error. */
export async function readGrid(path, opts = {}) {
  const res = await window.bla.readData(path);
  if (!res || res.error) throw new Error(res?.error || 'File tidak bisa dibaca');
  let rows, sheets = [], sheet = null;
  if (res.kind === 'xlsx' || res.kind === 'ods') {
    const ods = res.kind === 'ods', wb = ods ? parseOds(res.files) : parseXlsx(res.files);
    if (!wb.sheets.length) throw new Error('Tidak ada sheet di file');
    sheets = wb.sheets.map((s) => s.name);
    const sh = wb.sheets.find((s) => s.name === opts.sheet) || wb.sheets[0];
    sheet = sh.name;
    if (opts.range) {
      // the range refers to sheet coordinates: rebuild the untrimmed grid for this sheet
      const raw = ods ? Array.from({ length: sh.raw.length }, (_, i) => Array.from(sh.raw[i] || [], (x) => x ?? '')) : parseXlsxRaw(res.files, sh.name);
      rows = cropRange(raw, opts.range);
    } else rows = sh.rows;
  } else {
    rows = V12.parseGrid(res.text);
    if (opts.range) rows = cropRange(rows, opts.range);
  }
  if (!rows.length) throw new Error('Data kosong');
  return { rows, sheets, sheet, mtime: res.mtime };
}
/** Untrimmed grid of one sheet (for A1-style ranges). */
function parseXlsxRaw(files, name) {
  const get = (p) => files[p] ?? files[Object.keys(files).find((k) => k.toLowerCase() === p.toLowerCase())];
  const rels = {};
  for (const r of tags(xmlDoc(get('xl/_rels/workbook.xml.rels')), 'Relationship')) { let tg = r.getAttribute('Target') || ''; tg = tg.startsWith('/') ? tg.slice(1) : 'xl/' + tg.replace(/^\.\//, ''); rels[r.getAttribute('Id')] = tg; }
  const shared = tags(xmlDoc(get('xl/sharedStrings.xml')), 'si').map((si) => tags(si, 't').map((t) => t.textContent).join(''));
  const shs = tags(xmlDoc(get('xl/workbook.xml')), 'sheet');
  const dates = dateStyles(get('xl/styles.xml'));
  const i = Math.max(0, shs.findIndex((s) => s.getAttribute('name') === name));
  const xml = get(rels[attrLocal(shs[i], 'id')] || `xl/worksheets/sheet${i + 1}.xml`) || '<x/>';
  const grid = [];
  for (const c of tags(xmlDoc(xml), 'c')) {
    const ref = parseRef(c.getAttribute('r') || ''); if (!ref) continue;
    const t = c.getAttribute('t') || 'n', vEl = tags(c, 'v')[0], v = vEl ? vEl.textContent : '';
    const s = t === 's' ? shared[+v] ?? '' : t === 'inlineStr' ? tags(c, 't').map((x) => x.textContent).join('') : t === 'str' || t === 'e' ? v : t === 'b' ? (v === '1' ? 'BENAR' : 'SALAH') : v === '' ? '' : cellNum(c, v, dates);
    (grid[ref[0]] ||= [])[ref[1]] = s;
  }
  return Array.from({ length: grid.length }, (_, r) => Array.from(grid[r] || [], (x) => x ?? ''));
}

// ================================================================ links
export const isLinked = (o) => !!(o && o.type === 'group' && o.link && (o.tbl || o.chart));
const sigOf = (rows) => { const s = JSON.stringify(rows); let x = 0; for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0; return s.length + ':' + x; };
function allLinked() { const out = []; M.walk(S.doc, (o) => { if (isLinked(o)) { out.push(o); return false; } }); return out; }
const docDir = () => (S.path ? dirOf(S.path) : null);

/** Puts fresh rows into a table / chart, keeping styles, transform and a total row. */
export const linkHooks = { apply: null };   // 0.16: apply(g, rows, applyRows) → true when it handled the update
function applyRows(g, rows) {
  if (linkHooks.apply && linkHooks.apply(g, rows, applyRows)) return;
  if (g.tbl) {
    const t = g.tbl;
    const nC = Math.max(1, ...rows.map((r) => r.length));
    if (t.totalRow != null) removeTotal(t);
    t.rows = rows.map((r) => { const x = r.slice(); while (x.length < nC) x.push(''); return x; });
    t.cellStyle = Object.fromEntries(Object.entries(t.cellStyle || {}).filter(([k]) => { const [r, c] = k.split(',').map(Number); return r < rows.length && c < nC; }));
    if (t.colW?.length > nC) t.colW.length = nC;
    if (t.align?.length > nC) t.align.length = nC;
    if (g.link?.total) addTotal(t);
    V12.rebuildTable(g);
  } else if (g.chart) {
    const d = V12.gridToData(rows);
    g.chart.labels = d.labels; g.chart.series = d.series;
    V12.rebuildChart(g);
  }
}
/** Finds the file of a link: the stored absolute path, else the path relative to the open document. */
async function locate(link) {
  if (link.path && await window.bla.fs.stat(link.path)) return link.path;
  const d = docDir();
  if (link.rel && d) { const p = resolvePath(d, link.rel); if (await window.bla.fs.stat(p)) return p; }
  return null;
}
const makeLink = (path, r, opts) => ({ path, rel: docDir() ? relPath(docDir(), path) : null, sheet: r.sheet, range: opts.range || '', mtime: r.mtime, sig: sigOf(r.rows), total: !!opts.total });

/**
 * Links a data file. opts: as 'table' | 'chart' | 'selected' (replace the data of the selected table / chart),
 * sheet, range ("A1:D10"), type (chart type), total (table total row), at (centre). Returns the group.
 */
CMD.linkData = async (path, opts = {}) => {
  if (!path) return null;
  let r;
  try { r = await readGrid(path, opts); } catch (e) { toast('Tautan gagal: ' + e.message); return null; }
  const as = opts.as || 'table';
  let g;
  if (as === 'selected') {
    g = selOf((o) => V12.isTable(o) || V12.isChart(o))[0];
    if (!g) { toast('Pilih tabel atau grafik dulu'); return null; }
    g.link = makeLink(path, r, opts);
    applyRows(g, r.rows);
  } else if (as === 'chart') {
    g = CMD.insertChart({ type: opts.type || 'bar', data: r.rows, at: opts.at, title: opts.title ?? '', commit: false });
    g.link = makeLink(path, r, opts);
  } else {
    g = CMD.insertTable({ data: r.rows, at: opts.at, commit: false });
    g.link = makeLink(path, r, opts);
    if (opts.total) { addTotal(g.tbl); V12.rebuildTable(g); }
  }
  S.sel = [g.id]; M.commit('Tautkan Data'); emit('selection'); R.request();
  toast(`Tertaut ke ${baseName(path)}${r.sheet ? ' · ' + r.sheet : ''}`);
  return g;
};

/** Re-reads linked files. opts.all: every link in the document (default: the selected ones, or all if none). */
CMD.refreshLinks = async (opts = {}) => {
  let gs = opts.all ? allLinked() : selOf(isLinked);
  if (!gs.length) gs = allLinked();
  const res = { updated: 0, unchanged: 0, missing: 0 };
  if (!gs.length) { if (!opts.quiet) toast('Tidak ada tabel / grafik tertaut'); return res; }
  let touched = false;
  for (const g of gs) {
    const p = await locate(g.link);
    if (!p) { res.missing++; continue; }
    let r;
    try { r = await readGrid(p, { sheet: g.link.sheet, range: g.link.range }); } catch { res.missing++; continue; }
    const sig = sigOf(r.rows);
    if (p !== g.link.path) { g.link.path = p; touched = true; }
    if (sig === g.link.sig) { res.unchanged++; if (g.link.mtime !== r.mtime) { g.link.mtime = r.mtime; touched = true; } continue; }
    applyRows(g, r.rows);
    Object.assign(g.link, { sig, mtime: r.mtime, sheet: r.sheet ?? g.link.sheet });
    res.updated++; touched = true;
  }
  if (touched) { M.commit('Perbarui Tautan'); emit('selection'); R.request(); }
  if (!opts.quiet) toast(`Tautan: ${res.updated} diperbarui, ${res.unchanged} tetap` + (res.missing ? `, ${res.missing} file hilang` : ''));
  return res;
};

/** Status of every link: { ok, changed, missing, items: [{ id, file, state }] } (no document change). */
CMD.checkLinks = async () => {
  const out = { ok: 0, changed: 0, missing: 0, items: [] };
  for (const g of allLinked()) {
    const p = await locate(g.link);
    const st = p ? await window.bla.fs.stat(p) : null;
    const state = !st ? 'missing' : Math.abs(st.mtime - (g.link.mtime || 0)) > 1 ? 'changed' : 'ok';
    out[state]++; out.items.push({ id: g.id, file: baseName(g.link.path), state });
  }
  return out;
};

/** Keeps the current data, drops the link. */
CMD.unlinkData = () => {
  const gs = selOf(isLinked); if (!gs.length) { toast('Pilih tabel / grafik tertaut'); return 0; }
  for (const g of gs) delete g.link;
  M.commit('Lepas Tautan'); emit('selection'); R.request();
  return gs.length;
};

CMD.linkDataDialog = async () => {
  const path = await window.bla.openDataDialog(); if (!path) return null;
  let r;
  try { r = await readGrid(path); } catch (e) { toast('Tidak bisa membaca: ' + e.message); return null; }
  const sel = selOf((o) => V12.isTable(o) || V12.isChart(o))[0];
  const fields = [];
  if (r.sheets.length > 1) fields.push({ key: 'sheet', label: 'Sheet', type: 'select', value: r.sheet, options: r.sheets.map((s) => [s, s]) });
  fields.push({ key: 'range', label: 'Rentang sel (kosong = semua isi, mis. A1:D12)', type: 'text', value: '' });
  fields.push({ key: 'as', label: 'Sisipkan sebagai', type: 'select', value: sel ? 'selected' : 'table', options: [['table', 'Tabel baru'], ['chart', 'Grafik baru'], ...(sel ? [['selected', 'Ganti data objek terpilih']] : [])] });
  fields.push({ key: 'type', label: 'Jenis grafik', type: 'select', value: 'bar', options: V12.CHART_TYPES });
  fields.push({ key: 'total', label: 'Baris total (tabel)', type: 'check', value: false });
  const v = await modal(`Tautkan Data — ${baseName(path)} (${r.rows.length} baris)`, fields, 'Tautkan');
  if (!v) return null;
  return CMD.linkData(path, { sheet: v.sheet || r.sheet, range: v.range, as: v.as, type: v.type, total: v.total });
};

// ================================================================ panel + document open
const STATE_TXT = { ok: 'terbaru', changed: 'file berubah — perlu diperbarui', missing: 'file tidak ditemukan' };
V12.tableHooks.panel = (b, t, c, btn) => {
  const g = t || c;
  if (g && isLinked(g)) {
    const L = g.link;
    const line = h('div', { class: 'muted', style: { fontSize: '11px' } }, `⛓ ${baseName(L.path)}${L.sheet ? ' · ' + L.sheet : ''}${L.range ? ' · ' + L.range : ''} — memeriksa…`);
    b.append(line, h('div', { class: 'row' }, btn('Perbarui', () => CMD.refreshLinks(), 'Baca ulang file data'), btn('Lepas Tautan', () => CMD.unlinkData(), 'Simpan data sekarang, putuskan tautan')));
    locate(L).then(async (p) => {
      const st = p ? await window.bla.fs.stat(p) : null;
      const s = !st ? 'missing' : Math.abs(st.mtime - (L.mtime || 0)) > 1 ? 'changed' : 'ok';
      line.textContent = line.textContent.replace('memeriksa…', STATE_TXT[s]);
      if (s !== 'ok') line.style.color = s === 'missing' ? '#d64545' : '#c77700';
    }).catch(() => {});
  }
  const row = h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '3px' } });
  if (t) row.append(btn(t.tbl.totalRow != null ? 'Hapus Baris Total' : 'Baris Total', () => CMD.tableTotalRow(), 'Baris "Total" dengan rumus =SUM per kolom angka'));
  row.append(btn('Tautkan Data…', () => CMD.linkDataDialog(), 'Tabel / grafik dari file CSV atau Excel, diperbarui sekali klik'));
  if (!g && allLinked().length) row.append(btn('Perbarui Semua', () => CMD.refreshLinks({ all: true })));
  b.append(row);
  if (t) b.append(h('div', { class: 'muted', style: { fontSize: '10.5px' } }, 'Rumus: =SUM(B2:B6), =B2*C2, =RATA(…), =MIN/MAX, =JIKA(B2>10;"ya";"tidak")'));
};

on('doc', () => {
  if (S.test || !S.path) return;
  setTimeout(async () => {
    try {
      const r = await CMD.checkLinks();
      if (r.changed || r.missing) toast(`Data tertaut: ${r.changed} file berubah${r.missing ? `, ${r.missing} hilang` : ''} — Object › Tabel & Grafik › Perbarui Semua`);
    } catch (e) { console.error(e); }
  }, 400);
});
export { makeLink, addTotal };   // 0.18: workbook import
