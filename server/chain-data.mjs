import { beginCell, Cell, contractAddress, Dictionary } from '@ton/core';
import { networkAddress } from './ton.mjs';
import {isGiftRelease, giftOwnershipConfigured } from './config.mjs';

export const TRADE = 0x4450f101, WITHDRAWAL = 0x4450f102;
// Provider messages and cell addresses are normalized after selecting the network's RPC.
export const raw = (value,network='-3') => networkAddress(value,network).toRawString();
export function partAddress(collection,index,code) {
  const data=beginCell().storeUint(index,16).storeAddress(networkAddress(collection,'-3')).endCell();
  return contractAddress(0,{code,data}).toRawString();
}
export function check(condition, message) {
  if (!condition) throw new Error(message);
}
export function hash(value) {
  if (typeof value === 'string' && /^[\da-f]{64}$/i.test(value)) return value.toLowerCase();
  check(typeof value === 'string' && /^[A-Za-z0-9+/_-]{43}=?$/.test(value),'Invalid TON hash.');
  const bytes=Buffer.from(value,'base64');
  check(bytes.toString('base64url')===value.replace(/\+/g,'-').replace(/\//g,'_').replace(/=$/,''),'Invalid TON hash.');
  return bytes.toString('hex');
}
export function uint(value,bits=64) {
  check(typeof value==='string' && /^(0|[1-9]\d{0,36})$/.test(value),'Invalid unsigned amount.');
  const n=BigInt(value);
  check(n < (1n << BigInt(bits)),'Unsigned amount is too large.');
  return n;
}
export function bodyOf(msg) {
  const content=msg?.message_content;
  check(typeof content?.body==='string','Missing TON message body.');
  const cell=Cell.fromBase64(content.body);
  check(cell.hash().toString('hex')===hash(content.hash),'TON message body hash mismatch.');
  return cell.beginParse();
}
export function tradeFrom(slice,terms) {
  const kind=slice.loadUint(8), index=slice.loadUint(16), nonce=slice.loadUintBig(64).toString();
  const buyer=raw(slice.loadAddress().toRawString());
  const referrer=slice.loadMaybeAddress();
  const beneficiary=referrer && raw(referrer.toRawString());
  const amounts=slice.loadRef().beginParse();
  slice.endParse();
  const previous=amounts.loadCoins(), gross=amounts.loadCoins(), fee=amounts.loadCoins(), reward=amounts.loadCoins();
  amounts.endParse();
  check((kind===0 || kind===1) && index<1000 && gross>0n && beneficiary!==buyer,'Invalid TradeSettled event.');
  if (kind===0) {
    const agreed=terms.pricing?terms.pricing.orderPrices.get(orderPriceKey(buyer,nonce)):terms.price;
    check(gross===agreed && previous%gross===0n,'Invalid trade quantity.');
  } else check(previous===0n,'Invalid secondary trade quantity.');
  const bps=BigInt(kind===0 ? terms.primaryBps : terms.secondaryBps);
  const previousFee=previous*bps/10000n, totalFee=(previous+gross)*bps/10000n;
  const rewardDelta=beneficiary ? totalFee*8000n/10000n-previousFee*8000n/10000n : 0n;
  check(fee===totalFee-previousFee && reward===rewardDelta,'Trade amounts disagree with the contract terms.');
  return {kind,index,nonce,buyer,beneficiary,previous:String(previous),gross:String(gross),fee:String(fee),reward:String(reward)};
}
export function withdrawalFrom(slice) {
  const beneficiary=raw(slice.loadAddress().toRawString());
  const reward=slice.loadCoins();
  slice.endParse();
  check(reward>0n,'Invalid referral withdrawal.');
  return {beneficiary,reward:String(reward)};
}

export function marketBook(head,collection,itemCode) {
  const marketLots=[],marketTransfers=[];
  if (head.sold!==1000 || !itemCode) return {marketLots,marketTransfers};
  const lots=head.exchange.beginParse().loadDict(Dictionary.Keys.Uint(16),Dictionary.Values.Cell());
  for (const [index,cell] of lots) {
    const s=cell.beginParse(),sequence=String(s.loadUintBig(64)),seller=s.loadAddress().toRawString(),price=s.loadCoins(),state=s.loadUint(8);
    check(index<1000 && state<=4,'Invalid exchange lot.');
    if (state===0) {
      check(price>0n,'Invalid listing price.');
      marketLots.push({index,sequence,seller,priceNano:String(price),partAddress:partAddress(collection,index,itemCode)});
    } else if (state<4) {
      const buyer=s.loadMaybeAddress()?.toRawString()??null;
      marketTransfers.push({index,sequence,seller,buyer,status:['','returning','selling',buyer?'sold':'returned'][state]});
    }
  }
  marketLots.sort((a,b)=>a.index-b.index);
  return {marketLots,marketTransfers};
}

export function ledgerBalances(ledger) {
  const credits=ledger.beginParse().loadDict(Dictionary.Keys.Address(),{parse:s=>s.loadCoins()});
  return Object.fromEntries([...credits].map(([wallet,value])=>[wallet.toRawString(),String(value)]));
}

export function attribution(book,buyer) {
  const s=book.beginParse();
  s.loadMaybeRef(); s.loadMaybeRef(); // Primary orders and units.
  const referrals=s.loadDict(Dictionary.Keys.Address(),{
    parse:value=>value.loadMaybeAddress()?.toRawString()??null
  });
  s.endParse();
  const key=networkAddress(buyer,'-3');
  return referrals.has(key)?referrals.get(key):undefined;
}

export function orderPriceKey(buyer,nonce) {
  return beginCell().storeAddress(networkAddress(buyer,'-3')).storeUint(BigInt(nonce),64).endCell().beginParse().loadUintBig(331);
}

// The layouts below are NftCollectionStorage and ReleaseConfig in chain/contracts/types.tolk.
export function deploymentState(info,settings,codeHash) {
  check(info?.state==='active','Collection is not active.');
  const code=Cell.fromBase64(info.code);
  check(code.hash().toString('hex')===codeHash,'Collection code is not the pinned deployment.');
  let s=Cell.fromBase64(info.data).beginParse();
  const gift=isGiftRelease(settings),tag=s.loadUint(8);
  if (tag===0) return null;
  check(tag===(gift?settings.contractVersion:1),'Unknown pinned collection storage.');
  let pricing=null;
  if (tag===5) {
    const inner=s.loadRef(),rate=s.loadRef().beginParse();s.endParse();
    const revision=rate.loadUint(32),unitPrice=rate.loadCoins();
    check(unitPrice>0n && unitPrice%10000000n===0n && unitPrice<(1n<<120n)/1000n &&
      (revision!==0 || unitPrice===3490000000n),'Invalid collection price.');
    const orderPrices=rate.loadDict(Dictionary.Keys.BigUint(331),{parse:value=>value.loadCoins()});
    rate.endParse();pricing={revision,unitPrice,orderPrices};
    s=inner.beginParse();check(s.loadUint(8)===4,'Unknown gift state.');
  }
  const phase=s.loadUint(8),received=s.loadBoolean(),verified=gift?true:s.loadBoolean(),attested=s.loadBoolean();
  const next=s.loadUint(16),sold=s.loadUint(16);
  if (gift) check((phase!==0)===(received && attested),'Inconsistent gift readiness.');
  else if (!phase || !received || !verified || !attested) return null;
  check(phase<=4 && sold<=next && next<=1000,'Invalid collection state.');
  const configCell=s.loadRef(),config=configCell.beginParse();
  const initial=beginCell().storeUint(0,8).storeRef(configCell).endCell();
  const address=value=>networkAddress(value,settings.network);
  const pinnedFromInit=contractAddress(0,{code,data:initial}).equals(address(settings.partsCollection));
  const origin=config.loadRef().beginParse(),wallets=config.loadRef().beginParse(),terms=config.loadRef().beginParse();
  if (gift) {
    check(pinnedFromInit && giftOwnershipConfigured(settings) && !address(settings.custodian).equals(address(settings.registrar)) &&
      origin.loadAddress().equals(address(settings.custodian)) && origin.loadUintBig(256).toString(16).padStart(64,'0')===settings.giftCommitment,
      'Gift custodian, commitment or initial address differs from deployment.');
    origin.endParse();
  } else {
    check(origin.loadAddress().equals(address(settings.original)) &&
      origin.loadAddress().equals(address(settings.originalCollection)),'Original NFT does not match the release.');
    if (settings.originalIndex!=null) check(String(origin.loadUintBig(256))===String(settings.originalIndex),'Wrong original NFT index.');
  }
  check(wallets.loadAddress().equals(address(settings.treasury)) &&
    wallets.loadAddress().equals(address(settings.feeWallet)),'Settlement wallets do not match the release.');
  const registrar=wallets.loadAddress().toRawString();
  if (settings.registrar) check(registrar===address(settings.registrar).toRawString(),'Wrong collection registrar.');
  const network=String(terms.loadInt(32));
  check(network===String(settings.network),'Wrong collection network.');
  const price=terms.loadCoins(),primaryBps=terms.loadUint(16),secondaryBps=terms.loadUint(16);
  const settlementBps=terms.loadUint(16),endsAt=terms.loadUint(32);
  if (gift) {
    terms.endParse();wallets.endParse();
    const content=config.loadRef().beginParse();
    if (settings.metadataBase) {
      check(content.loadRef().beginParse().loadStringTail()===settings.metadataBase+'collection.json' &&
        content.loadRef().beginParse().loadStringTail()===settings.metadataBase,'Wrong gift collection metadata URLs.');
      content.endParse();
    }
    config.endParse();
    check(settlementBps<10000 && (settings.settlementFeeBps==null || settings.settlementFeeBps===settlementBps),'Wrong gift settlement fee.');
  }
  if (settings.primaryEndsAt!=null) check(endsAt===settings.primaryEndsAt,'Wrong primary end date.');
  check(price>0n && primaryBps<=10000 && secondaryBps<=10000 && settings.referralShareBps===8000,'Invalid settlement terms.');
  if (settings.primaryFeeBps!=null) check(settings.primaryFeeBps===primaryBps,'Primary fee differs from deployment.');
  if (settings.secondaryFeeBps!=null) check(settings.secondaryFeeBps===secondaryBps,'Market fee differs from deployment.');
  if (settings.primaryPriceNano!=null) check(settings.primaryPriceNano===String(price),'Primary price differs from deployment.');
  const book=s.loadRef(),ledger=s.loadRef();
  const exchange=s.loadRef();s.endParse();
  const asOf=info.sync_utime;
  check(Number.isSafeInteger(asOf) && asOf>0 && asOf<=Math.floor(Date.now()/1000)+30,'Missing collection synchronization time.');
  return {phase,sold,next,price:pricing?.unitPrice??price,pricing,primaryBps,secondaryBps,settlementBps,custodianReady:received,registrarReady:attested,endsAt,network,registrar,book,ledger,exchange,pinnedFromInit,asOf,
    lt:uint(info.last_transaction_id.lt),hash:hash(info.last_transaction_id.hash)};
}
