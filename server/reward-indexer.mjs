import { bodyOf, check, deploymentState, hash, ledgerBalances, marketBook, partAddress, raw, TRADE, tradeFrom, uint, WITHDRAWAL, withdrawalFrom } from './chain-data.mjs';
import { transact, unix } from './store.mjs';
import { releaseReader, networkId } from './ton.mjs';
import { BUY_PARTS, BUY_PRICED_PARTS, reserveFor } from './purchase-data.mjs';
import { governanceState,hasBallot } from './governance-state.mjs';
import { giftGovernance,recordGiftMessage } from './gift-governance.mjs';
import {isGiftRelease, giftOwnershipConfigured } from './config.mjs';
import { readHoldings } from './holdings-index.mjs';
import { releaseIndex,saveReleaseIndex } from './release-cache.mjs';

const emptyHash='0'.repeat(64);
const accepted=tx => tx.description?.aborted===false && tx.description.compute_ph?.success===true && tx.description.action?.success===true;
const finalized=tx => Number.isSafeInteger(tx.mc_block_seqno) && tx.mc_block_seqno>0;
const opOf=s => s.remainingBits>=32 ? s.loadUint(32) : null;

function recordTrade(db,collection,tx,msg,slice,terms,itemCode) {
  const e=tradeFrom(slice,terms);
  const ack=bodyOf(tx.in_msg),op=opOf(ack);
  check(raw(tx.in_msg.destination)===collection && tx.in_msg.bounced===false,'Unexpected delivery destination.');
  check(op===(e.kind===0?0x44500106:0x44500205),'Settlement is not a delivery acknowledgement.');
  let index,nonce;
  if (e.kind===0) {nonce=ack.loadUintBig(64); index=ack.loadUint(16);}
  else {index=ack.loadUint(16); nonce=ack.loadUintBig(64);}
  check(index===e.index && String(nonce)===e.nonce,'Acknowledgement does not match settlement.');
  ack.endParse();
  if (itemCode) check(raw(tx.in_msg.source)===partAddress(collection,e.index,itemCode),'Unexpected acknowledgement sender.');
  if (e.kind===0 && !itemCode && db.prepare('SELECT 1 FROM order_batches WHERE collection=? AND wallet=? AND nonce=?')
    .get(collection,e.buyer,e.nonce)) throw Error('Missing item code for purchase delivery.');
  const existing=db.prepare('SELECT * FROM referral_trades WHERE collection=? AND kind=? AND idx=? AND nonce=?')
    .get(collection,e.kind,e.index,e.nonce);
  if (existing) {
    check(existing.buyer===e.buyer && existing.beneficiary===e.beneficiary && existing.fee_nano===e.fee &&
      existing.reward_nano===e.reward && existing.gross===e.gross && existing.previous_gross===e.previous,'Conflicting TradeSettled replay.');
    return;
  }
  if (e.kind===0) {
    const earlier=db.prepare('SELECT count(*) n FROM referral_trades WHERE collection=? AND kind=0 AND buyer=? AND nonce=?')
      .get(collection,e.buyer,e.nonce).n;
    check(BigInt(earlier)*BigInt(e.gross)===BigInt(e.previous),'Missing primary settlement in this order.');
  } else {
    check(db.prepare('SELECT count(*) n FROM referral_trades WHERE collection=? AND kind=0').get(collection).n===1000,
      'Secondary settlement preceded the confirmed sellout.');
  }
  // The contract fixes the beneficiary. A Telegram link only controls which private profile can display it.
  const link=db.prepare(`SELECT user_id FROM wallet_links WHERE wallet=? AND linked_at<?
    AND (unlinked_at IS NULL OR unlinked_at>?)`).get(e.beneficiary,tx.now,tx.now);
  db.prepare(`INSERT INTO referral_trades(collection,kind,idx,nonce,buyer,beneficiary,user_id,previous_gross,gross,
    fee_nano,reward_nano,message,tx_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(collection,e.kind,e.index,e.nonce,e.buyer,e.beneficiary,link?.user_id??null,e.previous,e.gross,e.fee,e.reward,hash(msg.hash),hash(tx.hash));
}

function recordWithdrawal(db,collection,tx,msg,event) {
  const {beneficiary,reward}=event;
  const request=bodyOf(tx.in_msg);
  check(opOf(request)===0x44500108 && raw(tx.in_msg.source)===beneficiary &&
    raw(tx.in_msg.destination)===collection && tx.in_msg.bounced===false,'Unexpected withdrawal request.');
  request.endParse();
  const total=uint(msg.value,120);
  check(raw(msg.destination)===beneficiary && msg.bounce===false && msg.bounced===false && total>0n && total>=BigInt(reward),
    'Withdrawal amount or beneficiary does not match its message.');
  const message=hash(msg.hash);
  let outstanding=0n;
  for (const t of db.prepare(`SELECT reward_nano FROM referral_trades WHERE collection=? AND beneficiary=?
    AND withdrawal IS NULL AND reward_nano<>'0'`).iterate(collection,beneficiary)) outstanding+=BigInt(t.reward_nano);
  check(outstanding===BigInt(reward),'Withdrawal does not match the referral portion of the contract ledger.');
  db.prepare(`INSERT INTO referral_withdrawals(collection,message,tx_hash,body_hash,beneficiary,reward_nano,total_nano)
    VALUES(?,?,?,?,?,?,?)`).run(collection,message,hash(tx.hash),hash(msg.message_content.hash),beneficiary,reward,String(total));
  db.prepare(`UPDATE referral_trades SET withdrawal=? WHERE collection=? AND beneficiary=? AND withdrawal IS NULL
    AND reward_nano<>'0'`).run(message,collection,beneficiary);
  db.prepare('UPDATE reward_requests SET payout_message=? WHERE collection=? AND wallet=? AND expired=0 AND payout_message IS NULL')
    .run(message,collection,beneficiary);
}

function recordPurchase(db,tx,collection,slice,wasAccepted) {
  // A client may send arbitrary bodies to the collection, including malformed failed calls.
  if (slice.remainingBits<64) return;
  const nonce=String(slice.loadUintBig(64)),m=tx.in_msg;
  let sender;
  try { sender=raw(m.source); } catch { return; }
  const batch=db.prepare(`SELECT b.*,o.unit_price,o.valid_until FROM order_batches b JOIN purchase_orders o ON o.id=b.purchase
    WHERE b.collection=? AND b.wallet=? AND b.nonce=?`).get(collection,sender,nonce);
  if (!batch || batch.accepted_lt || m.bounced!==false || raw(m.destination)!==collection ||
      hash(m.message_content.hash)!==batch.body_hash) return;
  if (wasAccepted) {
    check(tx.now<=batch.valid_until && uint(m.value,120)>=BigInt(batch.unit_price)*BigInt(batch.quantity)+reserveFor(batch.quantity),'Invalid accepted purchase value.');
    db.prepare('UPDATE order_batches SET accepted_lt=?,accepted_tx=?,failed_tx=NULL WHERE purchase=? AND position=?')
      .run(tx.lt,hash(tx.hash),batch.purchase,batch.position);
  } else if (tx.description?.aborted===true) {
    db.prepare('UPDATE order_batches SET failed_tx=? WHERE purchase=? AND position=?').run(hash(tx.hash),batch.purchase,batch.position);
  }
}

function payoutMessage(outputs,beneficiary) {
  const candidates=outputs.filter(m=>m.destination && raw(m.destination)===beneficiary && m.bounce===false && m.bounced===false);
  const tagged=candidates.filter(m=>opOf(bodyOf(m))===WITHDRAWAL);
  check(tagged.length<=1,'Ambiguous referral payout.');
  if (tagged.length) return tagged[0];
  const plain=candidates.filter(m=>{const body=bodyOf(m);return !body.remainingBits && !body.remainingRefs;});
  if (plain.length<2) return plain[0];
  // V4 first pays the exact credit, then returns unused gas in another empty message.
  // Logical creation time preserves action order if the archive reorders its array.
  check(plain.length===2 && uint(plain[0].created_lt)!==uint(plain[1].created_lt),'Ambiguous untagged payout.');
  return BigInt(plain[0].created_lt)<BigInt(plain[1].created_lt)?plain[0]:plain[1];
}

function processTransaction(db,tx,settings,terms,collection,codeHash,deposit,itemCode) {
  const before=tx.account_state_before?.code_hash, after=tx.account_state_after?.code_hash;
  if (before!=null) check(hash(before)===codeHash,'Collection executed unpinned code.');
  if (after!=null) check(hash(after)===codeHash,'Collection changed its code.');
  const success=accepted(tx);
  const pinned=before!=null || terms.pinnedFromInit || (tx.orig_status!=='active' && after!=null);
  if (success) check(pinned,'Missing collection code at execution.');
  const signedBatch=!success && tx.in_msg?.message_content?.hash && db.prepare('SELECT 1 FROM order_batches WHERE body_hash=?')
    .get(hash(tx.in_msg.message_content.hash));
  let withdrawing=false;
  if (pinned && (success || signedBatch) && tx.in_msg?.source) {
    const input=bodyOf(tx.in_msg),op=opOf(input);
    withdrawing=success && op===0x44500108 && !input.remainingBits && !input.remainingRefs;
    if (op===(settings.contractVersion===5?BUY_PRICED_PARTS:BUY_PARTS)) recordPurchase(db,tx,collection,input,success);
    if (success && isGiftRelease(settings)) recordGiftMessage(db,tx,op,input,settings,collection,itemCode);
    if (success && !isGiftRelease(settings) && op===0x05138d91 && !deposit && tx.in_msg.bounced===false && raw(tx.in_msg.destination)===collection) {
      let sender;
      try { sender=raw(tx.in_msg.source); } catch { /* A different workchain cannot be the original. */ }
      if (sender===raw(settings.original)) deposit=hash(tx.hash);
    }
  }
  if (!success) return deposit;
  check(Array.isArray(tx.out_msgs),'Missing collection outputs.');
  const payout=withdrawing?payoutMessage(tx.out_msgs,raw(tx.in_msg.source)):null;
  for (const msg of tx.out_msgs) {
    const s=bodyOf(msg), op=opOf(s);
    const plainPayout=payout===msg && op===null && !s.remainingBits && !s.remainingRefs;
    if (op!==TRADE && op!==WITHDRAWAL && !plainPayout) continue;
    check(raw(msg.source)===collection,'Unexpected event emitter.');
    if (op===TRADE) {
      check(msg.destination==null && msg.value==null,'TradeSettled must be an outgoing external log.');
      recordTrade(db,collection,tx,msg,s,terms,itemCode);
    } else {
      recordWithdrawal(db,collection,tx,msg,plainPayout?{beneficiary:raw(tx.in_msg.source),reward:'0'}:withdrawalFrom(s));
    }
  }
  return deposit;
}

async function confirmWithdrawals(db,collection,read) {
  let received=0;
  const rows=db.prepare('SELECT * FROM referral_withdrawals WHERE collection=? AND receipt_tx IS NULL').all(collection);
  for (const w of rows) {
    const params=new URLSearchParams({msg_hash:w.message,direction:'in',source:collection,destination:w.beneficiary,limit:'2'});
    const {transactions}=await read('/api/v3/transactionsByMessage?'+params);
    check(Array.isArray(transactions) && transactions.length<=1,'Ambiguous recipient receipt.');
    const tx=transactions[0];
    if (!tx || !finalized(tx)) continue;
    const m=tx.in_msg, d=tx.description;
    check(raw(tx.account)===w.beneficiary && raw(m?.source)===collection && raw(m.destination)===w.beneficiary &&
      hash(m.hash)===w.message && hash(m.message_content?.hash)===w.body_hash && m.bounced===false && m.bounce===false &&
      uint(m.value,120)===BigInt(w.total_nano),'Mismatched recipient receipt.');
    const s=bodyOf(m);
    if (w.reward_nano==='0') s.endParse();
    else {
      check(opOf(s)===WITHDRAWAL,'Missing withdrawal body.');
      const event=withdrawalFrom(s);
      check(event.beneficiary===w.beneficiary && event.reward===w.reward_nano,'Wrong referral portion in receipt.');
    }
    // A non-bouncing transfer can credit an uninitialized wallet without running its VM.
    const passive=(tx.end_status==='uninit' || tx.end_status==='uninitialized') && d?.compute_ph?.skipped===true &&
      Array.isArray(tx.out_msgs) && tx.out_msgs.length===0;
    if ((!accepted(tx) && !passive) || d?.bounce || d?.credit_ph?.credit!==w.total_nano) continue;
    check(Number.isSafeInteger(tx.now) && tx.now>0,'Missing receipt date.');
    received+=db.prepare('UPDATE referral_withdrawals SET receipt_tx=?,received_at=? WHERE message=? AND receipt_tx IS NULL')
      .run(hash(tx.hash),tx.now,w.message).changes;
  }
  return received;
}

async function indexAccount(db,settings,head,collection,pinned,itemCode,read) {
  db.prepare(`INSERT INTO chain_reward_cursor(collection,code_hash,lt,tx_hash) VALUES(?,?,'0',?)
    ON CONFLICT(collection) DO NOTHING`).run(collection,pinned,emptyHash);
  const position=db.prepare('SELECT * FROM chain_reward_cursor WHERE collection=?');
  let cursor=position.get(collection);
  check(cursor.code_hash===pinned,'Stored cursor has a different deployment hash.');
  while (BigInt(cursor.lt)<head.lt) {
    const params=new URLSearchParams({account:collection,start_lt:String(BigInt(cursor.lt)+1n),end_lt:String(head.lt),sort:'asc',limit:'100'});
    const {transactions}=await read('/api/v3/transactions?'+params);
    check(Array.isArray(transactions),'Invalid archive response.');
    if (!transactions.length) return {status:'waiting-for-index'};
    for (const tx of transactions) {
      if (!finalized(tx)) return {status:'waiting-for-index'};
      const lt=uint(tx.lt), txHash=hash(tx.hash);
      check(raw(tx.account)===collection && lt>BigInt(cursor.lt) && lt<=head.lt &&
        uint(tx.prev_trans_lt)===BigInt(cursor.lt) && hash(tx.prev_trans_hash)===cursor.tx_hash,'Gap in finalized collection history.');
      check(Number.isSafeInteger(tx.now) && tx.now>0,'Missing collection transaction date.');
      if (lt===head.lt) check(txHash===head.hash,'Indexed history does not match the collection state.');
      const advanced=transact(db,()=>{
        const current=position.get(collection);
        if (current.lt!==cursor.lt) return false;
        const deposit=processTransaction(db,tx,settings,head,collection,pinned,current.deposit_tx,itemCode);
        db.prepare('UPDATE chain_reward_cursor SET lt=?,tx_hash=?,deposit_tx=? WHERE collection=?')
          .run(String(lt),txHash,deposit,collection);
        return true;
      });
      cursor=position.get(collection);
      if (!advanced || BigInt(cursor.lt)!==lt) break;
    }
  }
  if (BigInt(cursor.lt)>head.lt) return {status:'newer-state-indexed'};
  check(cursor.tx_hash===head.hash,'Indexed collection tip differs from its state.');
  return {cursor,position};
}

// Run once against finalized collection history. The next invocation resumes from the
// last collection transaction, including unsuccessful and unrelated transactions.
export async function syncReferralIndex(db,settings,{codeHash,itemCode,read=releaseReader(settings.network)}={}) {
  const gift=isGiftRelease(settings);
  if (gift?!giftOwnershipConfigured(settings):(!settings.original || !settings.originalCollection || !settings.partsCollection)) return {status:'prelaunch'};
  const network=networkId(settings.network);
  const collection=raw(settings.partsCollection,network), pinned=hash(codeHash);
  if (gift) check(pinned===settings.partsCollectionCodeHash && itemCode?.hash().toString('hex')===settings.itemCodeHash,'Missing immutable gift deployment pins.');
  const state=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(collection));
  check(state?.ok,'Failed to read collection state.');
  if (state.result?.state==='uninitialized') return {status:'prelaunch'};
  const head=deploymentState(state.result,settings,pinned);
  if (!head) return {status:'prelaunch'};
  const archive=await indexAccount(db,settings,head,collection,pinned,itemCode,read);
  if (!archive.cursor) return archive;
  const {cursor,position}=archive;
  if (!gift) {
    check(cursor.deposit_tx,'Missing confirmed original deposit.');
    if (settings.depositTxHash) check(settings.depositTxHash===cursor.deposit_tx,'Deposit receipt differs from the release pin.');
  }
  const sold=db.prepare('SELECT count(*) n FROM referral_trades WHERE collection=? AND kind=0').get(collection).n;
  check(sold===head.sold,'Confirmed primary count disagrees with collection state.');
  let holdings=null,holdingsStatus='not-configured';
  if (itemCode) {
    try {
      holdings=await readHoldings(db,head,collection,itemCode,read);
      holdingsStatus=holdings?'current':'pending';
    } catch (error) {
      holdingsStatus=error.status===503?'provider-unavailable':'unverified';
    }
  }
  // Some early public registries omitted the version. A candidate V3 also has to pass the pinned getter and ballot checks below.
  const pinnedPair=pinned===settings.partsCollectionCodeHash && itemCode?.hash().toString('hex')===settings.itemCodeHash;
  const version=settings.contractVersion??(pinnedPair && hasBallot(head.exchange)?3:2);
  let governance=null;
  if (version===3) {
    check(pinnedPair,'Missing V3 code pins.');
    governance=await governanceState(head,collection,read);
  }
  if (gift) {
    check(pinnedPair && head.pinnedFromInit,'Missing immutable gift deployment pins.');
    governance=await giftGovernance(db,head,settings,collection,read);
    const latest=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(collection));
    if (!latest.ok || hash(latest.result.last_transaction_id.hash)!==head.hash) return {status:'waiting-for-index'};
  }
  const tradingEndsAt=version>=3?0xffffffff:head.endsAt;
  const trading=tradingEndsAt>unix() && governance?.state!=='sell_approved';
  const phase=head.phase===1 ? (!trading?'primary-ended':sold===1000?'secondary':'primary')
    : (gift?['prelaunch','','awaiting-custodian-report','awaiting-proceeds','settled']:['','','auction','delivering-original','settled'])[head.phase];
  transact(db,()=>{
    if (position.get(collection).lt!==String(head.lt)) return;
    const old=releaseIndex(db,network,collection);
    const prior=old && JSON.parse(old.data);
    const hasPrior=prior?.partsCollection===collection && (gift?prior.custody?.giftCommitment===settings.giftCommitment:prior.depositTx===cursor.deposit_tx);
    if (hasPrior && old.updated>head.asOf) return;
    const previousHoldingsAt=hasPrior?prior.holdingsAt??null:null;
    const freshHoldings=holdings && holdings.at>=(previousHoldingsAt??0)?holdings:null;
    const holdingsAt=freshHoldings?.at??previousHoldingsAt;
    const snapshot={phase,sold,network,contractVersion:version,governance,...(gift && {custody:governance.backing}),tradingEndsAt,
      ...marketBook(head,collection,itemCode),walletBalances:ledgerBalances(head.ledger),secondaryFeeBps:head.secondaryBps,nextIndex:head.next,unitPriceNano:String(head.price),
      ...(head.pricing && {priceRevision:head.pricing.revision}),
      endsAt:head.endsAt,
      registrar:head.registrar,headLt:String(head.lt),original:settings.original,originalCollection:settings.originalCollection,
      partsCollection:collection,...(!gift && {depositTx:cursor.deposit_tx}),collectionCodeHash:pinned,itemCodeHash:itemCode?.hash().toString('hex')??null,holdingsAt};
    saveReleaseIndex(db,network,collection,snapshot,head.asOf,freshHoldings);
  });
  const received=await confirmWithdrawals(db,collection,read);
  return {status:'indexed',sold,received,lt:cursor.lt,holdings:holdingsStatus};
}
