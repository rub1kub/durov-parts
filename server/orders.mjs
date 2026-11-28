import { randomBytes,randomUUID } from 'node:crypto';
import { fail } from './auth.mjs';
import { giftNotReady } from './errors.mjs';
import {isGiftRelease, giftConfigured } from './config.mjs';
import { confirmedSnapshot, getUser, transact, unix } from './store.mjs';
import { buyPayload, MAX_BATCH, orderDetails } from './purchase-data.mjs';
import { networkAddress,releaseReader } from './ton.mjs';
import { verifiedHead } from './verified-chain.mjs';

export function salePrice(state,settings,now=unix()) {
  if ((isGiftRelease(settings) && !giftConfigured(settings)) || !state || state.phase!=='primary' || !Number.isSafeInteger(state.endsAt) || (state.tradingEndsAt??state.endsAt)<=now || state.releaseIndexedAt<now-120 ||
      !/^[1-9]\d{0,35}$/.test(state.unitPriceNano) ||
      !Number.isSafeInteger(state.nextIndex) || state.nextIndex<state.sold || state.nextIndex>1000 || !/^[1-9]\d{0,19}$/.test(state.headLt) ||
      !settings.partsCollectionCodeHash || state.collectionCodeHash!==settings.partsCollectionCodeHash ||
      !settings.itemCodeHash || state.itemCodeHash!==settings.itemCodeHash || !settings.registrar ||
      state.registrar!==networkAddress(settings.registrar,settings.network).toRawString()) return null;
  if (settings.contractVersion===5) {
    if (!Number.isInteger(state.priceRevision) || state.priceRevision<0 || state.priceRevision>0xffffffff ||
        BigInt(state.unitPriceNano)%10000000n!==0n || (state.priceRevision===0 && state.unitPriceNano!==settings.primaryPriceNano)) return null;
  } else if (state.unitPriceNano!==settings.primaryPriceNano) return null;
  return state.unitPriceNano;
}

export function saleState(settings,state) {
  return {...state,unitPriceNano:salePrice(state,settings)};
}

function quoteState(db,settings) {
  const original=confirmedSnapshot(db,settings);
  if (isGiftRelease(settings) && (!original || original.phase==='prelaunch')) fail(giftNotReady,409);
  if (!original) fail('Sales will open after the original gift is secured on-chain.',409);
  const s=saleState(settings,original);
  if (s.phase!=='primary' || (s.tradingEndsAt??s.endsAt)<=unix()) fail('Primary sales have ended.',409);
  if (!s.unitPriceNano) fail('The release index is catching up. Retry shortly.',503);
  return s;
}
function available(db,collection,state) {
  const reservations=db.prepare(`SELECT b.quantity,b.accepted_lt FROM order_batches b JOIN purchase_orders o ON b.purchase=o.id
    WHERE b.collection=? AND ((o.valid_until>=? AND (o.price_revision IS NULL OR o.price_revision=?)) OR b.accepted_lt IS NOT NULL)`).iterate(collection,state.releaseIndexedAt,state.priceRevision??null);
  let free=1000-state.nextIndex;
  for (const row of reservations) {
    if (row.accepted_lt==null || BigInt(row.accepted_lt)>BigInt(state.headLt)) free-=row.quantity;
  }
  return free;
}
export async function currentOrderTransactions(db,settings,orders,read) {
  if (!isGiftRelease(settings) || !orders.some(order=>order.batches.some(batch=>batch.transaction))) return orders;
  try {
    const {head}=await verifiedHead(db,settings,read);
    if (head.phase===1 && head.custodianReady && head.registrarReady) {
      if (settings.contractVersion===5) {
        for (const order of orders) for (const batch of order.batches) {
          if (batch.transaction && (order.priceRevision!==head.pricing.revision ||
              order.unitPriceNano!==String(head.price) || head.next+batch.quantity>1000)) batch.transaction=null;
        }
      }
      return orders;
    }
  } catch {
    // The order history remains available while its wallet messages await a verified head.
  }
  for (const order of orders) for (const batch of order.batches) batch.transaction=null;
  return orders;
}

export async function createQuote(db,userId,body,settings,release,registrar,read=releaseReader(settings.network)) {
  const user=getUser(db,userId);
  if (!user.wallet) fail('Connect and verify your wallet before requesting a quote.',409);
  if (!Number.isInteger(body.quantity) || body.quantity<1 || body.quantity>1000 ||
      typeof body.requestId!=='string' || !/^[A-Za-z0-9_-]{1,96}$/.test(body.requestId) ||
      Object.keys(body).some(key=>key!=='quantity' && key!=='requestId')) fail('Send a quantity from 1 to 1000 and a request ID.');
  const existing=()=>db.prepare('SELECT * FROM purchase_orders WHERE user_id=? AND request_id=?').get(userId,body.requestId);
  const repeat=order=>{
    if (order.wallet!==user.wallet || order.quantity!==body.quantity || order.network!==settings.network ||
        !settings.partsCollection || order.collection!==networkAddress(settings.partsCollection,settings.network).toRawString()) {
      fail('This request ID belongs to a different quote.',409);
    }
    return orderDetails(db,order,user.wallet,release(),unix());
  };
  const found=existing();
  const previous=found && repeat(found);
  if (previous && (!isGiftRelease(settings) || previous.batches.every(b=>!b.transaction))) return previous;
  const initial=quoteState(db,settings);
  const collection=networkAddress(settings.partsCollection,settings.network).toRawString();
  if (isGiftRelease(settings)) {
    const {head}=await verifiedHead(db,settings,read);
    if (head.phase!==1 || !head.custodianReady || !head.registrarReady) fail('Primary sales have ended.',409);
    if (settings.contractVersion===5 && (head.pricing.revision!==initial.priceRevision || String(head.price)!==initial.unitPriceNano))
      fail('The release index is catching up. Retry shortly.',503);
    if (head.next+body.quantity>1000) fail('There are fewer parts available than requested.',409);
  }
  if (previous) return previous;
  if (available(db,collection,initial)<body.quantity) fail('There are fewer parts available than requested.',409);
  await registrar.ensure(user);
  return transact(db,()=>{
    if (getUser(db,userId)?.wallet!==user.wallet) fail('Reconnect the wallet used for this quote.',409);
    const again=existing();
    if (again) return repeat(again);
    const state=quoteState(db,settings), now=unix();
    if (available(db,collection,state)<body.quantity) fail('There are fewer parts available than requested.',409);
    const validUntil=Math.min(now+300,(state.tradingEndsAt??state.endsAt)-1);
    if (validUntil<=now) fail('Primary sales have ended.',409);
    const id=randomUUID();
    const order={id,user_id:userId,request_id:body.requestId,network:settings.network,wallet:user.wallet,collection,
      quantity:body.quantity,unit_price:state.unitPriceNano,price_revision:state.priceRevision??null,valid_until:validUntil};
    db.prepare(`INSERT INTO purchase_orders(id,user_id,request_id,network,collection,wallet,quantity,unit_price,price_revision,valid_until,created)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,userId,body.requestId,order.network,collection,user.wallet,order.quantity,order.unit_price,order.price_revision,validUntil,now);
    const insert=db.prepare('INSERT INTO order_batches(purchase,position,collection,wallet,nonce,quantity,body_hash) VALUES(?,?,?,?,?,?,?)');
    for (let offset=0;offset<body.quantity;offset+=MAX_BATCH) {
      const quantity=Math.min(body.quantity-offset,MAX_BATCH);
      const nonce=String(randomBytes(8).readBigUInt64BE());
      const hash=buyPayload(order,nonce,quantity).hash().toString('hex');
      insert.run(id,offset/MAX_BATCH,collection,user.wallet,nonce,quantity,hash);
    }
    return orderDetails(db,order,user.wallet,release(),now);
  });
}
