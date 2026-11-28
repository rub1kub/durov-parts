import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Address, beginCell, contractAddress, Dictionary } from '@ton/core';
import { syncReferralIndex } from '../server/reward-indexer.mjs';
import { monitorRelease, releaseScanner } from '../server/indexing.mjs';
import { tradeFrom } from '../server/chain-data.mjs';
import { createSession,getUser,openStore,profile,register,unix } from '../server/store.mjs';
import { createApp,releaseState } from '../server/main.mjs';
import { createQuote } from '../server/orders.mjs';
import { withdrawalQuote } from '../server/withdrawals.mjs';
import { marketAccount,marketPage,marketAction } from '../server/market.mjs';
import { votingPage,votingAction } from '../server/voting.mjs';
import { Cell } from '@ton/core';
import { createReferralRegistrar } from '../server/referral-registration.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
const addr=name=>'0:'+digest(name);
const a=Address.parseRaw;
const empty=beginCell().endCell(),code=beginCell().storeUint(7,8).endCell();
const itemCode=beginCell().storeUint(9,8).endCell();
const b64=cell=>cell.toBoc().toString('base64');
const feeBps=137,price=101n, nonce=(1n<<64n)-1n;
const buyer=addr('buyer'),beneficiary=addr('beneficiary'),codeHash=code.hash().toString('hex');
const settings={network:'-239',original:addr('original'),originalCollection:addr('official'),partsCollection:addr('parts'),
  treasury:addr('treasury'),feeWallet:addr('fees'),referralShareBps:8000,depositedAt:1,botUsername:'fixture'};
const success={aborted:false,compute_ph:{success:true},action:{success:true}};

function trade(index,previous,{kind=0,gross=price,ref=beneficiary,reward,bps=feeBps,order=nonce,account=buyer}={}) {
  const before=previous*BigInt(bps)/10000n, after=(previous+gross)*BigInt(bps)/10000n;
  const delta=ref?after*8000n/10000n-before*8000n/10000n:0n;
  const amounts=beginCell().storeCoins(previous).storeCoins(gross).storeCoins(after-before).storeCoins(reward??delta).endCell();
  return beginCell().storeUint(0x4450f101,32).storeUint(kind,8).storeUint(index,16).storeUint(order,64)
    .storeAddress(a(account)).storeAddress(ref && a(ref)).storeRef(amounts).endCell();
}
function msg(tag,body,{source=settings.partsCollection,destination=null,value=null}={}) {
  return {hash:digest(tag),source,destination,value,bounce:value===null?null:false,bounced:value===null?null:false,
    message_content:{hash:body.hash().toString('base64'),body:b64(body)}};
}
function ack(index,order,market=false) {
  const b=beginCell();
  if (market) b.storeUint(0x44500205,32).storeUint(index,16).storeUint(order,64);
  else b.storeUint(0x44500106,32).storeUint(order,64).storeUint(index,16);
  const data=beginCell().storeUint(index,16).storeAddress(a(settings.partsCollection)).endCell();
  return msg('ack:'+index+':'+order,b.endCell(),{source:contractAddress(0,{code:itemCode,data}).toRawString(),
    destination:settings.partsCollection,value:'25000000'});
}
function archive(t,deployment=settings) {
  const refs=Dictionary.empty(Dictionary.Keys.Address(),{
    serialize:(v,b)=>b.storeAddress(v===null?null:a(v)),
    parse:s=>s.loadMaybeAddress()?.toRawString()??null
  });
  let reserved=0;
  const votes=Dictionary.empty(Dictionary.Keys.Uint(16),Dictionary.Values.Bool());
  const ballot={round:0,state:0,openedAt:0,endsAt:0};
  function counts(){ const vs=[...votes.values()];return [vs.filter(v=>!v).length,vs.filter(Boolean).length]; }
  const coins={serialize:(value,b)=>b.storeCoins(value),parse:s=>s.loadCoins()};
  const credits=Dictionary.empty(Dictionary.Keys.Address(),coins),referralCredits=Dictionary.empty(Dictionary.Keys.Address(),coins);
  const dir=mkdtempSync(join(tmpdir(),'durov-pull-ledger-'));
  let db=openStore(dir,deployment.network),sold=0,phase=1,lots=Dictionary.empty(Dictionary.Keys.Uint(16),Dictionary.Values.Cell());
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const ref=register(db,{id:11,languageCode:'ru'});register(db,{id:22,start:'r_'+ref.code});
  db.prepare('UPDATE users SET wallet=? WHERE id=?').run(beneficiary,11);
  db.prepare('UPDATE users SET wallet=? WHERE id=?').run(buyer,22);
  const time=unix()-60,closing=deployment.primaryEndsAt??time+86400;
  db.prepare('UPDATE wallet_links SET linked_at=?').run(time-10);
  const txs=[],receipts=new Map(),items=[],calls=[];
  function add(from,out,changes={}) {
    const prev=txs.at(-1),lt=String(100+(txs.length*100));
    const tx={account:settings.partsCollection,hash:digest('tx:'+lt),lt,now:time+Math.floor(txs.length/100),mc_block_seqno:10+txs.length,
      prev_trans_lt:prev?.lt??'0',prev_trans_hash:prev?.hash??'0'.repeat(64),account_state_before:{code_hash:prev?codeHash:null},
      account_state_after:{code_hash:codeHash},orig_status:prev?'active':'uninit',description:structuredClone(success),in_msg:from,out_msgs:out,...changes};
    txs.push(tx);return tx;
  }
  add(null,[]);
  const notified=beginCell().storeUint(0x05138d91,32).storeUint(1,64).storeAddress(a(buyer)).storeBit(false).endCell();
  add(msg('deposit',notified,{source:settings.original,destination:settings.partsCollection,value:'1000000'}),[]);
  function head() {
    const origin=beginCell().storeAddress(a(settings.original)).storeAddress(a(settings.originalCollection)).storeUint(4,256).endCell();
    const wallets=beginCell().storeAddress(a(settings.treasury)).storeAddress(a(settings.feeWallet)).storeAddress(a(deployment.registrar??addr('registrar'))).endCell();
    const terms=beginCell().storeInt(Number(deployment.network),32).storeCoins(price).storeUint(feeBps,16).storeUint(100,16)
      .storeUint(500,16).storeUint(closing,32).storeUint(86400,32).storeCoins(3000).endCell();
    const config=beginCell().storeRef(origin).storeRef(wallets).storeRef(terms).storeRef(empty).endCell();
    const ex=beginCell().storeDict(lots).storeRef(empty);
    if (deployment.contractVersion===3) {
      const [keep,sell]=counts();
      ex.storeRef(beginCell().storeUint(ballot.round,32).storeUint(ballot.state,8).storeUint(ballot.openedAt,32)
        .storeUint(ballot.endsAt,32).storeUint(keep,16).storeUint(sell,16).storeDict(votes).endCell());
    }
    const exchange=ex.endCell();
    const book=beginCell().storeDict(null).storeDict(null).storeDict(refs).endCell();
    const ledger=beginCell().storeDict(credits).storeDict(referralCredits).endCell();
    const data=beginCell().storeUint(1,8).storeUint(phase,8).storeBit(phase!==0).storeBit(phase!==0)
      .storeBit(phase!==0).storeUint(Math.max(reserved,sold),16).storeUint(sold,16).storeRef(config).storeRef(book).storeRef(ledger).storeRef(exchange).endCell();
    return {state:'active',code:b64(code),data:b64(data),sync_utime:unix(),last_transaction_id:{lt:txs.at(-1).lt,hash:txs.at(-1).hash}};
  }
  async function read(path,options) {
    const u=new URL(path,'https://fixture.example');calls.push(u.pathname);
    if(u.pathname.endsWith('getAddressInformation')) {
      const item=items.find(i=>i.address===u.searchParams.get('address'));
      if (!item) return {ok:true,result:head()};
      const h=beginCell().storeUint(0,64).storeAddress(a(buyer)).storeUint(0,64).storeUint(0,64).storeBit(false).storeBit(false).endCell();
      const data=beginCell().storeUint(Number(item.index),16).storeAddress(a(item.collection_address)).storeAddress(a(item.owner_address))
        .storeRef(empty).storeRef(h).endCell();
      return {ok:true,result:{state:'active',sync_utime:unix(),code:b64(itemCode),data:b64(data)}};
    }
    if (u.pathname.endsWith('runGetMethod')) {
      const {method,address,stack}=options.body;let result;
      const num=v=>['num',String(v)],slice=v=>['slice',{bytes:b64(beginCell().storeAddress(a(v)).endCell())}];
      if (method==='get_governance') {
        const mature=sold===1000 || (sold>=501 && unix()>=closing);
        result=[3,ballot.round,ballot.state,ballot.openedAt,ballot.endsAt,...counts(),501,1000,
          phase===1 && [0,2].includes(ballot.state) && mature?-1:0,phase===1 && ballot.state===3 && reserved<=sold?-1:0].map(num);
      } else if (method==='get_part_vote') {
        const round=Number(stack[0][1]),index=Number(stack[1][1]);
        result=[num(round===ballot.round && votes.has(index)?Number(votes.get(index)):-1)];
      } else if (method==='get_nft_data') {
        const item=items.find(i=>i.address===address);
        result=[num(-1),num(item.index),slice(item.collection_address),slice(item.owner_address),['cell',{bytes:b64(empty)}]];
      } else assert.fail('unknown getter');
      return {ok:true,result:{exit_code:0,stack:result}};
    }
    if(u.pathname.endsWith('/transactions')) {
      assert.equal(u.searchParams.get('account'),settings.partsCollection);
      assert.equal(u.searchParams.get('sort'),'asc');
      return {transactions:txs.filter(tx=>BigInt(tx.lt)>=BigInt(u.searchParams.get('start_lt')) && BigInt(tx.lt)<=BigInt(u.searchParams.get('end_lt'))).slice(0,2)};
    }
    if(u.pathname.endsWith('transactionsByMessage')) {
      assert.equal(u.searchParams.get('source'),settings.partsCollection);
      assert.equal(u.searchParams.get('direction'),'in');
      const receipt=receipts.get(u.searchParams.get('msg_hash'));
      return {transactions:receipt?[receipt]:[]};
    }
    if(u.pathname.endsWith('masterchainInfo')) return {last:{global_id:Number(deployment.network),gen_utime:String(time+30)}};
    if(u.pathname.endsWith('/nft/items')) return {nft_items:items.filter(i=>u.searchParams.getAll('address').includes(i.address))};
    assert.fail('Unknown provider method');
  }
  function sale(index,previous,opts={}) {
    const event=msg('trade:'+index,trade(index,previous,opts));
    add(ack(index,opts.order??nonce),[event]);sold++;
    const initial=beginCell().storeUint(index,16).storeAddress(a(settings.partsCollection)).endCell();
    items.push({init:true,index:String(index),address:contractAddress(0,{code:itemCode,data:initial}).toRawString(),
      collection_address:settings.partsCollection,code_hash:itemCode.hash().toString('hex'),owner_address:buyer});
    return event;
  }
  function withdraw(reward,total) {
    const wire=reward>0n?beginCell().storeUint(0x4450f102,32).storeAddress(a(beneficiary)).storeCoins(reward).endCell():empty;
    const output=msg('withdraw:'+txs.length,wire,{destination:beneficiary,value:String(total)});
    output.created_lt=String(1000+txs.length*10);
    const change={...msg('gas change:'+txs.length,empty,{destination:beneficiary,value:'30000000'}),created_lt:String(BigInt(output.created_lt)+1n)};
    add(msg('request',beginCell().storeUint(0x44500108,32).endCell(),{source:beneficiary,destination:settings.partsCollection,value:'50000000'}),[change,output]);
    return output;
  }
  return {dir,get db(){return db;},read,add,sale,withdraw,txs,receipts,items,calls,lots,refs,credits,referralCredits,votes,ballot,setReserved:n=>{reserved=n;},setPhase:p=>{phase=p;},
    restart(){db.close();db=openStore(dir,deployment.network);},sync:opts=>syncReferralIndex(db,deployment,{codeHash,itemCode,read,...opts}),
    p:(id=11)=>profile(db,id,releaseState(db,deployment))};
}

test('finalized BOC events use cumulative fee deltas, resume from LT and confirm the referral portion of a mixed withdrawal',async t=>{
  const f=archive(t);
  f.sale(0,0n); f.sale(1,price); f.sale(2,0n,{ref:null,account:addr('unreferred')});
  assert.equal((await f.sync()).status,'indexed');
  assert.deepEqual(f.p().rewards,{pending:'0',available:'1',paid:'0',earned:'1'});
  assert.equal(f.p(22).parts.length,3);
  const row=f.db.prepare('SELECT nonce,fee_nano,reward_nano FROM referral_trades WHERE idx=1').get();
  assert.deepEqual({...row},{nonce:String(nonce),fee_nano:'1',reward_nano:'1'});
  const transfer=f.withdraw(1n,9876543210000n); // Includes a seller's non-referral proceeds.
  await f.sync();
  assert.deepEqual(f.p().rewards,{pending:'1',available:'0',paid:'0',earned:'1'});
  assert.equal(f.p().pendingRewardCount,1);
  const receipt={account:beneficiary,in_msg:structuredClone(transfer),hash:digest('receipt'),mc_block_seqno:0,
    now:unix(),out_msgs:[],description:{...structuredClone(success),credit_ph:{credit:transfer.value}}};
  f.receipts.set(transfer.hash,receipt);
  f.restart();
  await f.sync();
  assert.equal(f.p().rewards.paid,'0');
  receipt.mc_block_seqno=78;
  receipt.in_msg.destination=addr('different wallet');
  await assert.rejects(f.sync(),/Mismatched recipient/);
  receipt.in_msg.destination=beneficiary;
  receipt.description.aborted=true;
  await f.sync();
  assert.equal(f.p().rewards.paid,'0');
  receipt.description.aborted=false;
  const attempts=await Promise.all([f.sync(),f.sync()]);
  assert.equal(attempts[0].received+attempts[1].received,1);
  assert.deepEqual(f.p().rewards,{pending:'0',available:'0',paid:'1',earned:'1'});
  f.restart();await f.sync();
  assert.equal(f.db.prepare('SELECT count(*) n FROM referral_trades').get().n,3);
  assert.equal(f.db.prepare('SELECT count(*) n FROM referral_withdrawals').get().n,1);
});

test('prelaunch, a missing block, a wrong code hash or a malformed financial event cannot advance confirmed history',async t=>{
  const f=archive(t);
  const draft={...settings,partsCollection:null};
  assert.deepEqual(await syncReferralIndex(f.db,draft,{read:()=>assert.fail()}),{status:'prelaunch'});
  assert.deepEqual(await releaseScanner(null,draft,'/unused',()=>assert.fail())(),{status:'prelaunch'});
  await monitorRelease(null,draft,'/unused',new AbortController().signal);
  f.setPhase(0);assert.deepEqual(await f.sync(),{status:'prelaunch'});f.setPhase(1);
  await assert.rejects(f.sync({codeHash:digest('other code')}),/pinned deployment/);
  const old=(await f.sync()).lt;
  f.sale(0,0n);
  const tx=f.txs.at(-1),prev=tx.prev_trans_hash;
  tx.prev_trans_hash=digest('gap');
  await assert.rejects(f.sync(),/Gap/);
  tx.prev_trans_hash=prev;
  tx.mc_block_seqno=0;
  assert.deepEqual(await f.sync(),{status:'waiting-for-index'});
  tx.mc_block_seqno=100;
  tx.out_msgs[0]=msg('bad',trade(0,0n,{reward:50n}));
  await assert.rejects(f.sync(),/Trade amounts/);
  assert.equal(f.db.prepare('SELECT lt FROM chain_reward_cursor').get().lt,old);
  assert.equal(f.db.prepare('SELECT count(*) n FROM referral_trades').get().n,0);
  tx.out_msgs[0]=msg('valid',trade(0,0n));
  await f.sync();
  const dup=structuredClone(tx.out_msgs[0]);dup.hash=digest('replayed event');f.add(ack(0,nonce),[dup]);
  await f.sync();
  assert.equal(f.db.prepare('SELECT count(*) n FROM referral_trades').get().n,1);
  assert.equal(f.p().rewards.earned,'0');
});

test('pilot referral registration is read back from pinned storage and only finalized deliveries advance a quote',async t=>{
  const pilot={...settings,network:'-3',primaryPriceNano:String(price),partsCollectionCodeHash:codeHash,
    registrar:addr('registrar'),itemCodeHash:itemCode.hash().toString('hex')};
  const f=archive(t,pilot),release=()=>releaseState(f.db,pilot);
  pilot.depositTxHash=f.txs[1].hash;
  const scanner=releaseScanner(f.db,{...pilot,originalIndex:'4',itemCodeBoc:b64(itemCode)},'/missing-build',f.read);
  assert.equal((await scanner()).status,'indexed');
  assert.equal(releaseState(f.db,{...pilot,depositTxHash:'d'.repeat(64)}).primaryPriceNano,null);
  assert.equal(release().primaryPriceNano,String(price));
  assert.equal(votingPage(f.db,pilot).supported,false);
  const intents=[],orderRequest={quantity:2,requestId:'pilot-order'};
  let started,finish;
  const entered=new Promise(resolve=>{started=resolve;}),slowSigner=new Promise(resolve=>{finish=resolve;});
  const submit=async intent=>{intents.push(intent);started();await slowSigner;};
  let registrar=createReferralRegistrar(f.db,pilot,f.read,submit);
  const quote=(body=orderRequest,id=22)=>createQuote(f.db,id,body,pilot,release,registrar);
  await assert.rejects(quote(),{status:409,code:'referral_pending'});await entered;
  await assert.rejects(quote(),{status:409,code:'referral_pending'});
  const concurrent=createReferralRegistrar(f.db,pilot,f.read,submit);
  await concurrent.run();await concurrent.stop();
  assert.equal(intents.length,1);assert.deepEqual(intents[0],{network:'-3',collection:pilot.partsCollection,buyer,referrer:beneficiary});
  assert.equal(f.db.prepare('SELECT count(*) n FROM purchase_orders').get().n,0);
  finish();await registrar.run();
  await assert.rejects(quote(),{code:'referral_pending'}); // A successful signer exit cannot confirm the binding.
  await registrar.stop();f.restart();
  f.db.prepare('UPDATE referral_bindings SET retry_at=0').run();
  f.refs.set(a(buyer),beneficiary);
  registrar=createReferralRegistrar(f.db,pilot,f.read,submit);await registrar.run();
  assert.equal(intents.length,1);
  const other=addr('different attribution'),inviter=f.db.prepare('SELECT code FROM users WHERE id=11').get();
  register(f.db,{id:33,start:'r_'+inviter.code});
  f.db.prepare('UPDATE users SET wallet=? WHERE id=33').run(other);
  f.refs.set(a(other),null);
  await assert.rejects(quote(orderRequest,33),{code:'referral_pending'});await registrar.run();
  await assert.rejects(quote(orderRequest,33),{status:409,message:/another referral/});
  const order=await quote(),b=order.batches[0],wire=b.transaction.messages[0];
  const input=(tag,source=buyer,body=Cell.fromBase64(wire.payload))=>msg(tag,body,{source,destination:pilot.partsCollection,value:wire.amount});
  f.add(input('wrong-buyer',addr('other')),[]);
  f.add(input('wrong-body',buyer,beginCell().storeUint(0x44500104,32).storeUint(BigInt(b.orderId),64).endCell()),[]);
  await f.sync();assert.equal(f.p(22).orders[0].status,'quoted');
  const failed=f.add(input('failed'),[],{description:{aborted:true}});
  await f.sync();assert.equal(f.p(22).orders[0].status,'failed');assert.equal(f.p(22).orders[0].confirmed,0);
  const acceptedTx=f.add(input('valid'),[],{mc_block_seqno:0});f.setReserved(2);
  assert.equal((await f.sync()).status,'waiting-for-index');
  assert.equal(f.p(22).orders[0].confirmed,0);
  acceptedTx.mc_block_seqno=100;
  await f.sync();assert.equal(f.p(22).orders[0].status,'processing');assert.equal(f.p(22).orders[0].confirmed,0);
  assert.equal(f.p(22).orders[0].batches[0].transaction,null);
  assert.notEqual(acceptedTx.hash,failed.hash);
  const orderId=BigInt(b.orderId);
  f.sale(0,0n,{order:orderId});
  const first=f.txs.at(-1),source=first.in_msg.source;
  first.in_msg.source=addr('impostor');await assert.rejects(f.sync(),/Unexpected acknowledgement sender/);
  assert.equal(f.p(22).orders[0].confirmed,0);
  first.in_msg.source=source;
  await f.sync();assert.equal(f.p(22).orders[0].status,'partial');assert.equal(f.p(22).orders[0].confirmed,1);
  f.sale(1,price,{order:orderId});const final=f.txs.at(-1);final.mc_block_seqno=0;
  await f.sync();assert.equal(f.p(22).orders[0].confirmed,1);
  final.mc_block_seqno=101;await f.sync();
  await registrar.stop();f.restart();await f.sync();registrar=createReferralRegistrar(f.db,pilot,f.read,submit);
  const completed=f.p(22).orders[0];
  assert.equal(completed.confirmed,2);assert.equal(completed.status,'confirmed');
  assert.deepEqual(completed.issuedParts,[{index:0,transactionHash:first.hash},{index:1,transactionHash:final.hash}]);
  assert.deepEqual(await quote(),completed);
  assert.equal(f.p().rewards.earned,'1');
  const unpaid=await quote({quantity:1,requestId:'unsigned'});
  f.db.prepare('UPDATE purchase_orders SET valid_until=? WHERE id=?').run(unix()-60,unpaid.id);
  const expired=f.p(22).orders.find(o=>o.id===unpaid.id);
  assert.equal(expired.status,'expired');assert.equal(expired.confirmed,0);assert.equal(expired.batches[0].transaction,null);
  await registrar.stop();
});

test('a seller with no referrals withdraws the whole verified balance once and sees the wallet receipt',async t=>{
  const pilot={...settings,network:'-3',primaryPriceNano:String(price),partsCollectionCodeHash:codeHash,
    registrar:addr('registrar'),itemCodeHash:itemCode.hash().toString('hex')};
  const f=archive(t,pilot),net=4095000001n;
  f.credits.set(a(beneficiary),net);
  await f.sync();
  const account=()=>marketAccount(f.db,pilot,beneficiary);
  assert.equal(account().balanceNano,String(net));assert.equal(f.p().withdrawableNano,'0');
  assert.equal(marketAccount(f.db,pilot,buyer).balanceNano,'0');
  const read=async path=>new URL(path,'https://fixture.example').searchParams.get('address')===beneficiary?
    {ok:true,result:{state:'active',sync_utime:unix(),last_transaction_id:{lt:'1',hash:digest('seller tip')}}}:f.read(path);
  const claim=()=>withdrawalQuote(f.db,11,{},pilot,read,'market');
  const quote=await claim();assert.equal(quote.creditNano,String(net));assert.equal(quote.totalCreditNano,String(net));
  assert.equal(quote.transaction.from,beneficiary);
  assert.equal(Cell.fromBase64(quote.transaction.messages[0].payload).beginParse().loadUint(32),0x44500108);
  await assert.rejects(claim(),{code:'withdrawal_pending'});
  const transfer=f.withdraw(0n,net);f.credits.clear();
  f.restart();await f.sync();
  assert.equal(account().balanceNano,'0');assert.equal(account().pendingNano,String(net));assert.equal(account().paidNano,'0');
  await assert.rejects(claim(),{code:'withdrawal_pending'});
  f.receipts.set(transfer.hash,{account:beneficiary,in_msg:transfer,hash:digest('seller credited'),mc_block_seqno:80,now:unix(),
    out_msgs:[],description:{...structuredClone(success),credit_ph:{credit:String(net)}}});
  await f.sync();assert.equal(account().pendingNano,'0');assert.equal(account().paidNano,String(net));
  assert.equal(f.p().rewards.paid,'0');await assert.rejects(claim(),{status:409,message:/no confirmed balance/});
});

test('Withdraw only quotes audited live credit and waits for the incoming beneficiary receipt',async t=>{
  const pilot={...settings,network:'-3',primaryPriceNano:String(price),partsCollectionCodeHash:codeHash,
    registrar:addr('registrar'),itemCodeHash:itemCode.hash().toString('hex')};
  const f=archive(t,pilot),origin=digest('wallet tip');
  let tip={lt:'80',hash:origin},outbound=[],delivery=null;
  const read=async path=>{
    const u=new URL(path,'https://fixture.example'),query=u.searchParams;
    if (u.pathname.endsWith('getAddressInformation') && query.get('address')===beneficiary)
      return {ok:true,result:{state:'active',sync_utime:unix(),last_transaction_id:tip}};
    if (u.pathname.endsWith('/transactions') && query.get('account')===beneficiary) return {transactions:outbound};
    if (u.pathname.endsWith('transactionsByMessage') && query.get('source')===beneficiary) return {transactions:delivery?[delivery]:[]};
    return f.read(path);
  };
  const claim=(body={},id=11)=>withdrawalQuote(f.db,id,body,pilot,read);
  await f.sync();await assert.rejects(claim(),{status:409,message:/no confirmed/});
  f.sale(0,0n);f.sale(1,price);await f.sync();
  await assert.rejects(claim({amount:'100'}),{status:400});
  await assert.rejects(claim({},22),{status:409,message:/no confirmed/});
  f.db.prepare('UPDATE referral_trades SET user_id=22 WHERE beneficiary=?').run(beneficiary);
  assert.equal(f.p().rewards.available,'0');assert.equal(f.p().withdrawableNano,'1');

  await assert.rejects(claim(),{status:503}); // Archive and live contract ledger must agree.
  f.credits.set(a(beneficiary),801n);f.referralCredits.set(a(beneficiary),1n);
  const httpOrigin='https://test.example',web=createApp({dir:f.dir,settings:pilot,base:'/test',origin:httpOrigin,read,submitReferral:async()=>{}});
  await new Promise(done=>web.app.listen(0,'127.0.0.1',done));
  t.after(async()=>{await new Promise(done=>web.app.close(done));await web.registrar.stop();web.db.close();});
  const session=createSession(f.db,getUser(f.db,11));
  const post=requestId=>fetch('http://127.0.0.1:'+web.app.address().port+'/test/api/rewards/withdraw',{method:'POST',
    headers:{origin:httpOrigin,authorization:'Bearer '+session,'content-type':'application/json'},body:JSON.stringify({requestId})});
  const responses=await Promise.all([post('withdraw-a'),post('withdraw-b')]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.equal((await responses.find(r=>r.status===409).json()).code,'withdrawal_pending');
  const quote=await responses.find(r=>r.status===200).json(),{transaction}=quote,[message]=transaction.messages;
  // Wallet authorization above was independent of the historical profile's attribution.
  f.db.prepare('UPDATE referral_trades SET user_id=11 WHERE beneficiary=?').run(beneficiary);
  assert.equal(quote.creditNano,'1');assert.equal(quote.totalCreditNano,'801');assert.equal(quote.reserveNano,'45000000');
  assert.equal(transaction.network,'-3');assert.equal(transaction.from,beneficiary);assert.ok(transaction.validUntil>unix());
  assert.equal(message.amount,quote.reserveNano);
  assert.equal(Address.parseFriendly(message.address).isTestOnly,true);
  assert.equal(Address.parse(message.address).toRawString(),settings.partsCollection);
  const body=Cell.fromBase64(message.payload).beginParse();assert.equal(body.loadUint(32),0x44500108);body.endParse();
  f.restart();await assert.rejects(claim(),{code:'withdrawal_pending'});
  f.db.prepare('UPDATE reward_requests SET valid_until=?').run(unix()-90);
  const emitted=msg('wallet-sent',Cell.fromBase64(message.payload),{source:beneficiary,destination:settings.partsCollection,value:quote.reserveNano});
  tip={lt:'90',hash:digest('wallet sent')};
  outbound=[{account:beneficiary,lt:tip.lt,hash:tip.hash,prev_trans_lt:'80',prev_trans_hash:origin,mc_block_seqno:10,out_msgs:[emitted]}];
  await assert.rejects(claim(),{code:'withdrawal_pending'}); // Already signed, collection has not received the message.
  delivery={account:settings.partsCollection,lt:f.txs.at(-1).lt,mc_block_seqno:0,in_msg:emitted};
  await assert.rejects(claim(),{code:'withdrawal_pending'});
  const paid=f.withdraw(1n,801n);f.referralCredits.delete(a(beneficiary));f.credits.delete(a(beneficiary));
  await f.sync();
  assert.equal(f.p().rewards.paid,'0');assert.equal(f.p().rewards.pending,'1');
  await assert.rejects(claim(),{code:'withdrawal_pending'});
  const receipt={account:beneficiary,in_msg:structuredClone(paid),hash:digest('beneficiary receipt'),mc_block_seqno:12,
    now:unix(),out_msgs:[],description:{...structuredClone(success),credit_ph:{credit:'801'}}};
  f.receipts.set(paid.hash,receipt);await f.sync();
  assert.equal(f.p().rewards.paid,'1');assert.equal(f.p().rewards.available,'0');
  const saved=f.db.prepare('SELECT request_id FROM reward_requests').get().request_id;
  await assert.rejects(claim({requestId:saved}),{status:409,message:/already been used/});
  await assert.rejects(claim(),{status:409,message:/no confirmed/});
  // A genuinely unsigned expired quote can be renewed after both wallet and collection have caught up.
  f.sale(2,0n,{order:2n});f.sale(3,price,{order:2n});
  f.credits.set(a(beneficiary),1n);f.referralCredits.set(a(beneficiary),1n);await f.sync();
  await claim({requestId:'never-signed'});
  f.db.prepare('UPDATE reward_requests SET valid_until=? WHERE request_id=?').run(unix()-90,'never-signed');
  const renewed=await claim({requestId:'new-after-expiry'});assert.equal(renewed.creditNano,'1');
});

test('the exchange opens at 1000 confirmed deliveries and prepares only current owner and lot actions',async t=>{
  const pilot={...settings,network:'-3',primaryPriceNano:String(price),partsCollectionCodeHash:codeHash,
    registrar:addr('registrar'),itemCodeHash:itemCode.hash().toString('hex'),itemCodeBoc:b64(itemCode)};
  const f=archive(t,pilot),index=0,registrar={ensure:async()=>{}};
  for (let i=0;i<999;i++) f.sale(i,BigInt(i%16)*price,{order:BigInt(Math.floor(i/16))});
  await f.sync();assert.equal(marketPage(f.db,pilot,0).open,false);
  await assert.rejects(marketAction(f.db,22,{action:'enable',index},pilot,f.read,registrar),{status:409});
  f.sale(999,7n*price,{order:62n});
  let owner=buyer,enabled=false,custody=false;
  const read=async path=>{
    const u=new URL(path,'https://fixture.example');
    if (!u.pathname.endsWith('getAddressInformation') || u.searchParams.get('address')!==f.items[0].address) return f.read(path);
    const history=beginCell().storeUint(0,64).storeAddress(a(buyer)).storeUint(3,64).storeUint(0,64).storeBit(enabled)
      .storeMaybeRef(custody?beginCell().storeAddress(a(buyer)).storeUint(1,8).storeCoins(300).endCell():null).endCell();
    const data=beginCell().storeUint(0,16).storeAddress(a(pilot.partsCollection)).storeAddress(a(owner)).storeRef(empty).storeRef(history).endCell();
    return {ok:true,result:{state:'active',sync_utime:unix(),code:b64(itemCode),data:b64(data)}};
  };
  await f.sync();assert.equal(marketPage(f.db,pilot,0).open,true);
  const act=(user,body)=>marketAction(f.db,user,{index,...body},pilot,read,registrar);
  await assert.rejects(act(11,{action:'enable'}),{status:409});
  await assert.rejects(act(22,{action:'list',priceNano:'300'}),{code:'market_enable_required'});
  const decode=tx=>Cell.fromBase64(tx.transaction.messages[0].payload).beginParse();
  const enable=await act(22,{action:'enable'}),wire=decode(enable);
  assert.equal(enable.reserveNano,'65000000');assert.equal(wire.loadUint(32),0x4450020a);assert.equal(wire.loadUint(16),index);wire.endParse();
  enabled=true;
  const listing=await act(22,{action:'list',priceNano:'300'}),transfer=decode(listing);
  assert.equal(BigInt(listing.sellerNetNano)+BigInt(listing.feeNano),300n);
  assert.equal(listing.feeNano,String(300n*BigInt(listing.feeBps)/10000n));
  assert.equal(Address.parse(listing.transaction.messages[0].address).toRawString(),f.items[0].address);
  assert.equal(transfer.loadUint(32),0x5fcc3d14);transfer.loadUintBig(64);
  assert.equal(transfer.loadAddress().toRawString(),pilot.partsCollection);assert.equal(transfer.loadAddress().toRawString(),buyer);
  assert.equal(transfer.loadBoolean(),false);assert.equal(transfer.loadCoins(),0n);assert.equal(transfer.loadBoolean(),true);
  const intent=transfer.loadRef().beginParse();assert.equal(intent.loadUint(32),0x44500201);assert.equal(intent.loadCoins(),300n);intent.endParse();transfer.endParse();
  owner=pilot.partsCollection;custody=true;
  f.lots.set(0,beginCell().storeUint(3,64).storeAddress(a(buyer)).storeCoins(300).storeUint(0,8).storeAddress(null).storeAddress(null).endCell());
  await f.sync();
  const [lot]=marketPage(f.db,pilot,0).lots;assert.equal(lot.seller,buyer);assert.equal(lot.sequence,'3');
  assert.deepEqual(marketAccount(f.db,pilot,buyer).lots,[lot]);
  assert.deepEqual(marketAccount(f.db,pilot,beneficiary).lots,[]);
  await assert.rejects(act(11,{action:'buy',sequence:'2',priceNano:'300'}),{status:409});
  await assert.rejects(act(11,{action:'buy',sequence:'3',priceNano:'3'}),{status:409});
  await assert.rejects(act(22,{action:'buy',sequence:'3',priceNano:'300'}),{status:409});
  await assert.rejects(act(11,{action:'cancel',sequence:'3'}),{status:409});
  const buy=await act(11,{action:'buy',sequence:'3',priceNano:'300'}),message=decode(buy);
  assert.equal(message.loadUint(32),0x44500208);assert.equal(message.loadUint(16),0);assert.equal(message.loadUintBig(64),3n);
  assert.equal(message.loadCoins(),300n);assert.equal(message.loadUint(32),buy.transaction.validUntil);message.endParse();
  assert.equal(buy.transaction.messages[0].amount,'90000300');
  const cancel=decode(await act(22,{action:'cancel',sequence:'3'}));assert.equal(cancel.loadUint(32),0x44500207);
  assert.equal(cancel.loadUint(16),0);assert.equal(cancel.loadUintBig(64),3n);cancel.endParse();
  f.lots.set(0,beginCell().storeUint(3,64).storeAddress(a(buyer)).storeCoins(300).storeUint(2,8).storeAddress(a(beneficiary)).storeAddress(null).endCell());
  await f.sync();
  assert.equal(marketPage(f.db,pilot,0).lots.length,0);
  assert.equal(marketAccount(f.db,pilot,beneficiary).transfers[0].status,'selling');
  const retry=await act(11,{action:'retry',sequence:'3'});
  assert.equal(retry.transaction.messages[0].amount,'90000000');
  assert.equal(decode(retry).loadUint(32),0x44500209);
});

test('V3 verifies maturity, holder, round, expiry and one vote per NFT with the fixed 501 majority',async t=>{
  const pilot={...settings,network:'-3',contractVersion:3,primaryPriceNano:String(price),partsCollectionCodeHash:codeHash,
    registrar:addr('registrar'),itemCodeHash:itemCode.hash().toString('hex'),itemCodeBoc:b64(itemCode),primaryEndsAt:unix()-100};
  const f=archive(t,pilot),page=()=>votingPage(f.db,pilot,getUser(f.db,22));
  const act=body=>votingAction(f.db,22,body,pilot,f.read);
  const wrong=async(path,opt)=>{
    const r=await f.read(path,opt);
    if (opt?.body?.method==='get_governance') r.result.stack[0]=['num','2'];
    return r;
  };
  await assert.rejects(f.sync({read:wrong}),/getter and storage differ/);
  assert.equal(page().supported,false);
  for (let i=0;i<500;i++) f.sale(i,BigInt(i%16)*price,{order:BigInt(Math.floor(i/16))});
  await f.sync();
  assert.equal(page().supported,true);assert.equal(page().canOpen,false);
  const unversioned={...pilot};delete unversioned.contractVersion;
  await syncReferralIndex(f.db,unversioned,{read:f.read,codeHash,itemCode});
  assert.equal(votingPage(f.db,unversioned).version,3);
  assert.equal(votingPage(f.db,{...unversioned,itemCodeHash:null}).supported,false);
  assert.equal(releaseState(f.db,pilot).primaryPriceNano,String(price)); // V3 primary remains tradable after maturity.
  await assert.rejects(act({action:'open',round:1}),{status:409});
  f.sale(500,BigInt(500%16)*price,{order:BigInt(Math.floor(500/16))});await f.sync();
  assert.equal(page().canOpen,true);assert.equal(page().threshold,501);assert.equal(page().total,1000);
  const open=await act({action:'open',round:1}),message=Cell.fromBase64(open.transaction.messages[0].payload).beginParse();
  assert.equal(open.reserveNano,'40000000');assert.equal(message.loadUint(32),0x44500401);assert.equal(message.loadUint(32),1);message.endParse();
  Object.assign(f.ballot,{round:1,state:1,openedAt:unix()-2,endsAt:unix()-2+604800});await f.sync();
  assert.equal(page().canVote,true);assert.ok(page().eligibleIndices.includes(0));
  await assert.rejects(act({round:1,choice:'keep',indices:[0,0]}),{status:400});
  await assert.rejects(act({round:2,choice:'keep',indices:[0]}),{status:409});
  f.items[0].owner_address=beneficiary;
  await assert.rejects(act({round:1,choice:'keep',indices:[0]}),{status:409});
  f.items[0].owner_address=buyer;
  let weight=0;
  for (const ids of [[0,1,2,3],[4,5,6,7],[8,9]]) {
    const v=await act({round:1,choice:'sell',indices:ids});weight+=v.weight;
    assert.equal(v.reserveNano,String(60000000n*BigInt(ids.length)));
    for (const [i,m] of v.transaction.messages.entries()) {
      assert.equal(Address.parse(m.address).toRawString(),f.items[ids[i]].address);assert.equal(m.amount,'60000000');
      const s=Cell.fromBase64(m.payload).beginParse();assert.equal(s.loadUint(32),0x44500402);
      assert.equal(s.loadUint(32),1);assert.equal(s.loadBoolean(),true);s.endParse();
    }
  }
  assert.equal(weight,10);assert.equal(page().sellVotes,0);
  f.votes.set(0,true);await f.sync();assert.equal(page().sellVotes,1);assert.ok(!page().eligibleIndices.includes(0));
  await assert.rejects(act({round:1,choice:'keep',indices:[0]}),{status:409});
  Object.assign(f.ballot,{openedAt:unix()-604810,endsAt:unix()-10});await f.sync();
  assert.equal(page().canFinish,true);await assert.rejects(act({round:1,choice:'sell',indices:[1]}),{status:409});
  const finish=Cell.fromBase64((await act({action:'finish',round:1})).transaction.messages[0].payload).beginParse();
  assert.equal(finish.loadUint(32),0x44500404);assert.equal(finish.loadUint(32),1);finish.endParse();
  for (let i=0;i<500;i++) f.votes.set(i,true);
  f.ballot.state=2;await f.sync();assert.equal(page().canStartAuction,false);assert.equal(page().canOpen,true);
  f.ballot.state=3;await assert.rejects(f.sync(),/Invalid ballot/);
  f.votes.set(500,true);await f.sync();assert.equal(page().canStartAuction,true);
  assert.equal(page().sellVotes,501);assert.equal(releaseState(f.db,pilot).primaryPriceNano,null);
  assert.equal(votingPage(f.db,{...pilot,contractVersion:2}).supported,false);
});

test('the market ABI supports uint64 nonces, full coin precision, no referrer and zero fees',()=>{
  // Independent hashes from Acton 1.1.0 serializing the project's actual Tolk message structs.
  assert.equal(trade(1,price).hash().toString('hex'),'98ff1cf996f7e8d1d0867f564234c10c8b406a59cf2b73750885386ec60c888a');
  const payment=beginCell().storeUint(0x4450f102,32).storeAddress(a(beneficiary)).storeCoins(1).endCell();
  assert.equal(payment.hash().toString('hex'),'4f0777bd60188c5bd42ae09d21b3cd9ce3e2893feded05ebf6a8096fc388b545');
  const big=(1n<<75n)+57n, terms={price,primaryBps:feeBps,secondaryBps:100};
  const wire=trade(999,0n,{kind:1,gross:big,bps:100});
  const s=wire.beginParse();s.skip(32);
  const decoded=tradeFrom(s,terms);
  assert.equal(decoded.kind,1);assert.equal(decoded.nonce,String(nonce));
  assert.equal(decoded.fee,String(big*100n/10000n));
  assert.equal(decoded.reward,String((big*100n/10000n)*8000n/10000n));
  const zero=trade(1,0n,{bps:0,ref:null}).beginParse();zero.skip(32);
  assert.equal(tradeFrom(zero,{...terms,primaryBps:0}).reward,'0');
});

test('ownership uses canonical item addresses, resolves internal custody and keeps the previous complete snapshot',async t=>{
  const f=archive(t);
  f.sale(0,0n);f.sale(1,price);
  const seller=addr('real seller');
  f.lots.set(0,beginCell().storeUint(1,64).storeAddress(a(seller)).storeCoins(500).storeUint(0,8)
    .storeAddress(null).storeAddress(null).endCell());
  f.items[0].owner_address=settings.partsCollection;
  f.items.unshift({...f.items[0],address:addr('unrelated item')});
  await f.sync();
  assert.equal(f.db.prepare('SELECT owner FROM holdings WHERE idx=0').get().owner,seller);
  assert.equal(f.p(22).partCount,1);
  f.items.pop();
  await f.sync();
  assert.equal(f.db.prepare('SELECT count(*) n FROM holdings').get().n,2);
});

test('a failed delivery at 999 keeps the market closed, then primary and market settlements have distinct deal keys',async t=>{
  const f=archive(t);
  for (let i=0;i<999;i++) f.sale(i,BigInt(i%16)*price,{order:BigInt(Math.floor(i/16))});
  f.add(ack(999,62n),[],{description:{aborted:true}});
  await f.sync({itemCode:null});
  assert.equal(releaseState(f.db,settings).secondaryUnlocked,false);
  f.sale(999,7n*price,{order:62n});
  await f.sync({itemCode:null});
  assert.equal(releaseState(f.db,settings).secondaryUnlocked,true);
  const before=BigInt(f.p().rewards.earned);
  const resold=trade(999,0n,{kind:1,order:62n,gross:1201n,bps:100});
  f.add(ack(999,62n,true),[msg('market-settlement',resold)]);
  await f.sync({itemCode:null});
  assert.equal(BigInt(f.p().rewards.earned)-before,9n);
  assert.equal(f.db.prepare('SELECT count(*) n FROM referral_trades WHERE idx=999 AND nonce=?').get('62').n,2);
  f.setPhase(2);
  await f.sync({itemCode:null});
  assert.equal(releaseState(f.db,settings).secondaryUnlocked,true);
  assert.equal(releaseState(f.db,settings).phase,'auction');
});

test('legacy SQLite migrates language and keeps unverified legacy rewards out of profiles',t=>{
  const dir=mkdtempSync(join(tmpdir(),'durov-legacy-'));
  const old=new DatabaseSync(join(dir,'durov.sqlite'));
  old.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT NOT NULL DEFAULT '',code TEXT UNIQUE NOT NULL,
    referred_by INTEGER REFERENCES users(id),wallet TEXT UNIQUE,notify INTEGER NOT NULL DEFAULT 0,
    public_name INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
    CREATE TABLE rewards(event TEXT PRIMARY KEY,user_id INTEGER,amount TEXT,status TEXT);`);
  old.prepare('INSERT INTO users(id,code,wallet,notify,created) VALUES(1,?,?,1,1)').run('A'.repeat(16),addr('legacy'));
  old.prepare('INSERT INTO users(id,code,public_name,created) VALUES(2,?,1,1)').run('B'.repeat(16));
  old.prepare('INSERT INTO rewards VALUES(?,?,?,?)').run('legacy',1,'999','paid');old.close();
  let db=openStore(dir);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  assert.equal(profile(db,1,releaseState(db,settings)).locale,'en');
  register(db,{id:1,languageCode:'ru'}); register(db,{id:1,start:'r_'+'A'.repeat(16)});
  const user=profile(db,1,releaseState(db,settings));
  assert.equal(user.publicName,false);
  assert.equal(register(db,{id:2}).public_name,1);
  assert.equal(register(db,{id:3}).public_name,1);
  db.prepare('UPDATE users SET public_name=0 WHERE id=3').run();
  db.close();db=openStore(dir);
  assert.equal(register(db,{id:1}).public_name,0);
  assert.equal(register(db,{id:2}).public_name,1);
  assert.equal(register(db,{id:3}).public_name,0);
  assert.equal(register(db,{id:4}).public_name,1);
  assert.equal(user.locale,'ru');assert.equal(Object.hasOwn(user,'notify'),false);assert.equal(db.prepare('SELECT notify FROM users WHERE id=1').get().notify,1);assert.equal(user.wallet,addr('legacy'));
  assert.equal(user.invited,0);assert.equal(user.rewards.earned,'0');
  assert.equal(db.prepare('SELECT count(*) n FROM rewards').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM wallet_links').get().n,1);
});
