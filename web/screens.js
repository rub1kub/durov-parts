import { walletAddress } from './address.js';
import { pilot, referralEntry, telegramShareURL } from './environment.js';
import { canOrder, orderDetail, orderList, reviewedPayment, nextBatch, awaitingChain, batchHint } from './orders.js';
import { withdrawalView } from './rewards.js';
import { marketControls, nftImage } from './market.js';
import { cardFaces } from './card-stage.js';
import { cardSamples, collectionFan, firstCard, homeCardStage } from './card-preview.js';
import { verifiedVoting, votingView } from './voting.js';
import { copy, format, languageMode } from './i18n.js';
import { art, confirmedSold, empty, escapeHtml as esc, fact, icon, marketOpen, nanoAmount, number, partNumber, percent, row, shortAddress, telegramLink, updated } from './ui.js';

export const tabs = {
  get home() { return copy.home; }, get market() { return copy.market; },
  get holders() { return copy.holders; }, get profile() { return copy.profile; },
};
export const pages = {
  intro, home, holders, profile, market, terms, privacy, parts, invite, chat, settings, orders, order, checkout, purchase, voting,
};

export function availableUnits(release) {
  if (release?.contractVersion===5 && Number.isInteger(release.availablePrimary)) return release.availablePrimary;
  return confirmedSold(release) ? release.limit - release.sold : release?.limit ?? 1000;
}
export function primarySoldOut(state) {
  const release=state.release, book=state.market.data;
  const latest=confirmedSold(book) && (!confirmedSold(release) || book.indexedAt >= release.indexedAt) ? book : release;
  return confirmedSold(latest) && latest.sold === latest.limit;
}

function button(action, label, style = 'primary', disabled = false) {
  return `<button class="${style}" data-action="${action}" ${disabled ? 'disabled' : ''}>${esc(label)}</button>`;
}
const heading = (title, details = '') => `<h1 class="page-title">${title}</h1>${details ? '<p class="section-copy">' + esc(details) + '</p>' : ''}`;
const details = rows => '<div class="details">' + rows.join('') + '</div>';

function loadRelease(state) {
  return state.releaseError
    ? `<div class="inline-status"><p class="note">${copy.releaseError}</p>` + button('reload-release', copy.repeat, 'text-button') + '</div>'
    : `<p class="note" role="status">${copy.loadingRelease}</p>`;
}
function gate(state, text) {
  if (state.auth === 'loading') return `<p class="note page-action" role="status">${copy.openingProfile}</p>`;
  const retry = state.auth === 'error' ? button('retry-auth', copy.repeat, 'text-button') : '';
  return `<div class="access"><p class="section-copy">${esc(state.authError || text)}</p>${telegramLink(state.telegramEntry, copy.openTelegram)}${retry}</div>`;
}
function referralText(release) {
  const bps = release?.referralShareBps;
  if (!Number.isInteger(bps)) return copy.referralBasis;
  return format(copy.referralPercent, { percent: number(bps / 100) });
}

function selector(state) {
  return `<div class="quantity-picker"><div class="section-row"><label for="quantity">${copy.partsCount}</label><output id="estimate" for="quantity" aria-live="polite"></output></div>
    <div class="selector"><button class="step" data-step="-1" aria-label="${copy.removePart}">−</button><input id="quantity" type="text" inputmode="numeric" maxlength="6" autocomplete="off" spellcheck="false" aria-describedby="estimate quantity-error" value="${esc(state.quantityText)}"><button class="step" data-step="1" aria-label="${copy.addPart}">+</button></div>
    <p class="note error" id="quantity-error" role="status"></p></div>`;
}

function rules(state) {
  return pilot && state.release?.contractVersion === 3
    ? copy.introVoiceText + ' ' + copy.legacyVoting
    : copy.introVoiceText;
}

function intro(state) {
  const slides = [[copy.introGift, copy.introParts], [copy.introOwnership, copy.introOwnershipText], [copy.introVoice, rules(state)]];
  const [title, body] = slides[state.introStep];
  const visual = state.introStep === 1
    ? '<figure class="intro-cards" role="img" aria-label="' + copy.cardDesigns + '">' + cardSamples() + '</figure>'
    : art('intro-' + state.introStep);
  return `<section class="intro" data-intro="${state.introStep}">${visual}<div class="intro-copy"><h1>${title}</h1><p class="lead">${body}</p></div></section>`;
}

export function stockMarkup({ release, releaseError }) {
  const limit = release?.limit;
  const validLimit = Number.isSafeInteger(limit) && limit > 0;
  const counted = validLimit && confirmedSold(release);
  const editionKnown = validLimit && release.phase === 'prelaunch' && release.partsCollection === null && release.sold === null;
  if (releaseError || (!counted && !editionKnown)) {
    return '<span class="stock-pending">' + (releaseError ? copy.stockUnavailable : copy.checkingStock) + '</span>';
  }
  const remaining = counted ? limit - release.sold : limit;
  const low = counted && release.phase === 'primary' && remaining > 0 && remaining <= limit / 10;
  const label = low ? (remaining === 1 ? copy.lastPart : copy.finalParts) : counted ? copy.partsLeft : copy.editionSupply;
  return `<div class="stock-line"><span>${label}</span> <span class="stock-amount"><strong>${number(remaining)}</strong>${counted ? '<small>' + copy.of + number(limit) + '</small>' : ''}</span></div>
    <div class="stock-track${low ? ' stock-low' : ''}" aria-hidden="true"><i style="width:${100 * remaining / limit}%"></i></div>`;
}

function home(state) {
  if (state.storefrontClosed) return heading(copy.storefrontClosed,copy.storefrontClosedNote) +
    '<div class="profile-menu">' + row('profile','layers',copy.profile) + '</div>';
  return `<section class="purchase" aria-label="${copy.chooseShare}"><div class="purchase-visual">${art("home")}${homeCardStage()}</div><div class="purchase-stock" role="status" aria-atomic="true"></div>${selector(state)}${button('buy', copy.buy, 'primary', !!state.busy)}</section>`;
}

function messagePermission(state) {
  if (!state.writeAccess || state.auth !== 'ready') return '';
  return '<aside class="message-permission">' + icon('chat') + '<div><p class="note">' + copy.holderInvitation + '</p>' +
    button('allow-messages', copy.allowMessages, 'text-button', state.writeAccess === 'pending') + '</div></aside>';
}
function checkout(state) {
  if (state.storefrontClosed) return home(state);
  const title = heading(copy.checkout);
  const release = state.release;
  if (!release || state.releaseError) return title + loadRelease(state);
  const count = Number(state.quantityText);
  if (!Number.isSafeInteger(count) || count < 1 || count > 1000) return title + '<p class="note">' + format(copy.integerRange, { max: number(1000) }) + '</p>';
  const open = canOrder(release);
  const wallet = state.profile?.wallet;
  let summary = '<div class="payment-selection">' + icon('layers') + '<div><span>' + copy.partsCount + '</span><strong>' +
    number(count) + ' NFT</strong></div><span class="payment-percent">' + percent(count) + '%</span></div>';
  const unitPrice = open ? release.primaryPriceNano : release.offerPriceNano;
  if (typeof unitPrice === 'string' && /^[1-9]\d{0,35}$/.test(unitPrice)) {
    const total = nanoAmount(BigInt(unitPrice) * BigInt(count)) + ' ' + release.ticker;
    const payment = reviewedPayment(count, unitPrice);
    summary += details([fact(copy.partsCost, total), ...(open ? [fact(copy.orderTransfer, nanoAmount(payment.amount) + ' ' + release.ticker)] : [])]);
    if (open && payment.transfers > 1) summary += '<p class="checkout-split note">' + format(copy.splitPayment,{count:number(payment.transfers)}) + '</p>';
  }
  const method = '<div class="payment-method">' + icon('wallet') + '<div><h2>' + copy.wallet + '</h2>' +
    (wallet ? '<p><bdi>' + esc(shortAddress(wallet)) + '</bdi></p>' : '') + '</div></div>';
  let actions = '';
  if (state.auth !== 'ready') actions = gate(state, copy.paymentLogin);
  else if (!wallet) actions = button('connect-wallet', state.walletStatus || copy.connectPayment, 'primary', !!state.busy);
  else {
    actions = button('create-order', state.busy === 'create' ? copy.creatingOrder : copy.reviewOrder, 'primary', !!state.busy || (release?.contractVersion===5 && !open) || count > availableUnits(release));
    actions += button('connect-wallet', state.walletStatus || copy.changeWallet, 'secondary', !!state.busy);
  }
  const error = state.checkoutError ? '<p class="note' + (state.checkoutError === copy.waitForReferral ? '' : ' error') + '" role="status">' + esc(state.checkoutError) + '</p>' : '';
  const collection = '<div class="checkout-collection"><button class="checkout-designs" data-action="checkout-cards" aria-label="' +
    copy.browseCards + '">' + cardSamples(state.checkoutCard || firstCard) + '<span>' + copy.nftExamples + '</span></button>' +
    '<button class="nft-collection" data-action="collection"><span><strong>Durov Parts</strong><small>' + copy.collectionLabel +
    '</small></span>' + icon('chevron','end') + '</button></div>';
  const pricingLink = !pilot && release.contractVersion===5 && open
    ? '<button type="button" class="text-button checkout-pricing" data-page="terms">' + copy.pricingTerms + icon('chevron') + '</button>' : '';
  return '<section class="checkout-view">' + title + collection + '<div class="payment-summary">' + summary + pricingLink + '</div>' +
    '<div class="payment-wallet">' + method + actions + error + '</div>' + messagePermission(state) + '</section>';
}

function orders(state) {
  return heading(copy.orders) + (state.profile ? orderList(state) : gate(state, copy.ordersLogin));
}
function voting(state) {
  const title = heading(copy.voting);
  if (state.voting.loadFailed) return title + '<div class="inline-status"><p class="note" role="status">' + copy.requestFailed + '</p>' + button('reload-voting', copy.repeat, 'text-button') + '</div>';
  return title + (votingView(state) || '<p class="section-copy" role="status">' + (state.voting.data ? copy.voteUnavailable : copy.loadingVoting) + '</p>');
}
function order(state) {
  return '<section class="payment-review">' + heading(copy.order) + (state.profile ? orderDetail(state) : gate(state, copy.ordersLogin)) + '</section>';
}

function purchase(state) {
  const order = state.orders.find(entry => String(entry.id) === state.orderId);
  if (!order) return heading(copy.purchaseDetails) + (state.profile ? orderList(state) : gate(state,copy.ordersLogin));
  if (!order.archived && order.confirmed === order.quantity && order.issuedParts?.length === order.quantity) {
    const prints = order.issuedParts, selected = prints.find(part => part.index === state.receiptCard) ?? prints[0];
    const label = 'Part #' + partNumber(selected.index);
    const art = '<img src="' + nftImage(state,selected.index) + '" width="576" height="576" alt="" draggable="false">';
    return '<section class="purchase-receipt" data-receipt="' + esc(order.id) + '">' +
      heading(copy.purchaseSuccess,format(copy.purchaseDelivered,{count:number(prints.length)})) +
      '<div class="receipt-art show-cards cards-moving"><button type="button" class="card-stage" data-receipt-card aria-label="' +
      esc(label + '. ' + copy.rotatePrint) + '">' + cardFaces(art,label) + '</button></div>' +
      (prints.length > 1 ? partPager(label, 'receipt') : '<strong>' + esc(label) + '</strong>') +
      button('receipt-parts',copy.parts) + '</section>';
  }
  const batch = nextBatch(order), hint = batch && batchHint(state.profile?.wallet,batch);
  if (batch && (['partial','processing'].includes(batch.status) ||
      (awaitingChain(hint) && hint.until > Date.now()/1000))) {
    return '<section class="purchase-receipt purchase-wait"><span class="purchase-spinner" aria-hidden="true"></span>' +
      heading(copy.purchaseWaiting) + '<p class="section-copy" role="status">' + copy.purchaseWaitingHint + '</p>' +
      (state.ordersError ? '<p class="note" role="status">' + esc(state.ordersError) + '</p>' : '') +
      button('refresh-orders',copy.refresh,'text-button') + '</section>';
  }
  return '<section class="payment-review">' + heading(copy.purchaseDetails) + orderDetail(state) + '</section>';
}

export function partPager(label, kind) {
  return '<div class="gallery-controls">' +
    '<button type="button" class="gallery-step" data-action="previous-' + kind + '" aria-label="' + copy.previousCard + '">' + icon('chevron') + '</button>' +
    '<strong aria-live="polite">' + esc(label) + '</strong>' +
    '<button type="button" class="gallery-step" data-action="next-' + kind + '" aria-label="' + copy.nextPrint + '">' + icon('chevron') + '</button></div>';
}

function market(state) {
  const release = state.release, {data, error, page, mine} = state.market;
  const snapshot = data?.indexedAt ? data : release;
  const trading = data?.current!==false && (data?.open || (data && data.sold === data.limit));
  const editing = state.trade.edit || state.trade.quote;
  const section = '<div class="market-switch" role="group" aria-label="'+copy.market+'">'+
    '<button data-action="market-browse" aria-pressed="'+!mine+'">'+copy.listings+'</button>'+
    '<button data-action="market-mine" aria-pressed="'+!!mine+'">'+copy.myNfts+'</button></div>';
  const header = heading(copy.market) + (editing ? '' : section);
  const gallery = editing || mine ? '' : trading ? button('browse-cards',copy.cardDesigns,'text-button catalog-link') : collectionFan();
  let body, action = '';
  if (!release) body = loadRelease(state);
  else if (error) body = '<p class="note" role="status">' + esc(error) + '</p>' + button('refresh-market', copy.retry, 'text-button');
  else if (mine && !state.profile) body = gate(state,copy.marketLogin);
  else if (mine || editing) body = data ? marketControls(state) : loadRelease(state);
  else if (trading) {
    const pager = !editing && (data.more || page) ? '<div class="pager">' + button('market-prev', copy.previousPage, 'secondary', !page) + button('market-next', copy.next, 'secondary', !data.more) + '</div>' : '';
    body = (data.open ? '' : '<p class="section-copy">' + copy.tradingEnded + '</p>') + marketControls(state) + pager;
  } else if (marketOpen(release) || (confirmedSold(snapshot) && snapshot.sold === snapshot.limit)) {
    body = '<p class="note" role="status">' + copy.loadingRelease + '</p>' + button('refresh-market', copy.refresh, 'text-button');
  } else {
    body = '<p class="section-copy">' + copy.whenMarket + '</p>';
    if (confirmedSold(snapshot)) body += `<div class="market-progress"><label for="sales">${copy.soldPrefix}${number(snapshot.sold)}${copy.of}${number(snapshot.limit)}</label><progress id="sales" value="${snapshot.sold}" max="${snapshot.limit}"></progress></div>`;
    action = button('choose-parts', copy.buyParts);
  }
  return '<section class="market-view">' + header + '<div class="market-stage"><div class="market-body">' + gallery +
    '<section class="resale-panel' + (trading || mine || editing ? ' trading' : '') + '">' +
    (editing || mine || trading ? '' : '<h2>' + copy.resale + '</h2>') + body + '</section>' + action + '</div></div></section>';
}

function terms(state) {
  const release = state.release;
  const mainEdition = !pilot && release?.contractVersion === 5;
  const primaryFee = release?.primaryFeeBps;
  const proceeds = Number.isInteger(primaryFee) && primaryFee > 0
    ? format(copy.primaryFeeInPrice, { percent: number(primaryFee / 100) }) + ' ' + copy.treasuryTerms
    : copy.treasuryTerms;
  const source = decodeURIComponent(document.documentElement.dataset.contestSource || '');
  const credits = source.startsWith('https://contest.com/') ? `<a class="line" href="${esc(source)}" target="_blank" rel="noopener noreferrer">${icon('link')}<span>${copy.contestCredits}</span>${icon('external', 'end')}</a>` : '';
  const sections = [
    ...(mainEdition ? [['wallet', copy.pricingTerms, copy.primaryPriceTerms]] : []),
    ['holders', copy.voting, rules(state) + (mainEdition ? ' ' + copy.votingLimits : '')],
    ...(mainEdition ? [['market', copy.resale, copy.resaleTerms]] : []),
    ['wallet', copy.proceeds, proceeds],
    ['link', copy.referrals, referralText(release)],
  ].map(([glyph, title, body]) => `<section class="term-rule">${icon(glyph)}<div><h3>${title}</h3><p>${esc(body)}</p></div></section>`).join('');
  return `<section class="terms-view">${heading(copy.terms)}
    <div class="gift-card">${art()}<div><h2>${copy.gift}</h2><p>${copy.giftEdition}</p></div>${pilot ? '<p class="test-terms">' + copy.testTerms + '</p>' : ''}</div>
    <dl class="term-facts"><div><dt>${copy.sharePerNft}</dt><dd>${copy.onePercent}</dd></div><div><dt>${copy.votesPerNft}</dt><dd>${copy.oneVote}</dd></div></dl>
    <div class="term-rules">${sections}</div>
    <div class="profile-menu">${verifiedVoting(state) ? row('voting', 'holders', copy.voting) : ''}${credits}${row('privacy', 'lock', copy.privacy)}</div></section>`;
}

function privacy() {
  return heading(copy.privacy) + `<div class="body-copy"><p>${copy.profilePrivacy}</p>
    <h3>${copy.publicRanking}</h3><p>${copy.rankingPrivacy}</p>
    <h3>${copy.wallet}</h3><p>${copy.walletPrivacy}</p></div>`;
}

function holders(state) {
  const { page, pages, error, loading } = state.ranking;
  const entry = pages.get(page);
  let content = heading(copy.holders);
  if (error) content += '<div class="inline-status"><p class="note">' + esc(error) + '</p>' + button('reload-holders', copy.repeat, 'text-button') + '</div>';
  const columns = '<div class="ranking-heading"><span>' + copy.holderLabel + '</span><span>' + copy.share + '</span></div>';
  if (!entry) {
    if (error) return content;
    const row = '<div class="holder"><span class="skeleton-rank"></span><div class="skeleton-name"></div><span class="skeleton-share"></span></div>';
    return content + '<div class="ranking-card ranking-skeleton" role="status"><span class="visually-hidden">' + copy.loadingHolders + '</span>' +
      '<div aria-hidden="true">' + columns + '<div class="skeleton-rows">' + row.repeat(5) + '</div></div></div>';
  }
  if (!entry.indexedAt || !entry.holders.length) {
    const pending = !entry.indexedAt && state.release?.phase !== 'prelaunch';
    const title = entry.indexedAt ? copy.noHoldersTitle : pending ? copy.awaitOwnership : copy.holdersAfterLaunch;
    const body = entry.indexedAt ? copy.noHolders : pending ? copy.holdersUpdating : copy.holdersAbout;
    content += '<div class="holders-empty">' + empty('holders', title, body) + '</div>';
  } else {
    const first = page * 25 + 1;
    const rows = entry.holders.map((holder, i) => {
      const mine = holder.owner === state.profile?.wallet;
      const rank = first + i;
      return '<li class="holder' + (mine ? ' mine' : '') + '"><span class="rank' + (rank === 1 ? ' leader' : '') + '">' + number(rank) + '</span>' +
        '<div class="holder-name"><bdi>' + esc(holder.name || shortAddress(holder.owner)) + '</bdi>' + (mine ? ' <small>' + copy.you + '</small>' : '') +
        '<span>' + number(holder.count) + ' NFT</span></div><strong>' + percent(holder.count) + '%</strong></li>';
    }).join('');
    content += '<div class="ranking-card">' + columns +
      '<ol class="ranking" role="list" start="' + first + '">' + rows + '</ol></div>';
  }
  if (page || entry.more) content += '<div class="pager">' + button('previous-page', copy.back, 'secondary', loading || !page) + button('next-page', copy.next, 'secondary', loading || !entry.more) + '</div>';
  if (state.profile?.parts.length && entry.indexedAt && !entry.holders.some(h => h.owner === state.profile.wallet)) content += button('my-rank', copy.myRank, 'text-button', loading);
  if (entry.indexedAt) content += '<p class="note ranking-updated">' + copy.updated + esc(updated(entry.indexedAt)) + '</p>';
  return content;
}

function profile(state) {
  const p = state.profile;
  let content = heading(copy.profile);
  if (!p) content += gate(state, copy.profileLogin);
  else {
    const initial = [...(p.name?.trim() || 'D')][0];
    const photo = state.photo ? `<img src="${esc(state.photo)}" alt="" referrerpolicy="no-referrer">` : '';
    content += `<div class="profile-card"><div class="avatar" aria-hidden="true">${esc(initial)}${photo}</div>
      <div><h2 class="break">${esc(p.name || copy.yourProfile)}</h2><p class="note">${p.wallet ? copy.wallet + ' · ' + esc(shortAddress(p.wallet)) : copy.noWallet}</p></div></div>`;
    if (!p.wallet) content += button('connect-wallet', state.walletStatus || copy.connect, 'primary', !!state.busy);
    else if (p.indexedAt) content += `<p class="holding-total">${percent(p.parts.length)}% <span>· ${number(p.parts.length)} ${p.parts.length === 1 ? copy.nft : copy.nfts}</span></p>`;
    else content += `<p class="section-copy">${copy.pendingOwnership}</p>`;
  }
  const release = state.release;
  const votingRelease = release?.partsCollection && release.phase !== 'prelaunch' && [3, 4, 5].includes(release.contractVersion);
  return content + '<div class="profile-shortcuts">' + [
    row('parts', 'layers', copy.parts), row('invite', 'link', copy.referrals),
  ].join('') + '</div><div class="profile-menu">' + [
    row('orders','layers',copy.orders),
    !pilot ? row('chat', 'chat', copy.chat) : '', row('terms', 'gift', copy.terms), row('settings', 'settings', copy.settings),
    votingRelease || verifiedVoting(state) ? row('voting', 'holders', copy.voting) : '',
    !pilot && p?.canManagePrice ? '<a class="line" data-webview href="/admin.html">'+icon('settings')+'<span>'+copy.adminPanel+'</span>'+icon('chevron','end')+'</a>' : '',
  ].join('') + '</div>';
}
function parts(state) {
  const p = state.profile;
  let content = heading(copy.parts);
  if (!p) return content + gate(state, copy.partsLogin);
  if (!p.wallet) return content + empty('layers', copy.linkFirst, copy.walletLookup) + button('connect-wallet', state.walletStatus || copy.connect, 'primary page-action', !!state.busy);
  if (!p.indexedAt) return content + empty('layers', copy.awaitOwnership, copy.partsAfterLaunch);
  if (!p.parts.length) return content + empty('layers', copy.noParts, copy.emptyWallet);
  return content + '<div class="owned-parts">' + p.parts.map(part => `<button type="button" class="owned-card" data-part="${Number(part.idx)}">
    <img src="${nftImage(state,part.idx)}" width="576" height="576" loading="lazy" decoding="async" alt="">
    <span>Part #${partNumber(part.idx)}</span></button>`).join('') + '</div>';
}

function invite(state) {
  const p = state.profile;
  let content = heading(copy.invite, referralText(state.release));
  if (!p) return content + gate(state, copy.inviteLogin);
  const invite = referralEntry(state.bot, p.invite);
  if (!invite) return content + `<p class="note page-action">${copy.requestFailed}</p>`;
  const share = telegramShareURL(invite, copy.shareText);
  if (!state.storefrontClosed) content += `<label class="input-label" for="invite-link">${copy.yourLink}</label><input class="copy-field" id="invite-link" type="text" readonly value="${esc(invite)}">
    <div class="page-action">${telegramLink(share, copy.shareTelegram)}${button('copy-invite', copy.copyLink, 'secondary')}</div>
    ${details([fact(copy.invited, number(p.invited))])}`;
  if (p.pendingRewardCount) content += details([fact(copy.pendingDeals, number(p.pendingRewardCount))]);
  if (p.rewards && Object.values(p.rewards).some(amount => BigInt(amount) > 0n)) {
    const ticker = state.release?.ticker ?? '';
    const balances = [['available', copy.rewardAvailable], ['paid', copy.rewardPaid]];
    if (BigInt(p.rewards.pending || '0') > 0n) balances.splice(1, 0, ['pending', copy.rewardPending]);
    content += details(balances.map(([key, label]) => fact(label, (nanoAmount(p.rewards[key]) + ' ' + ticker).trim())));
  } else content += `<p class="note">${copy.noRewards}</p>`;
  return content + withdrawalView(state);
}
function chat(state) {
  return '<section class="chat-view">' + heading(copy.chat) + chatAccess(state) + messagePermission(state) + '</section>';
}
function chatAccess(state) {
  const p = state.profile;
  const buy = button('choose-parts',primarySoldOut(state) ? copy.viewMarket : copy.buyPart,'primary page-action');
  if (!p) return state.auth === 'guest' ? empty('lock',copy.chatClosed,copy.onePartRequired) + buy +
    telegramLink(state.telegramEntry,copy.openTelegram,'secondary') : gate(state, copy.chatLogin);
  if (!state.release) return loadRelease(state);
  if (state.release.phase === 'prelaunch' || !state.release.chatEnabled)
    return p.indexedAt && p.parts.length ? empty('chat',copy.chatClosed,copy.holderChatPending) : empty('lock',copy.chatClosed,copy.onePartRequired) + buy;
  if (!p.wallet) return empty('lock',copy.onePart,copy.onePartRequired) + buy + button('connect-wallet',state.walletStatus || copy.connect,'secondary page-action',!!state.busy);
  if (!p.indexedAt) return empty('chat', copy.ownershipCheck, copy.holdersUpdating);
  if (!p.parts.length) return empty('lock', copy.onePart, copy.chatEligibility) + buy;
  return button('open-chat', copy.joinChat, 'primary page-action', !!state.busy);
}
function settings(state) {
  const p = state.profile;
  let content = '<section class="settings-view">' + heading(copy.settings) +
    `<button class="replay-card" data-action="replay-intro">${icon('replay')}<span>${copy.replayIntro}</span>${icon('chevron', 'end')}</button>
    <div class="profile-menu preferences"><label class="line" for="language">${icon('language')}<span>${copy.language}</span>
    <span class="language-choice"><select id="language"><option value="auto" ${languageMode === 'auto' ? 'selected' : ''}>${copy.automatic}</option><option value="ru" ${languageMode === 'ru' ? 'selected' : ''}>Русский</option><option value="en" ${languageMode === 'en' ? 'selected' : ''}>English</option></select>${icon('chevron')}</span></label>
    <label class="line switch">${icon('vibration')}<span>${copy.vibration}</span><input class="toggle" id="vibration" type="checkbox" ${state.vibration ? 'checked' : ''}></label>
    ${p ? `<label class="line switch">${icon('profile')}<span>${copy.publicNameHint}</span><input class="toggle" id="public-name" type="checkbox" ${p.publicName ? 'checked' : ''} ${state.busy ? 'disabled' : ''}></label>` : ''}</div>`;
  const wallet = p?.wallet ? '<p class="wallet-address" dir="ltr">' + esc(walletAddress(p.wallet)) + '</p><div class="wallet-actions">'
    + button('connect-wallet', state.walletStatus || copy.changeWallet, 'secondary', !!state.busy)
    + button('unlink-wallet', copy.disconnect, 'secondary', !!state.busy) + '</div>'
    : p ? button('connect-wallet', state.walletStatus || copy.connect, 'secondary', !!state.busy) : gate(state, copy.settingsLogin);
  content += `<section class="settings-wallet"><h2>${icon('wallet')}${copy.wallet}</h2>${wallet}</section>`;
  return content + '<div class="profile-menu">' + row('terms', 'gift', copy.terms) + row('privacy', 'lock', copy.privacy)
    + telegramLink(state.bot, copy.helpBot, 'line', 'chat') + '</div></section>';
}
