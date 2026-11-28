import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Address, beginCell, Cell, storeStateInit } from '@ton/core';
import { initialGiftState } from './layout.mjs';
import { friendly, hash, requireThat } from '../model.mjs';

export const releaseHash = '6bb1c8b133c5f196fe0e4bf0ca79145a1cbd7049a645af92ed2c16ce0f26769b';
export const itemHash = '72724dab128ffb21d1aa5ae931cb480fdcebbf15387ae8eb495063d53824dfc0';
export const op = {
  confirm: 0x44500501,
  attest: 0x44500502,
  open: 0x44500510,
  openAck: 0x44500511,
  vote: 0x44500512,
  voteAck: 0x44500513,
  finish: 0x44500514,
  report: 0x44500520,
  fund: 0x44500521,
};
export const gas = { deploy: 180000000n, call: 40000000n, part: 60000000n };
export const unitPrice = 10000000n;
export const roles = ['custodian', 'registrar', 'treasury', 'fees'];

const amountJson = (v) => String(v);
export const beginMessage = (opcode) => beginCell().storeUint(opcode, 32);
export function testAddress(value) {
  requireThat(typeof value === 'string', 'Expected a public testnet wallet address.');
  const address = Address.isRaw(value)
    ? Address.parseRaw(value)
    : (() => {
        const parsed = Address.parseFriendly(value);
        requireThat(parsed.isTestOnly, 'Expected a testnet-only friendly address.');
        return parsed.address;
      })();
  requireThat(
    address.workChain === 0 && !address.hash.equals(Buffer.alloc(32)),
    'Expected a nonzero basechain wallet.',
  );
  return address;
}
export function codeV4() {
  const file = JSON.parse(readFileSync(new URL('code.json', import.meta.url), 'utf8'));
  const release = Cell.fromBase64(file.NftCollection),
    item = Cell.fromBase64(file.NftItem);
  requireThat(hash(release) === releaseHash && hash(item) === itemHash, 'Unrecognized V4 code.');
  return { release, item };
}
export function layoutV4(spec) {
  requireThat(
    spec?.network === '-3' &&
      (spec.contractVersion === undefined || spec.contractVersion === 4) &&
      typeof spec.pilotId === 'string' &&
      /^[a-z0-9][a-z0-9-]{2,63}$/.test(spec.pilotId),
    'Expected a V4 testnet pilot.',
  );
  requireThat(
    typeof spec.giftCommitment === 'string' &&
      /^[0-9a-f]{64}$/i.test(spec.giftCommitment) &&
      !/^0+$/.test(spec.giftCommitment),
    'Expected a nonzero 256-bit gift commitment.',
  );
  requireThat(
    Number.isInteger(spec.primaryEndsAt) && spec.primaryEndsAt > 0 && spec.primaryEndsAt <= 0xffffffff,
    'Invalid primary reference date.',
  );
  const wallets = Object.fromEntries(roles.map((role) => [role, testAddress(spec.wallets?.[role])]));
  requireThat(
    !wallets.custodian.equals(wallets.registrar) && !wallets.treasury.equals(wallets.fees),
    'V4 requires an independent registrar and distinct settlement wallets.',
  );
  for (const role of ['sponsor', 'buyer', 'referrer'])
    if (spec.wallets[role]) wallets[role] = testAddress(spec.wallets[role]);
  requireThat(
    !wallets.buyer || !wallets.referrer || !wallets.buyer.equals(wallets.referrer),
    'Pilot buyer and referrer must be distinct.',
  );
  const metadataBase = spec.metadataBase ?? 'https://durov.grampump.app/test/nft/v4/';
  const uri = new URL(metadataBase);
  requireThat(
    uri.protocol === 'https:' &&
      !uri.username &&
      !uri.password &&
      !uri.search &&
      !uri.hash &&
      metadataBase.endsWith('/') &&
      Buffer.byteLength(metadataBase) < 400,
    'Invalid public metadata base.',
  );
  const code = codeV4(),
    giftCommitment = spec.giftCommitment.toLowerCase();
  if (spec.giftReference !== undefined)
    requireThat(
      typeof spec.giftReference === 'string' &&
        spec.giftReference.length <= 512 &&
        createHash('sha256').update(spec.giftReference).digest('hex') === giftCommitment,
      'The public gift reference does not match its commitment.',
    );
  const { config, init, release, itemAt } = initialGiftState({
    wallets, giftCommitment, network: -3, unitPrice, primaryFeeBps: 500, secondaryFeeBps: 500,
    settlementFeeBps: 500, primaryEndsAt: spec.primaryEndsAt, metadataBase, code,
  });
  const plan = {
    format: 'durov-parts-gift-plan-v4',
    contractVersion: 4,
    network: '-3',
    testOnly: true,
    pilotId: spec.pilotId,
    name: 'Durov Parts Testnet V4',
    domain: 'durov.grampump.app',
    ticker: 'test TON',
    custodyModel: 'telegram-gift',
    exitPolicy: 'holder-vote-telegram',
    giftCommitment,
    ...(spec.giftReference === undefined ? {} : { giftReference: spec.giftReference }),
    original: null,
    originalCollection: null,
    originalIndex: null,
    partsCollection: friendly(release),
    partsCollectionCodeHash: releaseHash,
    itemCodeHash: itemHash,
    itemCodeBoc: code.item.toBoc().toString('base64'),
    wallets: Object.fromEntries(Object.entries(wallets).map(([role, address]) => [role, friendly(address)])),
    custodian: friendly(wallets.custodian),
    registrar: friendly(wallets.registrar),
    treasury: friendly(wallets.treasury),
    feeWallet: friendly(wallets.fees),
    limit: 1000,
    primaryPriceNano: String(unitPrice),
    primaryFeeBps: 500,
    secondaryFeeBps: 500,
    settlementFeeBps: 500,
    referralShareBps: 8000,
    primaryEndsAt: spec.primaryEndsAt,
    metadataBase,
    gas: {
      baseNano: '40000000',
      perItemNano: '80000000',
      maxBatch: 16,
      onePartAttachedNano: '130000000',
      retryMintNano: '110000000',
      deployNano: '180000000',
      holderProofNano: '60000000',
      custodianCallNano: '40000000',
    },
  };
  return { code, wallets, config, init, release, itemAt, plan };
}

export function checkedPlan(saved) {
  const p = layoutV4(saved);
  for (const [k, v] of Object.entries(p.plan)) {
    if (k === 'wallets' || k === 'gas') {
      requireThat(
        Object.entries(v).every(([key, value]) => saved[k]?.[key] === value),
        'V4 manifest pin mismatch: ' + k,
      );
    } else requireThat(saved[k] === v, 'V4 manifest pin mismatch: ' + k);
  }
  return p;
}

export function setupMessages(p) {
  const commitment = BigInt('0x' + p.plan.giftCommitment),
    destination = friendly(p.release);
  const message = (role, action, code) => ({
    role,
    action,
    message: {
      address: destination,
      amount: amountJson(gas.call),
      payload: beginMessage(code).storeUint(commitment, 256).endCell().toBoc().toString('base64'),
    },
  });
  return [
    {
      role: 'custodian',
      action: 'deploy',
      message: {
        address: destination,
        amount: amountJson(gas.deploy),
        stateInit: beginCell().store(storeStateInit(p.init)).endCell().toBoc().toString('base64'),
      },
    },
    message('custodian', 'confirm', op.confirm),
    message('registrar', 'attest', op.attest),
  ];
}
