// SVG writer: one artboard (or the whole document) → standalone SVG markup. Also used for PDF export pages.
export const svgHooks = {};
import * as G from './geom.js';
import * as M from './model.js';
import { S } from './state.js';
import { layoutText, quoteFamily, trackPx } from './text.js';
import { arrowsFor, gradGeom } from './paint.js';

const f = (v) => +(+v).toFixed(3);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** opts: { artboard: index | null, doc, embedImages (default true), imageHref(key) } */
export function toSvg(opts = {}) {
  const doc = opts.doc || S.doc;
  const ab = opts.artboard == null ? null : doc.artboards[opts.artboard];
  let box;
  if (ab) box = [ab.x, ab.y, ab.x + ab.w, ab.y + ab.h];
  else {
    box = G.emptyBox();
    for (const a of doc.artboards) box = G.boxUnion(box, [a.x, a.y, a.x + a.w, a.y + a.h]);
  }
  const W = box[2] - box[0], H = box[3] - box[1];
  const defs = [];
  let gid = 0;
  const unit = opts.unit || 'pt';
  const sizeAttr = unit === 'mm' ? `width="${f(W / G.PT_PER.mm)}mm" height="${f(H / G.PT_PER.mm)}mm"` : unit === 'px' ? `width="${f(W / 0.75)}" height="${f(H / 0.75)}"` : `width="${f(W)}pt" height="${f(H)}pt"`;

  const paint = (p, b) => {
    p = M.resolvePaint(p, doc);
    if (!p) return 'none';
    if (typeof p === 'string') return p;
    const id = `g${++gid}`;
    const gg = gradGeom(p, b);
    const stops = p.stops.map((s) => `<stop offset="${f(s.o)}" stop-color="${s.c}"${s.a != null && s.a < 1 ? ` stop-opacity="${f(s.a)}"` : ''}/>`).join('');
    if (gg.radial) defs.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${f(gg.x)}" cy="${f(gg.y)}" r="${f(gg.r)}">${stops}</radialGradient>`);
    else defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f(gg.x1)}" y1="${f(gg.y1)}" x2="${f(gg.x2)}" y2="${f(gg.y2)}">${stops}</linearGradient>`);
    return `url(#${id})`;
  };
  const common = (o) => {
    let a = '';
    if (o.opacity != null && o.opacity < 1) a += ` opacity="${f(o.opacity)}"`;
    if (o.blend && o.blend !== 'normal') a += ` style="mix-blend-mode:${o.blend}"`;
    const fx = (o.effects || []).filter((e) => !e.off && (e.type === 'shadow' || e.type === 'feather' || e.type === 'glow'));
    if (fx.length) {
      const id = `fx${++gid}`;
      let inner = '';
      for (const e of fx) {
        if (e.type === 'feather') inner += `<feGaussianBlur stdDeviation="${f((e.r || 4) / 2)}"/>`;
        else inner += `<feDropShadow dx="${f(e.type === 'glow' ? 0 : e.dx ?? 0)}" dy="${f(e.type === 'glow' ? 0 : e.dy ?? 0)}" stdDeviation="${f((e.blur ?? 4) / 2)}" flood-color="${e.color || '#000000'}" flood-opacity="${f(e.opacity ?? 0.5)}"/>`;
      }
      defs.push(`<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%">${inner}</filter>`);
      a += ` filter="url(#${id})"`;
    }
    if (o.name) a += ` data-name="${esc(o.name)}"`;
    return a;
  };
  const strokeAttrs = (o, sw = o.sw, dash = o.dash) => {
    let a = ` stroke-width="${f(sw)}"`;
    if (o.cap && o.cap !== 'butt') a += ` stroke-linecap="${o.cap}"`;
    if (o.join && o.join !== 'miter') a += ` stroke-linejoin="${o.join}"`;
    if (o.miter && o.miter !== 4) a += ` stroke-miterlimit="${f(o.miter)}"`;
    if (dash && dash.length) a += ` stroke-dasharray="${dash.map(f).join(' ')}"`;
    return a;
  };
  const pathEl = (o) => {
    const subs = svgHooks.geom ? svgHooks.geom(o) : o.subs, d = G.subsToSvgD(subs), b = G.subsBox(subs);
    const rule = o.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';
    const parts = [];
    const extra = (pos) => (o.extra || []).filter((e) => (e.pos || 'middle') === pos && !e.off).forEach((e) => {
      const op = e.opacity != null && e.opacity < 1 ? ` opacity="${f(e.opacity)}"` : '';
      if (e.kind === 'fill') parts.push(`<path d="${d}" fill="${paint(e.paint, b)}"${rule}${op}/>`);
      else parts.push(`<path d="${d}" fill="none" stroke="${paint(e.paint, b)}"${strokeAttrs({ ...o, cap: e.cap || o.cap, join: e.join || o.join }, e.sw, e.dash || null)}${op}/>`);
    });
    extra('bottom');
    const fill = paint(o.fill, b);
    const hasStroke = o.stroke && o.sw > 0;
    const salign = hasStroke && (o.salign === 'inside' || o.salign === 'outside');
    if (salign) {
      parts.push(`<path d="${d}" fill="${fill}"${rule}/>`);
      extra('middle');
      const cid = `c${++gid}`;
      if (o.salign === 'inside') defs.push(`<clipPath id="${cid}"><path d="${d}"${rule ? ' clip-rule="evenodd"' : ''}/></clipPath>`);
      else defs.push(`<clipPath id="${cid}"><path d="M${f(b[0] - 1e4)} ${f(b[1] - 1e4)}h${2e4 + f(b[2] - b[0])}v${2e4 + f(b[3] - b[1])}h${-2e4 - f(b[2] - b[0])}Z ${d}" clip-rule="evenodd"/></clipPath>`);
      parts.push(`<path d="${d}" fill="none" stroke="${paint(o.stroke, b)}"${strokeAttrs(o, o.sw * 2)} clip-path="url(#${cid})"/>`);
    } else if (!(o.extra || []).some((e) => (e.pos || 'middle') === 'middle')) {
      parts.push(`<path d="${d}" fill="${fill}"${rule}${hasStroke ? ` stroke="${paint(o.stroke, b)}"${strokeAttrs(o)}` : ''}/>`);
    } else {
      parts.push(`<path d="${d}" fill="${fill}"${rule}/>`);
      extra('middle');
      if (hasStroke) parts.push(`<path d="${d}" fill="none" stroke="${paint(o.stroke, b)}"${strokeAttrs(o)}/>`);
    }
    if (hasStroke) {
      const sp = paint(o.stroke, b);
      for (const a of arrowsFor(o)) {
        const ad = G.subsToSvgD(a.subs);
        if (a.fill) parts.push(`<path d="${ad}" fill="${sp}"/>`);
        else parts.push(`<path d="${ad}" fill="${a.bg ? '#ffffff' : 'none'}" stroke="${sp}" stroke-width="${f(a.sw)}"/>`);
      }
    }
    extra('top');
    const c = common(o);
    return parts.length === 1 && !c ? parts[0] : `<g${c}>${parts.join('')}</g>`;
  };
  const textEl = (o) => {
    const L = layoutText(o);
    const fill = paint(o.fill, L.box);
    const st = o.stroke && o.sw ? ` stroke="${paint(o.stroke, L.box)}"${strokeAttrs(o)}` : '';
    const fam = esc(quoteFamily(o.font || 'Segoe UI')).replace(/&quot;/g, "'");
    const tr = trackPx(o) ? ` letter-spacing="${f(trackPx(o))}"` : '';
    const style = ` font-family="${fam}" font-size="${f(o.size)}"${o.weight && o.weight !== 400 ? ` font-weight="${o.weight}"` : ''}${o.italic ? ' font-style="italic"' : ''}${tr}`;
    const body = (paintA) => {
      if (o.onPath && svgHooks.textOnPath) return svgHooks.textOnPath(o, style, paintA, f, esc);
      if (o.onPath) {
        const id = `tp${++gid}`;
        defs.push(`<path id="${id}" d="${G.subsToSvgD(o.onPath.subs)}"/>`);
        return `<text${style}${paintA}><textPath href="#${id}" startOffset="${f(o.onPath.offset || 0)}">${esc(o.text)}</textPath></text>`;
      }
      const spans = L.lines.map((l) => `<tspan x="${f(l.x)}" y="${f(l.y)}">${esc(l.t) || ' '}</tspan>`).join('');
      return `<text transform="matrix(${o.m.map(f).join(' ')})"${style}${paintA} xml:space="preserve">${spans}</text>`;
    };
    const ex = (pos) => (o.extra || []).filter((e) => (e.pos || 'middle') === pos && !e.off).map((e) => {
      const op = e.opacity != null && e.opacity < 1 ? ` opacity="${f(e.opacity)}"` : '';
      if (e.kind === 'fill') return body(` fill="${paint(e.paint, L.box)}"${op}`);
      return body(` fill="none" stroke="${paint(e.paint, L.box)}"${strokeAttrs({ ...o, cap: e.cap || o.cap, join: e.join || 'round' }, e.sw, e.dash || null)}${op}`);
    }).join('');
    const bot = ex('bottom'), mid = ex('middle'), top = ex('top');
    if (!bot && !mid && !top) {
      const one = body(` fill="${fill}"${st}`);
      const c = common(o);
      return c ? (one.startsWith('<text') && !one.includes('</text><') ? one.replace('<text', '<text' + c) : `<g${c}>${one}</g>`) : one;
    }
    const parts = bot + body(` fill="${fill}"`) + mid + (st ? body(` fill="none"${st}`) : '') + top;
    return `<g${common(o)}>${parts}</g>`;
  };
  const imgEl = (o) => {
    const href = opts.imageHref ? opts.imageHref(o.key, o) : opts.embedImages === false && o.link ? o.link : doc.images[o.key] || '';
    return `<image transform="matrix(${o.m.map(f).join(' ')})" width="${f(o.w)}" height="${f(o.h)}" preserveAspectRatio="none" href="${esc(href)}"${common(o)}/>`;
  };
  const el = (o) => {
    if (o.hidden) return '';
    switch (o.type) {
      case 'path': return pathEl(o);
      case 'text': return textEl(o);
      case 'image': return imgEl(o);
      case 'group': {
        if (o.clip && o.children.length) {
          const clip = o.children[o.children.length - 1];
          const id = `c${++gid}`;
          defs.push(`<clipPath id="${id}"><path d="${G.subsToSvgD(clip.subs || [])}"${clip.fillRule === 'evenodd' ? ' clip-rule="evenodd"' : ''}/></clipPath>`);
          const inner = o.children.slice(0, -1).map(el).join('');
          const border = clip.stroke && clip.sw ? pathEl({ ...clip, fill: null }) : '';
          return `<g${common(o)}><g clip-path="url(#${id})">${inner}</g>${border}</g>`;
        }
        return `<g${common(o)}>${o.children.map(el).join('')}</g>`;
      }
      case 'symbol': {
        const d = M.symbolDef(o.sym, doc);
        return d ? `<g transform="matrix(${o.m.map(f).join(' ')})"${common(o)}>${d.children.map(el).join('')}</g>` : '';
      }
    }
    return '';
  };
  let body = '';
  if (ab) body += `<rect x="${f(box[0])}" y="${f(box[1])}" width="${f(W)}" height="${f(H)}" fill="${ab.bg || '#ffffff'}"/>`.replace(/^/, opts.transparent ? '' : '');
  if (opts.transparent) body = '';
  for (const l of doc.layers) {
    if (!l.visible || (l.template && opts.skipTemplate !== false)) continue;
    body += `<g id="${esc(l.name)}"${l.template ? ' opacity="0.5"' : ''}>${l.children.map(el).join('')}</g>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${sizeAttr} viewBox="${f(box[0])} ${f(box[1])} ${f(W)} ${f(H)}">\n<!-- BLA Vector ${S.version} -->\n${defs.length ? `<defs>${defs.join('')}</defs>\n` : ''}${body}\n</svg>\n`;
}
