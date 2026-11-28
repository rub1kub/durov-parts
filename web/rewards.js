import { expectedNetwork } from './environment.js';
import { copy, format } from './i18n.js';
import { isNano, signableTransaction } from './transaction.js';
import { escapeHtml as esc, fact, nanoAmount, remember, shortAddress, stored } from './ui.js';

const positive = value => isNano(value) && BigInt(value) > 0n;
const quotes = new Map();
export function cachedWithdrawal(scope, quote) {
  if (quote === null) quotes.delete(scope);
  else if (quote) quotes.set(scope, quote);
  return quotes.get(scope);
}
export const newWithdrawal = () => ({ quote: null, consent: '', message: '', reconnect: false });

export function rewardScope(state) {
  const { profile, release } = state;
  return release?.network === expectedNetwork && release.partsCollection && profile?.wallet
    ? 'withdraw.' + release.partsCollection + '.' + profile.wallet : '';
}
export function withdrawAmounts(state, source) {
  const p=state.profile;
  return source==='market'
    ? {credit:p?.market?.balanceNano,paid:p?.market?.paidNano,pending:p?.market?.pendingNano}
    : {credit:p?.withdrawableNano,paid:p?.rewards?.paid,pending:p?.rewards?.pending};
}
export function canWithdraw(state, source='referral') {
  return Boolean(rewardScope(state) && !state.releaseError && state.release.indexedAt &&
    positive(withdrawAmounts(state,source).credit));
}
export function pendingWithdrawal(state) {
  const scope = rewardScope(state);
  if (!scope) return null;
  try {
    const hint = JSON.parse(stored(scope, 'null'));
    if (!isNano(hint?.paid) || !positive(hint.credit) || !Number.isSafeInteger(hint.until)) return null;
    const cached = quotes.get(scope);
    if (hint.kind === 'prepared' && validWithdrawal(cached, state.profile.wallet) && cached.creditNano === withdrawAmounts(state,hint.source).credit) return null;
    return hint;
  } catch { return null; }
}
export function reconcileWithdrawal(state) {
  const pending = pendingWithdrawal(state), paid = withdrawAmounts(state,pending?.source).paid;
  if (pending && isNano(paid) && BigInt(paid) >= BigInt(pending.paid) + BigInt(pending.credit)) {
    remember(rewardScope(state), '');
  }
}
export function validWithdrawal(quote, wallet) {
  if (!positive(quote?.creditNano) || !isNano(quote.reserveNano) || !signableTransaction(quote.transaction, wallet)) return false;
  if (quote.totalCreditNano != null && (!isNano(quote.totalCreditNano) || BigInt(quote.totalCreditNano) < BigInt(quote.creditNano))) return false;
  const messages = quote.transaction.messages;
  return messages.length === 1 && BigInt(messages[0].amount) === BigInt(quote.reserveNano);
}
export function withdrawalTerms(quote) {
  if (!quote) return '';
  const tx = quote.transaction;
  return JSON.stringify([quote.creditNano, quote.totalCreditNano, quote.reserveNano, tx.network, tx.from, tx.messages]);
}
export function clearWithdrawal(state) {
  state.withdrawal = newWithdrawal();
}

export function withdrawalView(state, source='referral') {
  if (!rewardScope(state)) return '';
  const review = state.withdrawal, pending = pendingWithdrawal(state);
  const disabled = state.busy ? 'disabled' : '';
  const message = review.message ? '<p class="note page-action" role="status">' + esc(review.message) + '</p>' : '';
  const refresh = '<button class="text-button" data-action="refresh-reward" ' + disabled + '>' + copy.refresh + '</button>';
  if (pending) {
    const hint = pending.kind === 'prepared' ? copy.preparedReward : pending.kind === 'unknown' ? copy.uncertainReward : copy.waitRewardReceipt;
    const retry = canWithdraw(state,source) && pending.until <= Date.now() / 1000 && !positive(withdrawAmounts(state,pending.source).pending)
      ? '<button class="secondary" data-action="prepare-reward" ' + disabled + '>' + copy.reviewWithdrawal + '</button>' : '';
    return message + '<p class="note page-action" role="status">' + esc(hint) + '</p>' + refresh + retry;
  }
  if (!canWithdraw(state,source)) return message + (positive(withdrawAmounts(state,source).pending)
    ? '<p class="note page-action" role="status">' + copy.waitRewardReceipt + '</p>' + refresh : '');
  const quote = review.quote, wallet = state.profile.wallet;
  if (!validWithdrawal(quote, wallet)) {
    return message + '<button class="primary page-action" data-action="prepare-reward" ' + disabled + '>' + (source==='market'?copy.withdrawBalance:copy.collectReward) + '</button>';
  }
  const amount = value => nanoAmount(value) + ' ' + state.release.ticker;
  const total = quote.totalCreditNano ?? quote.creditNano;
  const extra = BigInt(total) > BigInt(quote.creditNano);
  const accepted = review.consent === withdrawalTerms(quote);
  const reconnect = review.reconnect ? '<button class="secondary" data-action="connect-wallet" ' + disabled + '>' + copy.connect + '</button>' : '';
  return '<section class="page-action" aria-label="' + esc(copy.withdrawReview) + '"><h2>' + copy.withdrawReview + '</h2>' + message +
    '<div class="details">' + fact(source==='market'?copy.walletPayout:copy.rewardToReceive, amount(quote.creditNano)) + (extra ? fact(copy.totalReceipt, amount(total)) : '') + fact(copy.signingAmount, amount(quote.reserveNano)) + fact(copy.wallet, shortAddress(wallet)) + '</div>' +
    '<label class="consent"><input type="checkbox" id="reward-consent" ' + (accepted ? 'checked ' : '') + disabled + '><span>' +
    esc(format(extra ? copy.withdrawCombined : copy.withdrawConsent, { credit: amount(quote.creditNano), total: amount(total), reserve: amount(quote.reserveNano) })) + '</span></label>' +
    '<button class="primary" data-action="sign-reward" ' + (!accepted || state.busy ? 'disabled' : '') + '>' + copy.signOrder + '</button>' + reconnect +
    '<button class="text-button" data-action="cancel-reward" ' + disabled + '>' + copy.cancelWithdrawal + '</button></section>';
}
