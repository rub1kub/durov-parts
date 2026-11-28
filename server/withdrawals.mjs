import {isGiftRelease} from './config.mjs';
import { beginCell,Dictionary } from '@ton/core';
import { fail } from './auth.mjs';
import { giftNotReady } from './errors.mjs';
import { bodyOf,check,deploymentState,hash,raw,uint } from './chain-data.mjs';
import { confirmedSnapshot,getUser,transact,unix,walletCredit as archived } from './store.mjs';
import { networkAddress } from './ton.mjs';
import { freshAccount as info,stale } from './verified-chain.mjs';

const WITHDRAW=0x44500108;
const payload=beginCell().storeUint(WITHDRAW,32).endCell();
const reserve='45000000'; // The tested pilot call attaches 0.045 TON. The contract requires at least CALL_GAS (0.04).
const pending=()=>{throw Object.assign(new Error('A withdrawal is already awaiting confirmation.'),{status:409,code:'withdrawal_pending'});};
const used=()=>fail('This withdrawal request has already been used. Start a new request.',409);
const active=(db,collection,wallet)=>db.prepare(`SELECT * FROM reward_requests WHERE collection=? AND wallet=?
  AND expired=0 AND payout_message IS NULL`).get(collection,wallet);
const paying=(db,collection,wallet)=>db.prepare(`SELECT 1 FROM referral_withdrawals WHERE collection=? AND beneficiary=? AND receipt_tx IS NULL LIMIT 1`).get(collection,wallet);
const finalized=tx=>Number.isSafeInteger(tx?.mc_block_seqno) && tx.mc_block_seqno>0;

function onChainCredit(ledger,wallet,network) {
  const s=ledger.beginParse(),address=networkAddress(wallet,network);
  const coin={parse:value=>value.loadCoins()};
  const total=s.loadDict(Dictionary.Keys.Address(),coin).get(address)??0n;
  const referral=s.loadDict(Dictionary.Keys.Address(),coin).get(address)??0n;
  check(referral<=total,'Inconsistent on-chain referral credit.');
  return {total,referral};
}

// Withdraw has no TON-side nonce. Before renewing an unsigned quote, follow the buyer's finalized
// wallet history and rule out a Withdraw that has left the wallet but is still on its way to the collection.
async function canRenew(db,old,walletHead,head,read) {
  if (Math.min(walletHead.at,head.asOf)<=old.valid_until+30) return false;
  let lt=BigInt(old.wallet_lt),previous=old.wallet_hash;
  if (lt>=walletHead.lt) return lt===walletHead.lt && previous===walletHead.hash;
  const query=new URLSearchParams({account:old.wallet,start_lt:String(lt+1n),end_lt:String(walletHead.lt),limit:'100',sort:'asc'});
  const {transactions}=await read('/api/v3/transactions?'+query);
  if (!Array.isArray(transactions) || !transactions.length) return false;
  for (const tx of transactions) {
    if (!finalized(tx) || raw(tx.account)!==old.wallet || uint(tx.prev_trans_lt)!==lt ||
        hash(tx.prev_trans_hash)!==previous || !Array.isArray(tx.out_msgs)) return false;
    const next=uint(tx.lt);
    if (next<=lt || next>walletHead.lt) return false;
    for (const m of tx.out_msgs) {
      if (!m.destination || m.bounced!==false || hash(m.message_content.hash)!==payload.hash().toString('hex')) continue;
      if (raw(m.destination)!==old.collection || raw(m.source)!==old.wallet) continue;
      const content=bodyOf(m);check(content.loadUint(32)===WITHDRAW,'Unexpected claim body.');content.endParse();
      const message=hash(m.hash);
      const filter=new URLSearchParams({msg_hash:message,direction:'in',source:old.wallet,destination:old.collection,limit:'2'});
      const receipts=(await read('/api/v3/transactionsByMessage?'+filter)).transactions;
      const receipt=receipts?.[0];
      if (receipts?.length!==1 || !finalized(receipt) || raw(receipt.account)!==old.collection ||
          hash(receipt.in_msg.hash)!==message || uint(receipt.lt)>head.lt) return false;
    }
    lt=next;previous=hash(tx.hash);
  }
  if (lt===walletHead.lt) return previous===walletHead.hash;
  // High-activity wallets resume from this verified prefix on the next request.
  db.prepare('UPDATE reward_requests SET wallet_lt=?,wallet_hash=? WHERE id=? AND wallet_lt=? AND payout_message IS NULL')
    .run(String(lt),previous,old.id,old.wallet_lt);
  return false;
}

export async function withdrawalQuote(db,userId,body,settings,read,scope='referral') {
  const user=getUser(db,userId),wallet=user.wallet;
  if (!wallet) fail('Connect and verify your wallet before requesting a quote.',409);
  const requestId=body.requestId??null;
  if (Object.keys(body).some(k=>k!=='requestId') || (Object.hasOwn(body,'requestId') &&
      (typeof requestId!=='string' || !/^[A-Za-z0-9_-]{1,96}$/.test(requestId)))) fail('Send a withdrawal request without payment details.');
  const state=confirmedSnapshot(db,settings);
  if (isGiftRelease(settings) && (!state || state.phase==='prelaunch')) fail(giftNotReady,409);
  if (!state) fail('Sales will open after the original gift is secured on-chain.',409);
  const {network}=settings,collection=networkAddress(settings.partsCollection,network).toRawString();
  const prior=()=>requestId && db.prepare('SELECT * FROM reward_requests WHERE user_id=? AND request_id=?').get(userId,requestId);
  function guard() {
    const same=prior();
    if (paying(db,collection,wallet)) pending();
    if (same) {
      if (same.wallet!==wallet || same.collection!==collection || same.expired || same.payout_message || same.valid_until<=unix()) used();
      pending();
    }
    const old=active(db,collection,wallet);
    if (old && unix()<=old.valid_until+30) pending();
    return old;
  }
  const old=guard();
  if (!settings.partsCollectionCodeHash || !settings.itemCodeHash || !state.headLt || state.releaseIndexedAt<unix()-120) stale();
  const referral=archived(db,collection,wallet);
  if (scope==='referral' && !referral) fail('There is no confirmed referral credit for this wallet.',409);
  const head=deploymentState(await info(read,collection),settings,settings.partsCollectionCodeHash);
  const anchored=()=>{const c=db.prepare('SELECT lt,tx_hash FROM chain_reward_cursor WHERE collection=?').get(collection);
    return head && c?.lt===String(head.lt) && c.tx_hash===head.hash && state.headLt===c.lt;};
  if (!anchored()) stale();
  const amounts=onChainCredit(head.ledger,wallet,network);
  if (amounts.referral!==referral) stale();
  const credit=scope==='market'?amounts.total:referral;
  if (!credit) fail('There is no confirmed balance to withdraw.',409);
  const account=await info(read,wallet);
  check(['active','uninitialized'].includes(account.state),'Unexpected beneficiary wallet state.');
  const tip=account.last_transaction_id??(account.state==='uninitialized'?{lt:'0',hash:'0'.repeat(64)}:null);
  const walletHead={lt:uint(tip?.lt),hash:hash(tip?.hash),at:account.sync_utime};
  if (old && !(await canRenew(db,old,walletHead,head,read))) pending();
  return transact(db,()=>{
    if (getUser(db,userId)?.wallet!==wallet) fail('Reconnect the wallet used for this quote.',409);
    const current=guard();
    if (current?.id!==old?.id) pending();
    if (!anchored() || !confirmedSnapshot(db,settings) || archived(db,collection,wallet)!==referral) stale();
    if (old) db.prepare('UPDATE reward_requests SET expired=1 WHERE id=?').run(old.id);
    const now=unix(),validUntil=now+300;
    db.prepare(`INSERT INTO reward_requests(user_id,request_id,collection,wallet,credit,valid_until,wallet_lt,wallet_hash)
      VALUES(?,?,?,?,?,?,?,?)`).run(userId,requestId,collection,wallet,String(credit),validUntil,String(walletHead.lt),walletHead.hash);
    return {creditNano:String(credit),totalCreditNano:String(amounts.total),reserveNano:reserve,
      transaction:{validUntil,network,from:wallet,messages:[{address:networkAddress(collection,network).toString({bounceable:true,testOnly:network==='-3'}),
        amount:reserve,payload:payload.toBoc().toString('base64')}]}};
  });
}
