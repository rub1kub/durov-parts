import { Address, beginCell, Cell, contractAddress, storeStateInit } from '@ton/core';

// The operator package carries its own copy of @ton/core. Both network tools build these cells with the same constructors.
export { Address, beginCell, Cell, storeStateInit };
const root = text => beginCell().storeStringTail(text).endCell();

export function initialGiftState({ wallets, giftCommitment, network, unitPrice, primaryFeeBps, secondaryFeeBps,
  settlementFeeBps, primaryEndsAt, metadataBase, code }) {
  const gift = beginCell()
    .storeAddress(wallets.custodian)
    .storeBuffer(Buffer.from(giftCommitment, 'hex'))
    .endCell();
  const participants = beginCell()
    .storeAddress(wallets.treasury)
    .storeAddress(wallets.fees)
    .storeAddress(wallets.registrar)
    .endCell();
  const terms = beginCell()
    .storeInt(network, 32)
    .storeCoins(unitPrice)
    .storeUint(primaryFeeBps, 16)
    .storeUint(secondaryFeeBps, 16)
    .storeUint(settlementFeeBps, 16)
    .storeUint(primaryEndsAt, 32)
    .endCell();
  const content = beginCell()
    .storeRef(root(metadataBase + 'collection.json'))
    .storeRef(root(metadataBase))
    .endCell();
  const config = beginCell()
    .storeRef(gift)
    .storeRef(participants)
    .storeRef(terms)
    .storeRef(content)
    .endCell();
  const init = { code: code.release, data: beginCell().storeUint(0, 8).storeRef(config).endCell() };
  const release = contractAddress(0, init);
  const itemAt = (index) =>
    contractAddress(0, {
      code: code.item,
      data: beginCell().storeUint(index, 16).storeAddress(release).endCell(),
    });
  return { config, init, release, itemAt };
}
