import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beginCell, Cell, Dictionary, internal } from '@ton/core';
import { Blockchain } from '@ton/sandbox';
import { friendly } from '../model.mjs';
import { memoryJournal } from '../files.mjs';
import { walletFor } from '../wallets.mjs';
import { sendChecked } from '../run.mjs';
import { beginMessage, gas, layoutV4, op, unitPrice } from './model.mjs';
import { runV4, holderAction, signingKeys } from './operator.mjs';
import { bindV4 } from './registrar.mjs';
import { inspectV4, stateV4, verifyV4 } from './read.mjs';

export async function emulateV4(capture = () => {}, allOutcomes = false) {
  const chain = await Blockchain.create();
  chain.now = 2000000000;
  const config = Dictionary.loadDirect(Dictionary.Keys.Int(32), Dictionary.Values.Cell(), chain.config);
  config.set(19, beginCell().storeInt(-3, 32).endCell());
  chain.setConfig(beginCell().storeDictDirect(config).endCell());
  const privateConfig = { network: '-3', wallets: {} },
    wallets = {};
  for (const role of ['sponsor', 'registrar', 'treasury', 'fees', 'buyer', 'referrer']) {
    const record = {
      version: 'v4r2',
      secretKeyHex: createHash('sha256')
        .update('offline-v4-regression/' + role)
        .digest('hex'),
    };
    privateConfig.wallets[role] = record;
    wallets[role] = friendly((await walletFor(role, record)).wallet.address);
  }
  wallets.custodian = wallets.sponsor;
  const p = layoutV4({
    network: '-3',
    contractVersion: 4,
    pilotId: 'v4-local-only',
    giftCommitment: createHash('sha256').update('SIMULATED TELEGRAM GIFT').digest('hex'),
    primaryEndsAt: chain.now + 90 * 86400,
    wallets,
  });
  const keys = await signingKeys(privateConfig, p, ['sponsor', 'custodian', 'registrar', 'buyer']);
  const faucet = await chain.treasury('v4 local issuer');
  await faucet.send({ to: p.wallets.sponsor, value: 5000000000n, bounce: false });
  const history = [],
    steps = [],
    journal = memoryJournal();
  let loseReply = true;
  const net = {
    now: () => chain.now,
    waitMs: 0,
    pollMs: 0,
    async assertNetwork() {
      assert.equal(
        Dictionary.loadDirect(Dictionary.Keys.Int(32), Dictionary.Values.Cell(), chain.config)
          .get(19)
          .beginParse()
          .loadInt(32),
        -3,
      );
    },
    async account(address) {
      const c = await chain.getContract(address),
        a = c.accountState;
      return {
        state: a?.type === 'uninit' || !a ? 'uninitialized' : a.type,
        balance: c.balance,
        code: a?.state?.code,
        data: a?.state?.data,
      };
    },
    async get(address, name, args = []) {
      return (await chain.runGetMethod(address, name, args)).stackReader;
    },
    async submit(boc) {
      history.push(...(await chain.sendMessage(Cell.fromBase64(boc))).transactions);
      if (loseReply && steps.at(-1) === 'buy') {
        loseReply = false;
        throw Error('Local simulated lost response');
      }
    },
    async *transactions(address) {
      const n = BigInt('0x' + address.hash.toString('hex'));
      for (let i = history.length - 1; i >= 0; i--) if (history[i].address === n) yield history[i];
    },
  };
  await assert.rejects(() => runV4(net, p, keys, journal, (id) => steps.push(id)), /lost response/);
  const initial = await runV4(net, p, keys, journal, (id) => steps.push(id));
  assert.equal(initial.proof.index, 0);
  assert.equal(initial.proof.rewardNano, '400000');
  assert.equal(initial.execution.deposited, '0');
  const signed = history.length;
  await runV4(net, p, keys, journal, () => assert.fail('Repeated run signed'));
  assert.equal(history.length, signed);
  const request = {
    network: '-3',
    collection: p.release.toRawString(),
    buyer: p.wallets.buyer.toRawString(),
    referrer: p.wallets.referrer.toRawString(),
  };
  assert.equal(await bindV4(net, p, keys.registrar, journal, request), 'confirmed');
  const extra = { ...request, buyer: p.wallets.fees.toRawString() };
  assert.equal(await bindV4(net, p, keys.registrar, journal, extra), 'submitted');
  assert.equal(await bindV4(net, p, keys.registrar, journal, extra), 'confirmed');
  await assert.rejects(
    () => bindV4(net, p, keys.registrar, journal, { ...extra, referrer: p.wallets.buyer.toRawString() }),
    /different/,
  );
  const { holder } = await signingKeys(
    { network: '-3', wallets: { holder: privateConfig.wallets.buyer } },
    p,
    ['holder'],
  );
  await assert.rejects(
    () => holderAction(net, p, keys.registrar, journal, { round: 1, indices: [0] }),
    /must own/,
  );
  const opened = await holderAction(net, p, holder, journal, { round: 1, indices: [0] });
  assert.equal(opened.governance.state, 1);
  assert.equal(opened.sold, 1);
  capture('open', opened);
  const afterOpen = history.length;
  await holderAction(net, p, keys.buyer, journal, { round: 1, indices: [0] });
  assert.equal(history.length, afterOpen);
  chain.now += 1;
  const ready = await inspectV4(net, p, holder.wallet.address, [0]);
  assert.equal(ready.parts[0].canVote, true);
  capture('ready_to_vote', ready);
  const fork = chain.snapshot(),
    historySize = history.length;
  for (const choice of [0, 1, 2]) {
    await chain.loadFrom(fork);
    history.length = historySize;
    const result = await holderAction(net, p, keys.buyer, journal, { round: 1, indices: [0], choice });
    assert.equal(result.parts[0].choice, choice);
    capture('voted_' + ['keep', 'sell', 'upgrade_sell'][choice], result);
    const n = history.length;
    await holderAction(net, p, keys.buyer, journal, { round: 1, indices: [0], choice });
    assert.equal(history.length, n);
    await assert.rejects(
      () => holderAction(net, p, keys.buyer, journal, { round: 1, indices: [0], choice: (choice + 1) % 3 }),
      /unavailable/,
    );
  }
  await chain.loadFrom(fork);
  history.length = historySize;
  // All decision branches begin with the same 501 real paid parts.
  for (let i = 1; i <= 500; i += 16) {
    const qty = Math.min(16, 501 - i);
    const body = beginMessage(0x44500104)
      .storeUint(i, 64)
      .storeAddress(faucet.address)
      .storeInt(-3, 32)
      .storeUint(chain.now + 120, 32)
      .storeUint(qty, 16)
      .storeCoins(unitPrice)
      .storeCoins(unitPrice * BigInt(qty))
      .endCell();
    history.push(
      ...(await faucet.send({ to: p.release, value: (unitPrice + 80000000n) * BigInt(qty) + gas.call, body }))
        .transactions,
    );
  }
  const mature = chain.snapshot(),
    matureHistory = history.length;
  for (const choice of allOutcomes ? [0, 1, 2] : [2]) {
    await chain.loadFrom(mature);
    history.length = matureHistory;
    await holderAction(net, p, keys.buyer, journal, { round: 1, indices: [0], choice });
    const vote = beginMessage(op.vote).storeUint(1, 32).storeUint(choice, 2).endCell();
    for (let i = 1; i <= 500; i += 16) {
      const batch = Array.from({ length: Math.min(16, 501 - i) }, (_, j) =>
        internal({ to: p.itemAt(i + j), value: gas.part, body: vote }),
      );
      history.push(...(await faucet.sendMessages(batch)).transactions);
    }
    const voted = await inspectV4(net, p);
    assert.equal(voted.governance[['keepVotes', 'sellVotes', 'upgradeSellVotes'][choice]], 501);
    chain.now = voted.governance.endsAt;
    history.push(
      ...(
        await faucet.send({
          to: p.release,
          value: gas.call,
          body: beginMessage(op.finish).storeUint(1, 32).endCell(),
        })
      ).transactions,
    );
    const approved = await inspectV4(net, p);
    assert.equal(approved.governance.state, 3 + choice);
    assert.equal(approved.phase, choice === 0 ? 1 : 2);
    capture('decided_' + ['keep', 'sell', 'upgrade_sell'][choice], approved);
  }
  assert.equal((await verifyV4(net, p)).phase, 2);
  const evidence = Buffer.alloc(32, 7),
    gross = 1000000059n,
    cost = 100000003n,
    due = gross - cost;
  const read = async () => stateV4(await net.account(p.release), p);
  await sendChecked(net, p, keys.custodian, journal, 'local-report', async () => (await read()).phase >= 3, {
    to: p.release,
    value: gas.call,
    body: beginMessage(op.report)
      .storeUint(1, 32)
      .storeUint(2, 2)
      .storeCoins(gross)
      .storeCoins(cost)
      .storeBuffer(evidence)
      .endCell(),
  });
  const report = await verifyV4(net, p);
  capture('reported_upgrade_sell', report);
  assert.equal(report.execution.expectedDeposit, String(due));
  assert.equal(report.execution.deposited, '0');
  await sendChecked(net, p, keys.custodian, journal, 'local-fund', async () => (await read()).phase === 4, {
    to: p.release,
    value: due + gas.call,
    body: beginMessage(op.fund).storeUint(1, 32).storeCoins(due).storeBuffer(evidence).endCell(),
  });
  const final = await verifyV4(net, p);
  capture('funded_upgrade_sell', final);
  assert.ok(final.proof.proceedsDeposit.txHash);
  assert.ok(final.proof.executionReport.txHash);
  return {
    scope: 'local TVM',
    version: 4,
    runIdempotent: true,
    registrarIdempotent: true,
    openedWithOnePart: true,
    choicesTested: ['keep', 'sell', 'upgrade_sell'],
    saleMajority: 501,
    phase: final.phase,
    grossNano: final.execution.gross,
    upgradeCostNano: final.execution.upgradeCost,
    depositedNano: final.execution.deposited,
    netNano: final.execution.distributable,
    perPartNano: final.execution.perPart,
  };
}
