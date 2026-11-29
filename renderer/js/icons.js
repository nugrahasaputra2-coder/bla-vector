// Lucide icon helper.
import { ICON_DATA } from './icons-data.js';

export function iconSvg(name, size = 16) {
  const inner = ICON_DATA[name] || ICON_DATA.square;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}
export function icon(name, size = 16) {
  const t = document.createElement('template');
  t.innerHTML = iconSvg(name, size);
  return t.content.firstChild;
}
