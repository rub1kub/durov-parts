import { beginCell } from '@ton/core';
import { networkAddress } from './ton.mjs';
import {MAX_BATCH,reserveFor} from './purchase-limits.mjs';

export {MAX_BATCH,reserveFor};
export const BUY_PARTS=0x44500104, BUY_PRICED_PARTS=0x44500602;
export function buyPayload(order,nonce,quantity) {
  const price=BigInt(order.unit_price);
  const body=beginCell().storeUint(order.price_revision!=null?BUY_PRICED_PARTS:BUY_PARTS,32).storeUint(BigInt(nonce),64)
    .storeAddress(networkAddress(order.wallet,order.network)).storeInt(Number(order.network),32)
    .storeUint(order.valid_until,32).storeUint(quantity,16).storeCoins(price).storeCoins(price*BigInt(quantity));
  if (order.price_revision!=null) body.storeUint(order.price_revision,32);
  return body.endCell();
}

export function orderDetails(db,order,currentWallet,sale,now) {
  const current=sale?.network===order.network && sale.partsCollection!=null &&
    networkAddress(sale.partsCollection,order.network).toRawString()===order.collection;
  const indexedAt=current?sale.indexedAt:db.prepare('SELECT updated FROM release_snapshots WHERE collection=?').get(order.collection)?.updated;
  const rows=db.prepare('SELECT * FROM order_batches WHERE purchase=? ORDER BY position').all(order.id);
  // The index stores a primary settlement only after a canonical item acknowledges delivery.
  const deliveries=db.prepare(`SELECT b.position,t.idx,t.tx_hash FROM order_batches b
    JOIN referral_trades t ON t.collection=b.collection AND t.kind=0 AND t.nonce=b.nonce AND t.buyer=b.wallet
    WHERE b.purchase=? AND b.accepted_lt IS NOT NULL AND t.gross=? ORDER BY b.position,t.idx`).all(order.id,order.unit_price);
  const counts=new Map();
  const issuedParts=deliveries.map(({position,idx,tx_hash})=>{
    counts.set(position,(counts.get(position)??0)+1);
    return {index:idx,transactionHash:tx_hash};
  });
  const routeCurrent=current && !order.sale_address && (sale.contractVersion===5)===(order.price_revision!=null);
  const repriced=current && (!routeCurrent || (order.price_revision!=null && Number.isInteger(sale.priceRevision) && sale.priceRevision!==order.price_revision));
  const price=BigInt(order.unit_price);
  let confirmed=0,reserve=0n;
  const batches=rows.map(b=>{
    const count=counts.get(b.position)??0;
    if (count>b.quantity) throw Error('Order settlement exceeds its quantity.');
    confirmed+=count; reserve+=reserveFor(b.quantity);
    let status='quoted';
    if (count===b.quantity) status='confirmed';
    else if (b.accepted_lt) status=count?'partial':'processing';
    else if (b.failed_tx) status='failed';
    else if (repriced) status='expired';
    else if (now>=order.valid_until) status=(indexedAt??0)>order.valid_until?'expired':'processing';
    let transaction=null;
    if (routeCurrent && status==='quoted' && currentWallet===order.wallet && sale?.primaryPriceNano===order.unit_price &&
        sale.phase==='primary' && indexedAt>=now-120 && now<order.valid_until &&
        (order.price_revision==null || (order.price_revision===sale.priceRevision && sale.availablePrimary>=b.quantity))) {
      const payload=buyPayload(order,b.nonce,b.quantity);
      transaction={validUntil:order.valid_until,network:order.network,from:order.wallet,
        messages:[{address:networkAddress(order.collection,order.network).toString({bounceable:true,testOnly:order.network==='-3'}),
        amount:String(price*BigInt(b.quantity)+reserveFor(b.quantity)),payload:payload.toBoc().toString('base64')}]};
    }
    return {orderId:b.nonce,quantity:b.quantity,status,confirmed:count,transaction};
  });
  let status='quoted';
  if (confirmed===order.quantity) status='confirmed';
  else if (batches.every(b=>['confirmed','failed','expired'].includes(b.status))) status=batches.some(b=>b.status==='failed')?'failed':'expired';
  else if (confirmed) status='partial';
  else if (batches.some(b=>b.status==='processing')) status='processing';
  return {id:order.id,network:order.network,collection:order.collection,...(order.price_revision!=null && {priceRevision:order.price_revision}),archived:!current,quantity:order.quantity,unitPriceNano:order.unit_price,totalNano:String(price*BigInt(order.quantity)),
    reserveNano:String(reserve),confirmed,issuedParts,status,batches};
}
export function listOrders(db,user,release,now=Math.floor(Date.now()/1000)) {
  const orders=db.prepare(`SELECT * FROM purchase_orders WHERE user_id=? AND network=?
    ORDER BY created DESC,rowid DESC`).all(user.id,release.network);
  return orders.map(o=>orderDetails(db,o,user.wallet,release,now));
}
