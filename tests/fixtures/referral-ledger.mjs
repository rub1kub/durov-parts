import { Address, beginCell, Dictionary } from '@ton/core';
import { partAddress } from '../../server/chain-data.mjs';

const code = beginCell().storeUint(7, 8).endCell();
const empty = beginCell().endCell();
const boc = cell => cell.toBoc().toString('base64');
export const localCollectionCodeHash = code.hash().toString('hex');
export const localItemCode = beginCell().storeUint(9,8).endCell();

export function listedPart(collection,index=7) {
  return {index,sequence:'1',seller:'0:'+'b'.repeat(64),priceNano:'1230000000',partAddress:partAddress(collection,index,localItemCode)};
}

// Offline V2 account responses for the real quote verifier. Only the two expected accounts exist.
export function readReferralLedger(settings, chain, path) {
  const url = new URL(path, 'http://localhost');
  if (url.pathname !== '/api/v2/getAddressInformation') throw Error('Unexpected archive endpoint');
  const account = url.searchParams.get('address');
  const tip = {lt: chain.lt, hash: chain.hash};
  const common = {state: 'active', sync_utime: Math.floor(Date.now()/1000)};
  if (account === chain.wallet) {
    return {ok: true, result: {...common, last_transaction_id: {lt: '0', hash: '0'.repeat(64)}}};
  }
  if (chain.ownedPart && account===chain.ownedPart.partAddress) {
    const owner=Address.parse(chain.wallet);
    const history=beginCell().storeUint(0,64).storeAddress(owner).storeUint(0,64).storeUint(0,64)
      .storeBit(Boolean(chain.enabled)).storeMaybeRef(null).endCell();
    const data=beginCell().storeUint(chain.ownedPart.index,16).storeAddress(Address.parse(settings.partsCollection))
      .storeAddress(owner).storeRef(empty).storeRef(history).endCell();
    return {ok:true,result:{...common,code:boc(localItemCode),data:boc(data)}};
  }
  const lot = chain.lot;
  if (lot && account === lot.partAddress) {
    const seller = Address.parse(lot.seller), collection = Address.parse(settings.partsCollection);
    const custody = beginCell().storeAddress(seller).storeUint(1,8).storeCoins(BigInt(lot.priceNano)).endCell();
    const history = beginCell().storeUint(0,64).storeAddress(seller).storeUint(BigInt(lot.sequence),64)
      .storeUint(0,64).storeBit(true).storeMaybeRef(custody).endCell();
    const data = beginCell().storeUint(lot.index,16).storeAddress(collection).storeAddress(collection)
      .storeRef(empty).storeRef(history).endCell();
    return {ok:true,result:{...common,code:boc(localItemCode),data:boc(data)}};
  }
  if (account !== settings.partsCollection) throw Error('Unknown local archive account');
  const origin = beginCell().storeAddress(Address.parse(settings.original)).storeAddress(Address.parse(settings.originalCollection))
    .storeUint(BigInt(settings.originalIndex),256).endCell();
  const wallets = beginCell().storeAddress(Address.parse(settings.treasury)).storeAddress(Address.parse(settings.feeWallet))
    .storeAddress(Address.parse(settings.registrar)).endCell();
  const terms = beginCell().storeInt(-3,32).storeCoins(BigInt(settings.primaryPriceNano)).storeUint(settings.primaryFeeBps,16)
    .storeUint(settings.secondaryFeeBps,16).storeUint(settings.auctionFeeBps,16).storeUint(settings.primaryEndsAt,32)
    .storeUint(settings.auctionDurationSeconds,32).storeCoins(BigInt(settings.auctionReserveNano)).endCell();
  const config = beginCell().storeRef(origin).storeRef(wallets).storeRef(terms).storeRef(empty).endCell();
  const coins = {serialize: (amount,builder) => builder.storeCoins(amount), parse: slice => slice.loadCoins()};
  const credits = Dictionary.empty(Dictionary.Keys.Address(),coins);
  if (chain.credit > 0n) credits.set(Address.parse(chain.wallet),chain.credit);
  const totalCredits=Dictionary.empty(Dictionary.Keys.Address(),coins), total=chain.credit+(chain.proceeds??0n);
  if (total>0n) totalCredits.set(Address.parse(chain.wallet),total);
  const ledger = beginCell().storeDict(totalCredits).storeDict(credits).storeCoins(total).endCell();
  const lots = Dictionary.empty(Dictionary.Keys.Uint(16),Dictionary.Values.Cell());
  if (lot) lots.set(lot.index,beginCell().storeUint(BigInt(lot.sequence),64).storeAddress(Address.parse(lot.seller))
    .storeCoins(BigInt(lot.priceNano)).storeUint(0,8).endCell());
  const exchange = beginCell().storeDict(lots).storeRef(empty).endCell();
  const data = beginCell().storeUint(1,8).storeUint(1,8).storeBit(true).storeBit(true).storeBit(true)
    .storeUint(chain.sold,16).storeUint(chain.sold,16).storeRef(config).storeRef(empty).storeRef(ledger).storeRef(exchange).endCell();
  return {ok: true, result: {...common, last_transaction_id:tip, code:boc(code), data:boc(data)}};
}
