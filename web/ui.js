import { walletAddress } from './address.js';
import { base } from './environment.js';
import { copy, locale } from './i18n.js';
export { stored, remember } from './storage.js';
const glyphs = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  holders: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2"/>',
  profile: '<circle cx="12" cy="8" r="3.5"/><path d="M4 21v-2a8 6 0 0 1 16 0v2"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12"/><path d="M12 8S6 8 6 5a2 2 0 0 1 4-1zm0 0s6 0 6-3a2 2 0 0 0-4-1z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  market: '<path d="M4 10v10h16V10M3 10l2-6h14l2 6M3 10c1 3 4 3 6 0 2 3 4 3 6 0 2 3 5 3 6 0"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  link: '<path d="m10 14 4-4m-6 3-2 2a3 3 0 0 0 4 4l4-4m2-4 2-2a3 3 0 0 0-4-4l-4 4"/>',
  chat: '<path d="M21 11a8.5 8.5 0 0 1-9 8c-1.3 0-2.5-.2-3.6-.6L4 20l1.3-4A7.5 7.5 0 0 1 3 11a9 8 0 0 1 18 0z"/>',
  settings: '<path d="M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10"/><circle cx="11" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  language: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  vibration: '<rect x="8" y="4" width="8" height="16" rx="2"/><path d="M4.5 8v8m15-8v8"/>',
  replay: '<path d="M3 4v5h5M3.5 9a8 8 0 1 1 .6 7"/><path d="m10 9 5 3-5 3z"/>',
  wallet: '<path d="M20 7H5a2 2 0 0 1 0-4h12v4M3 5v14a2 2 0 0 0 2 2h15V7m0 4h-4a2 2 0 0 0 0 4h4"/>',
  external: '<path d="M7 17 17 7M7 7h10v10"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
};
export function icon(name, className = '') {
  return '<svg aria-hidden="true" class="' + className + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + glyphs[name] + '</svg>';
}

export function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
}

export const quantity = text => /^\d{1,4}$/.test(text) ? Number(text) : null;
export const percent = units => (units / 10).toLocaleString(locale, { useGrouping: false });
export const number = value => value.toLocaleString(locale);
export const partNumber = index => String(index + 1).padStart(3, '0');
export function shortAddress(address) {
  const friendly = walletAddress(address);
  return friendly ? friendly.slice(0, 7) + '…' + friendly.slice(-6) : '—';
}
export const confirmedSold = release => Number.isSafeInteger(release?.sold) && release.sold >= 0 && release.sold <= release.limit && Boolean(release.indexedAt);
export const marketOpen = release => confirmedSold(release) && release.sold === release.limit && release.secondaryUnlocked === true;
export const updated = stamp => new Date(stamp * 1000).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
export const mediaURL = file => base + 'media/' + file + '?v=' + document.documentElement.dataset.mediaRevision;
export function nanoAmount(amount) {
  const value = BigInt(amount);
  const cents = ((value < 0n ? -value : value) + 5000000n) / 10000000n;
  return (value < 0n && cents ? '−' : '') + number(cents / 100n) + (locale === 'ru' ? ',' : '.') +
    String(cents % 100n).padStart(2, '0');
}

export function telegramLink(path, label, className = 'primary', glyph = '') {
  const content = glyph ? icon(glyph) + '<span>' + escapeHtml(label) + '</span>' + icon('external', 'end') : escapeHtml(label);
  return '<a class="' + className + '" href="' + escapeHtml(path) + '" target="_blank" rel="noopener noreferrer" data-telegram>' + content + '</a>';
}
export function row(page, glyph, label, detail = '') {
  return '<button class="line" data-page="' + page + '">' + icon(glyph) + '<span>' + escapeHtml(label)
    + (detail ? '<small>' + escapeHtml(detail) + '</small>' : '') + '</span>' + icon('chevron', 'end') + '</button>';
}
export function fact(label, value) {
  return '<div class="line"><span>' + escapeHtml(label) + '</span><span>' + escapeHtml(value) + '</span></div>';
}
export function empty(glyph, title, detail) {
  return '<section class="empty"><span class="empty-icon">' + icon(glyph) + '</span><h2>' + escapeHtml(title)
    + '</h2><p>' + escapeHtml(detail) + '</p></section>';
}
export const introModels = (() => {
  try { return JSON.parse(decodeURIComponent(document.documentElement.dataset.introModels || '[]')); }
  catch { return []; }
})();
export function paletteStyle(colors) {
  if (!Array.isArray(colors) || colors.length !== 3 ||
      !colors.every(color => typeof color === 'string' && /^#[\da-f]{6}$/i.test(color.trim()))) return '';
  const [a, b, c] = colors.map(color => color.trim().toLowerCase());
  return `--wash-a:${a};--wash-b:${b};--wash-c:${c}`;
}
export const originalPaletteStyle = paletteStyle((document.documentElement.dataset.originalPalette || '').split(',')) ||
  paletteStyle(['#c98345', '#fed3a7', '#402b1e']);
export function standURL(model) {
  return /^stands\/\d+-[0-9a-f]{10}\.svg$/.test(model?.stand || '')
    ? mediaURL('contest/' + model.stand) : mediaURL('puzzle-ui.webp');
}
export function placementStyle(model) {
  const frame = model?.placement;
  if (!frame || ![frame.x, frame.y, frame.size].every(v => Number.isFinite(v) && Math.abs(v) <= 100)) return '';
  return `--model-x:${frame.x}%;--model-y:${frame.y}%;--model-size:${frame.size}%`;
}
export function art(mode = 'original') {
  const model = mode.startsWith('intro-') && introModels[Number(mode.slice(-1))];
  const originalPoster = mediaURL('sticker-puzzle.webp');
  const poster = model?.poster ? mediaURL('contest/' + model.poster) : originalPoster;
  const home = mode === 'home';
  const tag = home ? 'button' : 'div';
  const control = home ? 'type="button" data-action="next-model"' : 'role="img"';
  return `<figure class="gift-preview" data-preview="${mode}" lang="${locale}"><${tag} class="art" data-art="${mode}" ${control} ${mode !== 'original' ? 'aria-describedby="model-credit"' : ''} aria-label="${home ? copy.nextConcept : copy.gift}">
    ${mode !== 'original' ? '<span class="figure-wash" aria-hidden="true" style="' + (paletteStyle(model?.palette) || originalPaletteStyle) + '"><span></span><span></span><span></span></span>' : ''}
    <span class="still-art" style="${placementStyle(model)}">
      ${model ? '<img class="stand" src="' + escapeHtml(standURL(model)) + '" alt="">' : ''}
      <img class="poster${model ? ' drawing' : ''}" src="${escapeHtml(poster)}" ${model ? 'data-fallback="' + escapeHtml(originalPoster) + '"' : ''} width="640" height="640" alt="" fetchpriority="high">
    </span>
    <div class="live-art" aria-hidden="true"><div class="motion"></div></div></${tag}>${mode === 'original' ? '' : '<figcaption class="model-credit" id="model-credit"></figcaption>'}</figure>`;
}
