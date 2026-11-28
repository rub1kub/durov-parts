import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Blockchain } from '@ton/sandbox';
import { beginCell, Cell, Dictionary, internal } from '@ton/core';
import { bind, registrationRequest } from './registrar.mjs';
import { keysAndSpec } from './wallets.mjs';
import { memoryJournal } from './files.mjs';
import { body, coldFunding, gas, hash, layout, op, price, purchaseBody, roles } from './model.mjs';
import { claimPilot, governancePilot, runPilot, verifyPilot } from './run.mjs';

function configNetwork(chain, id) {
  const params = Dictionary.loadDirect(Dictionary.Keys.Int(32), Dictionary.Values.Cell(), chain.config);
  params.set(19, beginCell().storeInt(id, 32).endCell());
  chain.setConfig(beginCell().storeDictDirect(params).endCell());
}
async function checkHolderVoting(chain, net, p) {
  const voter = await chain.treasury('local multi-part voter');
  chain.now = p.spec.primaryEndsAt + 1;
  for (let first = 1; first <= 500; first += 16) {
    const count = Math.min(16, 501 - first);
    await voter.send({
      to: p.release,
      value: (price + gas.buyPerItem) * BigInt(count) + gas.buyBase,
      body: purchaseBody(p, voter.address, first, count, chain.now),
    });
  }
  assert.equal((await governancePilot(net, p)).governance.canOpen, true);
  await voter.send({ to: p.release, value: gas.buyBase, body: body(op.openVote).storeUint(1, 32).endCell() });
  chain.now += 1;
  const indices = Array.from({ length: 10 }, (_, i) => i + 1);
  const before = await governancePilot(net, p, voter.address, indices);
  assert.ok(before.parts.every((part) => part.canVote));
  const vote = body(op.castVote).storeUint(before.governance.round, 32).storeBit(true).endCell();
  await voter.sendMessages(
    before.parts.map((part) =>
      internal({
        to: part.address,
        value: BigInt(before.governance.voteValueNano),
        body: vote,
      }),
    ),
  );
  const after = await governancePilot(net, p, voter.address, indices);
  assert.equal(after.governance.sellVotes, 10);
  assert.ok(after.parts.every((part) => part.owned && !part.canVote && part.vote === 1));
  return after.governance.sellVotes;
}

async function scenario(prefunded, version = 3) {
  const chain = await Blockchain.create();
  chain.now = 2000000000;
  configNetwork(chain, -3);
  const config = {
    network: '-3',
    ...(version === 3 ? { contractVersion: version } : {}),
    pilotId: 'local-emulator-only',
    primaryEndsAt: chain.now + 90 * 86400,
    wallets: {},
  };
  // Publicly derivable dummy seeds stay in this emulator process.
  for (const role of roles)
    config.wallets[role] = {
      version: prefunded && role !== 'sponsor' ? 'v5r1' : 'v4r2',
      secretKeyHex: createHash('sha256')
        .update('LOCAL EMULATOR ONLY/' + role)
        .digest('hex'),
    };
  const { keys, spec } = await keysAndSpec(config),
    p = layout(spec),
    txs = [],
    steps = [];
  const faucet = await chain.treasury('emulator funding');
  await faucet.send({ to: p.wallets.sponsor, value: prefunded ? 570000000n : coldFunding, bounce: false });
  if (prefunded) {
    for (const [role, value] of [
      ['registrar', 800000000n],
      ['buyer', 600000000n],
      ['referrer', 150000000n],
    ])
      await faucet.send({ to: p.wallets[role], value, bounce: false });
  }
  let loseReply = !prefunded;
  const net = {
    now: () => chain.now,
    pollMs: 0,
    waitMs: 0,
    async assertNetwork() {
      const d = Dictionary.loadDirect(Dictionary.Keys.Int(32), Dictionary.Values.Cell(), chain.config);
      assert.equal(d.get(19).beginParse().loadInt(32), -3);
    },
    async account(a) {
      const c = await chain.getContract(a),
        s = c.accountState;
      return {
        state: s?.type === 'uninit' || !s ? 'uninitialized' : s.type,
        balance: c.balance,
        code: s?.state?.code,
        data: s?.state?.data,
      };
    },
    async get(a, n, args = []) {
      return (await chain.runGetMethod(a, n, args)).stackReader;
    },
    async submit(boc) {
      const r = await chain.sendMessage(Cell.fromBase64(boc));
      txs.push(...r.transactions);
      if (loseReply && steps.at(-1) === 'buy') {
        loseReply = false;
        throw new Error('Simulated accepted submission with a lost RPC response.');
      }
    },
    async *transactions(a) {
      for (const t of [...txs].reverse()) if (t.address === BigInt('0x' + a.hash.toString('hex'))) yield t;
    },
  };
  const journal = memoryJournal();
  if (!prefunded)
    await assert.rejects(() => runPilot(net, p, keys, journal, (id) => steps.push(id)), /lost RPC response/);
  const record = await runPilot(net, p, keys, journal, (id) => steps.push(id));
  if (prefunded) assert.ok(!steps.some((id) => id.startsWith('fund-')));
  assert.equal(record.network, '-3');
  if (version === 3) {
    assert.equal(record.contractVersion, 3);
    assert.equal(record.governance.version, 3);
    assert.equal(record.governance.canOpen, false);
    assert.equal(record.governance.threshold, 501);
    const report = await governancePilot(net, p, p.wallets.buyer, [0, 1]);
    assert.deepEqual(
      report.parts.map(({ owned, vote, canVote }) => [owned, vote, canVote]),
      [
        [true, -1, false],
        [false, -1, false],
      ],
    );
    assert.equal((await governancePilot(net, p, p.wallets.treasury, [0])).parts[0].owned, false);
  } else {
    assert.equal(
      record.partsCollectionCodeHash,
      '1d3ad9b0def72bbeebf9c145db5eed578245347a8d6e44044dc52aebdfb8854a',
    );
    assert.equal(record.governance, undefined);
    await assert.rejects(() => governancePilot(net, p), /verified V3/);
  }
  assert.equal(record.proof.soldCount, 1);
  assert.equal(record.proof.rewardNano, '400000');
  assert.equal(record.gas.onePartAttachedNano, '130000000');
  const completed = txs.length;
  await runPilot(net, p, keys, journal, () => assert.fail('Repeated run sent a transaction.'));
  assert.equal(txs.length, completed);
  assert.deepEqual(await verifyPilot(net, p), record);
  const req = registrationRequest(p, p.wallets.fees, p.wallets.referrer);
  const second = registrationRequest(p, p.wallets.treasury, p.wallets.referrer);
  const smoke = registrationRequest(p, p.wallets.buyer, p.wallets.referrer);
  const queued = [];
  const deferred = { ...net, submit: async (boc) => queued.push(boc) };
  const submit = (transport, request) => bind(transport, p, keys.registrar, journal, request);
  assert.equal((await submit(deferred, req)).status, 'submitted');
  assert.equal((await submit(deferred, smoke)).status, 'confirmed');
  assert.equal((await submit(deferred, second)).status, 'pending');
  assert.equal(queued.length, 1);
  assert.equal((await submit(deferred, req)).status, 'submitted');
  assert.equal(queued[1], queued[0]);
  await net.submit(queued[0]);
  // The first wallet seqno has advanced, so the next buyer can be submitted immediately.
  assert.equal((await submit(net, second)).status, 'submitted');
  const afterBind = txs.length;
  for (const request of [req, second, smoke]) assert.equal((await submit(net, request)).status, 'confirmed');
  assert.equal(txs.length, afterBind);
  await assert.rejects(
    () => submit(net, { ...req, payload: beginCell().endCell().toBoc().toString('base64') }),
    /payload/,
  );
  const payload = beginCell()
    .storeUint(0x44500103, 32)
    .storeAddress(p.wallets.fees)
    .storeAddress(p.wallets.referrer)
    .endCell()
    .toBoc()
    .toString('base64');
  assert.equal(
    (await submit(net, { ...req, registrar: p.wallets.registrar.toRawString(), payload })).status,
    'confirmed',
  );
  await assert.rejects(() => submit(net, { ...req, registrar: req.buyer }), /pin/);
  await assert.rejects(
    () => submit(net, registrationRequest(p, p.wallets.fees, p.wallets.treasury)),
    /conflicting/,
  );
  await assert.rejects(() => bind(net, p, keys.registrar, journal, { ...req, network: '-239' }));
  if (!prefunded) await faucet.send({ to: p.wallets.referrer, value: 150000000n, bounce: false });
  const claimed = await claimPilot(net, p, keys, journal);
  assert.equal(claimed.proof.referralCreditNano, '0');
  assert.ok(claimed.proof.payoutTxHash);
  const claimedCount = txs.length;
  await claimPilot(net, p, keys, journal);
  assert.equal(txs.length, claimedCount);
  const metadata = (
    await net.get(p.source, 'get_nft_content', [
      { type: 'int', value: 0n },
      { type: 'cell', cell: beginCell().endCell() },
    ])
  )
    .readCell()
    .beginParse();
  assert.equal(metadata.loadUint(8), 1);
  assert.equal(metadata.loadStringTail(), 'https://durov.grampump.app/test/nft/original.json');
  const partUri = (
    await net.get(p.release, 'get_nft_content', [
      { type: 'int', value: 0n },
      { type: 'cell', cell: beginCell().storeStringTail('item-0.json').endCell() },
    ])
  )
    .readCell()
    .beginParse();
  assert.equal(partUri.loadUint(8), 1);
  assert.equal(partUri.loadStringTail(), 'https://durov.grampump.app/test/nft/item-0.json');
  return {
    network: 'local TVM with testnet config 19',
    walletVersions: prefunded ? 'v4r2 sponsor and v5r1 roles' : 'all v4r2',
    signedSteps: steps.length,
    steps,
    verifiedPart: record.proof.index,
    referralNano: record.proof.rewardNano,
    soldCount: record.proof.soldCount,
    coldSponsorNano: String(coldFunding),
    remainingSponsorNano: String((await net.account(p.wallets.sponsor)).balance),
    rerunTransactions: 0,
    registrarIdempotent: true,
    confirmedClaimNano: '400000',
    contractVersion: version,
    collectionCodeHash: hash(p.code.release),
    ...(prefunded && version === 3 ? { checkedHolderVotes: await checkHolderVoting(chain, net, p) } : {}),
  };
}

export async function emulate() {
  return { cold: await scenario(false), prefunded: await scenario(true), legacyV2: await scenario(true, 2) };
}
