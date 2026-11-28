import { beginCell, Dictionary } from '@ton/core';
import { friendly, requireThat } from '../model.mjs';
import { beginMessage, gas, op } from './model.mjs';

const unitValue = {
  parse(s) {
    return { initialBuyer: s.loadAddress(), orderId: s.loadUintBig(64), confirmed: s.loadBoolean() };
  },
};
const orderValue = {
  parse(s) {
    return {
      first: s.loadUint(16),
      quantity: s.loadUint(16),
      confirmed: s.loadUint(16),
      referrer: s.loadMaybeAddress(),
    };
  },
};
const attribution = {
  parse(s) {
    return s.loadMaybeAddress();
  },
};
export function stateV4(account, p) {
  requireThat(
    account.state === 'active' && account.code?.equals(p.code.release),
    'V4 release is inactive or has a different code.',
  );
  const s = account.data.beginParse();
  requireThat(s.loadUint(8) === 4, 'V4 collection has not initialized.');
  const phase = s.loadUint(8),
    custodianReady = s.loadBoolean(),
    registrarReady = s.loadBoolean();
  const next = s.loadUint(16),
    sold = s.loadUint(16);
  requireThat(
    s.loadRef().equals(p.config) &&
      phase <= 4 &&
      sold <= next &&
      next <= 1000 &&
      (custodianReady && registrarReady) === (phase !== 0),
    'V4 state does not match the pinned configuration.',
  );
  const book = s.loadRef().beginParse();
  const orders = book.loadDict(Dictionary.Keys.BigUint(331), orderValue);
  const order = p.wallets.buyer
    ? orders.get(
        beginCell().storeAddress(p.wallets.buyer).storeUint(1, 64).endCell().beginParse().loadUintBig(331),
      )
    : undefined;
  const units = book.loadDict(Dictionary.Keys.Uint(16), unitValue);
  const referrals = book.loadDict(Dictionary.Keys.Address(), attribution);
  book.endParse();
  s.loadRef();
  const exchange = s.loadRef().beginParse();
  s.endParse();
  exchange.loadMaybeRef();
  const vote = exchange.loadRef().beginParse(),
    exec = exchange.loadRef().beginParse();
  exchange.endParse();
  const round = vote.loadUint(32),
    state = vote.loadUint(8),
    openedAt = vote.loadUint(32),
    endsAt = vote.loadUint(32),
    nextOpenAt = vote.loadUint(32);
  const counts = [vote.loadUint(16), vote.loadUint(16), vote.loadUint(16)];
  const votes = vote.loadDict(Dictionary.Keys.Uint(16), Dictionary.Values.Uint(2));
  vote.endParse();
  const actual = [0, 0, 0];
  for (const [index, choice] of votes) {
    requireThat(choice <= 2 && units.get(index)?.confirmed, 'Unconfirmed V4 voting part.');
    actual[choice]++;
  }
  requireThat(
    state <= 5 &&
      actual.every((count, i) => count === counts[i]) &&
      (round === 0) === (state === 0) &&
      (!round || endsAt - openedAt === 604800),
    'Invalid V4 ballot.',
  );
  if (state >= 3) requireThat(counts[state - 3] >= 501, 'V4 decision has no majority.');
  if (state === 2)
    requireThat(
      counts.every((count) => count < 501),
      'V4 vote counts disagree with the outcome.',
    );
  const decisionRound = exec.loadUint(32),
    choice = exec.loadInt(8),
    reportedAt = exec.loadUint(32),
    fundedAt = exec.loadUint(32),
    redeemed = exec.loadUint(16),
    evidenceHash = exec.loadBuffer(32).toString('hex');
  const amounts = exec.loadRef().beginParse();
  exec.endParse();
  const names = [
    'gross',
    'upgradeCost',
    'expectedDeposit',
    'deposited',
    'platformFee',
    'distributable',
    'perPart',
  ];
  const money = Object.fromEntries(names.map((key) => [key, amounts.loadCoins()]));
  amounts.endParse();
  requireThat(
    redeemed <= sold &&
      choice === (state >= 3 ? state - 3 : -1) &&
      (phase < 2 ? state < 4 : state >= 4 && decisionRound === round),
    'V4 execution and ballot disagree.',
  );
  if (phase >= 3)
    requireThat(
      reportedAt > 0 &&
        !/^0+$/.test(evidenceHash) &&
        money.gross > money.upgradeCost &&
        (choice === 2 || money.upgradeCost === 0n) &&
        money.expectedDeposit === money.gross - money.upgradeCost,
      'Invalid V4 custodian report.',
    );
  if (phase === 4)
    requireThat(
      fundedAt >= reportedAt &&
        money.deposited === money.expectedDeposit &&
        money.platformFee === (money.deposited * BigInt(p.plan.settlementFeeBps)) / 10000n &&
        money.distributable === money.deposited - money.platformFee &&
        money.perPart === money.distributable / 1000n,
      'Invalid V4 funded distribution.',
    );
  else
    requireThat(
      fundedAt === 0 &&
        money.deposited === 0n &&
        money.platformFee === 0n &&
        money.distributable === 0n &&
        money.perPart === 0n &&
        redeemed === 0,
      'Premature V4 payout.',
    );
  return {
    phase,
    custodianReady,
    registrarReady,
    next,
    sold,
    units,
    referrals,
    votes,
    order,
    ballot: {
      version: 4,
      round,
      state,
      openedAt,
      endsAt,
      nextOpenAt,
      keepVotes: counts[0],
      sellVotes: counts[1],
      upgradeSellVotes: counts[2],
      threshold: 501,
      total: 1000,
    },
    execution: {
      phase,
      custodianReady,
      registrarReady,
      round: decisionRound,
      choice,
      reportedAt,
      fundedAt,
      redeemed,
      evidenceHash,
      ...Object.fromEntries(names.map((name) => [name, String(money[name])])),
    },
  };
}
export async function inspectV4(net, p, holder, indices = []) {
  await net.assertNetwork();
  const s = stateV4(await net.account(p.release), p);
  const version = (await net.get(p.release, 'get_gift_governance')).readNumber();
  requireThat(version === 4, 'V4 getter version mismatch.');
  const now = net.now(),
    b = s.ballot;
  const canRequestRound = s.phase === 1 && s.sold > 0 && [0, 2, 3].includes(b.state) && now >= b.nextOpenAt;
  const canVote = s.phase === 1 && b.state === 1 && b.openedAt < now && now < b.endsAt;
  const parts = [];
  requireThat(
    !indices.length ||
      (holder &&
        !holder.equals(p.release) &&
        indices.every((i) => Number.isInteger(i) && i >= 0 && i < 1000) &&
        new Set(indices).size === indices.length),
    'Expected holder and distinct V4 part indices.',
  );
  for (const index of indices) {
    const address = p.itemAt(index),
      confirmed = !!s.units.get(index)?.confirmed;
    let owned = false;
    if (confirmed) {
      const arg = [{ type: 'int', value: BigInt(index) }];
      const pinned = (await net.get(p.release, 'get_nft_address_by_index', arg)).readAddress();
      const a = await net.account(address);
      requireThat(
        pinned.equals(address) && a.state === 'active' && a.code?.equals(p.code.item),
        'V4 part code or address mismatch.',
      );
      const d = await net.get(address, 'get_nft_data');
      requireThat(
        d.readBoolean() && d.readBigNumber() === BigInt(index) && d.readAddress().equals(p.release),
        'V4 part identity mismatch.',
      );
      owned = d.readAddress().equals(holder);
    }
    const choice = s.votes.get(index) ?? -1;
    parts.push({
      index,
      address: friendly(address),
      owned,
      confirmed,
      choice,
      canRequestRound: owned && canRequestRound,
      canVote: owned && canVote && choice === -1,
    });
  }
  return {
    network: '-3',
    contractVersion: 4,
    partsCollection: p.plan.partsCollection,
    phase: s.phase,
    sold: s.sold,
    nextIndex: s.next,
    governance: { ...b, canRequestRound, canVote },
    execution: s.execution,
    parts,
  };
}

function successful(tx) {
  const d = tx.description;
  return (
    d.type === 'generic' &&
    !d.aborted &&
    d.computePhase.type === 'vm' &&
    d.computePhase.success &&
    (!d.actionPhase || d.actionPhase.success)
  );
}
export async function verifyV4(net, p) {
  const head = await inspectV4(net, p);
  requireThat(head.phase > 0, 'Awaiting the two V4 readiness confirmations.');
  const e = head.execution,
    commitment = BigInt('0x' + p.plan.giftCommitment);
  const wanted = [
    [
      'custodianReady',
      p.wallets.custodian,
      beginMessage(op.confirm).storeUint(commitment, 256).endCell(),
      gas.call,
    ],
    [
      'registrarReady',
      p.wallets.registrar,
      beginMessage(op.attest).storeUint(commitment, 256).endCell(),
      gas.call,
    ],
  ];
  if (head.phase >= 3)
    wanted.push([
      'executionReport',
      p.wallets.custodian,
      beginMessage(op.report)
        .storeUint(e.round, 32)
        .storeUint(e.choice, 2)
        .storeCoins(BigInt(e.gross))
        .storeCoins(BigInt(e.upgradeCost))
        .storeBuffer(Buffer.from(e.evidenceHash, 'hex'))
        .endCell(),
      gas.call,
    ]);
  if (head.phase === 4)
    wanted.push([
      'proceedsDeposit',
      p.wallets.custodian,
      beginMessage(op.fund)
        .storeUint(e.round, 32)
        .storeCoins(BigInt(e.deposited))
        .storeBuffer(Buffer.from(e.evidenceHash, 'hex'))
        .endCell(),
      BigInt(e.deposited) + gas.call,
    ]);
  const raw = stateV4(await net.account(p.release), p);
  const smoke = raw.order;
  const hasSmoke = !!(p.wallets.buyer && p.wallets.referrer);
  if (hasSmoke)
    requireThat(
      smoke?.quantity === 1 &&
        smoke.confirmed === 1 &&
        smoke.referrer?.equals(p.wallets.referrer) &&
        raw.units.get(smoke.first)?.confirmed &&
        raw.units.get(smoke.first)?.initialBuyer.equals(p.wallets.buyer),
      'Awaiting the funded V4 pilot purchase.',
    );
  const part = hasSmoke ? p.itemAt(smoke.first) : null;
  if (part) {
    const registered = (
      await net.get(p.release, 'get_nft_address_by_index', [{ type: 'int', value: BigInt(smoke.first) }])
    ).readAddress();
    requireThat(
      part.equals(registered) && (await net.account(part)).code?.equals(p.code.item),
      'Pilot NFT state or code mismatch.',
    );
    const data = await net.get(part, 'get_nft_data');
    requireThat(
      data.readBoolean() &&
        data.readBigNumber() === BigInt(smoke.first) &&
        data.readAddress().equals(p.release),
      'Pilot NFT reverse lookup mismatch.',
    );
  }
  const proof = {};
  let trade;
  for await (const tx of net.transactions(p.release)) {
    const input = tx.inMessage;
    if (
      !successful(tx) ||
      input?.info.type !== 'internal' ||
      input.info.bounced ||
      !input.info.dest.equals(p.release)
    )
      continue;
    for (const [label, from, body, value] of wanted) {
      if (
        !proof[label] &&
        input.info.src.equals(from) &&
        input.body.equals(body) &&
        input.info.value.coins >= value
      )
        proof[label] = {
          txHash: tx.hash().toString('hex'),
          lt: String(tx.lt),
          at: new Date(tx.now * 1000).toISOString(),
        };
    }
    if (
      part &&
      input.info.src.equals(part) &&
      input.body.equals(beginMessage(0x44500106).storeUint(1, 64).storeUint(smoke.first, 16).endCell())
    ) {
      const expected = beginMessage(0x4450f101)
        .storeUint(0, 8)
        .storeUint(smoke.first, 16)
        .storeUint(1, 64)
        .storeAddress(p.wallets.buyer)
        .storeAddress(p.wallets.referrer)
        .storeRef(
          beginCell().storeCoins(0).storeCoins(10000000).storeCoins(500000).storeCoins(400000).endCell(),
        )
        .endCell();
      if (
        tx.outMessages
          .values()
          .some(
            (m) => m.info.type === 'external-out' && m.info.src.equals(p.release) && m.body.equals(expected),
          )
      )
        trade = tx.hash().toString('hex');
    }
    if (Object.keys(proof).length === wanted.length && (!part || trade)) break;
  }
  requireThat(Object.keys(proof).length === wanted.length, 'V4 readiness or proceeds history is incomplete.');
  if (part) {
    requireThat(trade, 'V4 pilot settlement receipt is missing.');
    const credit = (
      await net.get(p.release, 'get_referral_credit', [
        { type: 'slice', cell: beginCell().storeAddress(p.wallets.referrer).endCell() },
      ])
    ).readBigNumber();
    Object.assign(proof, {
      orderId: '1',
      index: smoke.first,
      buyer: friendly(p.wallets.buyer),
      referrer: friendly(p.wallets.referrer),
      part: friendly(part),
      tradeTxHash: trade,
      priceNano: '10000000',
      feeNano: '500000',
      rewardNano: '400000',
      referralCreditNano: String(credit),
      soldCount: head.sold,
    });
  }
  const { parts, ...live } = head;
  return { ...p.plan, format: 'durov-parts-gift-release-v4', ...live, proof };
}
