import {attachCardRotation, showCardImage} from './card-stage.js';

export function mountLaunchGallery(gallery, tg, ru, signal) {
  const numbers = gallery.dataset.prints.split(',').map(Number);
  const url = index => gallery.dataset.cardRoot + 'part-' + String(numbers[index]).padStart(4,'0') + '.webp';
  const wrap = index => (index + numbers.length) % numbers.length;
  const stage = gallery.querySelector('.card-stage'), face = stage.querySelector('[data-card-face]');
  const number = gallery.querySelector('[data-print-title]');
  const hint = gallery.querySelector('#launch-card-hint'), gestureHint = hint.textContent;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const options = {signal};
  let index = 0, requested = 0, revision = 0, timer, manual = false, visible = true;
  const rotation = attachCardRotation(stage, signal, stopAutoplay);
  const animate = () => !motion.matches && !navigator.connection?.saveData;
  function schedule() {
    clearTimeout(timer);
    const playing = !signal.aborted && visible && !document.hidden && !manual && animate();
    gallery.classList.toggle('cards-moving', playing);
    if (playing) timer = setTimeout(() => change(1), 6500);
  }
  function stopAutoplay() { manual = true; schedule(); }
  function label() {
    const part = 'Part #' + numbers[index];
    number.textContent = part;
    stage.querySelector('[data-back-number]').textContent = part;
    stage.setAttribute('aria-label', part + (ru ? ' · Показать следующую NFT' : ' · Show next NFT'));
  }
  async function change(step) {
    const current = ++revision;
    requested = wrap(requested + step);
    const next = requested, img = new Image();
    img.alt = ''; img.draggable = false; img.decoding = 'async'; img.width = img.height = 576; img.src = url(next);
    const shown = await showCardImage(face, numbers[next], img, animate());
    if (signal.aborted || current !== revision) return;
    if (shown) {
      index = next;
      rotation.faceForward();
      label();
      hint.textContent = gestureHint;
    } else {
      requested = index;
      hint.textContent = ru ? 'Карточка не загрузилась. Попробуйте ещё раз.' : 'Couldn’t load the card. Try again.';
    }
    schedule();
  }
  gallery.addEventListener('click', event => {
    const control = event.target.closest('[data-shift]');
    if (control) { stopAutoplay(); void change(Number(control.dataset.shift)); }
  }, options);
  gallery.addEventListener('keydown', stopAutoplay, options);
  gallery.addEventListener('focusin', stopAutoplay, options);
  document.addEventListener('visibilitychange', schedule, options);
  motion.addEventListener?.('change', schedule, options);
  let observer;
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; schedule(); });
    observer.observe(gallery);
  }
  const ownsSwipes = tg?.isVersionAtLeast?.('7.7') && tg.disableVerticalSwipes && tg.isVerticalSwipesEnabled !== false;
  if (ownsSwipes) tg.disableVerticalSwipes();
  signal.addEventListener('abort', () => {
    clearTimeout(timer); observer?.disconnect();
    if (ownsSwipes) tg.enableVerticalSwipes?.();
  }, {once:true});
  label(); schedule();
}
