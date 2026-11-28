import { attachCardRotation, cardFaces, showCardImage } from './card-stage.js';
import { copy, format } from './i18n.js';
import { icon, mediaURL } from './ui.js';

const total = 1000;
export const firstCard = 749;
const wrap = n => ((n - 1) % total + total) % total + 1;
export const cardURL = n => mediaURL('cards/part-' + String(n).padStart(4, '0') + '.webp');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const canAnimate = () => !motion.matches && !navigator.connection?.saveData;
let active, foreground = true;
export const currentCard = () => active?.requested || firstCard;

export function cardSamples(center = firstCard) {
  const sides = [417,311,328].filter(n => n !== center);
  return '<span class="card-samples" aria-hidden="true">' +
    [sides[0],sides[1],center].map((n,i) => '<img class="sample-' + i + '" src="' + cardURL(n) +
      '" width="576" height="576" alt="" draggable="false" decoding="async">').join('') + '</span>';
}

export function homeCardStage() {
  return '<figure class="floating-preview" aria-hidden="true"><button class="card-stage" type="button" data-action="next-card" tabindex="-1">' +
    cardFaces() + '</button>' +
    '<figcaption>' + copy.designPreview + '</figcaption></figure>';
}

export function collectionFan() {
  const prints = [328, firstCard, 414].map(n => '<img src="' + cardURL(n) + '" alt="" width="576" height="576" decoding="async">').join('');
  return '<button type="button" class="market-collection" data-action="browse-cards" aria-label="' + copy.browseCards + '">' +
    '<span class="market-fan" aria-hidden="true">' + prints + '</span><span class="collection-caption"><span><strong>Durov Figurine Puzzle</strong>' +
    '<small>' + copy.editionSize + '</small></span><span class="collection-arrow">' + icon('chevron') + '</span></span></button>';
}

function prepare(n) {
  const img = new Image();
  img.alt = ''; img.width = img.height = 576; img.decoding = 'async';
  img.src = cardURL(n);
  return img;
}

const display = (face, n, img = prepare(n)) => showCardImage(face, n, img, canAnimate());

const visible = item => foreground && !document.hidden && item.visible && item.hero.isConnected;
const nextNumber = n => wrap(n + 613);
function schedule(item) {
  clearTimeout(item.timer);
  const playing = item.shown && visible(item) && canAnimate() && !item.rotation.held && !item.stage.matches(':focus-visible');
  item.hero.classList.toggle('cards-moving', playing);
  if (!playing || item.loading) return;
  const n = nextNumber(item.n);
  if (item.warm?.n !== n) item.warm = { n, img:prepare(n) };
  item.timer = setTimeout(() => showHome(item, n), 4800);
}

async function showHome(item, n) {
  if (active !== item) return;
  const revision = ++item.revision;
  item.requested = n;
  item.loading = true; clearTimeout(item.timer);
  const shown = await display(item.face, n, item.warm?.n === n ? item.warm.img : undefined);
  if (active !== item || revision !== item.revision) return;
  item.loading = false; item.n = n; item.warm = null;
  if (shown) {
    item.rotation.faceForward();
    const print = item.face.lastElementChild;
    const pixel = item.pixel ??= document.createElement('canvas').getContext('2d', {willReadFrequently:true});
    if (pixel && print) {
      pixel.drawImage(print, print.naturalWidth - 12, 15, 1, 1, 0, 0, 1, 1);
      const [r,g,b] = pixel.getImageData(0,0,1,1).data;
      const dark = channel => Math.round(22 + channel * .29);
      item.stage.style.setProperty('--back-ink', 'rgb(' + [r,g,b].map(dark).join(' ') + ')');
      item.stage.style.setProperty('--foil-angle', (30 + n % 100) + 'deg');
    }
    if (!item.shown) {
      item.shown = true;
      item.hero.classList.add('show-cards');
      const gift = item.hero.querySelector('.gift-preview');
      gift.setAttribute('aria-hidden','true'); gift.inert = true;
      item.stage.closest('figure').removeAttribute('aria-hidden'); item.stage.tabIndex = 0;
      item.onShow();
    }
    item.stage.querySelector('[data-back-number]').textContent = 'Part #' + n;
    item.stage.setAttribute('aria-label', format(copy.nextCard, {number:n}));
    schedule(item);
  } else if (visible(item) && canAnimate()) {
    // If offline, wait for a new interaction or the browser's online event.
    if (navigator.onLine && !item.retried) {
      item.retried = true; item.timer = setTimeout(() => showHome(item, nextNumber(n)), 1600);
    }
  }
  if (shown) item.retried = false;
}

export function startHomeCards(hero, onShow, advance = false) {
  if (!hero) return;
  if (active?.hero === hero) {
    if (advance || (!active.shown && !active.loading)) showHome(active, nextNumber(active.requested));
    return;
  }
  stopHomeCards();
  const item = {hero, stage:hero.querySelector('.card-stage'), face:hero.querySelector('[data-card-face]'), n:firstCard, requested:firstCard, revision:0,
    visible:true, shown:false, loading:false, onShow, events:new AbortController()};
  active = item;
  item.rotation = attachCardRotation(item.stage, item.events.signal, () => schedule(item));
  if ('IntersectionObserver' in window) {
    item.observer = new IntersectionObserver(([entry]) => {
      if (active === item) { item.visible = entry.isIntersecting; schedule(item); }
    });
    item.observer.observe(hero);
  }
  for (const event of ['focus','blur']) item.stage.addEventListener(event, () => queueMicrotask(() => {
    if (active === item) schedule(item);
  }), {signal:item.events.signal});
  showHome(item, firstCard);
}
export function nextHomeCard() { if (active && visible(active)) showHome(active, nextNumber(active.requested)); }
export function stopHomeCards() {
  if (!active) return;
  clearTimeout(active.timer); active.events.abort(); active.observer?.disconnect(); active = null;
}
export function setCardsForeground(value) {
  if (foreground === value) return;
  foreground = value;
  if (active) schedule(active);
}
const onPreference = () => { if (active) schedule(active); };
if (motion.addEventListener) motion.addEventListener('change',onPreference);
else motion.addListener(onPreference);
navigator.connection?.addEventListener?.('change',onPreference);
window.addEventListener('online', () => { if (active && visible(active)) nextHomeCard(); });

export function galleryMarkup(){
  return '<div class="card-gallery"><div class="gallery-print" data-card-face role="img"></div><div class="gallery-controls">' +
    '<button class="gallery-step" data-action="previous-print" aria-label="' + copy.previousCard + '">' + icon('chevron') + '</button>' +
    '<label>Part #<input id="gallery-number" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" value="' + firstCard + '" aria-label="' + copy.cardNumber + '"></label>' +
    '<button class="gallery-step" data-action="next-print" aria-label="' + copy.nextPrint + '">' + icon('chevron') + '</button></div>' +
    '<p class="note" role="status" data-gallery-status></p></div>';
}
export async function selectPrint(gallery, n) {
  if (!gallery || !Number.isInteger(n) || n < 1 || n > total) return;
  const face = gallery.querySelector('[data-card-face]'), input = gallery.querySelector('input');
  gallery.dataset.selected = String(n); input.value = String(n);
  const status = gallery.querySelector('[data-gallery-status]'); status.textContent = '';
  const ok = await display(face, n);
  if (!gallery.isConnected || gallery.dataset.selected !== String(n)) return;
  if (ok) face.setAttribute('aria-label', 'Part #' + n + ' · Durov Figurine Puzzle');
  else {
    if (face.dataset.number) input.value = gallery.dataset.selected = face.dataset.number;
    status.textContent = copy.cardLoadError;
  }
}
export const stepPrint = (gallery, delta) => gallery && selectPrint(gallery, wrap(Number(gallery.dataset.selected || firstCard) + delta));
