import { randomBytes } from 'node:crypto';
import { beginCell } from '@ton/core';
import { fail } from './auth.mjs';
import { confirmedSnapshot,getUser,unix } from './store.mjs';
import { networkAddress } from './ton.mjs';
import { verifiedHead,verifiedPart } from './verified-chain.mjs';

const closed=()=>fail('The market opens after all 1,000 parts have been sold.',409);
const changed=()=>fail('This listing has changed. Refresh the market.',409);
export function marketPage(db,settings,page) {
  const s=confirmedSnapshot(db,settings),current=s && s.releaseIndexedAt>=unix()-120 && Array.isArray(s.marketLots);
  const sold=s?.sold;
  const lots=current && sold===1000?s.marketLots:[];
  return {current:Boolean(current),open:Boolean(current && s.phase==='secondary' && (s.tradingEndsAt??s.endsAt)>unix() && sold===1000),sold:sold??null,
    feeBps:s?.secondaryFeeBps??settings.secondaryFeeBps??null,
    limit:1000,indexedAt:s?.releaseIndexedAt??null,lots:lots.slice(page*25,page*25+25),more:lots.length>(page+1)*25};
}
export function marketAccount(db,settings,wallet) {
  if (!wallet) return null;
  const snapshot=confirmedSnapshot(db,settings);
  if (!snapshot || snapshot.releaseIndexedAt<unix()-120) return null;
  let paid=0n,pending=0n;
  const payments=db.prepare('SELECT total_nano,receipt_tx FROM referral_withdrawals WHERE collection=? AND beneficiary=?');
  for (const payment of payments.iterate(snapshot.partsCollection,wallet)) {
    if (payment.receipt_tx) paid+=BigInt(payment.total_nano);
    else pending+=BigInt(payment.total_nano);
  }
  return {indexedAt:snapshot.releaseIndexedAt,
    lots:(snapshot.marketLots??[]).filter(lot=>lot.seller===wallet),
    transfers:(snapshot.marketTransfers??[]).filter(item=>item.seller===wallet || item.buyer===wallet),
    balanceNano:snapshot.walletBalances?(snapshot.walletBalances[wallet]??'0'):null,paidNano:String(paid),pendingNano:String(pending)};
}
export async function marketAction(db,userId,input,settings,read,registrar) {
  const snapshot=confirmedSnapshot(db,settings);
  if (snapshot?.sold!==1000) closed();
  const {action,index,priceNano,sequence}=input,user=getUser(db,userId);
  if (!user.wallet) fail('Connect and verify your wallet before requesting a quote.',409);
  const hasPrice=action==='list'||action==='buy',hasLot=['cancel','buy','retry'].includes(action);
  if (!['list','enable','cancel','buy','retry'].includes(action) || !Number.isInteger(index) || index<0 || index>=1000 ||
      hasPrice!==(priceNano!==undefined) || hasLot!==(sequence!==undefined) ||
      (hasPrice && (typeof priceNano!=='string' || !/^[1-9]\d{0,35}$/.test(priceNano))) ||
      (hasLot && (typeof sequence!=='string' || !/^(0|[1-9]\d{0,19})$/.test(sequence) || BigInt(sequence)>=1n<<64n)) ||
      Object.keys(input).some(key=>!['action','index','sequence','priceNano'].includes(key))) fail('Invalid market action.');
  const {head,snapshot:live,collection}=await verifiedHead(db,settings,read);
  if (head.sold!==1000) closed();
  const closing=live.tradingEndsAt??head.endsAt;
  const afterClose=action==='cancel' || action==='retry';
  if (!afterClose && (live.phase!=='secondary' || head.phase!==1 || closing<=unix()+1)) fail('Trading has ended.',409);
  const network=settings.network,address=value=>networkAddress(value,network),wallet=user.wallet;
  const item=await verifiedPart(settings,collection,index,read);
  const lot=live.marketLots?.find(l=>l.index===index);
  let destination=collection,amount,payload;
  const validUntil=afterClose?unix()+300:Math.min(unix()+300,closing-1);
  if (action==='retry') {
    const transfer=live.marketTransfers?.find(t=>t.index===index && t.sequence===sequence);
    if (!transfer || !['selling','returning'].includes(transfer.status) || (transfer.seller!==wallet && transfer.buyer!==wallet)) changed();
    amount=90000000n;
    payload=beginCell().storeUint(0x44500209,32).storeUint(index,16).storeUint(BigInt(sequence),64);
  } else if (hasLot) {
    if (!lot || lot.sequence!==sequence || item.sequence!==sequence || item.owner!==collection || item.custody?.intent!==1 ||
        item.custody.seller!==lot.seller || item.custody.priceNano!==lot.priceNano) changed();
    if (action==='buy') {
      if (wallet===lot.seller || priceNano!==lot.priceNano) changed();
      await registrar.ensure(user);
      amount=BigInt(lot.priceNano)+90000000n;
      payload=beginCell().storeUint(0x44500208,32).storeUint(index,16).storeUint(BigInt(sequence),64).storeCoins(BigInt(lot.priceNano)).storeUint(validUntil,32);
    } else {
      if (wallet!==lot.seller) changed();
      amount=90000000n;
      payload=beginCell().storeUint(0x44500207,32).storeUint(index,16).storeUint(BigInt(sequence),64);
    }
  } else {
    if (item.owner!==wallet || item.custody || lot) fail('This NFT is not available from your wallet.',409);
    if (action==='enable') {
      if (item.enabled) fail('This NFT already has market access.',409);
      amount=65000000n;payload=beginCell().storeUint(0x4450020a,32).storeUint(index,16);
    } else {
      if (!item.enabled) throw Object.assign(new Error('Enable market access for this NFT first.'),{status:409,code:'market_enable_required'});
      destination=item.address;amount=95000000n;
      const intent=beginCell().storeUint(0x44500201,32).storeCoins(BigInt(priceNano)).endCell();
      payload=beginCell().storeUint(0x5fcc3d14,32).storeUint(randomBytes(8).readBigUInt64BE(),64)
        .storeAddress(address(collection)).storeAddress(address(wallet)).storeBit(false).storeCoins(0).storeBit(true).storeRef(intent);
    }
  }
  if (getUser(db,userId)?.wallet!==wallet) fail('Reconnect the wallet used for this quote.',409);
  const fee=hasPrice?BigInt(priceNano)*BigInt(head.secondaryBps)/10000n:0n;
  return {action,index,sequence:sequence??null,priceNano:priceNano??lot?.priceNano??null,
    ...(action==='list' && {nextSequence:String(BigInt(item.sequence)+1n)}),
    ...(hasPrice && {feeBps:head.secondaryBps,feeNano:String(fee),sellerNetNano:String(BigInt(priceNano)-fee)}),
    reserveNano:String(action==='buy'?90000000n:amount),transaction:{validUntil,network,from:wallet,messages:[{
      address:address(destination).toString({bounceable:true,testOnly:network==='-3'}),amount:String(amount),payload:payload.endCell().toBoc().toString('base64')}] }};
}
