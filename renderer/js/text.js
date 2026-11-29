// Text layout (point text and area text). Local coordinates: point text has its first baseline at y = 0, anchored at
// x = 0 by its alignment; area text fills the box [0, 0, area.w, area.h] with the first baseline at the font ascent.
const cv = new OffscreenCanvas(4, 4);
const cx = cv.getContext('2d');
const cache = new Map();

export const quoteFamily = (f) => (/^[\w-]+$/.test(f) ? f : `"${String(f).replace(/"/g, '')}"`) + ', sans-serif';
export const fontCss = (o, size = o.size) => `${o.italic ? 'italic ' : ''}${o.weight || 400} ${size}px ${quoteFamily(o.font || 'Segoe UI')}`;
export const trackPx = (o) => ((o.tracking || 0) / 1000) * o.size;

// Measured at a 100px reference size and scaled: small-size advances are hinted and do not scale linearly with zoom.
const REF = 100;
let K = 1;
function setFont(o) { K = (o.size || 12) / REF; cx.font = fontCss(o, REF); cx.letterSpacing = `${trackPx(o) / K}px`; }
const mw = (t) => cx.measureText(t).width * K;
export function measure(o, s) { setFont(o); return mw(s); }

export function layoutText(o) {
  const key = [o.text, o.font, o.size, o.weight, o.italic, o.tracking, o.leading, o.align, o.area ? o.area.w + 'x' + o.area.h : ''].join('\u0001');
  let r = cache.get(key);
  if (r) return r;
  setFont(o);
  const fm = cx.measureText('Hg');
  const asc = fm.fontBoundingBoxAscent * K || o.size * 0.8, desc = fm.fontBoundingBoxDescent * K || o.size * 0.2;
  const lead = (o.leading || 1.2) * o.size;
  const paras = String(o.text ?? '').split('\n');
  const lines = [];
  if (o.area) {
    const W = Math.max(1, o.area.w);
    for (const p of paras) {
      const words = p.split(/(\s+)/);
      let cur = '';
      for (const w of words) {
        const t = cur + w;
        if (cur && mw(t.trimEnd()) > W && w.trim()) { lines.push(cur.trimEnd()); cur = w.trimStart(); }
        else cur = t;
        // hard-break a single word longer than the box
        while (mw(cur) > W && cur.length > 1) {
          let k = cur.length - 1; while (k > 1 && mw(cur.slice(0, k)) > W) k--;
          lines.push(cur.slice(0, k)); cur = cur.slice(k);
        }
      }
      lines.push(cur);
    }
  } else lines.push(...paras);
  const out = [];
  let x0 = Infinity, x1 = -Infinity;
  lines.forEach((t, i) => {
    const w = mw(t);
    let x = 0;
    if (o.area) x = o.align === 'center' ? (o.area.w - w) / 2 : o.align === 'right' ? o.area.w - w : 0;
    else x = o.align === 'center' ? -w / 2 : o.align === 'right' ? -w : 0;
    const y = (o.area ? asc : 0) + i * lead;
    out.push({ t, x, y, w });
    x0 = Math.min(x0, x); x1 = Math.max(x1, x + Math.max(w, 0.01));
  });
  const top = o.area ? 0 : -asc, bottom = (o.area ? asc : 0) + (out.length - 1) * lead + desc;
  const box = o.area ? [0, 0, o.area.w, Math.max(o.area.h, bottom)] : [x0, top, x1, bottom];
  r = { lines: out, box, asc, desc, lead, overflow: o.area ? bottom > o.area.h + 0.5 : false };
  if (cache.size > 500) cache.clear();
  cache.set(key, r);
  return r;
}
