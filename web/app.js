import { walletAddress } from './address.js';
import { botEntry, expectedNetwork, followMiniAppLink, openTelegramViewport, pilot, pilotRedirect } from './environment.js';
import { awaitingChain, batchHint, canOrder, clearDraft, finished, markBatch, nextBatch, orderDraft, quoteKey, reviewedPayment, signable } from './orders.js';
import { nftExplorer } from './tonscan.js';
import { attachCardRotation } from './card-stage.js';
import { cachedWithdrawal, canWithdraw, clearWithdrawal, newWithdrawal, pendingWithdrawal, reconcileWithdrawal, rewardScope, validWithdrawal, withdrawAmounts, withdrawalTerms } from './rewards.js';
import { preference, setPreference } from './storage.js';
import { withSignatureLock } from './transaction.js';
import { collectionImage, newTrade, nftImage, pricePreview, reconcileMarket, tradeActions } from './market.js';
import { newVoting, votingActions } from './voting.js';
import { copy, format, inTelegram, locale, setLanguage } from './i18n.js';
import { request, useSession } from './api.js';
import { availableUnits, pages, partPager, primarySoldOut, stockMarkup, tabs } from './screens.js';
import { escapeHtml as esc, fact, icon, marketOpen, nanoAmount, number, partNumber, percent, quantity, remember, shortAddress, stored } from './ui.js';
import { appVersion, applyUpdate, checkVersion, clearOldAssets, completedIntro, completeIntro } from './version.js';
import { mountArt, nextModel, restoreOriginalPoster, setForeground as setArtForeground } from './motion.js';
import { currentCard, firstCard, galleryMarkup, nextHomeCard, selectPrint, setCardsForeground, startHomeCards, stepPrint, stopHomeCards } from './card-preview.js';

const tg = window.Telegram?.WebApp;
const supports = version => Boolean(inTelegram && tg.isVersionAtLeast?.(version));
const view = document.querySelector('#view');
const nav = document.querySelector('#tabs');
const introNav = document.querySelector('#intro-nav');
const help = document.querySelector('#gift-help');
const tabMemory = new Map();
const sheet = document.querySelector('#sheet');
const toast = document.querySelector('#toast');
const profilePages = ['profile', 'voting', 'parts', 'invite', 'settings', 'chat', 'orders', 'order'];
const params = new URLSearchParams(location.search);
const requestedTab = Object.hasOwn(tabs, params.get('tab')) ? params.get('tab') : 'home';
const requestedView = params.get('view');
const allowed = page => Object.hasOwn(pages, page) && (!pilot || page !== 'chat');
const afterWelcome = allowed(requestedView) && requestedView !== 'intro' ? requestedView : requestedTab;
const openedFromCountdown = document.getElementById('launch-entry')?.dataset.opening === 'true';
const storefrontClosed = !pilot && document.documentElement.dataset.storefrontClosed === 'true';
if (openedFromCountdown) completeIntro();
let welcomed = storefrontClosed || completedIntro();
const destination = { page: storefrontClosed && afterWelcome==='checkout'?'home':afterWelcome, parents: [], sheet: null, orderId: params.get('order') };
const saved = Number(stored('share', '1'));
const botName = document.documentElement.dataset.bot;
const state = {
  bot: 'https://t.me/' + botName, telegramEntry: botEntry(botName),
  release: null, releaseError: false, profile: null, photo: '',
  storefrontClosed,
  auth: tg?.initData ? 'loading' : 'guest', authError: '', busy: '', walletStatus: '',
  writeAccess: !pilot && supports('6.9') && typeof tg.requestWriteAccess === 'function' && !tg.initDataUnsafe?.user?.allows_write_to_pm ? 'available' : '',
  introStep: 0, quantityText: String(Number.isSafeInteger(saved) && saved >= 1 && saved <= 1000 ? saved : 1),
  orders: [], ordersLoaded: false, ordersError: '', orderId: '', retryBatch: '', needsWallet: false, receiptCard: null,
  withdrawal: newWithdrawal(), vibration: preference('vibration', '1') !== '0',
  market: { page: 0, ownPage:0, mine:requestedTab==='market' && params.get('section')==='mine', data: null, error: '' }, trade: newTrade(), voting: newVoting(), checkoutError: '',
  ranking: { pages: new Map(), page: 0, loading: false, error: '' },
};
let route = restoredRoute(history.state);
const launchRoute = route;
let appActive = tg?.isActive !== false;
let walletModule, connectController, walletModal = false;
let referralQuoteTimer;
let toastTimer, authVersion = 0, profileVersion = 0, releaseVersion = 0, rankingVersion = 0, ordersVersion = 0;
let lastBody = '', lastPage = '', lastSheet = '', lastStock = '';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let sheetAnimation, closingSheet = false, cardOwnsSwipes = false, receiptRotation;
let lastPanel = '';
let lastReleaseRequest = 0;
const votingPage = page => ['intro','terms','profile','voting'].includes(page);
const readyForUpdate = () => appActive && !document.hidden && !state.busy && !walletModal;
const votes = votingActions(state, { api, render, runAction, visible: () => votingPage(route.page) });
const trade = tradeActions(state, { api, render, runAction, loadMarket, refreshProfile, visible: () => route.page === 'market' });
let marketVersion = 0;
function setForeground(value) {
  const cards = Boolean(view.querySelector('.purchase-visual.show-cards, [data-receipt-card]'));
  setArtForeground(value && !cards);
  setCardsForeground(value);
  if (supports('7.7') && tg.disableVerticalSwipes && tg.enableVerticalSwipes) {
    if (value && cards && !cardOwnsSwipes && tg.isVerticalSwipesEnabled !== false) {
      tg.disableVerticalSwipes();
      cardOwnsSwipes = true;
    } else if ((!value || !cards) && cardOwnsSwipes) {
      tg.enableVerticalSwipes();
      cardOwnsSwipes = false;
    }
  }
}
function previewQuantity(advance = false) {
  startHomeCards(view.querySelector('.purchase-visual'), () => setForeground(appActive && !document.hidden && !sheet.open && !walletModal), advance);
}
function syncQuantityViewport() {
  const root=document.documentElement, height=window.visualViewport?.height;
  const keyboard=document.activeElement?.id === 'quantity' && height > 0 && root.clientHeight - height > 130;
  root.classList.toggle('quantity-keyboard',Boolean(keyboard));
  if (keyboard) root.style.setProperty('--quantity-viewport', Math.round(height) + 'px');
  else root.style.removeProperty('--quantity-viewport');
}
window.visualViewport?.addEventListener('resize', syncQuantityViewport);
const isPrivate = (path, body) => !['release','session'].includes(path) && !(path === 'voting' && body === undefined) && !path.startsWith('holders?') && !path.startsWith('market?');
function announce(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toastTimer = setTimeout(() => { toast.textContent = ''; }, 4200);
}
async function api(path, body) {
  try { return await request(path, body); }
  catch (error) {
    if (error.status === 401 && isPrivate(path, body)) {
      useSession('');
      profileVersion++;
      state.profile = null;
      state.photo = '';
      ordersVersion++;
      state.orders = [];
      state.ordersLoaded = false;
      state.auth = 'error';
      state.authError = error.message;
      render();
    }
    throw error;
  }
}

function resumeTarget(candidate) {
  if (!candidate || !allowed(candidate.page) || candidate.page === 'intro') return destination;
  return { page: candidate.page, orderId: candidate.orderId || null, parents: [], sheet: null };
}
function restoredRoute(entry) {
  const old = entry?.dp;
  const current = entry?.dpVersion === appVersion;
  const valid = old && allowed(old.page) && Array.isArray(old.parents);
  if (!welcomed) {
    if (current && valid && old.page === 'intro') return old;
    return { page: 'intro', step: 0, parents: [], sheet: null, resume: resumeTarget(valid && old.page === 'intro' ? old.resume : valid && old) };
  }
  if (current && valid && (old.page !== 'intro' || old.replay)) return old;
  return resumeTarget(valid && old.page === 'intro' ? old.resume : valid && old);
}
function routeURL(route) {
  const next = route.page === 'intro' ? resumeTarget(route.resume) : route;
  const url = new URL(location.href);
  url.searchParams.delete('_dpv');
  url.searchParams.delete('view');
  url.searchParams.delete('tab');
  url.searchParams.delete('order');
  if (['order','purchase'].includes(next.page) && next.orderId) url.searchParams.set('order', next.orderId);
  if (next.page !== 'home' && Object.hasOwn(tabs, next.page)) url.searchParams.set('tab', next.page);
  else if (!['home', 'intro'].includes(next.page)) url.searchParams.set('view', next.page);
  return url;
}
function saveRoute(next, replace = false) {
  if (route.page === 'purchase' && next.page !== 'purchase' &&
      stored('purchase.resume','') === route.orderId) remember('purchase.resume','');
  route = next;
  history[replace ? 'replaceState' : 'pushState']({ ...history.state, dpVersion: appVersion, dp: next }, '', routeURL(next));
  render();
}
function parentOf(page) {
  if (!welcomed) return 'intro';
  return profilePages.includes(page) || page === 'privacy' ? 'profile' : 'home';
}
function tabForPage() {
  const path = [...route.parents, route.page];
  return path.reverse().find(page => Object.hasOwn(tabs, page)) || parentOf(route.page);
}
function feedback(selection = false) {
  if (!state.vibration || !supports('6.1')) return;
  try {
    if (selection) tg.HapticFeedback?.selectionChanged();
    else tg.HapticFeedback?.impactOccurred('light');
  } catch {}
}
function switchTab(tab) {
  const current = tabForPage();
  if (current === tab && route.page === tab && !route.sheet) return;
  tabMemory.set(current, { ...route, sheet: null, scroll: window.scrollY });
  const saved = current === tab ? null : tabMemory.get(tab);
  const next = saved ? { ...saved, restored: true } : { page: tab, parents: [], sheet: null };
  feedback(true);
  saveRoute(next);
  if (saved) window.scrollTo(0, saved.scroll || 0);
  if (next.page === 'holders' && !state.ranking.pages.has(state.ranking.page)) loadHolders(state.ranking.page);
  if (next.page === 'market') loadMarket(state.market.page);
  if (votingPage(next.page)) votes.load();
  if (['orders','order','purchase'].includes(next.page)) loadOrders();
}
function hasBack() {
  return !!(route.sheet || (route.page === 'market' && (state.trade.edit || state.trade.quote || state.withdrawal.quote)) || (route.page === 'intro' && (state.introStep > 0 || route.replay)) || route.parents.length || (!Object.hasOwn(tabs, route.page) && route.page !== 'intro'));
}
function syncNativeBack() {
  if (supports('6.1')) {
    if (hasBack() || walletModal) tg.BackButton.show();
    else tg.BackButton.hide();
  }
}
function back() {
  if (closingSheet) return;
  if (walletModule?.closeWalletModal()) return;
  if (route.sheet) { history.back(); return; }
  if (route.page === 'market' && (state.trade.edit || state.trade.quote) && !state.busy) { closeMarketForm(); return; }
  if (route.page === 'voting' && state.voting.quote && !state.busy) { state.voting.quote = null; state.voting.consent = false; render(); return; }
  if (withdrawalSource() && state.withdrawal.quote && !state.busy) { clearWithdrawal(state); render(); return; }
  if (route.page === 'intro' && state.introStep > 0) stepTo(state.introStep - 1);
  else if (route.page === 'intro' && route.replay) history.back();
  else if (!route.sheet && route.restored && route.parents.length) {
    const parents = route.parents.slice(0, -1);
    saveRoute({ page: route.parents.at(-1), parents, sheet: null, restored: true }, true);
  } else if (route.sheet || route.parents.length) history.back();
  else if (hasBack()) saveRoute({ page: parentOf(route.page), parents: [], sheet: null }, true);
}
function go(page, tab = false, orderId = null) {
  if (!allowed(page) || (!route.sheet && page === route.page && route.orderId === orderId)) return;
  const parents = tab ? [] : [...route.parents, route.page];
  saveRoute({ page, parents, sheet: null, orderId });
  if (['orders','order','purchase'].includes(page)) loadOrders();
  if (page === 'holders') loadHolders(0);
  if (page === 'market') loadMarket(state.market.page);
  if (votingPage(page)) votes.load();
}
function overlay(kind, id) {
  saveRoute({ ...route, sheet: { kind, id } }, !!route.sheet);
}
window.addEventListener('popstate', event => {
  welcomed = completedIntro();
  saveRoute(restoredRoute(event.state), true);
  checkVersion(readyForUpdate);
  if (route.page === 'holders' && !state.ranking.pages.get(state.ranking.page)) loadHolders(state.ranking.page);
  if (route.page === 'market') loadMarket(state.market.page);
  if (votingPage(route.page)) votes.load();
});
sheet.addEventListener('cancel', event => { event.preventDefault(); back(); });
sheet.addEventListener('click', event => {
  if (event.target !== sheet) return;
  const rect = sheet.getBoundingClientRect();
  if (event.clientY < rect.top || event.clientX < rect.left || event.clientX > rect.right || event.clientY > rect.bottom) back();
});

function renderSheet() {
  const item = route.sheet;
  const part = item?.kind === 'part' ? state.profile?.parts.find(part => part.idx === item.id) : null;
  const canPage = part && state.profile.parts.length > 1;
  const escrow = part && (state.profile.market?.lots.some(l=>l.index===part.idx) ||
    state.profile.market?.transfers.some(t=>t.index===part.idx && ['selling','returning'].includes(t.status)));
  const canSell = part && !state.releaseError && marketOpen(state.release);
  const key = locale + JSON.stringify([item,part?.address,canPage,escrow,canSell]);
  if (key === lastSheet) return;
  lastSheet = key;
  if (!item) {
    if (sheet.open) animateSheet(false);
    return;
  }
  let title, content;
  if (item.kind === 'card-gallery') {
    title = copy.cardDesigns; content = galleryMarkup();
  } else if (item.kind === 'collection') {
    title = 'Durov Parts';
    content = '<img class="nft-sheet-cover" src="'+collectionImage()+'" width="240" height="240" alt=""><p class="section-copy">' + copy.collectionStory + '</p>' +
      (pilot ? '<p class="note">' + copy.testTerms + '</p>' : '');
  } else if (item.kind === 'part') {
    if (!part || !state.profile?.indexedAt) {
      if (state.auth === 'loading') { lastSheet = ''; return; }
      back(); return;
    }
    title = 'Part #' + partNumber(part.idx);
    const explorer = nftExplorer(part.address,expectedNetwork);
    const tradeAction = escrow ? '<button class="primary" data-action="market-mine">'+copy.myListings+'</button>' :
      canSell ? '<button class="primary" data-sell-part="'+part.idx+'">'+copy.sell+'</button>' : '';
    content = '<img class="nft-sheet-cover" data-owned-print src="' + nftImage(state,part.idx) + '" width="576" height="576" alt="'+esc(title)+'" draggable="false">' +
      (canPage ? partPager(title,'owned') : '') + '<div class="details">' + fact(copy.original, copy.gift) + fact(copy.share, copy.onePercent) + fact(copy.nftAddress, shortAddress(part.address)) + '</div>' +
      '<div class="nft-sheet-actions">' + tradeAction +
      (explorer ? `<a class="secondary" href="${esc(explorer)}" target="_blank" rel="noopener noreferrer">${copy.explorer}</a>` : '') + '</div>';
  } else { back(); return; }
  document.querySelector('#sheet-title').textContent = title;
  document.querySelector('#sheet-content').innerHTML = content;
  if (item.kind === 'card-gallery') selectPrint(sheet.querySelector('.card-gallery'), item.id || firstCard);
  if (!sheet.open || closingSheet) {
    if (!sheet.open) {
      sheet.showModal();
      document.querySelector('#sheet-title').focus({preventScroll:true});
    }
    animateSheet(true);
  } else transition(document.querySelector('#sheet-content'));
}

function animateSheet(open) {
  const current = getComputedStyle(sheet).transform;
  const offset = matchMedia('(min-width: 600px)').matches ? 'translateY(20px) scale(.975)' : 'translateY(calc(100% + 12px))';
  const from = sheetAnimation ? current : open ? offset : 'none';
  sheetAnimation?.cancel(); sheetAnimation = null;
  closingSheet = !open;
  sheet.dataset.visible = String(open);
  function finish() {
    if (open) return;
    closingSheet = false; sheet.close();
    setForeground(appActive && !document.hidden && !walletModal);
    syncNativeBack();
  }
  if (reduceMotion.matches || !sheet.animate) { finish(); return; }
  const effect = sheet.animate([{transform:from},{transform:open ? 'none' : offset}], {
    duration:open ? 310 : 220, easing:open ? 'cubic-bezier(.2,.8,.22,1)' : 'cubic-bezier(.4,0,.8,.4)', fill:'both'
  });
  sheetAnimation = effect;
  effect.onfinish = () => {
    if (sheetAnimation !== effect) return;
    finish(); sheetAnimation = null; effect.cancel();
  };
}

function transition(node) {
  if (node?.animate && !reduceMotion.matches)
    node.animate([{ opacity: .7, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 155, easing: 'ease-out' });
}

function stepOwned(delta) {
  const parts = state.profile?.parts ?? [], idx = parts.findIndex(part => part.idx === route.sheet?.id);
  if (parts.length < 2 || idx < 0) return;
  const action = document.activeElement?.dataset.action;
  const next = parts[(idx + delta + parts.length) % parts.length];
  saveRoute({...route,sheet:{kind:'part',id:next.idx}},true);
  if (['previous-owned','next-owned'].includes(action)) sheet.querySelector('[data-action="'+action+'"]')?.focus({preventScroll:true});
}

function stepReceipt(delta) {
  const prints = currentOrder()?.issuedParts;
  if (!prints?.length) return;
  const idx = Math.max(0,prints.findIndex(part => part.index === state.receiptCard));
  const action = document.activeElement?.dataset.action;
  state.receiptCard=prints[(idx + delta + prints.length) % prints.length].index;
  render();
  if (['previous-receipt','next-receipt'].includes(action)) view.querySelector('[data-action="'+action+'"]')?.focus({preventScroll:true});
}

function celebratePurchase() {
  const receipt = view.querySelector('[data-receipt]');
  if (!receipt || !appActive || document.hidden) return;
  if (stored('purchase.resume','') === receipt.dataset.receipt) remember('purchase.resume','');
  const key = 'celebrated.' + receipt.dataset.receipt;
  if (stored(key,'')) return;
  remember(key,'1');
  if (state.vibration && supports('6.1')) tg.HapticFeedback?.notificationOccurred('success');
  if (reduceMotion.matches) return;
  const burst = document.createElement('div');
  burst.className = 'receipt-confetti';
  burst.setAttribute('aria-hidden','true');
  for (let i=0;i<32;i++) {
    const piece = document.createElement('i');
    piece.style.setProperty('--dx', ((i*79)%301-150)+'px');
    piece.style.setProperty('--dy', (75+(i*47)%245)+'px');
    piece.style.setProperty('--twist', ((i*91)%640-320)+'deg');
    piece.style.setProperty('--delay', (i%7)*28+'ms');
    burst.append(piece);
  }
  receipt.append(burst);
  setTimeout(()=>burst.remove(),1800);
}

function updateMarketPanel(html, switching) {
  const market = view.querySelector('.market-view');
  const controls = market?.querySelector('.market-switch');
  if (!controls) return false;
  const template = document.createElement('template');
  template.innerHTML = html;
  const next = template.content.querySelector('.market-view');
  const nextControls = next?.querySelector('.market-switch');
  if (!nextControls || nextControls.textContent !== controls.textContent ||
      next.previousElementSibling?.outerHTML !== market.previousElementSibling?.outerHTML ||
      next.nextElementSibling?.outerHTML !== market.nextElementSibling?.outerHTML) return false;
  for (const button of controls.children) {
    const selected = nextControls.querySelector('[data-action="' + button.dataset.action + '"]').getAttribute('aria-pressed');
    button.setAttribute('aria-pressed', selected);
  }
  const current = market.querySelector('.market-body:not(.market-out)');
  const incoming = next.querySelector('.market-body');
  if (!switching) {
    if (current.innerHTML !== incoming.innerHTML) current.replaceChildren(...incoming.childNodes);
    return true;
  }
  market.querySelector('.market-out')?.remove();
  current.replaceWith(incoming);
  if (reduceMotion.matches || !incoming.animate) return true;
  current.inert = true;
  current.setAttribute('aria-hidden','true');
  current.classList.add('market-out');
  for (const node of current.querySelectorAll('[id]')) node.removeAttribute('id');
  incoming.after(current);
  const timing = {duration:170,easing:'ease-in-out'};
  incoming.animate([{opacity:0},{opacity:1}],timing);
  current.animate([{opacity:1},{opacity:0}],timing).finished.then(() => current.remove(), () => current.remove());
  return true;
}
function syncShare(interactive = false) {
  const input = view.querySelector('#quantity');
  if (!input) return;
  const count = quantity(input.value), max = availableUnits(state.release);
  const valid = count !== null && count >= 1 && count <= max;
  const estimate = view.querySelector('#estimate');
  const text = valid ? format(copy.shareOutput, { share: percent(count) }) : '—';
  if (estimate.textContent !== text) { estimate.textContent = text; if (interactive) transition(estimate); }
  view.querySelector('#quantity-error').textContent = valid || !max ? '' : format(copy.integerRange, { max: number(max) });
  input.disabled = max === 0;
  input.setAttribute('aria-invalid', String(!valid && max > 0));
  for (const step of view.querySelectorAll('[data-step]')) step.disabled = !valid || (Number(step.dataset.step) > 0 ? count >= max : count <= 1);
  const buy = view.querySelector('[data-action="buy"]');
  buy.disabled = !valid || Boolean(state.busy);
  const offer = state.release?.offerPriceNano;
  const total = valid && typeof offer === 'string' && /^[1-9]\d{0,35}$/.test(offer) ? nanoAmount(BigInt(offer) * BigInt(count)) + ' TON' : '';
  const label = max === 0 ? copy.soldOut : total ? copy.buy + ' · ' + total : copy.buy;
  if (buy.textContent !== label) buy.textContent = label;
  if (valid) remember('share', String(count));
}
function stepTo(step) {
  if (route.page !== 'intro' || step < 0 || step > 2 || state.introStep === step) return;
  saveRoute({ ...route, step }, true);
}
function advanceIntro() {
  if (state.introStep < 2) return stepTo(state.introStep + 1);
  if (route.replay) return history.back();
  welcomed = true;
  completeIntro();
  saveRoute(resumeTarget(route.resume), true);
  if (route.page === 'holders') loadHolders(0);
  if (route.page === 'market') loadMarket(state.market.page);
  if (['orders','order','purchase'].includes(route.page)) loadOrders();
  if (votingPage(route.page)) votes.load();
}
function syncHome() {
  const stock = view.querySelector('.purchase-stock');
  if (!stock) return;
  const html = stockMarkup(state);
  if (!stock.hasChildNodes() || lastStock !== html) {
    stock.innerHTML = html;
    lastStock = html;
  }
  syncShare();
}
function render() {
  if (route.page !== 'checkout' && referralQuoteTimer) { clearTimeout(referralQuoteTimer); referralQuoteTimer = undefined; }
  state.introStep = route.page === 'intro' ? Math.min(2, Math.max(0, route.step || 0)) : 0;
  state.orderId = String(route.orderId ?? '');
  const screen = route.page + ':' + state.introStep + ':' + state.orderId;
  const pageChanged = lastPage !== screen;
  const panel = route.page === 'market' ? (state.trade.quote || state.withdrawal.quote ? 'review' :
    state.trade.edit ? 'edit' : state.market.mine ? 'mine' : 'browse') : (state.withdrawal.quote || state.voting.quote ? 'review' : '');
  const panelChanged = !pageChanged && panel !== lastPanel;
  lastPanel = panel;
  if (pageChanged) { state.retryBatch = ''; state.needsWallet = false; state.receiptCard = null; clearWithdrawal(state); }
  if (pageChanged) {
    state.trade.consent = false;
    state.voting.quote = null; state.voting.consent = false; state.voting.message = '';
    if (!votingPage(route.page)) state.voting.data = null;
  }
  const showTabs = welcomed && route.page !== 'intro' && !(state.storefrontClosed && ['home','checkout'].includes(route.page));
  nav.hidden = !showTabs;
  introNav.hidden = route.page !== 'intro';
  if (!introNav.hidden) {
    const step = state.introStep + 1;
    introNav.setAttribute('aria-label', format(copy.introPosition, { step }));
    introNav.querySelector('button').textContent = step === 3 ? copy.introDone : copy.next;
  }
  help.hidden = !showTabs || route.page !== 'home' || Boolean(route.sheet);
  document.querySelector('#shell').classList.toggle('with-tabs', showTabs);

  for (const tab of nav.querySelectorAll('button')) {
    if (tab.dataset.tab === tabForPage()) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  const backLink = !inTelegram && hasBack() && !route.sheet && route.page !== 'intro'
    ? '<button class="back" data-action="back">' + icon('chevron') + `${copy.back}</button>` : '';
  const needsRelease = ['order','purchase'].includes(route.page) || (state.release && ['market','terms'].includes(route.page));
  const staleRelease = state.releaseError && needsRelease
    ? `<div class="inline-status"><p class="note">${state.release ? copy.lastRelease : copy.releaseError}</p><button class="text-button" data-action="reload-release">${copy.retry}</button></div>` : '';
  const html = backLink + pages[route.page](state) + staleRelease;
  if (html !== lastBody || pageChanged) {
    const focused = document.activeElement;
    const focusId = !pageChanged && view.contains(focused) ? focused.id : '';
    const selection = ['quantity','market-price'].includes(focusId) ? [focused.selectionStart, focused.selectionEnd] : null;
    const hero = view.querySelector('.purchase-visual');
    const previousArt = view.querySelector('[data-preview]');
    if (pageChanged || route.page !== 'market' || !updateMarketPanel(html,panelChanged)) {
      view.innerHTML = html;
      if (panelChanged) transition(view.firstElementChild);
    }
    const nextArt = view.querySelector('[data-preview]');
    if (hero && nextArt && !pageChanged && route.page === 'home' && nextArt.lang === previousArt?.lang) {
      view.querySelector('.purchase-visual').replaceWith(hero);
    } else {
      stopHomeCards();
      if (previousArt && nextArt && previousArt.dataset.preview === nextArt.dataset.preview && previousArt.lang === nextArt.lang)
        nextArt.replaceWith(previousArt);
    }
    mountArt(view.querySelector('[data-art]'));
    receiptRotation?.abort();
    const receiptCard = view.querySelector('[data-receipt-card]');
    if (receiptCard) {
      receiptRotation = new AbortController();
      attachCardRotation(receiptCard,receiptRotation.signal,()=>{});
    }
    lastBody = html;
    syncHome();
    if (focusId && !sheet.open) {
      const next = document.getElementById(focusId);
      next?.focus({ preventScroll: true });
      if (next && selection) next.setSelectionRange(...selection);
    }
  }
  renderSheet();
  celebratePurchase();
  applyUpdate(readyForUpdate);
  setForeground(appActive && !document.hidden && !sheet.open && !walletModal);
  syncNativeBack();
  if (pageChanged) {
    syncQuantityViewport();
    document.title = route.page === 'intro' ? copy.pageTitle : ((tabs[route.page] || view.querySelector('h1')?.textContent || copy.home) + ' · Durov Parts');
    if (lastPage && !sheet.open) view.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    for (const child of view.children) transition(child);
    lastPage = screen;
    if (releaseVersion) refreshHomeStock();
  }
}

function refreshHomeStock() {
  if (route.page === 'home' && !route.sheet && readyForUpdate() && Date.now() - lastReleaseRequest >= 25000) loadRelease();
}
async function loadRelease() {
  const version = ++releaseVersion;
  lastReleaseRequest = Date.now();
  try {
    const release = await api('release');
    if (version !== releaseVersion) return;
    if (release.network !== expectedNetwork) { state.release = null; throw new Error(copy.networkMismatch); }
    const changed = state.release?.partsCollection !== release.partsCollection;
    if (changed) {
      state.voting = newVoting(); state.trade = newTrade(); clearWithdrawal(state);
      marketVersion++; Object.assign(state.market,{data:null,page:0,error:'',ownPage:0,lotPage:0});
      if (route.page==='market') loadMarket(0);
    }
    state.release = release;
    state.storefrontClosed = release.storefrontClosed === true;
    state.releaseError = false;
    if (changed && votingPage(route.page)) votes.load();
    reconcileWithdrawal(state);
    if (/^[a-z0-9_]+$/i.test(release.botUsername)) { state.bot = 'https://t.me/' + release.botUsername; state.telegramEntry = botEntry(release.botUsername); }
  } catch { if (version === releaseVersion) state.releaseError = true; }
  if (version !== releaseVersion) return;
  if (route.page === 'home' && !route.sheet && !state.storefrontClosed) syncHome();
  else render();
}

async function refreshProfile() {
  const version = ++profileVersion;
  const profile = await api('profile');
  if (version !== profileVersion) return;
  state.profile = profile;
  state.photo = /^https:\/\//i.test(profile.photoUrl || '') ? profile.photoUrl : '';
  state.auth = 'ready';
  state.authError = '';
  reconcileWithdrawal(state);
  reconcileMarket(state);
  if (votingPage(route.page)) votes.load();
  render();
}
async function authenticate() {
  if (!tg?.initData) return;
  const attempt = ++authVersion;
  state.auth = 'loading';
  state.authError = '';
  render();
  try {
    const { session } = await api('session', { initData: tg.initData });
    if (attempt !== authVersion) return;
    useSession(session);
    await refreshProfile();
    if (attempt === authVersion && await loadOrders()) resumePurchase();
  } catch (error) {
    if (attempt !== authVersion) return;
    state.auth = 'error';
    state.authError = error.message;
    state.profile = null;
  }
  render();
}

async function loadMarket(page) {
  const version = ++marketVersion;
  try {
    const data = await api('market?page=' + page);
    if (version !== marketVersion) return;
    Object.assign(state.market,{page,data,error:''});
    reconcileMarket(state);
  } catch (error) {
    if (version === marketVersion) state.market.error = error.message;
  }
  render();
}
async function loadHolders(page, findMine = false) {
  const rank = state.ranking;
  const version = ++rankingVersion;
  rank.loading = true;
  rank.error = '';
  rank.page = page;
  render();
  try {
    let next = page;
    for (;;) {
      const data = await api('holders?page=' + next);
      if (version !== rankingVersion) return;
      if (rank.pages.size && rank.pages.values().next().value.indexedAt !== data.indexedAt) rank.pages.clear();
      rank.pages.set(next, data);
      if (!findMine || data.holders.some(holder => holder.owner === state.profile?.wallet)) {
        rank.page = next;
        break;
      }
      if (!data.more || !data.indexedAt || route.page !== 'holders') {
        if (route.page === 'holders') announce(copy.noRank);
        break;
      }
      next++;
    }
  } catch (error) { if (version === rankingVersion) rank.error = error.message; }
  finally { if (version === rankingVersion) { rank.loading = false; render(); } }
}

async function runAction(key, work) {
  if (state.busy || state.auth !== 'ready') return;
  state.busy = key;
  profileVersion++;
  render();
  try { await work(); }
  finally {
    state.busy = '';
    state.walletStatus = '';
    render();
  }
}
function currentOrder() {
  return state.orders.find(order => String(order.id) === state.orderId);
}
function resumePurchase() {
  if (openedFromCountdown || route !== launchRoute || destination.page !== 'home' || route.sheet || !['home','intro'].includes(route.page)) return;
  const id = stored('purchase.resume','');
  if (!id) return;
  const order = state.orders.find(entry=>entry.id===id && !entry.archived);
  if (!order || ['failed','expired'].includes(order.status)) {
    remember('purchase.resume','');
    return;
  }
  const purchase = {page:'purchase',orderId:id,parents:[],sheet:null};
  saveRoute(route.page === 'intro' ? {...route,resume:purchase} : purchase,true);
}
async function loadOrders() {
  if (state.auth !== 'ready') return false;
  const version = ++ordersVersion;
  try {
    const { orders } = await api('orders');
    if (version !== ordersVersion) return false;
    if (!Array.isArray(orders)) throw new Error(copy.requestFailed);
    const updated = orders.some(order => {
      const previous = state.orders.find(item => item.id === order.id);
      return previous && previous.confirmed !== order.confirmed;
    });
    state.orders = orders;
    state.ordersLoaded = true;
    state.ordersError = '';
    render();
    if (updated) refreshProfile().catch(error => announce(error.message));
    return true;
  } catch (error) {
    if (version === ordersVersion) { state.ordersError = error.message; render(); }
    return false;
  }
}
async function createOrder(attempt = 0) {
  await runAction('create', async () => {
    const reviewRoute = route;
    const wallet = state.profile?.wallet;
    if (route.page !== 'checkout' || !wallet) return;
    if (!canOrder(state.release)) return;
    if (state.releaseError) { state.checkoutError = copy.releaseError; return; }
    const count = quantity(state.quantityText);
    if (!count || count > availableUnits(state.release)) throw new Error(copy.requestFailed);
    const release=state.release;
    const draftKey=release?.contractVersion===5
      ? ['draft',wallet,release.partsCollection,release.priceRevision].join('.')
      : 'draft.'+wallet;
    const draft = orderDraft(draftKey, count);
    clearTimeout(referralQuoteTimer);
    state.checkoutError = '';
    let order;
    try { order = await api('orders', draft); }
    catch (error) {
      state.checkoutError = error.message;
      if (error.code === 'referral_pending' && route === reviewRoute) {
        state.checkoutError = copy.waitForReferral;
        const delay = Math.min(30, Math.max(2,error.retryAfter || 4) * 2 ** Math.min(3,attempt)) * 1000;
        const retry = () => {
          if (route !== reviewRoute || state.auth !== 'ready' || state.profile?.wallet !== wallet || quantity(state.quantityText) !== count) return;
          if (document.hidden || state.busy) { referralQuoteTimer = setTimeout(retry, delay); return; }
          createOrder(attempt + 1).catch(error => announce(error.message));
        };
        referralQuoteTimer = setTimeout(retry, delay);
      }
      return;
    }
    if (!order?.id || !Array.isArray(order.batches)) throw new Error(copy.requestFailed);
    if (route !== reviewRoute || state.profile?.wallet !== wallet) return;
    const payment = reviewedPayment(count, release.primaryPriceNano);
    if (order.quantity !== count || order.unitPriceNano !== release.primaryPriceNano ||
        (release.contractVersion === 5 && order.priceRevision !== release.priceRevision) ||
        order.batches.length !== payment.transfers ||
        BigInt(order.totalNano) + BigInt(order.reserveNano) !== payment.amount) {
      await loadRelease();
      throw new Error(copy.quoteChanged);
    }
    state.checkoutError = '';
    state.orders = [order, ...state.orders.filter(item => item.id !== order.id)];
    state.ordersError = '';
    if (!nextBatch(order)?.transaction) {
      clearDraft(draftKey,draft.requestId);
      state.checkoutError = copy.quoteChanged;
      return;
    }
    try {
      await submitOrder(order, wallet, reviewRoute, () => clearDraft(draftKey,draft.requestId));
    } catch(error) {
      if (route === reviewRoute) state.checkoutError = error.message;
      throw error;
    }
  });
}
function canRetry(wallet, batch) {
  const hint = batchHint(wallet, batch);
  return !awaitingChain(hint) || (hint.until <= Date.now() / 1000 && state.retryBatch === String(batch.orderId));
}
async function signOrder() {
  await runAction('signature', async () => {
    if (!['order','purchase'].includes(route.page)) return;
    await submitOrder(currentOrder(),state.profile?.wallet,route);
  });
}

async function submitOrder(original, wallet, reviewRoute, onDirectSend) {
  const initialBatch = nextBatch(original), direct = reviewRoute.page === 'checkout';
  const ready = (order,batch) => route === reviewRoute && state.auth === 'ready' && state.profile?.wallet === wallet &&
    !state.ordersError && !state.releaseError && canOrder(state.release) && signable(batch,wallet,order,state.release) &&
    canRetry(wallet,batch);
  if (!ready(original,initialBatch)) throw new Error(copy.quoteChanged);
  const reviewed = quoteKey(original,initialBatch);
  await withSignatureLock(wallet + '.' + initialBatch.orderId,async () => {
    if (!direct && !await loadOrders()) return;
    if (route !== reviewRoute) return;
    function reviewedBatch() {
      const order = state.orders.find(entry=>entry.id===original.id), batch = nextBatch(order);
      if (!ready(order,batch) || quoteKey(order,batch) !== reviewed) throw new Error(copy.quoteChanged);
      return batch;
    }
    const batch = reviewedBatch();
    walletModule = await import('./wallet.js');
    if (route !== reviewRoute) return;
    let outcome;
    try {
      outcome = await walletModule.signTransaction(batch.transaction,wallet,state.telegramEntry,()=>{
        reviewedBatch();
        markBatch(wallet,batch,'signing');
        if (direct || route.page === 'purchase') remember('purchase.resume',String(original.id));
        if (direct) {
          onDirectSend();
          saveRoute({page:'purchase',parents:[...route.parents,route.page],sheet:null,orderId:String(original.id)});
        }
      });
    } catch(error) {
      if (route !== reviewRoute) return;
      if (!direct && error.message === copy.reconnectBuyer) state.needsWallet = true;
      throw error;
    } finally {
      state.retryBatch = '';
    }
    markBatch(wallet,batch,outcome);
    if (outcome === 'declined' && stored('purchase.resume','') === String(original.id)) remember('purchase.resume','');
    announce(outcome === 'declined' ? copy.signatureDeclined : outcome === 'submitted' ? copy.walletSubmitted : copy.checkChain);
    await loadOrders();
  });
}
async function reviewRetry() {
  const original = currentOrder(), batch = nextBatch(original);
  if (!batch || !await loadOrders() || currentOrder()?.id !== original.id) return;
  const latest = nextBatch(currentOrder());
  if (latest?.orderId !== batch.orderId) return;
  const hint = batchHint(state.profile?.wallet, latest);
  if (awaitingChain(hint) && hint.until <= Date.now() / 1000) {
    state.retryBatch = String(latest.orderId);
    render();
  }
}
const withdrawalSource = () => route.page === 'market' && state.market.mine ? 'market' : route.page === 'invite' ? 'referral' : null;
function rewardAction(key, work) {
  const review = state.withdrawal;
  const source = withdrawalSource();
  return runAction(key, async () => {
    try { await work(review); }
    catch (error) {
      if (review !== state.withdrawal) return;
      review.consent = '';
      review.reconnect = error.message === copy.reconnectReward;
      review.message = error.status || Object.values(copy).includes(error.message) ? error.message : copy.rewardUnavailable;
      if (error.code === 'withdrawal_pending' && canWithdraw(state, source)) {
        const scope = rewardScope(state);
        const previous = pendingWithdrawal(state);
        cachedWithdrawal(scope, null);
        const {paid,credit} = withdrawAmounts(state,source);
        if (!previous) remember(scope, JSON.stringify({ paid, credit, source,
          until: Math.ceil(Date.now() / 1000) + Math.max(4, error.retryAfter), kind: 'unknown' }));
        review.quote = null;
        await refreshProfile().catch(() => {});
      }
    }
  });
}
async function rewardQuote(wallet,source) {
  const quote = await api(source==='market'?'market/withdraw':'rewards/withdraw', {});
  if (!validWithdrawal(quote, wallet)) throw new Error(copy.rewardUnavailable);
  return quote;
}
function prepareReward() {
  return rewardAction('reward-quote', async review => {
    const scope = rewardScope(state), wallet = state.profile?.wallet, source=withdrawalSource();
    if (!source || !canWithdraw(state,source)) return;
    review.message = '';
    review.consent = '';
    await refreshProfile();
    const pending = pendingWithdrawal(state);
    if (pending && (pending.until > Date.now() / 1000 || BigInt(withdrawAmounts(state,pending.source).pending || '0') > 0n)) return;
    if (review !== state.withdrawal || rewardScope(state) !== scope || withdrawalSource()!==source || !canWithdraw(state,source)) return;
    const {credit,paid}=withdrawAmounts(state,source);
    const cached = cachedWithdrawal(scope);
    const sameBalance=validWithdrawal(cached,wallet) && (cached.source===source && cached.creditNano===credit ||
      cached.totalCreditNano===state.profile.market?.balanceNano && BigInt(credit)<=BigInt(cached.totalCreditNano));
    const quote = sameBalance ? {...cached,creditNano:credit} : await rewardQuote(wallet,source);
    quote.source=source;
    cachedWithdrawal(scope, quote);
    if (review !== state.withdrawal || rewardScope(state) !== scope || withdrawalSource()!==source) return;
    remember(scope, JSON.stringify({ source, paid, credit: quote.creditNano, until: quote.transaction.validUntil, kind: 'prepared' }));
    review.quote = quote;
    review.reconnect = false;
  });
}
function signReward() {
  return rewardAction('reward-sign', async review => {
    const scope = rewardScope(state), wallet = state.profile?.wallet, terms = review.consent, source=withdrawalSource();
    function approved() {
      return source && source===withdrawalSource() && review.quote?.source===source && review === state.withdrawal && scope === rewardScope(state) &&
        canWithdraw(state,source) && !pendingWithdrawal(state) && validWithdrawal(review.quote, wallet) &&
        terms && review.consent === terms && withdrawalTerms(review.quote) === terms;
    }
    if (!approved()) return;
    await withSignatureLock(scope, async () => {
      await refreshProfile();
      if (!approved()) { review.consent = ''; return; }
      const quote = review.quote;
      const {credit,paid}=withdrawAmounts(state,source);
      if (quote.creditNano !== credit || (state.profile.market?.balanceNano!=null && quote.totalCreditNano!==state.profile.market.balanceNano)) {
        cachedWithdrawal(scope, null);
        remember(scope, JSON.stringify({ source, paid, credit: quote.creditNano, until: quote.transaction.validUntil, kind: 'prepared' }));
        review.quote = null;
        review.consent = '';
        review.message = copy.rewardChanged;
        return;
      }
      walletModule = await import('./wallet.js');
      const hint = { source, paid, credit: quote.creditNano, until: quote.transaction.validUntil };
      const mark = kind => remember(scope, JSON.stringify({ ...hint, kind }));
      const outcome = await walletModule.signTransaction(quote.transaction, wallet, state.telegramEntry, () => {
        if (!approved()) throw new Error(copy.rewardChanged);
        mark('signing');
      }, copy.reconnectReward);
      review.consent = '';
      if (outcome === 'declined') {
        mark('prepared');
        review.message = copy.rewardDeclined;
      } else {
        cachedWithdrawal(scope, null);
        mark(outcome);
        review.quote = null;
        review.message = '';
      }
      if (state.auth === 'ready' && scope === rewardScope(state)) await refreshProfile();
    });
  });
}
async function setPublicName(enabled) {
  await runAction('preference', async () => {
    await api('public-name', { enabled });
    if (state.profile) state.profile.publicName = enabled;
    announce(copy.nameSaved);
  });
}
async function connect() {
  await runAction('wallet', async () => {
    if (!state.release) throw new Error(copy.releaseUnavailable);
    state.walletStatus = copy.openingWallets;
    connectController = new AbortController();
    render();
    try {
      walletModule = await import('./wallet.js');
      if (connectController.signal.aborted) return;
      state.profile = await walletModule.linkWallet({
        request: api, network: state.release.network, returnUrl: state.telegramEntry,
        signal: connectController.signal,
        onStage: value => { state.walletStatus = value; render(); },
        onModal: value => {
          walletModal = value;
          setForeground(appActive && !document.hidden && !sheet.open && !value);
          syncNativeBack();
        },
      });
      state.needsWallet = false;
      clearWithdrawal(state);
      announce(copy.walletLinked);
      await loadOrders();
    } finally {
      connectController = null;
      walletModal = false;
    }
  });
}
async function unlink() {
  await runAction('unlink', async () => {
    await api('wallet/unlink', {});
    state.profile = { ...state.profile, wallet: null, parts: [], market:null };
    state.trade=newTrade(); clearWithdrawal(state);
    render();
    try {
      walletModule = await import('./wallet.js');
      await walletModule.disconnectWallet(state.telegramEntry);
      announce(copy.walletDisconnected);
    } catch { announce(copy.walletUnlinked); }
  });
}
function requestMessages() {
  if (state.writeAccess !== 'available' || state.auth !== 'ready') return;
  state.writeAccess = 'pending';
  render();
  try {
    tg.requestWriteAccess(allowed => {
      state.writeAccess = allowed ? '' : 'available';
      render();
      if (allowed) announce(copy.messagesAllowed);
    });
  } catch {
    state.writeAccess = 'available';
    render();
    announce(copy.requestFailed);
  }
}
async function copyInvite() {
  const field = document.querySelector('#invite-link');
  if (!field) return;
  try {
    await navigator.clipboard.writeText(field.value);
    announce(copy.copied);
  } catch {
    field.focus(); field.select(); field.setSelectionRange(0, field.value.length);
    announce(copy.copyManually);
  }
}

function closeMarketForm() {
  if (state.trade.quote) { state.trade.quote = null; state.trade.consent = false; }
  else state.trade = newTrade();
  render();
}
function marketSection(mine,index=null) {
  if (state.busy) return;
  state.market.mine=mine; state.market.ownPage=0; state.market.lotPage=0;
  state.trade={...newTrade(),edit:index!==null,index};
  clearWithdrawal(state);
  if (route.page!=='market' || route.sheet) go('market',true);
  else { render(); trade.update().catch(error=>announce(error.message)); }
}
const actions = {
  'next-model': nextModel,
  'next-card': nextHomeCard,
  'browse-cards': () => overlay('card-gallery'),
  'checkout-cards': () => overlay('card-gallery', state.checkoutCard || firstCard),
  'previous-print': () => stepPrint(sheet.querySelector('.card-gallery'), -1),
  'next-print': () => stepPrint(sheet.querySelector('.card-gallery'), 1),
  'previous-owned': () => stepOwned(-1),
  'next-owned': () => stepOwned(1),
  'previous-receipt': () => stepReceipt(-1),
  'next-receipt': () => stepReceipt(1),
  'receipt-parts': () => { go('parts',true); refreshProfile().catch(error=>announce(error.message)); },
  'choose-parts': () => {
    if (primarySoldOut(state)) { go('market',true); return; }
    const count = quantity(state.quantityText);
    if (!count || count > availableUnits(state.release)) state.quantityText = '1';
    go('home',true);
    previewQuantity();
    const input = view.querySelector('#quantity');
    input?.focus({preventScroll:true}); input?.select();
  },
  'replay-intro': () => saveRoute({ page: 'intro', step: 0, parents: [], sheet: null, replay: true, resume: resumeTarget(route) }),
  continue: advanceIntro,
  buy() {
    state.checkoutError = '';
    state.checkoutCard = currentCard();
    go('checkout');
  },
  back, 'close-sheet': back, 'copy-invite': copyInvite,
  'create-order': createOrder, 'sign-order': signOrder, 'refresh-orders': loadOrders,
  'retry-batch': reviewRetry,
  'prepare-reward': prepareReward, 'sign-reward': signReward,
  'refresh-vote': votes.load, 'keep-vote': () => votes.prepare('keep'), 'sell-vote': () => votes.prepare('sell'),
  'upgrade-vote': () => votes.prepare('upgrade_sell'), 'open-vote': () => votes.prepare('open'), 'finish-vote': () => votes.prepare('finish'), 'sign-vote': votes.sign,
  'cancel-vote': () => { state.voting.quote = null; state.voting.consent = false; render(); },
  'market-browse': () => marketSection(false), 'market-mine': () => marketSection(true),
  'wallet-prev': () => { state.market.ownPage=Math.max(0,state.market.ownPage-1); render(); },
  'wallet-next': () => { state.market.ownPage++; render(); },
  'own-lots-prev': () => { state.market.lotPage=Math.max(0,state.market.lotPage-1); render(); },
  'own-lots-next': () => { state.market.lotPage++; render(); },
  'quote-list': trade.listing, 'sign-market': trade.sign,
  'close-market-form': closeMarketForm,
  'refresh-market': trade.update, 'market-next': () => loadMarket(state.market.page + 1),
  'market-prev': () => loadMarket(Math.max(0, state.market.page - 1)),
  'cancel-reward': () => { clearWithdrawal(state); render(); },
  'refresh-reward': () => rewardAction('reward-status', async review => { review.message = ''; await refreshProfile(); }),
  'retry-auth': authenticate, 'reload-release': loadRelease,
  'reload-holders': () => loadHolders(state.ranking.page), 'reload-voting': votes.load,
  'previous-page': () => loadHolders(state.ranking.page - 1), 'next-page': () => loadHolders(state.ranking.page + 1),
  'my-rank': () => loadHolders(0, true), 'connect-wallet': connect, 'unlink-wallet': unlink,
  collection: () => overlay('collection'),
  'allow-messages': requestMessages,
  'open-chat': () => runAction('chat', async () => {
    if (pilot) return;
    const result = await api('chat', {});
    if (!/^https:\/\/t\.me\//.test(result.url || '')) throw new Error(copy.noChatLink);
    if (supports('6.1')) tg.openTelegramLink(result.url);
    else location.assign(result.url);
  }),
};

document.addEventListener('click', event => {
  const target = event.target.closest('button, a');
  if (!target || target.disabled) return;
  if (!view.contains(target) && !nav.contains(target) && !introNav.contains(target) && !sheet.contains(target) && target !== help) return;
  if (target.dataset.tab) { switchTab(target.dataset.tab); return; }
  feedback();
  if (target.matches('a[data-webview]')) { followMiniAppLink(event,target); return; }
  if (target.matches('a[data-telegram]')) {
    if (supports('6.1') && tg.openTelegramLink && /^https:\/\/t\.me\//.test(target.href)) {
      event.preventDefault();
      tg.openTelegramLink(target.href);
    }
    return;
  }
  if (target.dataset.page) go(target.dataset.page);
  else if (target.dataset.lot !== undefined) Promise.resolve(trade.lot(Number(target.dataset.lot))).catch(error => announce(error.message));
  else if (target.dataset.sellPart !== undefined) marketSection(true,Number(target.dataset.sellPart));
  else if (target.dataset.retryLot !== undefined) Promise.resolve(trade.retry(Number(target.dataset.retryLot))).catch(error=>announce(error.message));
  else if (target.dataset.order !== undefined) go('order', false, target.dataset.order);
  else if (target.dataset.part != null) overlay('part', Number(target.dataset.part));
  else if (target.dataset.step) {
    const input = view.querySelector('#quantity');
    const units = quantity(input.value);
    if (units === null) return;
    const next = units + Number(target.dataset.step);
    if (next < 1 || next > availableUnits(state.release)) return;
    input.value = state.quantityText = String(next);
    previewQuantity(true);
    syncShare(true);
  } else if (Object.hasOwn(actions, target.dataset.action)) {
    Promise.resolve().then(actions[target.dataset.action]).catch(error => {
      announce(error.status || Object.values(copy).includes(error.message) ? error.message : copy.requestFailed);
    });
  }
});
view.addEventListener('focusin', event => { if (event.target.id === 'quantity') { previewQuantity(); syncQuantityViewport(); } });
view.addEventListener('focusout', event => { if (event.target.id === 'quantity') queueMicrotask(syncQuantityViewport); });
sheet.addEventListener('change', event => {
  if (event.target.id !== 'gallery-number') return;
  const gallery = event.target.closest('.card-gallery'), n = quantity(event.target.value);
  if (n >= 1 && n <= 1000) selectPrint(gallery, n);
  else event.target.value = gallery.dataset.selected;
});
sheet.addEventListener('keydown', event => {
  if (event.target.id === 'gallery-number' && event.key === 'Enter') event.target.blur();
});
let ownedSwipe;
sheet.addEventListener('touchstart',event=>{
  const point=event.touches[0];
  ownedSwipe=event.target.matches('[data-owned-print]') && event.touches.length===1 ? point : null;
}, {passive:true});
sheet.addEventListener('touchend',event=>{
  if (!ownedSwipe) return;
  const end=event.changedTouches[0], dx=end.clientX-ownedSwipe.clientX, dy=end.clientY-ownedSwipe.clientY;
  ownedSwipe=null;
  if (Math.abs(dx)>38 && Math.abs(dx)>Math.abs(dy)*1.5) { feedback(true); stepOwned(dx<0?1:-1); }
}, {passive:true});
sheet.addEventListener('touchcancel',()=>{ ownedSwipe=null; },{passive:true});
view.addEventListener('input', event => {
  if (event.target.id === 'market-price') {
    state.trade.price=event.target.value;
    view.querySelector('#market-net').innerHTML=pricePreview(state);
    view.querySelector('[data-action="quote-list"]').disabled=!state.market.data?.open || !trade.validPrice();
    return;
  }
  if (event.target.id !== 'quantity') return;
  state.quantityText = event.target.value;
  previewQuantity();
  syncShare(true);
});
view.addEventListener('keydown', event => {
  if (event.target.id === 'quantity' && event.key === 'Enter') event.target.blur();
});
view.addEventListener('change', event => {
  if (event.target.id === 'vibration') {
    state.vibration = event.target.checked;
    setPreference('vibration', state.vibration ? '1' : '0');
    if (state.vibration) feedback();
    return;
  }
  if (event.target.id === 'language') {
    feedback();
    const walletLabel = Object.keys(copy).find(key => state.walletStatus && copy[key] === state.walletStatus);
    setLanguage(event.target.value);
    state.walletStatus = walletLabel ? copy[walletLabel] : '';
    clearTimeout(toastTimer);
    toast.textContent = '';
    state.ordersError = state.ordersError ? copy.requestFailed : '';
    state.authError = state.authError ? copy.signInAgain : '';
    state.ranking.error = state.ranking.error ? copy.requestFailed : '';
    state.trade.consent = false; state.trade.message = '';
    state.market.error = state.market.error ? copy.requestFailed : '';
    state.voting.consent = false;
    state.voting.message = '';
    state.checkoutError = '';
    state.withdrawal.message = '';
    state.withdrawal.consent = '';
    localize();
    walletModule?.updateLanguage();
    lastBody = '';
    render();
    document.title = (view.querySelector('h1')?.textContent || copy.home) + ' · Durov Parts';
    loadRelease();
    return;
  }
  if (['public-name','reward-consent','vote-consent','vote-count','market-consent','market-item'].includes(event.target.id)) feedback();
  if (event.target.id === 'market-item') { state.trade.index = Number(event.target.value); state.trade.message = ''; render(); }
  if (event.target.id === 'market-consent') { state.trade.consent = event.target.checked; render(); }
  if (event.target.id === 'vote-count') { state.voting.count = Math.min(4, Math.max(1, Number(event.target.value))); }
  if (event.target.id === 'vote-consent') { state.voting.consent = event.target.checked; render(); }
  if (event.target.id === 'public-name') setPublicName(event.target.checked).catch(error => announce(error.message));
  if (event.target.id === 'reward-consent') {
    state.withdrawal.consent = event.target.checked ? withdrawalTerms(state.withdrawal.quote) : '';
    render();
  }
});
view.addEventListener('keydown', event => {
  if (route.page === 'intro' && event.target.tagName !== 'INPUT' && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault();
    if (event.key === 'ArrowRight') advanceIntro(); else stepTo(state.introStep - 1);
  }
});
let touch = null;
view.addEventListener('touchstart', event => {
  touch = route.page === 'intro' && event.touches.length === 1 && !event.target.closest('input,button,a') ? event.touches[0] : null;
}, { passive: true });
view.addEventListener('touchend', event => {
  if (!touch) return;
  const end = event.changedTouches[0], dx = end.clientX - touch.clientX, dy = end.clientY - touch.clientY;
  touch = null;
  if (Math.abs(dx) > 46 && Math.abs(dx) > 1.6 * Math.abs(dy)) {
    if (dx < 0) advanceIntro(); else stepTo(state.introStep - 1);
  }
}, { passive: true });
view.addEventListener('touchcancel', () => { touch = null; });
view.addEventListener('error', event => {
  const image = event.target;
  if (image.matches?.('.poster[data-fallback]')) {
    restoreOriginalPoster(image);
  } else if (image.matches?.('.avatar img')) image.hidden = true;
}, true);

function theme() {
  const dark = inTelegram && tg.colorScheme === 'dark';
  document.documentElement.classList.toggle('dark', dark);
  const color = dark ? '#151619' : '#ffffff';
  const accent = inTelegram && tg.themeParams?.button_color;
  if (/^#[0-9a-f]{6}$/i.test(accent || '')) {
    document.documentElement.style.setProperty('--accent', accent);
    const textColor = tg.themeParams?.button_text_color;
    document.documentElement.style.setProperty('--button-ink', /^#[0-9a-f]{6}$/i.test(textColor || '') ? textColor : '#ffffff');
  }
  document.querySelector('meta[name="theme-color"]').content = color;
  if (supports('6.9')) { tg.setHeaderColor?.(color); tg.setBackgroundColor?.(color); }
  if (supports('7.10')) tg.setBottomBarColor?.(color);
}
document.addEventListener('keydown', event => { if (event.key === 'Tab' || event.key.startsWith('Arrow')) document.documentElement.dataset.input = 'keyboard'; }, true);
document.addEventListener('pointerdown', () => { document.documentElement.dataset.input = 'pointer'; }, true);
let resumedAt = 0;
function onResume() {
  setForeground(appActive && !document.hidden && !sheet.open && !walletModal);
  if (!appActive || document.hidden) return;
  celebratePurchase();
  checkVersion(readyForUpdate);
  if (Date.now() - resumedAt < 1200) return;
  resumedAt = Date.now();
  if (state.busy) {
    if (route.page === 'purchase') loadOrders();
    return;
  }
  loadRelease();
  if (state.auth === 'ready') { refreshProfile().catch(error => announce(error.message)); loadOrders(); }
  if (route.page === 'holders') loadHolders(state.ranking.page);
  if (route.page === 'market') loadMarket(state.market.page);
  if (votingPage(route.page)) votes.load();
}
function localize() {
  document.documentElement.lang = locale;
  const network = document.querySelector('#network');
  network.hidden = !pilot;
  network.textContent = pilot ? copy.testnet : '';
  sheet.querySelector('[data-action="close-sheet"]').hidden = inTelegram;
  document.querySelector('meta[name="description"]').content = copy.description;

  sheet.querySelector('[data-action="close-sheet"]').setAttribute('aria-label', copy.close);
  nav.setAttribute('aria-label', copy.sections);
  nav.innerHTML = Object.entries(tabs).map(([id, label]) => `<button class="tab" data-tab="${id}">${icon(id)}<span>${label}</span></button>`).join('');
  help.setAttribute('aria-label', copy.terms);
  introNav.setAttribute('aria-label', copy.introSteps);
}
function boot() {
  localize();
  theme();
  if (inTelegram) {
    tg.onEvent?.('themeChanged', theme);
    if (supports('6.1')) tg.BackButton.onClick(() => { feedback(); back(); });
    if (supports('8.0')) {
      tg.onEvent('deactivated', () => { appActive = false; setForeground(false); });
      tg.onEvent('activated', () => { appActive = true; onResume(); });
    }
    openTelegramViewport();
  }
  history.replaceState({ ...history.state, dpVersion: appVersion, dp: route }, '', routeURL(route));
  clearOldAssets();
  checkVersion(readyForUpdate);
  document.addEventListener('visibilitychange', onResume);
  window.setInterval(refreshHomeStock, 30000);
  window.setInterval(() => {
    if (!appActive || document.hidden || state.auth !== 'ready') return;
    if (state.busy) {
      if (route.page === 'purchase' && currentOrder() && !finished(currentOrder())) loadOrders();
      return;
    }
    if (route.page === 'voting' && state.voting.data?.supported) votes.load();
    if (route.page === 'market' && (state.market.mine || state.market.data?.sold === 1000)) trade.update().catch(()=>{});
    if (route.page === 'invite' && (pendingWithdrawal(state) || BigInt(state.profile?.rewards?.pending || '0') > 0n)) {
      refreshProfile().catch(() => {});
    }
    const open = ['order','purchase'].includes(route.page) ? currentOrder() && !finished(currentOrder()) :
      route.page === 'orders' && state.orders.some(order => !finished(order));
    if (open) loadOrders();
  }, 8000);
  window.addEventListener('pageshow', event => {
    if (event.persisted) { welcomed = completedIntro(); saveRoute(restoredRoute(history.state), true); onResume(); }
  });
  window.addEventListener('storage', () => {
    if (!welcomed && completedIntro()) { welcomed = true; saveRoute(restoredRoute(history.state), true); }
  });
  setForeground(appActive && !document.hidden);
  render();
  loadRelease();
  authenticate();
  if (route.page === 'holders') loadHolders(0);
  if (route.page === 'market') loadMarket(state.market.page);
  if (votingPage(route.page)) votes.load();
}
if (!pilotRedirect()) boot();
