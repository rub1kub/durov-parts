import { copy } from './i18n.js';
import { introModels, mediaURL, originalPaletteStyle, paletteStyle, placementStyle, standURL } from './ui.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const original = { id: 'original', animation: 'gift-animation.json' };
const saveData = () => navigator.connection?.saveData === true;
const canMove = () => !reduced.matches && !saveData();
let foreground = true, active, catalogRequest, deck = [], lastModel = '';
const safeAsset = value => typeof value === 'string' && /^(?:[\w.-]+\/)*[\w.-]+\.(?:json|tgs|webp|png)$/i.test(value) && !value.includes('..');
function contestURL(name) { return mediaURL('contest/' + name); }
function catalog() {
  if (!catalogRequest) catalogRequest = fetch(contestURL('catalog.json')).then(async response => {
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!Array.isArray(data.models)) throw new Error();
    return { models: data.models.filter(m => typeof m.id === 'string' && (safeAsset(m.animation) || safeAsset(m.poster))),
      onboarding: Array.isArray(data.onboarding) ? data.onboarding : [] };
  }).catch(() => { catalogRequest = null; return { models: [], onboarding: [] }; });
  return catalogRequest;
}
function shuffle(items) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
function nextChoice(item) {
  if (item.mode !== 'home') {
    const id = item.catalog?.onboarding[Number(item.mode.slice(-1)) + 1];
    return item.catalog?.models.find(m => m.id === id);
  }
  if (!deck.length && item.catalog?.models.length) {
    const models = item.catalog.models.filter(m => !item.failedIds.has(m.id));
    const animated = shuffle(models.filter(m => m.animation)), stills = shuffle(models.filter(m => !m.animation));
    while (animated.length || stills.length) deck.push(...animated.splice(0, 3), ...stills.splice(0, 1));
    if (deck.length > 1 && deck[0].id === lastModel) [deck[0], deck[1]] = [deck[1], deck[0]];
  }
  return deck[0];
}
function present(item) { return active === item && item.visible && foreground && !document.hidden; }
function closeLayer(layer) {
  if (layer) { layer.effect?.cancel(); layer.player?.destroy(); layer.node.remove(); }
}
function play(item) {
  const moving = canMove() && present(item);
  const playing = Boolean(item.current?.player && moving && !item.leaving);
  if (item.mode !== 'original') item.node.classList.toggle('wash-active', moving);
  item.node.classList.toggle('playing', playing);
  if (playing) item.current.player.play(); else item.current?.player?.pause();
  if (!moving) {
    item.current?.effect?.finish();
    item.leaving?.effect?.finish();
  }
  item.leaving?.player?.pause();
}
function setDisplayedModel(item, model) {
  item.node.dataset.model = model.id;
  if (item.mode !== 'original') {
    const wash = item.node.querySelector('.figure-wash');
    const style = model === original ? originalPaletteStyle : paletteStyle(model.palette);
    if (wash.getAttribute('style') !== style) wash.setAttribute('style', style);
  }
  const line = item.credit;
  if (!line) return;
  if (model === original) { line.textContent = item.mode === 'home' ? copy.conceptHint : ''; return; }
  const label = copy.contestConcept + (model.author ? ' · ' + model.author : '');
  let url;
  try { url = new URL(model.entry); } catch {}
  if (item.mode === 'home' && url?.protocol === 'https:') {
    let link = line.querySelector('a');
    if (!link) {
      link = document.createElement('a'); link.target = '_blank'; link.rel = 'noopener noreferrer'; line.replaceChildren(link);
    }
    link.href = url.href; link.textContent = label;
  } else line.textContent = label;
}
export function restoreOriginalPoster(image) {
  const frame = image.parentElement;
  const fallback = image.dataset.fallback;
  delete image.dataset.fallback;
  image.classList.remove('drawing');
  frame.querySelector('.stand')?.remove();
  image.src = fallback;
  if (active?.node === frame.parentElement && !active.current) setDisplayedModel(active, original);
}
async function animationData(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Object.assign(new Error(), { status: response.status });
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] === 31 && bytes[1] === 139) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const data = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(data.layers) || !(data.op > data.ip)) throw new Error();
  return data;
}
function resource(model) {
  const still = !canMove() || !model.animation;
  return { still: still && safeAsset(model.poster),
    url: model === original ? mediaURL(model.animation) : contestURL(still && safeAsset(model.poster) ? model.poster : model.animation) };
}
async function decodedImage(url) {
  const img = new Image();
  img.alt = ''; img.decoding = 'async'; img.src = url;
  await img.decode();
  return img;
}
function loadStand(model) {
  const image = decodedImage(standURL(model));
  return model.stand ? image.catch(() => decodedImage(standURL(original))) : image;
}
function loadResource(model, item) {
  const source = resource(model);
  if (item.prefetch?.url === source.url) return item.prefetch.promise;
  const artwork = source.still ? decodedImage(source.url).then(img => ({ img })) :
    animationData(source.url, item.controller.signal).then(data => ({ data }));
  return Promise.all([artwork, loadStand(model)]).then(([asset, stand]) => ({ ...asset, stand }));
}
function prefetch(item) {
  if (!present(item) || saveData() || item.changing || item.mode === 'original') return;
  const model = nextChoice(item);
  if (!model || model.id === item.current?.id) return;
  const { url } = resource(model);
  if (item.prefetch?.url === url) return;
  const promise = loadResource(model, item);
  item.prefetch = { url, promise };
  promise.catch(() => {});
}
function schedule(item) {
  clearTimeout(item.timer);
  if (!present(item) || item.mode !== 'home' || !canMove() || item.changing || item.failedNetwork || !item.catalog?.models.length) return;
  if (item.credit?.contains(document.activeElement)) return;
  item.timer = setTimeout(() => { if (present(item)) nextModel(true); }, 6000);
}
function resumeSelection(item) {
  if (!item.advanceOnReady || item.changing || item.advancing || !present(item)) return;
  item.advanceOnReady = false;
  queueMicrotask(() => { if (active === item) nextModel(); });
}
function makeLayer(item, model, stand) {
  const node = document.createElement('div');
  node.className = 'model-layer';
  node.style.cssText = placementStyle(model);
  stand.className = model === original ? 'stand puzzle' : 'stand';
  const drawing = document.createElement('div');
  drawing.className = 'drawing';
  node.append(stand, drawing);
  item.node.querySelector('.motion').append(node);
  return { id: model.id, node, drawing };
}
async function reveal(item, model, next) {
  const previous = item.current;
  const animate = previous && canMove() && typeof next.node.animate === 'function';
  item.leaving = animate ? previous : null;
  item.current = next;
  item.node.classList.add('has-model');
  next.node.classList.add('shown'); previous?.node.classList.remove('shown');
  setDisplayedModel(item, model); play(item);
  if (!animate) { closeLayer(previous); return; }
  item.node.classList.add('crossfading');
  const timing = { duration: 560, easing: 'cubic-bezier(.38,0,.22,1)' };
  previous.effect = previous.node.animate([
    { opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-2px) scale(.985)' },
  ], timing);
  next.effect = next.node.animate([
    { opacity: 0, transform: 'translateY(3px) scale(.982)' }, { opacity: 1, transform: 'none' },
  ], timing);
  await Promise.allSettled([previous.effect.finished, next.effect.finished]);
  next.effect = null;
  if (item.leaving === previous) {
    item.leaving = null; closeLayer(previous); item.node.classList.remove('crossfading'); play(item);
  }
}
async function show(item, model, automatic = false) {
  if (!present(item) || item.changing) return false;
  if (model === original && !canMove()) { setDisplayedModel(item, model); return true; }
  item.changing = true;
  clearTimeout(item.timer);
  let layer;
  try {
    const asset = await loadResource(model, item);
    if (!present(item)) return false;
    layer = makeLayer(item, model, asset.stand);
    if (asset.img) layer.drawing.append(asset.img);
    else {
      const { default: lottie } = await import('lottie-web/build/player/lottie_light.js');
      if (!present(item)) return false;
      layer.player = lottie.loadAnimation({ container: layer.drawing, animationData: asset.data, renderer: 'svg', loop: true, autoplay: false,
        rendererSettings: { preserveAspectRatio: 'xMidYMid meet', progressiveLoad: false } });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(reject, 6500);
        layer.player.addEventListener('DOMLoaded', () => { clearTimeout(timer); resolve(); });
        layer.player.addEventListener('data_failed', () => { clearTimeout(timer); reject(); });
      });
      if (!present(item)) return false;
      layer.player.goToAndStop(0, true);
    }
    if (automatic && item.credit?.contains(document.activeElement)) return false;
    const next = layer; layer = null;
    await reveal(item, model, next);
    item.failedNetwork = false;
    return true;
  } catch (error) {
    if (!item.controller.signal.aborted) {
      item.failedIds.add(model.id);
      item.failedNetwork = !navigator.onLine || error instanceof TypeError || error.status >= 500;
      if (model !== original && model.animation && safeAsset(model.poster) && canMove() && present(item)) {
        try {
          const [image, stand] = await Promise.all([decodedImage(contestURL(model.poster)), loadStand(model)]);
          if (present(item) && !(automatic && item.credit?.contains(document.activeElement))) {
            const next = makeLayer(item, model, stand);
            next.drawing.append(image); await reveal(item, model, next);
            item.failedNetwork = false;
            return true;
          }
        } catch {}
      }
    }
    return false;
  } finally {
    closeLayer(layer);
    item.changing = false;
    if (active === item) {
      schedule(item); if (!item.failedNetwork) prefetch(item);
      resumeSelection(item);
    }
  }
}
export async function nextModel(automatic = false) {
  const item = active;
  if (!item || item.mode !== 'home' || !foreground || document.hidden) return;
  if (item.advancing) { if (!automatic) item.advanceOnReady = true; return; }
  if (automatic && (item.changing || item.credit?.contains(document.activeElement))) return;
  if (item.visible === null) {
    // A keyboard activation can arrive before the observer reports this newly mounted button.
    const rect = item.node.getBoundingClientRect();
    if (rect.width && rect.height && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth) {
      item.visible = true;
      initial(item);
    }
  }
  if (!item.visible || item.changing) { item.advanceOnReady = true; return; }
  item.advancing = true;
  try {
    if (!item.catalog?.models.length) item.catalog = await catalog();
    if (!present(item)) return;
    const model = nextChoice(item);
    if (!model) return;
    deck.shift(); lastModel = model.id;
    const shown = await show(item, model, automatic);
    if (!shown && automatic && active === item && !item.failedIds.has(model.id)) deck.unshift(model);
  } finally { item.advancing = false; resumeSelection(item); }
}
async function initial(item) {
  if (item.started || !present(item)) return;
  item.started = true;
  if (item.mode === 'original') { await show(item, original); return; }
  if (item.mode.startsWith('intro-') && introModels.length === 3) {
    item.catalog = { models: introModels, onboarding: introModels.map(m => m.id) };
    await show(item, introModels[Number(item.mode.slice(-1))]);
    if (!present(item) && !item.current) item.started = false;
    return;
  }
  const loading = catalog();
  if (item.mode === 'home' && !item.current) await show(item, original);
  const data = await loading;
  if (active !== item) return;
  item.catalog = data;
  if (!present(item)) { item.started = false; return; }
  if (item.mode !== 'home') {
    const id = data.onboarding[Number(item.mode.slice(-1))];
    await show(item, data.models.find(m => m.id === id) || original);
  }
  prefetch(item); schedule(item);
}
function sync() {
  const item = active;
  if (!item) return;
  play(item); clearTimeout(item.timer);
  if (present(item)) { initial(item); resumeSelection(item); schedule(item); }
}
export function mountArt(node) {
  if (active?.node === node) return;
  if (active) {
    clearTimeout(active.timer); active.controller.abort(); active.observer?.disconnect();
    active.node.classList.remove('crossfading');
    closeLayer(active.current); closeLayer(active.leaving); active.leaving = null; active = null;
  }
  if (!node) return;
  const item = { node, mode: node.dataset.art, credit: node.closest('figure').querySelector('figcaption'),
    visible: null, controller: new AbortController(), failedIds: new Set() };
  active = item;
  if (item.mode === 'home' && item.credit) {
    item.credit.addEventListener('focusin', () => clearTimeout(item.timer), { signal: item.controller.signal });
    item.credit.addEventListener('focusout', () => queueMicrotask(() => schedule(item)), { signal: item.controller.signal });
  }
  setDisplayedModel(item, item.mode.startsWith('intro-') && introModels[Number(item.mode.slice(-1))] || original);
  if ('IntersectionObserver' in window) {
    item.observer = new IntersectionObserver(([entry]) => {
      if (active === item) { item.visible = entry.isIntersecting; sync(); }
    });
    item.observer.observe(node);
  } else { item.visible = true; sync(); }
}
export function setForeground(value) { if (foreground !== value) { foreground = value; sync(); } }
function motionChange() {
  const item = active;
  if (item) {
    const node = item.node;
    mountArt(null); node.classList.remove('playing','has-model','wash-active'); mountArt(node);
  }
}
if (reduced.addEventListener) reduced.addEventListener('change', motionChange);
else reduced.addListener(motionChange);
navigator.connection?.addEventListener?.('change', motionChange);
window.addEventListener('online', () => { if (active) { active.failedNetwork = false; sync(); } });
document.addEventListener('visibilitychange', sync);
