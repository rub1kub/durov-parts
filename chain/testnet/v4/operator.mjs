import { beginCell } from '@ton/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readPrivate, walletFor } from '../wallets.mjs';
import { gas as tradeGas, requireThat } from '../model.mjs';
import { sendChecked } from '../run.mjs';
import { beginMessage, gas, op, unitPrice } from './model.mjs';
import { inspectV4, stateV4, verifyV4 } from './read.mjs';

export async function signingKeys(config, p, roles) {
  requireThat(config.network === '-3' && config.wallets, 'Expected the operator testnet wallet file.');
  if (config.partsCollection !== undefined)
    requireThat(
      config.partsCollection === p.plan.partsCollection,
      'The operator file is pinned to a different V4 release.',
    );
  const keys = {};
  for (const role of roles) {
    const sourceRole =
      role === 'custodian' && !config.wallets.custodian && p.wallets.sponsor?.equals(p.wallets.custodian)
        ? 'sponsor'
        : role;
    const record = config.wallets[sourceRole];
    requireThat(
      record && (role === 'holder' || p.wallets[role]),
      'Missing required testnet wallet for ' + role + '.',
    );
    const key = await walletFor(sourceRole, record);
    requireThat(
      role === 'holder' || key.wallet.address.equals(p.wallets[role]),
      'Wallet does not match the V4 public plan for ' + role + '.',
    );
    keys[role] = key;
  }
  return keys;
}
export async function prepareOperator(p, source, target) {
  requireThat(source && target, 'Supply the existing --private file and a new --operator file.');
  const cfg = readPrivate(source);
  const roles = ['sponsor', 'custodian', 'registrar', 'buyer'];
  await signingKeys(cfg, p, roles);
  const wallets = Object.fromEntries(
    roles.filter((role) => cfg.wallets[role]).map((role) => [role, cfg.wallets[role]]),
  );
  const output = {
    network: '-3',
    contractVersion: 4,
    pilotId: p.plan.pilotId,
    partsCollection: p.plan.partsCollection,
    wallets,
    ...(cfg.toncenterApiKey ? { toncenterApiKey: cfg.toncenterApiKey } : {}),
  };
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(target, JSON.stringify(output, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
const empty = beginCell().endCell();
const state = async (net, p) => stateV4(await net.account(p.release), p);
export async function runV4(net, p, keys, journal, log = () => {}) {
  await net.assertNetwork();
  const w = p.wallets;
  requireThat(w.buyer && w.referrer && w.sponsor, 'V4 smoke requires a public sponsor, buyer and referrer.');
  async function step(id, role, done, action) {
    await sendChecked(
      net,
      p,
      keys[role],
      journal,
      id,
      done,
      action,
      async () => {
        if (keys[role].wallet.address.equals(w.sponsor)) return;
        const balance = (await net.account(w[role])).balance,
          min = action.value + tradeGas.wallet;
        if (balance >= min) return;
        const target = role === 'buyer' ? tradeGas.buyerTopup : tradeGas.registrarTopup;
        const value = (target > min ? target : min) - balance;
        await sendChecked(
          net,
          p,
          keys.sponsor,
          journal,
          'fund-' + role,
          async () => (await net.account(w[role])).balance >= min,
          { to: w[role], value, bounce: false, body: empty },
          undefined,
          log,
        );
      },
      log,
    );
  }
  await step(
    'deploy',
    'sponsor',
    async () => {
      const a = await net.account(p.release);
      if (a.state !== 'active') return false;
      stateV4(a, p);
      return true;
    },
    { to: p.release, value: gas.deploy, init: p.init, bounce: false, body: empty },
  );
  const gift = BigInt('0x' + p.plan.giftCommitment);
  await step('confirm', 'custodian', async () => (await state(net, p)).custodianReady, {
    to: p.release,
    value: gas.call,
    body: beginMessage(op.confirm).storeUint(gift, 256).endCell(),
  });
  await step('attest', 'registrar', async () => (await state(net, p)).registrarReady, {
    to: p.release,
    value: gas.call,
    body: beginMessage(op.attest).storeUint(gift, 256).endCell(),
  });
  await step(
    'bind',
    'registrar',
    async () => {
      const s = await state(net, p),
        bound = s.referrals.get(w.buyer);
      requireThat(
        bound === undefined || bound?.equals(w.referrer),
        'Conflicting immutable V4 pilot referral.',
      );
      requireThat(bound || s.phase === 1, 'V4 primary sale has closed.');
      return !!bound;
    },
    {
      to: p.release,
      value: tradeGas.registrarCall,
      body: beginMessage(0x44500103).storeAddress(w.buyer).storeAddress(w.referrer).endCell(),
    },
  );
  let s = await state(net, p);
  requireThat(s.order || (s.phase === 1 && s.next < 1000), 'V4 primary sale is unavailable.');
  const buy = beginMessage(0x44500104)
    .storeUint(1, 64)
    .storeAddress(w.buyer)
    .storeInt(-3, 32)
    .storeUint(net.now() + 600, 32)
    .storeUint(1, 16)
    .storeCoins(unitPrice)
    .storeCoins(unitPrice)
    .endCell();
  await step('buy', 'buyer', async () => !!(await state(net, p)).order, {
    to: p.release,
    value: unitPrice + tradeGas.buyBase + tradeGas.buyPerItem,
    body: buy,
  });
  s = await state(net, p);
  requireThat(
    s.order?.quantity === 1 && s.order.referrer?.equals(w.referrer),
    'Pilot order has different terms.',
  );
  if (!s.order.confirmed) {
    // Allow the already funded mint and its ACK to arrive before spending a recovery budget.
    const until = Date.now() + Math.min(net.waitMs, 20000);
    while (net.pollMs && Date.now() < until && !(await state(net, p)).order.confirmed)
      await new Promise((resolve) => setTimeout(resolve, net.pollMs));
    await step('retry-mint', 'buyer', async () => (await state(net, p)).order.confirmed === 1, {
      to: p.release,
      value: tradeGas.retryMint,
      body: beginMessage(0x44500107).storeUint(s.order.first, 16).endCell(),
    });
  }
  return verifyV4(net, p);
}

export async function holderAction(net, p, key, journal, { round, indices, choice }, log = () => {}) {
  const open = choice === undefined;
  requireThat(
    Number.isSafeInteger(round) &&
      round >= 1 &&
      round <= 0xffffffff &&
      indices.length > 0 &&
      (!open || indices.length === 1) &&
      (open || [0, 1, 2].includes(choice)),
    'Invalid V4 holder operation.',
  );
  const holder = key.wallet.address;
  let head = await inspectV4(net, p, holder, indices);
  requireThat(
    head.parts.every((item) => item.confirmed && item.owned),
    'The wallet must own every selected confirmed NFT.',
  );
  if (open && head.governance.round === round) return head;
  requireThat(
    open ? head.governance.round === round - 1 : head.governance.round === round,
    'V4 round mismatch.',
  );
  for (const item of head.parts) {
    requireThat(
      open ? item.canRequestRound : item.choice === choice || item.canVote,
      'Holder operation is unavailable for a selected NFT.',
    );
  }
  for (const item of head.parts) {
    const body = beginMessage(open ? op.open : op.vote).storeUint(round, 32);
    if (!open) body.storeUint(choice, 2);
    const id = (open ? 'open' : 'vote') + '-' + round + '-' + item.index + (open ? '' : '-' + choice);
    await sendChecked(
      net,
      p,
      key,
      journal,
      id,
      async () => {
        const s = await state(net, p);
        if (open) {
          requireThat(s.ballot.round <= round, 'V4 round was superseded.');
          return s.ballot.round === round;
        }
        requireThat(s.ballot.round === round, 'V4 round mismatch.');
        const existing = s.votes.get(item.index);
        requireThat(existing === undefined || existing === choice, 'The part already voted differently.');
        return existing === choice;
      },
      { to: p.itemAt(item.index), value: gas.part, body: body.endCell() },
      undefined,
      log,
    );
  }
  return inspectV4(net, p, holder, indices);
}
