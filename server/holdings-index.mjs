import { Dictionary } from '@ton/core';
import { check, hash, partAddress, raw } from './chain-data.mjs';
import { unix } from './store.mjs';

export async function readHoldings(db,head,collection,itemCode,read) {
  const owned=new Map(), seen=new Set();
  for (const {idx} of db.prepare('SELECT idx FROM referral_trades WHERE collection=? AND kind=0').iterate(collection)) {
    owned.set(partAddress(collection,idx,itemCode),idx);
  }
  const {last}=await read('/api/v3/masterchainInfo');
  const at=Number(last?.gen_utime);
  check(String(last?.global_id)===head.network && Number.isSafeInteger(at) && at>0 && at<=unix()+30,'Invalid index timestamp.');
  const lots=head.exchange.beginParse().loadDict(Dictionary.Keys.Uint(16),Dictionary.Values.Cell());
  const rows=[];
  const addresses=[...owned.keys()];
  for (let start=0;start<addresses.length;start+=50) {
    const query=new URLSearchParams({collection_address:collection,include_on_sale:'true',limit:'50'});
    for (const item of addresses.slice(start,start+50)) query.append('address',item);
    const {nft_items:items}=await read('/api/v3/nft/items?'+query);
    check(Array.isArray(items) && items.length<=1000,'Invalid NFT index response.');
    for (const item of items) {
      const addr=raw(item.address),index=owned.get(addr);
      if (index===undefined) continue;
      check(item.init===true && raw(item.collection_address)===collection && String(index)===item.index &&
        hash(item.code_hash)===itemCode.hash().toString('hex') && !seen.has(index),'Inconsistent NFT index.');
      seen.add(index);
      let owner=raw(item.owner_address);
      const lot=lots.get(index)?.beginParse();
      if (lot) {
        lot.loadUintBig(64);
        const seller=raw(lot.loadAddress().toRawString());
        lot.loadCoins();
        const state=lot.loadUint(8);
        if (state===4) continue; // Redeemed.
        if (state<3) owner=seller; // The sale is still pending or the lot is being returned.
        else if (owner===collection) return null; // Archive has not caught up with delivery.
      } else if (owner===collection) return null;
      rows.push({index,address:addr,owner});
    }
  }
  if (seen.size!==owned.size) return null;
  const latest=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(collection));
  if (!latest.ok || hash(latest.result.last_transaction_id.hash)!==head.hash) return null;
  return {at,rows};
}
