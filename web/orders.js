import {walletAddress} from './address.js';
import {MAX_BATCH,reserveFor} from '../server/purchase-limits.mjs';
import {transactionExplorer} from './tonscan.js';
import { copy, format } from './i18n.js';
import { expectedNetwork } from './environment.js';
import { isNano as money, signableTransaction } from './transaction.js';
import { escapeHtml as esc, fact, nanoAmount, number, percent, remember, shortAddress, stored } from './ui.js';

const closed = new Set(['confirmed', 'failed', 'expired']);

export function canOrder(release) {
  return release?.network === expectedNetwork && release.phase === 'primary' && (release.contractVersion !== 5 || release.availablePrimary > 0) && money(release.primaryPriceNano) && BigInt(release.primaryPriceNano) > 0n;
}
export function orderDraft(key, quantity) {
  let draft;
  try { draft = JSON.parse(stored(key, 'null')); } catch {}
  if (draft?.quantity === quantity && typeof draft.requestId === 'string') return draft;
  draft = { quantity, requestId: crypto.randomUUID() };
  remember(key, JSON.stringify(draft));
  return draft;
}
export function clearDraft(key, requestId) {
  try { if (JSON.parse(stored(key, 'null'))?.requestId === requestId) remember(key, ''); } catch {}
}
export function batchHint(wallet, batch) {
  try { return JSON.parse(stored('batch.' + wallet + '.' + batch.orderId, 'null')); } catch { return null; }
}
export function markBatch(wallet, batch, kind) {
  remember('batch.' + wallet + '.' + batch.orderId, JSON.stringify({ kind, until: batch.transaction.validUntil }));
}
export function finished(order) {
  return closed.has(order.status) || order.confirmed === order.quantity;
}
export function nextBatch(order) {
  if (!order || finished(order)) return null;
  return order.batches.find(batch => !closed.has(batch.status)) || null;
}
export function signable(batch,wallet,order,release) {
  if (batch?.status!=='quoted' || !signableTransaction(batch.transaction,wallet)) return false;
  const target=walletAddress(release?.partsCollection),message=batch.transaction.messages[0];
  const priced = release?.contractVersion === 5
    ? Number.isInteger(order?.priceRevision) && order.priceRevision === release.priceRevision
    : order?.priceRevision == null;
  return priced && !!target && walletAddress(message.address)===target &&
    walletAddress(order?.collection)===target && batch.transaction.messages.length===1 &&
    !message.stateInit && order.unitPriceNano===release.primaryPriceNano &&
    money(order.unitPriceNano) && Number.isInteger(batch.quantity) && batch.quantity>0 && batch.quantity<=MAX_BATCH &&
    BigInt(message.amount)===BigInt(order.unitPriceNano)*BigInt(batch.quantity)+reserveFor(batch.quantity);
}
export function reviewedPayment(quantity, unitPrice) {
  const transfers = Math.ceil(quantity / MAX_BATCH);
  const amount = BigInt(unitPrice) * BigInt(quantity) +
    BigInt(transfers - 1) * reserveFor(MAX_BATCH) + reserveFor((quantity - 1) % MAX_BATCH + 1);
  return { transfers, amount };
}
export function quoteKey(order, batch) {
  const tx = batch?.transaction;
  if (!tx) return '';
  return JSON.stringify([order.id, order.collection, order.priceRevision, order.quantity, order.unitPriceNano, order.totalNano, order.reserveNano,
    order.confirmed, batch.orderId, batch.quantity, tx.network, tx.from, tx.validUntil, tx.messages]);
}
export function awaitingChain(hint) {
  return hint && ['signing', 'submitted', 'unknown'].includes(hint.kind);
}
export function statusLabel(order, wallet) {
  if (order.status === 'confirmed' || order.confirmed === order.quantity) return copy.orderConfirmed;
  if (order.status === 'expired') return copy.orderExpired;
  if (order.status === 'failed') return copy.orderFailed;
  if (order.confirmed > 0) return copy.orderPartial;
  const batch = nextBatch(order);
  if (batch && awaitingChain(batchHint(wallet, batch))) return copy.orderPending;
  return order.status === 'quoted' ? copy.orderCreated : copy.orderPending;
}
const amount = (value, release) => money(value) && release?.ticker ? nanoAmount(value) + ' ' + release.ticker : '—';

export function orderList(state) {
  const retry = `<button class="text-button" data-action="refresh-orders">${copy.refresh}</button>`;
  const message = state.ordersError ? `<p class="note" role="status">${esc(state.ordersError)}</p>` : '';
  if (!state.orders.length) return message + `<p class="section-copy page-action">${state.ordersLoaded ? copy.noOrders : copy.loadingOrders}</p>` + retry;
  return message + '<div class="link-list">' + state.orders.map(order =>
    `<button class="line" data-order="${esc(order.id)}"><span>${number(order.quantity)} NFT · ${percent(order.quantity)}%<small>${esc(statusLabel(order, state.profile?.wallet))}</small></span><span class="note">${esc(amount(order.totalNano, state.release))}</span></button>`
  ).join('') + '</div>' + retry;
}

export function orderDetail(state) {
  const order = state.orders.find(order => String(order.id) === state.orderId);
  if (!order) return orderList(state);
  const release = state.release;
  const wallet = state.profile?.wallet;
  const batch = nextBatch(order);
  const hint = batch ? batchHint(wallet, batch) : null;
  const pending = awaitingChain(hint);
  const unlocked = !pending || (hint.until <= Date.now() / 1000 && state.retryBatch === String(batch.orderId));
  const canSign = canOrder(release) && !state.releaseError && !state.ordersError && unlocked && signable(batch,wallet,order,release);
  const attached = canSign ? String(batch.transaction.messages.reduce((sum, message) => sum + BigInt(message.amount), 0n)) : null;
  const total = order.batches.length === 1 && attached !== null ? attached : String(BigInt(order.totalNano) + BigInt(order.reserveNano));
  let html = `<p class="section-copy order-status" role="status">${esc(statusLabel(order, wallet))} · ${format(copy.confirmedQuantity, { count: number(order.confirmed), total: number(order.quantity) })}</p>
    <div class="details">${fact(copy.partsCount, number(order.quantity) + ' NFT · ' + percent(order.quantity) + '%')}${order.quantity > 1 ? fact(copy.unitPrice, amount(order.unitPriceNano, release)) : ''}${fact(copy.partsCost, amount(order.totalNano, release))}${fact(copy.orderTransfer, amount(total, release))}</div>`;
  const issued = order.issuedParts?.filter(part => Number.isInteger(part.index) && part.index >= 0 && part.index < 1000 && /^[a-f0-9]{64}$/.test(part.transactionHash));
  if (issued?.length) {
    const links = issued.map(part => '<a href="' + transactionExplorer(part.transactionHash,order.network) + '" target="_blank" rel="noopener noreferrer">Part ' +
      String(part.index + 1).padStart(3,'0') + '</a>').join('');
    html += '<details class="issued-nfts"' + (issued.length <= 4 ? ' open' : '') + '><summary>' + copy.issuedNfts + ' · ' + number(issued.length) + '</summary><div>' + links + '</div></details>';
  }
  if (state.ordersError) html += `<p class="note error" role="status">${esc(state.ordersError)}</p>`;
  if (batch && !finished(order)) {
    const index = order.batches.indexOf(batch);
    if (order.batches.length > 1) html += `<h2 class="subhead">${format(copy.batchNumber, { current: number(index + 1), total: number(order.batches.length) })}</h2>`;
    if (hint?.kind === 'declined') html += `<p class="note page-action" role="status">${copy.signatureDeclined}</p>`;
    if (pending) html += `<p class="note page-action" role="status">${hint.kind === 'submitted' ? copy.walletSubmitted : copy.checkChain}</p>`;
    if (canSign) {
      html += `<div class="details">${fact(copy.wallet, shortAddress(wallet))}${order.batches.length > 1 ? fact(format(copy.batchTransfer, {count:number(batch.quantity)}), amount(attached, release)) : ''}</div>
        <button class="primary" data-action="sign-order" ${state.busy ? 'disabled' : ''}>${state.busy === 'signature' ? copy.confirmWallet : copy.signOrder}</button>`;
    } else if (pending && hint.until <= Date.now() / 1000 && !unlocked) {
      html += `<button class="secondary" data-action="retry-batch">${copy.reviewRetry}</button>`;
    } else if (batch.transaction && batch.transaction.from !== wallet) {
      html += `<p class="note page-action">${copy.reconnectBuyer}</p>`;
    } else if (batch.transaction?.validUntil <= Date.now() / 1000 && !pending) html += `<p class="note page-action">${copy.quoteExpired}</p>`;
    const unavailable = batch.status === 'quoted' && !batch.transaction && canOrder(release);
    if (unavailable) html += `<p class="note page-action">${copy.quoteUnavailable}</p>`;
    if (unavailable || state.needsWallet || !wallet || (batch.transaction && batch.transaction.from !== wallet))
      html += `<button class="secondary page-action" data-action="connect-wallet" ${state.busy ? 'disabled' : ''}>${copy.connect}</button>`;
  }
  return html + `<div class="order-footer"><span class="note break">${copy.orderReference} ${esc(order.id)}</span><button class="text-button" data-action="refresh-orders" ${state.busy ? 'disabled' : ''}>${copy.refresh}</button></div>`;
}
