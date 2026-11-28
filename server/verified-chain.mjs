import { Cell } from '@ton/core';
import { fail } from './auth.mjs';
import { check,deploymentState,partAddress } from './chain-data.mjs';
import { confirmedSnapshot,unix } from './store.mjs';
import { networkAddress } from './ton.mjs';
import { itemCodeFor } from './indexing.mjs';
import { root } from './config.mjs';

export const stale=()=>fail('The release index is catching up. Retry shortly.',503);
export async function freshAccount(read,account) {
  const r=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(account));
  if (!r?.ok || !Number.isSafeInteger(r.result?.sync_utime) || r.result.sync_utime<unix()-120 || r.result.sync_utime>unix()+30) stale();
  return r.result;
}
export async function verifiedHead(db,settings,read) {
  const snapshot=confirmedSnapshot(db,settings);
  if (!snapshot || !settings.partsCollectionCodeHash || !settings.itemCodeHash || snapshot.releaseIndexedAt<unix()-120) stale();
  const collection=networkAddress(settings.partsCollection,settings.network).toRawString();
  const head=deploymentState(await freshAccount(read,collection),settings,settings.partsCollectionCodeHash);
  const cursor=db.prepare('SELECT lt,tx_hash FROM chain_reward_cursor WHERE collection=?').get(collection);
  if (!head || !cursor || cursor.lt!==String(head.lt) || cursor.tx_hash!==head.hash || snapshot.headLt!==cursor.lt) stale();
  return {head,snapshot,collection};
}
export async function verifiedPart(settings,collection,index,read) {
  const code=itemCodeFor(settings,root),address=partAddress(collection,index,code);
  const info=await freshAccount(read,address);
  if (info.state!=='active') stale();
  check(Cell.fromBase64(info.code).equals(code),'Unexpected NFT code.');
  const s=Cell.fromBase64(info.data).beginParse();
  check(s.loadUint(16)===index && s.loadAddress().toRawString()===collection,'Wrong canonical NFT.');
  const owner=s.loadAddress().toRawString();
  s.loadRef(); // content
  const h=s.loadRef().beginParse();s.endParse();
  h.loadUintBig(64);h.loadAddress();
  const sequence=String(h.loadUintBig(64));h.loadUintBig(64);
  const enabled=h.loadBoolean(),custody=h.loadMaybeRef()?.beginParse();
  return {address,owner,sequence,enabled,custody:custody?{seller:custody.loadAddress().toRawString(),intent:custody.loadUint(8),priceNano:String(custody.loadCoins())}:null};
}
