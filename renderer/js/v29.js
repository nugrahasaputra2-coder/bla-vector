// BLA Vector 0.29 — "Laporkan Masalah": a crash / bug report dialog (like a crash reporter) that sends the report to
// the team inbox on Drive (<BLA>\Laporan Bug\Baru), where a scheduled Claude task picks it up and fixes what it can.
//   • Help › Laporkan Masalah… (any time)
//   • after an uncaught error: a small prompt "Terjadi error — kirim laporan?"
//   • after a renderer crash (the window reloads): the dialog opens by itself
import * as M from './model.js';
import * as IO from './io.js';
import { CMD } from './cmd.js';
import { S, emit, on } from './state.js';
import { h } from './ui.js';
import { logError } from './v28.js';

const toast = (m) => emit('toast', m);
const api = () => window.bla;
const R29 = { prompted: false, lastError: null, open: false, sent: [] };
export const STATE = R29;

/** What the report says about the app's state (no document content). */
export function reportContext() {
  let objects = 0; try { M.walk(S.doc, () => { objects++; }); } catch { /* */ }
  return {
    document: S.name || '', path: S.path || '', saved: !S.dirty,
    objects, artboards: S.doc?.artboards?.length ?? 0, layers: S.doc?.layers?.length ?? 0, units: S.doc?.units || '',
    tool: S.tool || '', selection: S.sel?.length ?? 0,
    lastActions: (S.undo || []).slice(-8).map((u) => u.label || '?'),
    screen: `${window.innerWidth}×${window.innerHeight} @${window.devicePixelRatio || 1}x`,
    web: !!document.documentElement.classList.contains('bla-web'),
    lastError: R29.lastError,
  };
}

/** Sends a report. v: { kind, description, name, screenshot, includeDoc } → result from main ({ok, id, dir, where}). */
export async function sendReport(v = {}) {
  const r = {
    kind: v.kind || 'manual',
    description: String(v.description || '').trim(),
    name: String(v.name || '').trim(),
    screenshot: v.screenshot !== false,
    context: reportContext(),
    doc: v.includeDoc ? { entries: IO.docEntries(S.doc, { preview: false, text: true }) } : null,
  };
  const res = await api().report.send(r);
  R29.sent.push(res);
  if (r.name && r.name !== (S.settings?.reportName || '')) { S.settings = { ...(S.settings || {}), reportName: r.name }; if (!S.test) api().saveSettings({ reportName: r.name }); }
  return res;
}

const TITLES = {
  manual: ['Laporkan Masalah', 'Ceritakan apa yang terjadi. Laporan dikirim ke tim dan langsung diperiksa untuk diperbaiki.'],
  error: ['BLA Vector mengalami error', 'Terjadi error di aplikasi. Kirim laporan agar segera diperbaiki — pekerjaan Anda tetap terbuka.'],
  crash: ['BLA Vector berhenti tiba-tiba', 'Jendela aplikasi crash dan sudah dimuat ulang. Mohon kirim laporan agar penyebabnya bisa diperbaiki.'],
};

/** Builds the dialog element (not attached). opts: { kind, detail }. Resolves via onDone(result|null). */
export function buildDialog({ kind = 'manual', detail = '', recent = [], onDone = () => {} } = {}) {
  const [title, lead] = TITLES[kind] || TITLES.manual;
  const desc = h('textarea', { class: 'txt grow', rows: 5, spellcheck: false, placeholder: 'Contoh: saya sedang meng-ekspor PDF A3 dengan 4 artboard, lalu muncul layar putih…', style: { width: '100%', boxSizing: 'border-box', resize: 'vertical', fontSize: '12px' } });
  const name = h('input', { class: 'txt grow', placeholder: 'Nama Anda (opsional)', value: S.settings?.reportName || '' });
  const shot = h('input', { type: 'checkbox' }); shot.checked = true;
  const doc = h('input', { type: 'checkbox' }); doc.checked = false;
  const status = h('div', { class: 'muted', style: { fontSize: '11px', minHeight: '14px' } });
  const details = h('pre', { class: 'r29-details', style: { display: 'none', maxHeight: '180px', overflow: 'auto', fontSize: '10.5px', background: 'var(--bg, #1b1b1b)', border: '1px solid var(--border, #444)', borderRadius: '4px', padding: '6px', margin: 0, whiteSpace: 'pre-wrap' } });
  const fillDetails = () => {
    const ctx = reportContext();
    details.textContent = [
      `Aplikasi: BLA Vector ${S.version}`,
      `Dokumen: ${ctx.document}${ctx.path ? ' (' + ctx.path + ')' : ''} · ${ctx.objects} objek · ${ctx.artboards} artboard`,
      `Alat: ${ctx.tool} · ${ctx.selection} terpilih · layar ${ctx.screen}`,
      `Aksi terakhir: ${ctx.lastActions.join(' → ') || '-'}`,
      detail ? `\nMasalah:\n${detail}` : '',
      recent.length ? `\nError terakhir di PC ini:\n${recent.join('\n\n')}` : '\nBelum ada error tercatat di PC ini.',
      '\nYang dikirim: deskripsi, nama, data di atas, log error PC ini' + (shot.checked ? ', tangkapan layar' : '') + (doc.checked ? ', dokumen .blav' : '') + '.',
    ].filter(Boolean).join('\n');
  };
  const bg = h('div', { class: 'modal-bg r29' });
  let busy = false;
  const close = (v) => { bg.remove(); R29.open = false; onDone(v); };
  const send = async () => {
    if (busy) return;
    busy = true; sendBtn.disabled = true; status.textContent = 'Mengirim laporan…';
    try {
      const res = await sendReport({ kind, description: desc.value, name: name.value, screenshot: shot.checked, includeDoc: doc.checked });
      toast(res.where === 'team' ? 'Laporan terkirim ke tim. Terima kasih!' : res.where === 'download' ? 'Laporan diunduh — kirim file-nya ke tim (WA / email).' : 'Drive tidak terjangkau — laporan disimpan dan dikirim otomatis nanti.');
      close(res);
    } catch (e) { busy = false; sendBtn.disabled = false; status.textContent = 'Gagal mengirim: ' + (e?.message || e); logError('report', e); }
  };
  const sendBtn = h('button', { class: 'btn primary r29-send', onclick: send }, 'Kirim Laporan');
  const detBtn = h('button', { class: 'btn r29-detail', onclick: () => { const show = details.style.display === 'none'; if (show) fillDetails(); details.style.display = show ? 'block' : 'none'; detBtn.textContent = show ? 'Sembunyikan Detail' : 'Lihat Detail'; } }, 'Lihat Detail');
  const icon = h('div', { style: { width: '34px', height: '34px', borderRadius: '50%', flex: '0 0 34px', display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: '18px', color: '#fff', background: kind === 'manual' ? '#3b7ddd' : '#d9534f' } }, kind === 'manual' ? '?' : '!');
  const body = h('div', { class: 'mbody', style: { width: '480px', maxWidth: '86vw' } },
    h('div', { style: { display: 'flex', gap: '10px', alignItems: 'flex-start' } }, icon, h('div', { style: { fontSize: '12px', lineHeight: 1.45 } }, lead)),
    h('label', { style: { fontSize: '12px', marginTop: '4px' } }, 'Apa yang sedang Anda lakukan saat masalah terjadi?'),
    desc,
    h('div', { class: 'row' }, h('label', {}, 'Nama'), name),
    h('label', { class: 'row', style: { fontSize: '12px', gap: '6px' } }, shot, 'Sertakan tangkapan layar jendela'),
    h('label', { class: 'row', style: { fontSize: '12px', gap: '6px' } }, doc, 'Sertakan dokumen yang sedang dibuka (.blav) — membantu mereproduksi'),
    details, status);
  for (const el of [desc, name]) el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(null); if (e.key === 'Enter' && (el !== desc || e.ctrlKey)) { e.preventDefault(); send(); } });
  bg.append(h('div', { class: 'modal', style: { maxWidth: '540px' } }, h('h2', {}, title), body,
    h('div', { class: 'mfoot' }, h('div', { style: { marginRight: 'auto' } }, detBtn), h('button', { class: 'btn r29-cancel', onclick: () => close(null) }, 'Jangan Kirim'), sendBtn)));
  return { bg, desc, name, shot, doc, details, sendBtn, detBtn, send, close, fillDetails };
}

/** Help › Laporkan Masalah… (also the crash / error prompts). Resolves to the send result, or null. */
CMD.reportDialog = async ({ kind = 'manual', detail = '' } = {}) => {
  if (R29.open) return null;
  R29.open = true;
  try { await api().report.capture(); } catch { /* no screenshot */ }
  let recent = [];
  try { recent = (await api().report.recent()) || []; } catch { /* */ }
  return new Promise((res) => {
    const d = buildDialog({ kind, detail, recent, onDone: res });
    if (S.test) { R29.open = false; R29.lastDialog = d; res(d); return; }
    document.body.append(d.bg);
    setTimeout(() => d.desc.focus(), 0);
  });
};

// ---------------------------------------------------------------- prompt after an uncaught error
function promptAfterError(e) {
  const msg = e?.message || String(e ?? 'Unknown error');
  R29.lastError = String(msg).slice(0, 300);
  if (R29.prompted || R29.open || S.test) return;
  R29.prompted = true; // once per session; Help › Laporkan Masalah stays available
  setTimeout(() => {
    const box = h('div', { class: 'r29-prompt', style: { position: 'fixed', right: '16px', bottom: '16px', zIndex: 79, background: 'var(--bg-raised, #2a2a2a)', border: '1px solid #d9534f', borderRadius: '6px', padding: '10px 12px', boxShadow: '0 8px 28px rgba(0,0,0,.45)', fontSize: '12px', maxWidth: '320px' } },
      h('div', { style: { marginBottom: '8px' } }, h('b', {}, 'Terjadi error di BLA Vector. '), 'Kirim laporan supaya segera diperbaiki?'),
      h('div', { style: { display: 'flex', gap: '6px', justifyContent: 'flex-end' } },
        h('button', { class: 'btn', onclick: () => box.remove() }, 'Abaikan'),
        h('button', { class: 'btn primary', onclick: () => { box.remove(); CMD.reportDialog({ kind: 'error', detail: R29.lastError }); } }, 'Kirim Laporan…')));
    document.body.append(box);
    setTimeout(() => box.remove(), 60000);
  }, 1200);
}
window.addEventListener('error', (e) => promptAfterError(e.error || { message: e.message }));
window.addEventListener('unhandledrejection', (e) => promptAfterError(e.reason));

// ---------------------------------------------------------------- after a crash: offer the dialog once the recovery dialog is closed
export async function checkCrash({ wait = true } = {}) {
  let c = null;
  try { c = await api().report.pendingCrash(); } catch { return null; }
  if (!c) return null;
  if (S.test) return c;
  for (let i = 0; wait && i < 120 && document.querySelector('.modal-bg'); i++) await new Promise((r) => setTimeout(r, 1000));
  const res = await CMD.reportDialog({ kind: 'crash', detail: `Crash ${c.at || ''} (v${c.version || '?'}): ${c.detail || ''}` });
  if (!res) api().report.clearCrash(); // "Jangan Kirim": don't ask again for this crash
  return c;
}
on('booted', () => { if (!S.test) setTimeout(() => checkCrash().catch((e) => logError('report', e)), 1800); });
