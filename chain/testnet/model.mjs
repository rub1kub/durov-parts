import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Address, beginCell, Cell, contractAddress, Dictionary, toNano } from '@ton/core';

export const chainDir = fileURLToPath(new URL('../', import.meta.url));
export const originBase = 'https://durov.grampump.app/test/nft/';
export const network = '-3';
export const roles = ['sponsor', 'treasury', 'fees', 'registrar', 'buyer', 'referrer'];
export const price = toNano('0.01');
export const orderId = 1n;
export const gas = Object.freeze({
  buyBase: toNano('0.04'),
  buyPerItem: toNano('0.08'),
  source: toNano('0.13'),
  vault: toNano('0.18'),
  deposit: toNano('0.12'),
  forward: toNano('0.05'),
  check: toNano('0.08'),
  registrarCall: toNano('0.045'),
  wallet: toNano('0.015'),
  registrarTopup: toNano('0.15'),
  buyerTopup: toNano('0.19'),
  retryMint: toNano('0.11'),
});
export const buyValue = price + gas.buyBase + gas.buyPerItem;
export const coldFunding =
  gas.source + gas.vault + gas.deposit + gas.check + gas.registrarTopup + gas.buyerTopup + 6n * gas.wallet;
export const op = {
  issue: 0x4454f001,
  attest: 0x44500101,
  check: 0x44500102,
  bind: 0x44500103,
  buy: 0x44500104,
  mintAck: 0x44500106,
  retryMint: 0x44500107,
  recover: 0x44500109,
  transfer: 0x5fcc3d14,
  assigned: 0x05138d91,
  settled: 0x4450f101,
  openVote: 0x44500401,
  castVote: 0x44500402,
};
export const body = (code) => beginCell().storeUint(code, 32);
export const friendly = (a, bounceable = true) => a.toString({ testOnly: true, bounceable });
export const hash = (cell) => cell.hash().toString('hex');
export class PilotError extends Error {}
export function requireThat(valid, message) {
  if (!valid) throw new PilotError(message);
}
const v2Pins = {
  release: '1d3ad9b0def72bbeebf9c145db5eed578245347a8d6e44044dc52aebdfb8854a',
  item: '7e5bcad6116f8a6ae63d7fbe4176f2afa3c4e27f313a2e00b4eed3cf1cc4c157',
  source: 'b8204de554e5ad0a39fa99393d0cc838b775c57e310a2f4b114b0aa1f31c8301',
};
const v3Pins = {
  release: '15c309a69e9ed0e85e64e8407521957d2392aa62a49e6ccffd091cd12bd6ad21',
  item: '72ba24639cf5e3b9de822471fc8d3e9a7bed70621612b0ed75b1c8760faab2d3',
  source: '49bc831f0d7785a71044c79b3134c4cc31cc97d3731dfc26062275b03e24885d',
};
export function compiled(version = 3) {
  if (version === 2) {
    const saved = JSON.parse(readFileSync(new URL('v2-code.json', import.meta.url), 'utf8'));
    return Object.fromEntries(
      Object.entries(v2Pins).map(([role, expected]) => {
        const cell = Cell.fromBase64(saved[role]);
        requireThat(hash(cell) === expected, 'Archived V2 code hash mismatch.');
        return [role, cell];
      }),
    );
  }
  requireThat(version === 3, 'Unsupported pilot contract version.');
  const load = (name) => {
    const file = JSON.parse(readFileSync(new URL('../build/' + name + '.json', import.meta.url)));
    const code = Cell.fromBase64(file.code_boc64);
    requireThat(hash(code) === file.hash.toLowerCase(), 'Acton artifact hash mismatch.');
    return code;
  };
  const code = {
    release: load('NftCollection'),
    item: load('NftItem'),
    source: Cell.fromBoc(readFileSync(new URL('../build/testnet-original.boc', import.meta.url)))[0],
  };
  for (const [role, expected] of Object.entries(v3Pins))
    requireThat(hash(code[role]) === expected, 'Unrecognized V3 ' + role + ' code hash.');
  return code;
}
export function checkSpec(spec) {
  requireThat(
    spec.network === network && /^[a-z0-9][a-z0-9-]{2,63}$/.test(spec.pilotId),
    'Expected a private testnet pilot ID.',
  );
  requireThat(
    Number.isSafeInteger(spec.primaryEndsAt) && spec.primaryEndsAt > 0 && spec.primaryEndsAt < 0xffffffff,
    'Invalid pilot primaryEndsAt.',
  );
  const wallets = Object.fromEntries(
    roles.map((role) => {
      const parsed = Address.parseFriendly(spec.wallets[role]);
      requireThat(
        parsed.isTestOnly && parsed.address.workChain === 0,
        'Wallets must be testnet-friendly basechain addresses.',
      );
      return [role, parsed.address];
    }),
  );
  requireThat(
    new Set(Object.values(wallets).map((a) => a.toRawString())).size === roles.length,
    'The six pilot wallet roles must have distinct addresses.',
  );
  return wallets;
}
const str = (text) => beginCell().storeStringTail(text).endCell();
export function layout(spec, code = compiled(spec.contractVersion ?? 2)) {
  const wallets = checkSpec(spec);
  const version = spec.contractVersion ?? 2;
  spec = {
    network,
    ...(version === 3 ? { contractVersion: version } : {}),
    pilotId: spec.pilotId,
    primaryEndsAt: spec.primaryEndsAt,
    wallets: Object.fromEntries(roles.map((role) => [role, friendly(wallets[role], false)])),
  };
  const instance = createHash('sha256')
    .update('durov-parts/testnet/' + spec.pilotId)
    .digest();
  const sourceData = beginCell()
    .storeAddress(wallets.sponsor)
    .storeBuffer(instance)
    .storeBit(false)
    .storeRef(str(originBase + 'original-collection.json'))
    .storeRef(str(originBase + 'original.json'))
    .endCell();
  const sourceInit = { code: code.source, data: sourceData };
  const source = contractAddress(0, sourceInit);
  const itemAt = (collection, index) =>
    contractAddress(0, {
      code: code.item,
      data: beginCell().storeUint(index, 16).storeAddress(collection).endCell(),
    });
  const original = itemAt(source, 0);
  const binding = beginCell().storeAddress(original).storeAddress(source).storeUint(0, 256).endCell();
  const walletCell = beginCell()
    .storeAddress(wallets.treasury)
    .storeAddress(wallets.fees)
    .storeAddress(wallets.registrar)
    .endCell();
  const terms = beginCell()
    .storeInt(-3, 32)
    .storeCoins(price)
    .storeUint(500, 16)
    .storeUint(500, 16)
    .storeUint(500, 16)
    .storeUint(spec.primaryEndsAt, 32)
    .storeUint(7 * 86400, 32)
    .storeCoins(toNano('1'))
    .endCell();
  const content = beginCell()
    .storeRef(str(originBase + 'collection.json'))
    .storeRef(str(originBase))
    .endCell();
  const config = beginCell()
    .storeRef(binding)
    .storeRef(walletCell)
    .storeRef(terms)
    .storeRef(content)
    .endCell();
  const releaseInit = { code: code.release, data: beginCell().storeUint(0, 8).storeRef(config).endCell() };
  const release = contractAddress(0, releaseInit);
  return {
    version,
    spec,
    code,
    wallets,
    sourceInit,
    source,
    original,
    binding,
    releaseInit,
    release,
    config,
    itemAt,
  };
}
export function purchaseBody(p, buyer, id, quantity, now) {
  const until = p.version === 3 ? now + 600 : Math.min(now + 600, p.spec.primaryEndsAt);
  return body(op.buy)
    .storeUint(id, 64)
    .storeAddress(buyer)
    .storeInt(-3, 32)
    .storeUint(until, 32)
    .storeUint(quantity, 16)
    .storeCoins(price)
    .storeCoins(price * BigInt(quantity))
    .endCell();
}

export function internalBodies(p, now) {
  return {
    issue: body(op.issue).endCell(),
    attest: body(op.attest).storeRef(p.binding).endCell(),
    deposit: body(op.transfer)
      .storeUint(1, 64)
      .storeAddress(p.release)
      .storeAddress(p.wallets.sponsor)
      .storeBit(false)
      .storeCoins(gas.forward)
      .storeBit(false)
      .endCell(),
    check: body(op.check).endCell(),
    recover: body(op.recover).endCell(),
    bind: body(op.bind).storeAddress(p.wallets.buyer).storeAddress(p.wallets.referrer).endCell(),
    buy: purchaseBody(p, p.wallets.buyer, orderId, 1, now),
  };
}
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
const attributionValue = {
  parse(s) {
    return s.loadMaybeAddress();
  },
};
export function releaseState(account, p, attributed = p.wallets.buyer) {
  if (account.state !== 'active') return null;
  requireThat(account.code && hash(account.code) === hash(p.code.release), 'Unexpected live release code.');
  const s = account.data.beginParse();
  requireThat(s.loadUint(8) === 1, 'Release has not initialized.');
  const phase = s.loadUint(8),
    received = s.loadBit(),
    verified = s.loadBit(),
    attested = s.loadBit(),
    next = s.loadUint(16),
    sold = s.loadUint(16);
  requireThat(
    s.loadRef().equals(p.config) && sold <= next && next <= 1000,
    'Unexpected immutable release configuration or supply.',
  );
  const book = s.loadRef().beginParse();
  const orders = book.loadDict(Dictionary.Keys.BigUint(331), orderValue);
  const units = book.loadMaybeRef();
  const attributions = book.loadDict(Dictionary.Keys.Address(), attributionValue);
  const key = beginCell()
    .storeAddress(p.wallets.buyer)
    .storeUint(orderId, 64)
    .endCell()
    .beginParse()
    .loadUintBig(331);
  return {
    phase,
    received,
    verified,
    attested,
    next,
    sold,
    units,
    order: orders.get(key),
    attribution: attributions.get(attributed),
  };
}
export const artifactHashes = (p) => ({
  partsCollectionCodeHash: hash(p.code.release),
  itemCodeHash: hash(p.code.item),
  originalCollectionCodeHash: hash(p.code.source),
  originalCodeHash: hash(p.code.item),
});
export function publicPlan(p) {
  return {
    format: 'durov-parts-testnet-plan-v1',
    ...p.spec,
    original: friendly(p.original),
    originalCollection: friendly(p.source),
    partsCollection: friendly(p.release),
    ...artifactHashes(p),
    minimumColdSponsorNano: String(coldFunding),
    metadataBase: originBase,
  };
}
