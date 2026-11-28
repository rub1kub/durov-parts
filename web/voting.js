import { expectedNetwork } from './environment.js';
import { copy, format } from './i18n.js';
import { isNano, signableTransaction, withSignatureLock } from './transaction.js';
import { escapeHtml as esc, fact, nanoAmount, number, partNumber, remember, stored } from './ui.js';

export const newVoting = () => ({ data: null, loadFailed: false, count: 4, quote: null, consent: false, message: '' });
const labels = version => version === 4
  ? { idle: copy.voteIdle, open: copy.voteOpen, keep: copy.voteKept, no_majority: copy.voteNoMajority, sell: copy.voteDecidedSell, upgrade_sell: copy.voteDecidedUpgrade }
  : { idle: copy.voteIdle, open: copy.voteOpen, keep: copy.voteKept, sell_approved: copy.voteSaleApproved };
const choices = version => ({ keep: copy.voteKeep, sell: version === 4 ? copy.voteSellWhole : copy.voteSell, upgrade_sell: copy.voteUpgrade, open: copy.voteStart, finish: copy.voteFinish });
const validIndex = i => Number.isInteger(i) && i >= 0 && i < 1000;
const validIndices = list => Array.isArray(list) && list.every(validIndex) && new Set(list).size === list.length;
const openIndex = q => q.index ?? q.indices?.[0];
export function verifiedVoting(state) {
  const data = state.voting.data;
  if (!data || ![3,4].includes(data.version)) return false;
  const counts = data.version === 4 ? [data.keepVotes,data.sellVotes,data.upgradeSellVotes] : [data.keepVotes,data.sellVotes];
  const release = state.release, now = Date.now() / 1000;
  return Boolean(release?.network === expectedNetwork && !state.releaseError && release.partsCollection &&
    (release.contractVersion == null || (release.contractVersion === 5 ? 4 : release.contractVersion) === data.version) && data.supported === true &&
    data.threshold === 501 && data.total === 1000 && Number.isInteger(data.round) && data.round >= 0 &&
    counts.every(n => Number.isInteger(n) && n >= 0) && counts.reduce((a,b) => a + b, 0) <= 1000 &&
    data.indexedAt >= now - 120 && data.indexedAt <= now + 30 && Object.hasOwn(labels(data.version), data.state) &&
    validIndices(data.eligibleIndices) && (data.version !== 4 || validIndices(data.eligibleOpenIndices)));
}
const scope = state => 'vote.' + state.release?.partsCollection + '.' + state.profile?.wallet;
function pending(state) {
  if (!state.profile?.wallet) return null;
  try { return JSON.parse(stored(scope(state), 'null')); } catch { return null; }
}
function allowed(state, action, round, indices, index) {
  if (!verifiedVoting(state) || state.auth !== 'ready' || !state.profile?.wallet) return false;
  const data = state.voting.data;
  if (action === 'open') return data.canOpen === true && round === data.round + 1 &&
    (data.version !== 4 || data.eligibleOpenIndices.includes(index));
  if (action === 'finish') return data.canFinish === true && round === data.round;
  return action === 'cast' && data.canVote === true && round === data.round && data.endsAt > Date.now() / 1000 &&
    Array.isArray(indices) && indices.length > 0 && indices.length <= 4 && new Set(indices).size === indices.length &&
    indices.every(index => data.eligibleIndices.includes(index));
}
function validQuote(state, q) {
  if (!q || !allowed(state, q.action, q.round, q.indices, openIndex(q)) || !signableTransaction(q.transaction, state.profile.wallet)) return false;
  const four = state.voting.data.version === 4;
  if (four && q.action === 'open' && (!validIndices(q.indices) || q.indices.length !== 11 ||
      !q.indices.every(i => state.voting.data.eligibleOpenIndices.includes(i)))) return false;
  const fee = q.action === 'finish' ? '40000000' : q.action === 'open' && expectedNetwork === '-239' ? '160000000' : '60000000';
  return (!four || q.transaction.messages.every(m => m.amount === fee)) &&
    (q.action !== 'cast' || ((four ? ['keep','sell','upgrade_sell'] : ['keep','sell']).includes(q.choice) && q.weight === q.indices.length)) &&
    q.transaction.messages.length === (q.action === 'cast' ? q.indices.length : 1) &&
    isNano(q.reserveNano) && q.transaction.messages.reduce((n, m) => n + BigInt(m.amount), 0n) === BigInt(q.reserveNano);
}
function executionView(data, ticker) {
  if (data.version !== 4) return '';
  const exec = data.execution;
  let html = data.nextOpenAt > Date.now() / 1000 && ['no_majority','keep'].includes(data.state)
    ? '<p class="note">' + esc(copy.nextRound + ' ' + new Date(data.nextOpenAt * 1000).toLocaleString(document.documentElement.lang)) + '</p>' : '';
  const last = data.lastDecision;
  if (last && Number.isInteger(last.round) && last.round > 0 && last.round < data.round && last.closedAt > 0 &&
      /^[0-9a-f]{64}$/i.test(last.txHash || '') && Object.hasOwn(labels(4), last.outcome)) {
    html += fact(copy.previousDecision + ' · ' + number(last.round), labels(4)[last.outcome]);
  }
  if (!exec) return html;
  const status = { awaiting_readiness: copy.awaitCustody, awaiting_custodian_report: copy.awaitReport, awaiting_proceeds: copy.awaitProceeds, settled: copy.settledProceeds }[exec.phase];
  if (!status) return html;
  html += '<p class="section-copy">' + esc(status) + '</p>';
  const sum = (label, value) => isNano(value) ? fact(label, nanoAmount(value) + ' ' + ticker) : '';
  if (exec.reportedAt > 0 && ['awaiting_proceeds','settled'].includes(exec.phase))
    html += sum(copy.reportedPrice, exec.grossNano) + (exec.choice === 'upgrade_sell' ? sum(copy.upgradeCost, exec.upgradeCostNano) : '');
  if (exec.phase === 'settled' && exec.fundedAt > 0) html += sum(copy.paidIn, exec.depositedNano) + sum(copy.perPart, exec.perPartNano);
  return html;
}
export function votingView(state) {
  if (!verifiedVoting(state)) return '';
  const v = state.voting, d = v.data, q = v.quote, disabled = state.busy ? 'disabled' : '';
  const button = (action, label) => '<button class="secondary" data-action="' + action + '" ' + disabled + '>' + esc(label) + '</button>';
  const status = d.state === 'open' && (d.canFinish || d.endsAt <= Date.now() / 1000) ? copy.voteEnded : labels(d.version)[d.state];
  let html = '<section class="page-action"><p class="section-copy">' + status + '</p><div class="details">' +
    fact(copy.voteRound, number(d.round)) + fact(copy.voteKeep, number(d.keepVotes) + (d.version === 4 ? ' / ' + number(d.threshold) : '')) + fact(choices(d.version).sell, number(d.sellVotes) + ' / ' + number(d.threshold)) +
    (d.version === 4 ? fact(copy.voteUpgrade, number(d.upgradeSellVotes) + ' / ' + number(d.threshold)) : '') +
    (state.profile?.wallet && d.canVote ? fact(copy.voteEligible, number(d.eligibleIndices.length)) : '') + '</div><p class="note">' + copy.voteWeightRule + '</p>' + executionView(d, state.release.ticker);
  if (v.message) html += '<p class="note" role="status">' + esc(v.message) + '</p>';
  const hint = pending(state);
  if (hint && hint.until > Date.now() / 1000) html += '<p class="note" role="status">' + copy.voteWaiting + '</p>';
  else if (validQuote(state, q)) {
    const action = choices(d.version)[q.choice || q.action], fee = nanoAmount(q.reserveNano) + ' ' + state.release.ticker;
    const indices = q.indices || [];
    const parts = indices.map(i => '#' + partNumber(i)).join(', ');
    html += '<div class="details">' + fact(copy.voteAction, action) + (parts ? fact(copy.parts, parts) + (q.action === 'cast' ? fact(copy.voteWeight, number(q.weight)) : '') : '') + fact(copy.signingAmount, fee) + '</div>' +
      '<label class="consent"><input id="vote-consent" type="checkbox" ' + (v.consent ? 'checked ' : '') + disabled + '><span>' +
      esc(format(copy.voteConsent, { action, fee })) + '</span></label><button class="primary" data-action="sign-vote" ' + (!v.consent || state.busy ? 'disabled' : '') +
      '>' + copy.signOrder + '</button>' + button('cancel-vote', copy.cancel);
  } else if (state.profile?.wallet) {
    if (d.canOpen && (d.version !== 4 || d.eligibleOpenIndices.length)) html += button('open-vote', copy.voteStart);
    if (d.canFinish) html += button('finish-vote', copy.voteFinish);
    const max = Math.min(4, d.eligibleIndices?.length || 0);
    if (d.canVote && max > 0) {
      const options = Array.from({ length: max }, (_, i) => '<option ' + (Math.min(v.count, max) === i + 1 ? 'selected' : '') + '>' + (i + 1) + '</option>');
      html += '<label class="line"><span>' + copy.voteBatchSize + '</span><select id="vote-count">' + options.join('') + '</select></label><div class="' + (d.version === 4 ? 'vote-choices' : 'pager') + '">' +
        button('keep-vote', copy.voteKeep) + button('sell-vote', choices(d.version).sell) + (d.version === 4 ? button('upgrade-vote', copy.voteUpgrade) : '') + '</div>';
    }
  } else if (state.profile && (d.canVote || d.canOpen || d.canFinish || (d.version === 4 && (d.canRequestRound || d.state === 'open')))) html += button('connect-wallet', copy.connect);
  return html + '<button class="text-button" data-action="refresh-vote">' + copy.refresh + '</button></section>';
}

export function votingActions(state, { api, render, runAction, visible }) {
  let version = 0;
  async function load() {
    if (!visible()) return false;
    const n = ++version, key = scope(state);
    if (state.voting.loadFailed) { state.voting.loadFailed = false; render(); }
    try {
      const data = await api('voting');
      if (n !== version || key !== scope(state) || !visible()) return false;
      state.voting.data = data;
      const h = pending(state);
      if (h && verifiedVoting(state) && (data.round > h.round || (h.action === 'open' && data.round >= h.round) ||
        (h.action === 'finish' && data.state !== 'open') || (h.action === 'cast' && Array.isArray(h.indices) && !h.indices.some(i => data.eligibleIndices.includes(i))))) remember(scope(state), '');
      if (!validQuote(state, state.voting.quote)) { state.voting.quote = null; state.voting.consent = false; }
      render();
      return verifiedVoting(state);
    } catch {
      if (n === version && key === scope(state) && visible()) {
        state.voting.loadFailed = true; state.voting.data = null; state.voting.quote = null; state.voting.consent = false; render();
      }
      return false;
    }
  }
  function prepare(intent) {
    return runAction('vote-quote', async () => {
      if (!await load()) return;
      const v = state.voting, d = v.data;
      const key = scope(state), cast = ['keep','sell','upgrade_sell'].includes(intent);
      if (intent === 'upgrade_sell' && d.version !== 4) return;
      const body = cast ? { action: 'cast', choice: intent, round: d.round, indices: d.eligibleIndices.slice(0, v.count) }
        : { action: intent, round: intent === 'open' ? d.round + 1 : d.round, ...(intent === 'open' && d.version === 4 ? { index: d.eligibleOpenIndices[0] } : {}) };
      if (!allowed(state, body.action, body.round, body.indices, body.index) || pending(state)?.until > Date.now() / 1000) return;
      const q = await api('voting', body);
      if (!visible() || key !== scope(state) || !validQuote(state, q) || q.action !== body.action || q.round !== body.round ||
          (body.index != null && openIndex(q) !== body.index) ||
          (cast && (q.choice !== intent || JSON.stringify(q.indices) !== JSON.stringify(body.indices)))) throw new Error(copy.quoteChanged);
      v.quote = q; v.consent = false; v.message = '';
    });
  }
  function sign() {
    return runAction('vote-sign', async () => {
      const v = state.voting, q = v.quote, key = scope(state);
      const approved = () => visible() && v.consent && v.quote === q && validQuote(state, q) &&
        key === scope(state) && !(pending(state)?.until > Date.now() / 1000);
      if (!approved()) return;
      await withSignatureLock(key, async () => {
        if (!await load() || !approved()) return;
        const { signTransaction } = await import('./wallet.js');
        const outcome = await signTransaction(q.transaction, state.profile.wallet, state.telegramEntry, () => {
          if (!approved()) throw new Error(copy.quoteChanged);
          remember(key, JSON.stringify({ action: q.action, round: q.round, indices: q.indices, until: q.transaction.validUntil }));
        }, copy.reconnectVote);
        v.consent = false;
        if (outcome === 'declined') { remember(key, ''); v.message = copy.rewardDeclined; }
        else { v.quote = null; v.message = ''; }
        await load();
      });
    });
  }
  return { load, prepare, sign };
}
