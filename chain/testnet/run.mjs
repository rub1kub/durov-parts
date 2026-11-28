import { beginCell, Dictionary } from '@ton/core';
import {
  artifactHashes,
  body,
  buyValue,
  friendly,
  gas,
  hash,
  internalBodies,
  network,
  op,
  orderId,
  originBase,
  price,
  publicPlan,
  releaseState,
  requireThat,
} from './model.mjs';
import { signedEnvelope } from './wallets.mjs';

const arg = (value) => [{ type: 'int', value: BigInt(value) }];
const empty = beginCell().endCell();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(test, ms, poll) {
  const until = Date.now() + ms;
  do {
    if (await test()) return true;
    if (!poll || Date.now() >= until) return false;
    await pause(poll);
  } while (true);
}
async function nft(net, addr) {
  const s = await net.get(addr, 'get_nft_data');
  return {
    initialized: s.readBoolean(),
    index: s.readBigNumber(),
    collection: s.readAddress(),
    owner: s.readAddress(),
  };
}
async function matchCode(net, addr, code) {
  const a = await net.account(addr);
  requireThat(a.state !== 'frozen', 'Frozen contract ' + friendly(addr));
  if (a.state !== 'active') return false;
  requireThat(a.code?.equals(code), 'Unexpected live code at ' + friendly(addr));
  return true;
}
async function checkOrigin(net, p) {
  const s = await net.get(p.source, 'get_nft_address_by_index', arg(0));
  requireThat(s.readAddress().equals(p.original), 'The official fixture getter returned a different NFT.');
  const data = await nft(net, p.original);
  requireThat(
    data.initialized && data.index === 0n && data.collection.equals(p.source),
    'The original failed its reverse collection check.',
  );
  return data;
}
function accepted(tx) {
  const d = tx.description;
  return (
    d.type === 'generic' &&
    !d.aborted &&
    d.computePhase.type === 'vm' &&
    d.computePhase.success &&
    (!d.actionPhase || d.actionPhase.success)
  );
}
async function paidReceipt(net, p) {
  for await (const tx of net.transactions(p.wallets.referrer)) {
    const input = tx.inMessage;
    if (
      !accepted(tx) ||
      input?.info.type !== 'internal' ||
      input.info.bounced ||
      !input.info.src.equals(p.release) ||
      !input.info.dest.equals(p.wallets.referrer)
    )
      continue;
    const b = input.body.beginParse();
    if (b.remainingBits < 32 || b.loadUint(32) !== 0x4450f102) continue;
    if (
      b.loadAddress().equals(p.wallets.referrer) &&
      b.loadCoins() === 400000n &&
      input.info.value.coins >= 400000n
    ) {
      b.endParse();
      return tx.hash().toString('hex');
    }
  }
  return null;
}
const readMoney = async (net, p, name) =>
  (
    await net.get(p.release, name, [
      { type: 'slice', cell: beginCell().storeAddress(p.wallets.referrer).endCell() },
    ])
  ).readBigNumber();
async function backedRelease(net, p) {
  await net.assertNetwork();
  requireThat(
    (await matchCode(net, p.source, p.code.source)) && (await matchCode(net, p.original, p.code.item)),
    'Original fixture is not active.',
  );
  const original = await checkOrigin(net, p);
  const s = releaseState(await net.account(p.release), p);
  requireThat(
    s && s.received && s.verified && s.attested && (s.phase >= 3 || original.owner.equals(p.release)),
    'Original custody has not been verified.',
  );
  return { s, original };
}

async function readGovernance(net, p, s) {
  const stack = await net.get(p.release, 'get_governance');
  const fields = [
    'version',
    'round',
    'state',
    'openedAt',
    'endsAt',
    'keepVotes',
    'sellVotes',
    'threshold',
    'total',
  ];
  const g = Object.fromEntries(fields.map((key) => [key, stack.readNumber()]));
  const canOpen = stack.readBoolean(),
    canStartAuction = stack.readBoolean();
  requireThat(
    stack.remaining === 0 &&
      g.version === 3 &&
      g.threshold === 501 &&
      g.total === 1000 &&
      g.state >= 0 &&
      g.state <= 3 &&
      g.sellVotes + g.keepVotes <= s.sold &&
      (g.round === 0 ? g.state === 0 : g.endsAt - g.openedAt === 604800) &&
      (g.state !== 3 || g.sellVotes >= g.threshold),
    'Unexpected V3 governance state.',
  );
  const now = net.now();
  return {
    ...g,
    canOpen,
    canStartAuction,
    canVote: s.phase === 1 && g.state === 1 && g.openedAt < now && now < g.endsAt,
    windowSeconds: 604800,
    voteValueNano: '60000000',
    openValueNano: '40000000',
    finishValueNano: '40000000',
    startAuctionValueNano: '40000000',
  };
}

export async function governancePilot(net, p, holder, indices = []) {
  requireThat(p.version === 3, 'Governance requires a verified V3 release.');
  const { s } = await backedRelease(net, p);
  const governance = await readGovernance(net, p, s);
  const parts = [];
  if (indices.length) {
    requireThat(
      holder &&
        !holder.equals(p.release) &&
        holder.workChain === 0 &&
        new Set(indices).size === indices.length &&
        indices.every((i) => Number.isInteger(i) && i >= 0 && i < 1000),
      'Expected a holder and unique part indices from 0 through 999.',
    );
    const units = Dictionary.loadDirect(
      Dictionary.Keys.Uint(16),
      {
        parse(slice) {
          slice.loadAddress();
          slice.loadUintBig(64);
          return slice.loadBoolean();
        },
      },
      s.units,
    );
    for (const index of indices) {
      const address = p.itemAt(p.release, index);
      let owned = false,
        vote = -1;
      if (units.get(index) === true) {
        const registered = (await net.get(p.release, 'get_nft_address_by_index', arg(index))).readAddress();
        requireThat(
          registered.equals(address) && (await matchCode(net, address, p.code.item)),
          'V3 part code or address mismatch.',
        );
        const data = await nft(net, address);
        requireThat(
          data.initialized && data.index === BigInt(index) && data.collection.equals(p.release),
          'V3 part identity mismatch.',
        );
        owned = data.owner.equals(holder);
        vote = (
          await net.get(p.release, 'get_part_vote', [...arg(governance.round), ...arg(index)])
        ).readNumber();
        requireThat([-1, 0, 1].includes(vote), 'Unexpected V3 part vote.');
      }
      parts.push({
        index,
        address: friendly(address),
        owned,
        vote,
        canVote: governance.canVote && owned && vote === -1,
      });
    }
  }
  return { network, partsCollection: friendly(p.release), governance, parts };
}

export async function verifyPilot(net, p) {
  const { s, original } = await backedRelease(net, p);
  requireThat(original.owner.equals(p.release), 'The release no longer holds the smoke original.');
  const order = s.order;
  requireThat(
    order?.quantity === 1 && order.confirmed === 1 && order.referrer?.equals(p.wallets.referrer),
    'The fixed operator purchase has not settled.',
  );
  const part = p.itemAt(p.release, order.first);
  const registered = await net.get(p.release, 'get_nft_address_by_index', arg(order.first));
  requireThat(
    registered.readAddress().equals(part) && (await matchCode(net, part, p.code.item)),
    'Unexpected purchased Part address or code.',
  );
  const item = await nft(net, part);
  requireThat(
    item.initialized &&
      item.index === BigInt(order.first) &&
      item.collection.equals(p.release) &&
      item.owner.equals(p.wallets.buyer),
    'The operator buyer is not the current Part owner.',
  );
  let deposit, trade;
  for await (const tx of net.transactions(p.release)) {
    const input = tx.inMessage;
    if (
      !accepted(tx) ||
      input?.info.type !== 'internal' ||
      input.info.bounced ||
      !input.info.dest.equals(p.release)
    )
      continue;
    const b = input.body.beginParse();
    if (b.remainingBits < 32) continue;
    const opcode = b.loadUint(32);
    if (opcode === op.assigned && input.info.src.equals(p.original))
      deposit = { hash: tx.hash().toString('hex'), at: new Date(tx.now * 1000).toISOString() };
    if (
      opcode === op.mintAck &&
      input.info.src.equals(part) &&
      b.loadUintBig(64) === orderId &&
      b.loadUint(16) === order.first
    ) {
      for (const msg of tx.outMessages.values()) {
        if (msg.info.type !== 'external-out' || !msg.info.src.equals(p.release)) continue;
        const e = msg.body.beginParse();
        if (e.remainingBits < 32 || e.loadUint(32) !== op.settled) continue;
        requireThat(
          e.loadUint(8) === 0 &&
            e.loadUint(16) === order.first &&
            e.loadUintBig(64) === orderId &&
            e.loadAddress().equals(p.wallets.buyer) &&
            e.loadMaybeAddress()?.equals(p.wallets.referrer),
          'Unexpected pilot settlement event.',
        );
        const amounts = e.loadRef().beginParse();
        e.endParse();
        requireThat(
          amounts.loadCoins() === 0n &&
            amounts.loadCoins() === price &&
            amounts.loadCoins() === 500000n &&
            amounts.loadCoins() === 400000n,
          'Unexpected pilot settlement amounts.',
        );
        amounts.endParse();
        trade = tx.hash().toString('hex');
      }
    }
    if (deposit && trade) break;
  }
  requireThat(deposit && trade, 'Verified account history has not yet supplied deposit and trade receipts.');
  const referralCredit = await readMoney(net, p, 'get_referral_credit');
  const payout = referralCredit < 400000n ? await paidReceipt(net, p) : null;
  requireThat(
    referralCredit >= 400000n || payout,
    'The smoke referral credit or its wallet receipt is not yet confirmed.',
  );
  const a = publicPlan(p);
  return {
    name: 'Durov Parts Testnet',
    domain: 'durov.grampump.app',
    network,
    ticker: 'test TON',
    version: p.spec.pilotId,
    testOnly: true,
    originalIsTestFixture: true,
    limit: 1000,
    original: a.original,
    originalCollection: a.originalCollection,
    originalIndex: '0',
    partsCollection: a.partsCollection,
    ...artifactHashes(p),
    itemCodeBoc: p.code.item.toBoc().toString('base64'),
    treasury: friendly(p.wallets.treasury),
    feeWallet: friendly(p.wallets.fees),
    registrar: friendly(p.wallets.registrar),
    primaryPriceNano: String(price),
    primaryFeeBps: 500,
    secondaryFeeBps: 500,
    referralShareBps: 8000,
    primaryEndsAt: p.spec.primaryEndsAt,
    exitPolicy: p.version === 3 ? 'holder-vote' : 'auction',
    ...(p.version === 3 ? { contractVersion: 3, governance: await readGovernance(net, p, s) } : {}),
    auctionDurationSeconds: 604800,
    auctionReserveNano: '1000000000',
    auctionFeeBps: 500,
    depositedAt: deposit.at,
    depositTxHash: deposit.hash,
    metadataBase: originBase,
    gas: {
      baseNano: String(gas.buyBase),
      perItemNano: String(gas.buyPerItem),
      maxBatch: 16,
      onePartAttachedNano: String(buyValue),
      retryMintNano: String(gas.retryMint),
    },
    proof: {
      orderId: String(orderId),
      index: order.first,
      buyer: friendly(p.wallets.buyer),
      part: friendly(part),
      referrer: friendly(p.wallets.referrer),
      referralCreditNano: String(referralCredit),
      payoutTxHash: payout,
      tradeTxHash: trade,
      priceNano: String(price),
      feeNano: '500000',
      rewardNano: '400000',
      soldCount: s.sold,
    },
  };
}

export async function submitWalletAction(net, p, key, journal, id, action, options = {}) {
  const { intent = id, beforeSign, log } = options;
  let pending = journal.get(id);
  if (pending) {
    requireThat(
      pending.release === p.release.toRawString() && pending.wallet === key.wallet.address.toRawString(),
      'Pending payment belongs to a different pilot or signer.',
    );
    if (pending.until <= net.now()) pending = null;
  }
  const same = pending && (pending.intent ?? id) === intent;
  if (!same) await beforeSign?.();
  const account = await net.account(key.wallet.address);
  const active = account.state === 'active';
  requireThat(account.state !== 'frozen', 'Signer wallet is frozen.');
  requireThat(!active || account.code?.equals(key.wallet.init.code), 'Unexpected signer wallet code.');
  const seq = active ? (await net.get(key.wallet.address, 'seqno')).readNumber() : 0;
  if (pending) {
    requireThat(seq >= pending.seq, 'Testnet wallet seqno went backwards.');
    if (same && seq > pending.seq) return 'submitted';
    if (!same && seq === pending.seq) return 'pending';
    if (!same) pending = null;
  }
  if (!pending) {
    requireThat(
      account.balance >= action.value + gas.wallet,
      'Insufficient test TON for ' + id + ' at ' + friendly(key.wallet.address, false) + '.',
    );
    const now = net.now();
    const envelope = signedEnvelope(key, seq, !active, action, now);
    pending = {
      intent,
      release: p.release.toRawString(),
      wallet: key.wallet.address.toRawString(),
      seq,
      until: now + 120,
      boc: envelope.toBoc().toString('base64'),
    };
    journal.set(id, pending);
  }
  log?.(id);
  await net.submit(pending.boc);
  return 'submitted';
}

export async function sendChecked(net, p, key, journal, id, done, action, beforeSign, log) {
  if (await done()) {
    journal.clear(id);
    return;
  }
  await submitWalletAction(net, p, key, journal, id, action, { beforeSign, log });
  requireThat(
    await waitFor(done, net.waitMs, net.pollMs),
    'Awaiting ' + id + ' confirmation. Rerun with the same private JSON and journal.',
  );
  journal.clear(id);
}

export async function runPilot(net, p, keys, journal, log = () => {}) {
  await net.assertNetwork();
  const w = p.wallets,
    state = async () => releaseState(await net.account(p.release), p);
  async function step(id, role, done, action) {
    return sendChecked(
      net,
      p,
      keys[role],
      journal,
      id,
      done,
      action,
      async () => {
        if (role !== 'sponsor') {
          const min = action.value + gas.wallet,
            bal = (await net.account(w[role])).balance;
          if (bal < min) {
            const topup = (role === 'registrar' ? gas.registrarTopup : gas.buyerTopup) - bal;
            await step('fund-' + role, 'sponsor', async () => (await net.account(w[role])).balance >= min, {
              to: w[role],
              value: topup,
              bounce: false,
              body: empty,
            });
          }
        }
      },
      log,
    );
  }
  const b = internalBodies(p, net.now());
  await step(
    'source',
    'sponsor',
    async () => {
      if (
        !(await matchCode(net, p.source, p.code.source)) ||
        !(await matchCode(net, p.original, p.code.item))
      )
        return false;
      const c = await net.get(p.source, 'get_collection_data');
      return c.readNumber() === 1;
    },
    { to: p.source, value: gas.source, body: b.issue, init: p.sourceInit },
  );
  const original = await checkOrigin(net, p);
  requireThat(
    original.owner.equals(w.sponsor) || original.owner.equals(p.release),
    'Unexpected current owner of the original.',
  );
  await step('release', 'sponsor', async () => !!(await state()), {
    to: p.release,
    value: gas.vault,
    init: p.releaseInit,
    body: empty,
  });
  await step('deposit', 'sponsor', async () => (await nft(net, p.original)).owner.equals(p.release), {
    to: p.original,
    value: gas.deposit,
    body: b.deposit,
  });
  if (
    !(await state()).received &&
    !(await waitFor(async () => (await state()).received, 10000, net.pollMs))
  ) {
    await step('recover-deposit', 'sponsor', async () => (await state()).received, {
      to: p.release,
      value: gas.check + gas.deposit,
      body: b.recover,
    });
  }
  await step('check-original', 'sponsor', async () => (await state()).verified, {
    to: p.release,
    value: gas.check,
    body: b.check,
  });
  await step('attest', 'registrar', async () => (await state()).attested, {
    to: p.release,
    value: gas.registrarCall,
    body: b.attest,
  });
  await step(
    'bind',
    'registrar',
    async () => {
      const attr = (await state()).attribution;
      requireThat(
        attr === undefined || attr?.equals(w.referrer),
        'A conflicting immutable referral binding exists.',
      );
      return !!attr;
    },
    { to: p.release, value: gas.registrarCall, body: b.bind },
  );
  let head = await state();
  if (!head.order) {
    const open =
      p.version === 3 ? (await readGovernance(net, p, head)).state !== 3 : net.now() < p.spec.primaryEndsAt;
    requireThat(head.phase === 1 && open && head.next < 1000, 'The pilot primary sale is unavailable.');
  }
  await step('buy', 'buyer', async () => !!(await state()).order, {
    to: p.release,
    value: buyValue,
    body: internalBodies(p, net.now()).buy,
  });
  head = await state();
  requireThat(
    head.order.quantity === 1 && head.order.referrer?.equals(w.referrer),
    'Pilot order ID already has different terms.',
  );
  if (
    !head.order.confirmed &&
    !(await waitFor(async () => (await state()).order.confirmed === 1, 10000, net.pollMs))
  ) {
    await step('retry-mint', 'sponsor', async () => (await state()).order.confirmed === 1, {
      to: p.release,
      value: gas.retryMint,
      body: body(op.retryMint).storeUint(head.order.first, 16).endCell(),
    });
  }
  return verifyPilot(net, p);
}

export async function claimPilot(net, p, keys, journal) {
  const checked = await verifyPilot(net, p);
  if (checked.proof.payoutTxHash) return checked;
  const available = await readMoney(net, p, 'get_referral_credit'),
    total = await readMoney(net, p, 'get_credit');
  requireThat(
    available === 400000n && total === available,
    'Claim is limited to the exact isolated smoke reward.',
  );
  await sendChecked(net, p, keys.referrer, journal, 'claim', async () => !!(await paidReceipt(net, p)), {
    to: p.release,
    value: 45000000n,
    body: body(0x44500108).endCell(),
  });
  const proof = await verifyPilot(net, p);
  requireThat(
    proof.proof.payoutTxHash && proof.proof.referralCreditNano === '0',
    'Waiting for credited withdrawal receipt.',
  );
  return proof;
}
