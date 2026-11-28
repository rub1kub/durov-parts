import {createHash} from 'node:crypto';
import {beginCell} from '@ton/core';
import {fail} from './auth.mjs';
import {attribution} from './chain-data.mjs';
import {giftConfigured} from './config.mjs';
import {transact,unix} from './store.mjs';
import {networkAddress} from './ton.mjs';
import {verifiedHead} from './verified-chain.mjs';

const reserve='45000000';
const available="(r.state IN ('queued','running') OR (r.state='wallet' AND r.retry_at<=?))";
const changed=()=>fail('Referral requests changed. Refresh the queue.',409);

export function bindingMessage(collection,buyer,referrer) {
  const address=v=>networkAddress(v,'-239');
  const dest=address(collection),customer=address(buyer),affiliate=address(referrer);
  if(customer.equals(affiliate)||dest.equals(customer)||dest.equals(affiliate)) throw Error('Invalid referral roles.');
  const payload=beginCell().storeUint(0x44500103,32).storeAddress(customer).storeAddress(affiliate).endCell();
  const id=createHash('sha256').update(dest.hash).update(payload.hash()).digest('hex');
  return {id,message:{address:dest.toString({bounceable:true}),amount:reserve,payload:payload.toBoc().toString('base64')}};
}

export function createManualReferrals(db,settings,read) {
  if(settings.network!=='-239' || !giftConfigured(settings) || process.env.MAINNET_REGISTRAR_SIGNER)return null;
  const collection=networkAddress(settings.partsCollection,'-239').toRawString();
  const signer=networkAddress(settings.registrar,'-239').toRawString();
  const friendly=v=>networkAddress(v,'-239').toString({bounceable:false,urlSafe:true});
  const candidates=db.prepare(`SELECT r.buyer,r.referrer FROM referral_bindings r
    JOIN users u ON u.wallet=r.buyer AND u.referred_by=r.inviter
    WHERE r.collection=? AND ${available} ORDER BY r.rowid LIMIT 40`);
  const mark=db.prepare("UPDATE referral_bindings SET state=?,retry_at=0 WHERE collection=? AND buyer=? AND referrer=?");
  async function review(capacity=1) {
    if(!Number.isInteger(capacity)||capacity<1||capacity>4)fail('Invalid referral batch size.');
    // Re-read local ownership after waiting for the canonical collection, so relinking drops the old wallet.
    if(!candidates.get(collection,unix()))return null;
    const {head}=await verifiedHead(db,settings,read);
    if(head.phase!==1 || !head.custodianReady || !head.registrarReady)return null;
    const rows=[];
    for(const r of candidates.all(collection,unix())) {
      const current=attribution(head.book,r.buyer);
      if(current!==undefined){mark.run(current===r.referrer?'verified':'conflict',collection,r.buyer,r.referrer);continue;}
      rows.push({...r,...bindingMessage(collection,r.buyer,r.referrer)});
      if(rows.length===capacity)break;
    }
    if(!rows.length)return null;
    const id=createHash('sha256').update(rows.map(r=>r.id).join('/')).digest('hex');
    return {rows,preview:{id,totalNano:String(BigInt(reserve)*BigInt(rows.length)),
      entries:rows.map(r=>({buyer:friendly(r.buyer),referrer:friendly(r.referrer)}))}};
  }
  async function preview(capacity){return (await review(capacity))?.preview??null;}
  async function quote(capacity,id) {
    if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))changed();
    const batch=await review(capacity);
    if(batch?.preview.id!==id)changed();
    const now=unix(),validUntil=now+120;
    const lock=db.prepare(`UPDATE referral_bindings AS r SET state='wallet',attempted=?,retry_at=?
      WHERE collection=? AND buyer=? AND referrer=? AND ${available}
      AND EXISTS(SELECT 1 FROM users u WHERE u.wallet=r.buyer AND u.referred_by=r.inviter)`);
    transact(db,()=>{for(const row of batch.rows) if(lock.run(now,validUntil,collection,row.buyer,row.referrer,now).changes!==1)changed();});
    return {referrals:batch.preview,transaction:{network:'-239',from:signer,validUntil,messages:batch.rows.map(r=>r.message)}};
  }
  function pending() {
    return db.prepare("SELECT count(*) AS n FROM referral_bindings WHERE collection=? AND state='wallet' AND retry_at>?").get(collection,unix()).n;
  }
  return {preview,quote,pending};
}
