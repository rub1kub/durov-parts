import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Address,beginCell,Cell,contractAddress,Dictionary } from '@ton/core';
import { prepare,verify } from '../chain/mainnet/release.mjs';
import { orderPriceKey,partAddress } from '../server/chain-data.mjs';
import { loadRelease } from '../server/config.mjs';
import { createActivation,restoredActivation } from '../server/activation.mjs';
import { createManualReferrals } from '../server/manual-referrals.mjs';
import { createReferralRegistrar } from '../server/referral-registration.mjs';
import { releaseScanner } from '../server/indexing.mjs';
import { createApp,releaseState } from '../server/main.mjs';
import { createHolderChat } from '../server/holder-chat.mjs';
import { createQuote } from '../server/orders.mjs';
import { syncReferralIndex } from '../server/reward-indexer.mjs';
import { confirmedSnapshot,createSession,getUser,openStore,register,unix } from '../server/store.mjs';
import { votingAction,votingPage } from '../server/voting.mjs';

const digest=v=>createHash('sha256').update(String(v)).digest('hex'),addr=v=>'0:'+digest(v),a=Address.parseRaw;
const custodian=addr('gift custodian'),registrar=addr('gift registrar'),owner=addr('gift holder'),other=addr('gift next owner');
const commitment=digest('gift'),evidence=digest('external sale report'),number256=v=>BigInt('0x'+v);
const b=()=>beginCell(),empty=b().endCell(),b64=c=>c.toBoc().toString('base64');
const code=b().storeUint(4,8).endCell(),item=b().storeUint(41,8).endCell(),codeHash=code.hash().toString('hex');
const k16=Dictionary.Keys.Uint(16),op=n=>b().storeUint(n,32),num=n=>['num',String(n)],slice=v=>['slice',{bytes:b64(b().storeAddress(a(v)).endCell())}];
const price=100000000n,good={aborted:false,compute_ph:{success:true},action:{success:true}};
const msg=(body,source,destination,value=null)=>({hash:digest([body.hash().toString('hex'),source,destination].join('/')),source,destination,
  value:value===null?null:String(value),bounce:value!==null,bounced:false,message_content:{hash:body.hash().toString('hex'),body:b64(body)}});
const resetMoney=()=>[0n,0n,0n,0n,0n,0n,0n];
function archive(t,network='-3',plan) {
  const collectionCode=plan?Cell.fromBoc(plan.layout.init.code.toBoc())[0]:code;
  const partCode=plan?Cell.fromBase64(plan.settings.itemCodeBoc):item;
  const collectionHash=collectionCode.hash().toString('hex');
  const dir=mkdtempSync(join(tmpdir(),'durov-v4-'));
  let db=openStore(dir,network);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const settings={name:'Gift',network,contractVersion:4,custodyModel:'telegram-gift',exitPolicy:'holder-vote-telegram',
    original:null,originalCollection:null,custodian,registrar,giftCommitment:commitment,treasury:addr('treasury'),feeWallet:addr('fee'),
    primaryEndsAt:unix()-86401,primaryPriceNano:String(price),primaryFeeBps:100,secondaryFeeBps:200,settlementFeeBps:123,
    referralShareBps:8000,partsCollectionCodeHash:collectionHash,itemCodeHash:partCode.hash().toString('hex'),itemCodeBoc:b64(partCode),...plan?.settings};
  const roles=b().storeAddress(Address.parse(settings.treasury)).storeAddress(Address.parse(settings.feeWallet)).storeAddress(a(registrar)).endCell();
  const terms=b().storeInt(Number(network),32).storeCoins(price).storeUint(100,16).storeUint(200,16).storeUint(123,16).storeUint(settings.primaryEndsAt,32).endCell();
  const config=plan?Cell.fromBoc(plan.layout.config.toBoc())[0]:b().storeRef(b().storeAddress(a(custodian)).storeUint(number256(commitment),256).endCell()).storeRef(roles).storeRef(terms).storeRef(empty).endCell();
  const collection=contractAddress(0,{code:collectionCode,data:b().storeUint(0,8).storeRef(config).endCell()}).toRawString();settings.partsCollection=collection;
  register(db,{id:1,name:'Test Holder'});register(db,{id:2});db.prepare('UPDATE users SET wallet=? WHERE id=?').run(owner,1);db.prepare('UPDATE users SET wallet=? WHERE id=?').run(other,2);
  const f={dir,settings,collection,phase:0,cr:false,ar:false,sold:0,now:unix()-10,round:0,state:0,openedAt:0,endsAt:0,nextOpenAt:0,
    executionRound:0,choice:-1,reported:0,funded:0,amounts:resetMoney(),evidence:0n,overrideUnit:null,get db(){return db;}};
  const orderPrices=Dictionary.empty(Dictionary.Keys.BigUint(331),{serialize:(value,builder)=>builder.storeCoins(value)});
  const credits=Dictionary.empty(Dictionary.Keys.Address(),{serialize:(value,builder)=>builder.storeCoins(value)});
  const refs=Dictionary.empty(Dictionary.Keys.Address(),{serialize:(value,cell)=>cell.storeAddress(value && a(value))});
  const txs=[],votes=Dictionary.empty(k16,Dictionary.Values.Uint(2)),owners=new Map(),lots=Dictionary.empty(k16,Dictionary.Values.Cell());
  const units=Dictionary.empty(k16,{serialize:(unit,builder)=>builder.storeAddress(a(unit.buyer)).storeUint(unit.order,64).storeBit(true)});
  const itemAddress=i=>partAddress(collection,i,partCode),counts=()=>[0,1,2].map(c=>[...votes.values()].filter(v=>v===c).length);
  function add(body,from=owner,value=40000000n,outputs=[],description=good) {
    const previous=txs.at(-1),lt=String(txs.length+1);
    const tx={lt,hash:digest('v4 tx '+lt),account:collection,now:f.now,mc_block_seqno:100+txs.length,
      prev_trans_lt:previous?.lt??'0',prev_trans_hash:previous?.hash??'0'.repeat(64),description,
      orig_status:previous?'active':'uninit',account_state_before:{code_hash:previous?collectionHash:null},account_state_after:{code_hash:collectionHash},
      in_msg:body?msg(body,from,collection,value):null,out_msgs:outputs};
    txs.push(tx);return tx;
  }
  add(null);
  function head() {
    const ballot=b().storeUint(f.round,32).storeUint(f.state,8).storeUint(f.openedAt,32).storeUint(f.endsAt,32).storeUint(f.nextOpenAt,32);
    for (const n of counts()) ballot.storeUint(n,16);
    const amounts=b();for (const n of f.amounts) amounts.storeCoins(n);
    const ex=b().storeUint(f.executionRound,32).storeInt(f.choice,8).storeUint(f.reported,32).storeUint(f.funded,32)
      .storeUint(0,16).storeUint(f.evidence,256).storeRef(amounts.endCell()).endCell();
    const exchange=b().storeDict(lots).storeRef(ballot.storeDict(votes).endCell()).storeRef(ex).endCell();
    const book=b().storeDict(null).storeDict(units).storeDict(refs).endCell();
    let data=b().storeUint(4,8).storeUint(f.phase,8).storeBit(f.cr).storeBit(f.ar).storeUint(f.allocated??f.sold,16).storeUint(f.sold,16)
      .storeRef(config).storeRef(book).storeRef(beginCell().storeDict(credits).storeDict(null).endCell()).storeRef(exchange).endCell();
    if (settings.contractVersion===5) {
      const rate=b().storeUint(f.revision??0,32).storeCoins(f.rate??BigInt(settings.primaryPriceNano)).storeDict(orderPrices).endCell();
      data=b().storeUint(5,8).storeRef(data).storeRef(rate).endCell();
    }
    return {state:'active',code:b64(collectionCode),data:b64(data),sync_utime:unix(),last_transaction_id:{lt:txs.at(-1).lt,hash:txs.at(-1).hash}};
  }
  async function read(path,opts) {
    const u=new URL(path,'http://fixture.local'),address=u.searchParams.get('address');
    if (u.pathname.endsWith('getAddressInformation')) {
      if (address===collection) return {ok:true,result:head()};
      const part=owners.get(address);assert.ok(part);
      const history=b().storeUint(0,64).storeAddress(a(owner)).storeUint(0,64).storeUint(0,64).storeBit(false).storeBit(false).endCell();
      const data=b().storeUint(part.idx,16).storeAddress(a(collection)).storeAddress(a(part.owner)).storeRef(empty).storeRef(history).endCell();
      return {ok:true,result:{state:'active',code:b64(partCode),data:b64(data),sync_utime:unix()}};
    }
    if (u.pathname.endsWith('/transactions')) {
      const start=+u.searchParams.get('start_lt'),end=+u.searchParams.get('end_lt');
      return {transactions:txs.slice(start-1,Math.min(start+99,end))};
    }
    if (u.pathname.endsWith('masterchainInfo')) return {last:{global_id:Number(network),gen_utime:unix()}};
    if (u.pathname.endsWith('/nft/items')) return {nft_items:u.searchParams.getAll('address').map(address=>({address,init:true,
      index:String(owners.get(address).idx),owner_address:owners.get(address).owner,collection_address:collection,code_hash:settings.itemCodeHash}))};
    assert.ok(u.pathname.endsWith('runGetMethod'));
    const {method,stack}=opts.body;let result;
    if (method==='get_gift_governance') result=[4,f.round,f.state,f.openedAt,f.endsAt,f.nextOpenAt,...counts(),501,1000,
      f.sold>=(network==='-239'?11:1) && f.phase===1 && [0,2,3].includes(f.state) && unix()>=f.nextOpenAt?-1:0].map(num);
    else if (method==='get_gift_execution') result=[f.phase,f.cr?-1:0,f.ar?-1:0,f.executionRound,f.choice,f.reported,f.funded,...f.amounts,0,f.evidence].map(num);
    else if (method==='get_part_vote') result=[num(+stack[0][1]===f.round?votes.get(+stack[1][1])??-1:-1)];
    else if (method==='get_unit') {const index=+stack[0][1];result=f.overrideUnit??[slice(owner),num(index+1),num(-1),num(135)];}
    else if (method==='get_nft_data') {const part=owners.get(opts.body.address);result=[num(-1),num(part.idx),slice(collection),slice(part.owner),['cell',{bytes:b64(empty)}]];}
    else assert.fail(method);
    return {ok:true,result:{exit_code:0,stack:result}};
  }
  Object.assign(f,{txs,add,read,owners,votes,lots,refs,credits,itemAddress,head,sync:()=>syncReferralIndex(db,settings,{codeHash:collectionHash,itemCode:partCode,read}),
    release:()=>releaseState(db,settings),page:(id=1)=>votingPage(db,settings,getUser(db,id)),
    action:(body,id=1)=>votingAction(db,id,body,settings,read),
    quote:()=>createQuote(db,1,{requestId:'gift-purchase',quantity:1},settings,()=>releaseState(db,settings),{ensure:async()=>{}},read),
    restart(){db.close();db=openStore(dir,network);},
    attest(role) {const isCustodian=role===custodian,receipt=add(op(isCustodian?0x44500501:0x44500502).storeUint(number256(plan?.settings.giftCommitment??commitment),256).endCell(),role);
      if (isCustodian) f.cr=true;else f.ar=true;if(f.cr && f.ar) f.phase=1;return receipt;},
    issue(orderNonce,agreedPrice=price,buyer=owner){const idx=f.sold++,nonce=orderNonce??idx+1,address=itemAddress(idx);units.set(idx,{buyer,order:nonce});owners.set(address,{idx,owner:buyer});
      if (settings.contractVersion===5) orderPrices.set(orderPriceKey(buyer,nonce),agreedPrice);
      const amounts=b().storeCoins(0).storeCoins(agreedPrice).storeCoins(agreedPrice*BigInt(settings.primaryFeeBps)/10000n).storeCoins(0).endCell();
      const event=op(0x4450f101).storeUint(0,8).storeUint(idx,16).storeUint(nonce,64).storeAddress(a(buyer)).storeAddress(null).storeRef(amounts).endCell();
      add(op(0x44500106).storeUint(nonce,64).storeUint(idx,16).endCell(),address,25000000n,[msg(event,collection,null)]);},
    open(idx=0) {f.round++;f.state=1;f.openedAt=f.now;f.endsAt=f.now+604800;f.nextOpenAt=0;f.executionRound=0;f.choice=-1;votes.clear();
      return add(op(0x44500511).storeUint(f.round,32).storeUint(idx,16).storeAddress(a(owners.get(itemAddress(idx)).owner)).storeUint(f.now,32).endCell(),itemAddress(idx));},
    vote(idx,choice){votes.set(idx,choice);return add(op(0x44500513).storeUint(f.round,32).storeUint(idx,16).storeUint(choice,2)
      .storeAddress(a(owners.get(itemAddress(idx)).owner)).storeUint(f.now,32).endCell(),itemAddress(idx));},
    close(){const choice=counts().findIndex(n=>n>=501);f.state=choice+3;f.executionRound=f.round;f.choice=choice;
      if (choice>0) f.phase=2;else f.nextOpenAt=f.now+86400;
      return add(op(0x44500514).storeUint(f.round,32).endCell());}});
  return f;
}

test('mainnet activation discovers two independent custody receipts and exports an accepted release',async t=>{
  const profile={network:'-239',custodian,registrar,treasury:addr('treasury'),feeWallet:addr('fee'),
    giftCommitment:commitment,primaryPriceNano:String(price),primaryFeeBps:100,secondaryFeeBps:200,
    settlementFeeBps:123,referralShareBps:8000,primaryEndsAt:0};
  const plan=prepare(profile),f=archive(t,'-239',plan);
  const keeper=f.attest(custodian);
  await assert.rejects(verify(plan,f.read),/both custody signatures/);
  const witness=f.attest(registrar);
  const confirmed=await verify(plan,f.read);
  assert.deepEqual(confirmed.proof,{network:'-239',custodianReady:{txHash:keeper.hash},registrarReady:{txHash:witness.hash}});
  const file=join(f.dir,'verified-release.json');
  writeFileSync(file,JSON.stringify(confirmed));
  const settings=loadRelease(file);
  assert.equal(settings.partsCollection,plan.settings.partsCollection);
  assert.equal(settings.metadataBase,'https://durov.grampump.app/nft/');
  assert.equal((await releaseScanner(f.db,settings,process.cwd(),f.read)()).holdings,'current');
  assert.equal(releaseState(f.db,settings).phase,'primary');
});

test('designated TON wallets go straight to deployment and activate sales without a Telegram message',async t=>{
  const offer={...loadRelease('config/release-v4.json'),treasury:custodian,feeWallet:registrar,giftCommitment:commitment};
  const prepared=prepare({...offer,custodian,registrar});
  const f=archive(t,'-239',prepared),stateDir=join(f.dir,'activation');
  let deployed=false;
  const read=(path,options)=>!deployed && path.includes('getAddressInformation')?
    Promise.resolve({ok:true,result:{state:'uninitialized',sync_utime:unix()}}):f.read(path,options);
  const portal=createActivation(offer,stateDir,read);
  const keeper={id:11,wallet:custodian},witness={id:12,wallet:registrar};
  const ask=(user,body)=>portal.handle({hash:user===keeper?'first':'second'},user,body);
  await assert.rejects(ask(keeper,{action:'status'}),e=>e.status===403);
  portal.prove('first',custodian);portal.prove('second',registrar);
  await assert.rejects(portal.handle({hash:'third'},keeper,{action:'status'}),e=>e.status===403);
  await assert.rejects(ask(witness,{action:'enroll'}),e=>e.status===403);
  const starts=await Promise.all([ask(keeper,{action:'status'}),ask(witness,{action:'status'})]);
  for(const result of starts){
    assert.equal(result.collection,prepared.settings.partsCollection);
    assert.equal(result.step,'deploy');
  }
  assert.deepEqual(JSON.parse(readFileSync(join(stateDir,'gift.json'),'utf8')),{giftCommitment:prepared.settings.giftCommitment});
  assert.equal((await ask(keeper,{action:'enroll'})).collection,starts[0].collection);
  await assert.rejects(ask(witness,{action:'sign',step:'deploy'}),e=>e.status===409);
  const deploy=await ask(keeper,{action:'sign',step:'deploy'});
  assert.equal(deploy.transaction.from,custodian);assert.equal(deploy.transaction.messages[0].amount,'180000000');assert.ok(deploy.transaction.messages[0].stateInit);
  deployed=true;
  await assert.rejects(ask(witness,{action:'sign',step:'confirm'}),e=>e.status===409);
  const confirmation=await ask(keeper,{action:'sign',step:'confirm'});
  assert.equal(Cell.fromBase64(confirmation.transaction.messages[0].payload).beginParse().loadUint(32),0x44500501);
  f.attest(custodian);assert.equal(await portal.refresh(),false);assert.equal(restoredActivation(offer,stateDir),offer);
  const attestation=await ask(witness,{action:'sign',step:'attest'});assert.equal(attestation.transaction.from,registrar);
  assert.equal(Cell.fromBase64(attestation.transaction.messages[0].payload).beginParse().loadUint(32),0x44500502);
  f.attest(registrar);assert.ok(await portal.refresh());
  const live=restoredActivation(offer,stateDir);
  assert.equal(live.partsCollection,prepared.settings.partsCollection);
  assert.throws(()=>restoredActivation({...offer,primaryPriceNano:'9000000000'},stateDir),/different release terms/);
  assert.equal((await releaseScanner(f.db,live,process.cwd(),read)()).holdings,'current');
  assert.equal(releaseState(f.db,live).primaryPriceNano,'4200000000');
});

test('a partially signed legacy release keeps its address and finishes without its original message',async t=>{
  const offer={...loadRelease('config/release-v4.json'),treasury:custodian,feeWallet:registrar};
  const saved={ownerScope:digest('legacy scope'),giftCommitment:digest('old receipt commitment')};
  const plan=prepare({...offer,custodian,registrar,giftCommitment:saved.giftCommitment});
  assert.notEqual(plan.settings.partsCollection,prepare({...offer,custodian,registrar}).settings.partsCollection);
  const f=archive(t,'-239',plan),dir=join(f.dir,'activation');
  mkdirSync(dir);writeFileSync(join(dir,'gift.json'),JSON.stringify(saved));
  f.attest(custodian);
  const portal=createActivation(offer,dir,f.read);
  portal.prove('registrar-session',registrar);
  const request=await portal.handle({hash:'registrar-session'},{wallet:registrar},{action:'sign',step:'attest'});
  assert.equal(request.collection,plan.settings.partsCollection);
  const payload=Cell.fromBase64(request.transaction.messages[0].payload).beginParse();
  assert.equal(payload.loadUint(32),0x44500502);
  assert.equal(payload.loadUintBig(256),number256(saved.giftCommitment));
  f.attest(registrar);
  assert.ok(await portal.refresh());
  assert.equal(restoredActivation(offer,dir).partsCollection,plan.settings.partsCollection);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'gift.json'),'utf8')),saved);
});

test('the registrar can sign the exact waiting referrals and a buyer receives a quote only after their canonical binding',async t=>{
  const config=loadRelease('config/release-v4.json'),plan=prepare({...config,custodian,registrar,treasury:custodian,feeWallet:registrar,giftCommitment:commitment});
  const f=archive(t,'-239',plan),{db,settings,read,collection}=f;
  settings.walletActivation=true;
  const c=f.attest(custodian),r=f.attest(registrar);settings.proof={network:'-239',custodianReady:{txHash:c.hash},registrarReady:{txHash:r.hash}};
  await f.sync();
  const manual=createManualReferrals(db,settings,read);
  const portal=createActivation(settings,f.dir,read,manual);
  const user={id:71,wallet:registrar},session={hash:'registrar-session'};
  portal.prove(session.hash,registrar);
  const request=body=>portal.handle(session,user,body);
  const status=capacity=>request({action:'status',capacity});
  assert.equal((await status(4)).step,'complete');
  const worker=createReferralRegistrar(db,settings,read,async()=>{});
  try{
    db.prepare('UPDATE users SET referred_by=2 WHERE id=1').run();
    db.prepare('UPDATE users SET wallet=NULL WHERE id=2').run();
    const beforeLink=await createQuote(db,1,{requestId:'before-wallet-link',quantity:1},settings,f.release,worker,read);
    assert.equal(beforeLink.batches[0].transaction.from,owner);
    assert.equal(db.prepare('SELECT count(*) AS n FROM referral_bindings').get().n,0);
    db.prepare('UPDATE users SET wallet=? WHERE id=2').run(other);
    register(db,{id:3});register(db,{id:4});
    const link=db.prepare('UPDATE users SET wallet=?,referred_by=2 WHERE id=?'),next=addr('another referred buyer');
    link.run(next,3);link.run(addr('formerly linked wallet'),4);
    for(const id of [1,3,4])await assert.rejects(worker.ensure(getUser(db,id)),e=>e.code==='referral_pending');
    await worker.run();link.run(addr('replacement wallet'),4);
    const one=await status(1),two=await status(4);
    assert.equal(one.referrals.entries.length,1);assert.equal(two.referrals.entries.length,2);
    assert.equal(two.referrals.totalNano,'90000000');assert.match(two.referrals.entries[0].buyer,/^UQ/);
    assert.equal(two.referrals.entries[0].referrer,a(other).toString({bounceable:false}));
    const body={action:'sign-referrals',capacity:4,batchId:two.referrals.id};
    await assert.rejects(request({...body,batchId:one.referrals.id}),e=>e.status===409);
    portal.prove('custodian-session',custodian);
    await assert.rejects(portal.handle({hash:'custodian-session'},{id:72,wallet:custodian},body),e=>e.status===403);
    const {transaction:tx}=await request(body);
    assert.equal(tx.from,registrar);assert.equal(tx.network,'-239');assert.equal(tx.messages.length,2);
    for(const [i,m] of tx.messages.entries()){
      assert.equal(m.amount,'45000000');assert.equal(Address.parse(m.address).toRawString(),collection);
      const slice=Cell.fromBase64(m.payload).beginParse();assert.equal(slice.loadUint(32),0x44500103);
      assert.equal(slice.loadAddress().toRawString(),[owner,next][i]);assert.equal(slice.loadAddress().toRawString(),other);slice.endParse();
    }
    await assert.rejects(request(body),e=>e.status===409);
    assert.equal((await status(4)).step,'referral-wait');
    await assert.rejects(worker.ensure(getUser(db,1)),e=>e.code==='referral_pending');
    f.refs.set(a(owner),other);f.add(Cell.fromBase64(tx.messages[0].payload),registrar,45000000n);await f.sync();
    const paidQuote=await createQuote(db,1,{requestId:'after-registrar-signature',quantity:1},settings,f.release,worker,read);
    assert.equal(paidQuote.batches[0].transaction.network,'-239');assert.equal(paidQuote.unitPriceNano,'4200000000');
    db.prepare('UPDATE referral_bindings SET retry_at=0 WHERE buyer=?').run(next);
    assert.equal((await status(4)).referrals.entries.length,1);
    f.refs.set(a(next),addr('different existing attribution'));f.add(Cell.fromBase64(tx.messages[1].payload),registrar,45000000n);await f.sync();
    assert.equal((await status(4)).step,'complete');
    assert.equal(db.prepare('SELECT state FROM referral_bindings WHERE buyer=?').get(next).state,'conflict');
  }finally{await worker.stop();}
});

test('mainnet V4 verifies payment, NFT delivery and holder access after both custody receipts',async t=>{
  const f=archive(t,'-239'),calls=[];
  f.settings.holderChatId='-1009876543210';f.settings.botUsername='local_holder_bot';
  const c=f.attest(custodian),r=f.attest(registrar);f.issue();
  f.settings.proof={network:'-239',custodianReady:{txHash:c.hash},registrarReady:{txHash:r.hash}};
  const conf=join(f.dir,'pinned.json');writeFileSync(conf,JSON.stringify(f.settings));
  assert.throws(()=>loadRelease(conf),/metadata URL/);
  writeFileSync(conf,JSON.stringify({...f.settings,metadataBase:'https://durov.grampump.app/nft/'}));
  assert.throws(()=>loadRelease(conf),/reviewed build/);
  assert.equal((await f.sync()).holdings,'current');
  assert.equal(f.release().sold,1);assert.ok(f.release().holdingsIndexedAt);assert.equal(f.release().primaryPriceNano,String(price));
  const draft={...f.settings,settlementFeeBps:null};
  assert.equal(confirmedSnapshot(f.db,draft),null);assert.equal(releaseState(f.db,draft).primaryPriceNano,null);
  const order=await f.quote(),batch=order.batches[0],tx=batch.transaction;
  assert.equal(tx.network,'-239');assert.equal(tx.from,owner);assert.deepEqual(order.issuedParts,[]);
  const wire=tx.messages[0];
  assert.equal(Address.parseFriendly(wire.address).isTestOnly,false);
  assert.equal(Address.parse(wire.address).toRawString(),f.collection);
  let serial=0;const chat=createHolderChat(f.db,f.settings,async (method,data)=>{
    calls.push({method,...data});
    if (method==='createChatInviteLink') return {invite_link:'https://t.me/+v4_'+(++serial),creates_join_request:true};
    if (method==='getChatMember') return {status:'member'};
    return true;
  });
  await chat.sync();assert.deepEqual(calls.filter(c=>c.method==='sendMessage').map(c=>c.chat_id),[1]);
  f.add(Cell.fromBase64(wire.payload),owner,BigInt(wire.amount));
  await f.sync();assert.equal((await f.quote()).status,'processing');
  f.issue(BigInt(batch.orderId));const receipt=f.txs.at(-1);await f.sync();
  const settled=await f.quote();assert.equal(settled.status,'confirmed');
  assert.deepEqual(settled.issuedParts,[{index:1,transactionHash:receipt.hash}]);
  assert.equal(f.owners.get(f.itemAddress(1)).owner,owner);
  await chat.sync();await chat.sync();
  assert.deepEqual(calls.filter(c=>c.method==='sendMessage').map(c=>c.chat_id),[1,1]);
  f.owners.get(f.itemAddress(0)).owner=other;await f.sync();await chat.sync();
  assert.deepEqual(calls.filter(c=>c.method==='sendMessage').map(c=>c.chat_id),[1,1,2]);
  assert.equal(calls.filter(c=>c.method==='unbanChatMember').length,0);
  f.owners.get(f.itemAddress(1)).owner=other;await f.sync();await chat.sync();
  assert.deepEqual(calls.filter(c=>c.method==='unbanChatMember').map(c=>c.user_id),[1]);
  const wrong={...f.settings,proof:{...f.settings.proof,custodianReady:{txHash:digest('different receipt')}}};
  assert.equal(releaseState(f.db,wrong).holdingsIndexedAt,null);
  await chat.stop();
});

test('a mainnet V4 preview starts without a collection, gift commitment, custodian or TON original',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'durov-mainnet-preview-')),file=join(dir,'release.json'),origin='https://preview.example';
  const plan={original:null,originalCollection:null,partsCollection:null,custodian:null,giftCommitment:null,
    contractVersion:4,network:'-239',custodyModel:'telegram-gift',exitPolicy:'holder-vote-telegram',name:'Preview',botUsername:'fixture',
    treasury:addr('treasury'),feeWallet:addr('fees'),primaryPriceNano:'10000000',referralShareBps:8000};
  writeFileSync(file,JSON.stringify(plan));const settings=loadRelease(file);
  const read=()=>assert.fail('A preview must not query a chain account.');
  const web=createApp({settings,dir,origin,base:'',token:null,webhookSecret:null,read});
  await new Promise(ok=>web.app.listen(0,'127.0.0.1',ok));
  t.after(async()=>{await new Promise(ok=>web.app.close(ok));await web.registrar.stop();web.db.close();rmSync(dir,{recursive:true,force:true});});
  assert.deepEqual(await releaseScanner(web.db,settings,dir,read)(),{status:'prelaunch'});
  web.db.prepare('INSERT INTO snapshot VALUES(1,?,?)').run(JSON.stringify({phase:'primary',sold:1,contractVersion:3}),unix());
  const id=register(web.db,{id:41});web.db.prepare('UPDATE users SET wallet=? WHERE id=?').run(owner,id.id);
  const key=createSession(web.db,id),url='http://127.0.0.1:'+web.app.address().port+'/api/';
  const get=async path=>(await fetch(url+path)).json();
  const release=await get('release');
  assert.equal(release.contractVersion,4);assert.equal(release.network,'-239');assert.equal(release.exitPolicy,'holder-vote-telegram');
  assert.equal(release.custodyModel,'telegram-gift');assert.equal(release.phase,'prelaunch');
  for (const key of ['partsCollection','sold','indexedAt','original','originalCollection','custodian','giftCommitment','primaryPriceNano']) assert.equal(release[key],null);
  assert.deepEqual(release.custody,{custodian:null,giftCommitment:null,custodianReady:false,registrarReady:false,custodianTxHash:null,registrarTxHash:null});
  assert.deepEqual(await get('voting'),{supported:false,indexedAt:null});assert.equal((await get('market')).open,false);
  for (const [path,input] of [['orders',{quantity:1,requestId:'preview'}],['rewards/withdraw',{}],['voting',{action:'open',round:1,index:0}]]) {
    const res=await fetch(url+path,{method:'POST',headers:{origin,authorization:'Bearer '+key,'content-type':'application/json','accept-language':'ru'},
      body:JSON.stringify(input)});
    assert.equal(res.status,409);if (path!=='voting') assert.match((await res.json()).error,/оформить покупку/);
  }
  for (const change of [{partsCollection:addr('unauthorized mainnet')},{custodian},{giftCommitment:commitment}]) {
    writeFileSync(file,JSON.stringify({...plan,...change}));assert.throws(()=>loadRelease(file),/unbound preview/);
  }
  const {contractVersion,custodyModel,...legacy}=plan;
  writeFileSync(file,JSON.stringify({...legacy,exitPolicy:null}));
  const old=createApp({settings:loadRelease(file),dir,origin,base:'',token:null,webhookSecret:null,read});
  await new Promise(ok=>old.app.listen(0,'127.0.0.1',ok));
  try {
    const url='http://127.0.0.1:'+old.app.address().port+'/api/';
    const state=await (await fetch(url+'release')).json();
    assert.equal(state.phase,'prelaunch');assert.equal(state.primaryPriceNano,null);assert.equal(state.contractVersion,null);
    assert.deepEqual(await (await fetch(url+'voting')).json(),{supported:false,indexedAt:null});
  } finally {
    await new Promise(ok=>old.app.close(ok));await old.registrar.stop();old.db.close();
  }
});

test('Telegram gift readiness requires two finalized role receipts and matching initial state before a V4 quote',async t=>{
  const f=archive(t);
  assert.equal((await f.sync()).status,'indexed');
  assert.equal(f.page().canRequestRound,false);
  const legacyMsg=op(0x05138d91).storeUint(7,64).storeAddress(a(owner)).storeBit(false).endCell();
  f.add(legacyMsg,custodian);await f.sync();
  assert.equal(f.release().primaryPriceNano,null);
  await assert.rejects(f.quote(),{status:409});
  const c=f.attest(custodian);await f.sync();
  assert.deepEqual(f.release().custody,{custodian,giftCommitment:commitment,custodianReady:true,registrarReady:false,custodianTxHash:c.hash,registrarTxHash:null});
  const r=f.attest(registrar);r.mc_block_seqno=0;
  assert.equal((await f.sync()).status,'waiting-for-index');assert.equal(f.release().primaryPriceNano,null);
  r.mc_block_seqno=111;r.in_msg.source=owner;
  await assert.rejects(f.sync(),/attestation/);
  r.in_msg.source=registrar;r.in_msg=msg(op(0x44500502).storeUint(7,256).endCell(),registrar,f.collection,40000000);
  await assert.rejects(f.sync(),/attestation/);
  r.in_msg=msg(op(0x44500502).storeUint(number256(commitment),256).endCell(),registrar,f.collection,40000000);await f.sync();
  assert.equal(f.release().primaryPriceNano,String(price));assert.equal(f.release().custody.registrarTxHash,r.hash);
  assert.equal(f.release().original,null);assert.equal(f.release().contractVersion,4);assert.equal(confirmedSnapshot(f.db,f.settings).depositTx,undefined);
  assert.equal(f.page().canRequestRound,false);
  const quote=await f.quote();assert.equal(quote.batches[0].transaction.network,'-3');assert.equal(quote.unitPriceNano,String(price));
  assert.ok(quote.batches[0].transaction.validUntil>unix());assert.equal(f.settings.primaryEndsAt<unix(),true);
  f.add(legacyMsg,owner);await assert.rejects(f.quote(),{status:503});await f.sync();
  f.restart();assert.equal((await f.quote()).id,quote.id);
  const repeat=f.attest(custodian);await f.sync();
  f.settings.proof={custodianReady:{txHash:repeat.hash},registrarReady:{txHash:r.hash}};
  await f.sync();assert.equal(f.release().custody.custodianTxHash,repeat.hash);
  assert.equal(confirmedSnapshot(f.db,{...f.settings,proof:{registrarReady:{txHash:digest('wrong receipt')}}}),null);
  assert.deepEqual(await syncReferralIndex(f.db,{...f.settings,network:'-239'},{read:()=>assert.fail('No mainnet V4 RPC')}),{status:'prelaunch'});
  for (const overrides of [{partsCollection:addr('wrong collection')},{giftCommitment:digest('different gift')},{registrar:custodian},
      {settlementFeeBps:124},{partsCollectionCodeHash:digest('different code')},{itemCodeHash:digest('different item')}]) {
    const s={...f.settings,...overrides};
    await assert.rejects(syncReferralIndex(f.db,s,{codeHash,itemCode:item,read:(path,options)=>path.includes('getAddressInformation')?
      Promise.resolve({ok:true,result:f.head()}):f.read(path,options)}));
  }
  assert.equal(confirmedSnapshot(f.db,{...f.settings,giftCommitment:digest('other gift')}),null);
});

test('eleven confirmed NFTs can open a gift ballot and a round without 501 votes enters cooldown',async t=>{
  const f=archive(t);f.now=unix()-604850;f.attest(registrar);f.attest(custodian);f.issue();await f.sync();
  assert.deepEqual(f.page().eligibleOpenIndices,[]);
  for(let i=1;i<10;i++) f.issue();await f.sync();
  await assert.rejects(f.action({action:'open',round:1,index:0}),{status:409});
  f.issue();await f.sync();
  assert.equal(f.page().eligibleOpenIndices.length,11);assert.equal(f.page(2).canOpen,false);
  const request={action:'open',round:1,index:0};
  await assert.rejects(f.action(request,2),{status:409});await assert.rejects(f.action({...request,round:2}),{status:409});
  f.overrideUnit=[slice(owner),num(1),num(0),num(135)];await assert.rejects(f.action(request),{status:409});f.overrideUnit=null;
  const quote=await f.action(request),message=quote.transaction.messages[0],open=Cell.fromBase64(message.payload).beginParse();
  assert.equal(quote.reserveNano,'60000000');assert.equal(Address.parse(message.address).toRawString(),f.itemAddress(0));
  assert.equal(open.loadUint(32),0x44500510);assert.equal(open.loadUint(32),1);open.endParse();
  f.open();f.now++;f.vote(0,1);f.now=f.endsAt;await f.sync();
  assert.equal(f.page().canFinish,true);assert.equal(f.page().canVote,false);
  const finish=await f.action({action:'finish',round:1});
  assert.equal(finish.reserveNano,'40000000');assert.equal(Address.parse(finish.transaction.messages[0].address).toRawString(),f.collection);
  const closed=f.close();await f.sync();
  assert.equal(f.page().state,'no_majority');assert.equal(f.page().execution.choice,null);assert.equal(f.page().execution.depositedNano,'0');
  assert.equal(f.page().canOpen,false);assert.equal(f.page().nextOpenAt,closed.now+86400);
  await assert.rejects(f.action({action:'open',round:2,index:0}),{status:409});
});

test('current TEP-62 owner can cast any of three choices while custody, duplicate indices and old receipts cannot vote',async t=>{
  const f=archive(t);f.attest(custodian);f.attest(registrar);f.issue();f.issue();
  f.owners.get(f.itemAddress(0)).owner=other;f.open(0);f.now++;await f.sync();
  const request={round:1,indices:[0],choice:'upgrade_sell'};
  assert.deepEqual(f.page(2).eligibleIndices,[0]);assert.deepEqual(f.page().eligibleIndices,[1]);
  await assert.rejects(f.action(request),{status:409});
  for(const [choice,bit] of [['keep',0],['sell',1],['upgrade_sell',2]]) {
    const q=await f.action({...request,choice},2),s=Cell.fromBase64(q.transaction.messages[0].payload).beginParse();
    assert.equal(q.weight,1);assert.equal(s.loadUint(32),0x44500512);assert.equal(s.loadUint(32),1);assert.equal(s.loadUint(2),bit);s.endParse();
  }
  await assert.rejects(f.action({...request,indices:[0,0]},2),{status:400});
  await assert.rejects(f.action({...request,choice:'auction'},2),{status:400});
  const vote=f.vote(0,2);const saved=vote.in_msg.source;vote.in_msg.source=other;await assert.rejects(f.sync(),/Unconfirmed gift voting NFT/);
  vote.in_msg.source=saved;await f.sync();assert.equal(f.page().upgradeSellVotes,1);
  await assert.rejects(f.action(request,2),{status:409});
  const lot=b().storeUint(1,64).storeAddress(a(owner)).storeCoins(1).storeUint(0,8).endCell();
  f.lots.set(1,lot);f.owners.get(f.itemAddress(1)).owner=f.collection;f.add(null);await f.sync();
  assert.deepEqual(f.page().eligibleIndices,[]);await assert.rejects(f.action({...request,indices:[1]}),{status:409});
});

test('gift decisions use 501 of 1000 and only a separate custodian deposit funds distribution',async t=>{
  const f=archive(t);f.now=unix()-604800*2-86400-60;f.attest(custodian);f.attest(registrar);
  for(let i=0;i<501;i++) f.issue();
  f.open();f.now++;
  for(let i=0;i<501;i++) f.vote(i,0);
  f.now=f.endsAt;const keep=f.close();await f.sync();
  assert.equal(f.page().state,'keep');assert.equal(f.page().execution.choice,'keep');assert.equal(f.page().execution.perPartNano,'0');
  assert.equal(f.page().canRequestRound,true);
  f.now+=86400;f.open();await f.sync();
  assert.deepEqual(f.page().lastDecision,{round:1,outcome:'keep',closedAt:keep.now,txHash:keep.hash});assert.equal(f.page().execution.round,0);
  f.now++;
  for(let i=0;i<501;i++) f.vote(i,2);
  f.now=f.endsAt;const sale=f.close();await f.sync();
  const page=f.page();assert.equal(page.upgradeSellVotes,501);assert.equal(page.threshold,501);assert.equal(page.total,1000);
  assert.equal(page.execution.phase,'awaiting_custodian_report');assert.equal(page.execution.round,2);assert.equal(page.execution.choice,'upgrade_sell');
  assert.deepEqual(page.lastDecision,{round:2,outcome:'upgrade_sell',closedAt:sale.now,txHash:sale.hash});
  assert.notEqual(page.lastDecision.txHash,keep.hash);assert.equal(f.release().phase,'awaiting-custodian-report');await assert.rejects(f.quote(),{status:409});
  const gross=1234567890n,cost=23456789n,due=gross-cost;
  f.now++;f.phase=3;f.reported=f.now;f.evidence=number256(evidence);f.amounts=[gross,cost,due,0n,0n,0n,0n];
  const report=f.add(op(0x44500520).storeUint(2,32).storeUint(2,2).storeCoins(gross).storeCoins(cost).storeUint(f.evidence,256).endCell(),custodian);
  await f.sync();assert.equal(f.release().phase,'awaiting-proceeds');assert.equal(f.page().execution.reportTxHash,report.hash);
  assert.equal(f.page().execution.expectedDepositNano,String(due));assert.equal(f.page().execution.depositedNano,'0');
  assert.equal(f.page().execution.fundingTxHash,null);assert.equal(f.page().execution.perPartNano,'0');
  f.now++;f.phase=4;f.funded=f.now;const fee=due*123n/10000n,remainder=due-fee;
  f.amounts=[gross,cost,due,due,fee,remainder,remainder/1000n];
  const fund=f.add(op(0x44500521).storeUint(2,32).storeCoins(due).storeUint(f.evidence,256).endCell(),custodian,due+39999999n);
  await assert.rejects(f.sync(),/Unfunded/);assert.notEqual(f.release().phase,'settled');
  fund.in_msg.value=String(due+40000000n);await f.sync();f.restart();
  const received=f.page().execution;assert.equal(received.phase,'settled');assert.equal(received.fundingTxHash,fund.hash);
  assert.equal(received.depositedNano,String(due));assert.equal(received.platformFeeNano,String(fee));assert.equal(received.distributableNano,String(remainder));
  assert.equal(received.perPartNano,String(remainder/1000n));assert.equal(received.evidenceHash,evidence);
  await f.sync();assert.deepEqual(f.page().execution,received);
});

test('500 sell votes retain the gift, while 501 authorize direct sale with zero upgrade cost',async t=>{
  const f=archive(t);f.now=unix()-2*604800-86400-60;f.attest(custodian);f.attest(registrar);
  for (let i=0;i<501;i++) f.issue();
  f.open();f.now++;for (let i=0;i<500;i++) f.vote(i,1);
  f.vote(500,2);f.now=f.endsAt;f.close();await f.sync();
  assert.equal(f.page().sellVotes,500);assert.equal(f.page().state,'no_majority');assert.equal(f.release().phase,'primary');
  f.now+=86400;f.open();f.now++;for (let i=0;i<501;i++) f.vote(i,1);
  f.now=f.endsAt;f.close();await f.sync();
  assert.equal(f.page().state,'sell');assert.equal(f.page().lastDecision.outcome,'sell');assert.equal(f.release().phase,'awaiting-custodian-report');
  const report=cost=>op(0x44500520).storeUint(2,32).storeUint(1,2).storeCoins(price).storeCoins(cost).storeUint(number256(evidence),256).endCell();
  f.now++;const tx=f.add(report(1n),custodian);await assert.rejects(f.sync(),/Invalid external sale report/);
  tx.in_msg=msg(report(0n),custodian,f.collection,40000000n);f.phase=3;f.evidence=number256(evidence);f.reported=f.now;
  f.amounts=[price,0n,price,0n,0n,0n,0n];await f.sync();assert.equal(f.page().execution.expectedDepositNano,String(price));
  assert.equal(f.page().execution.depositedNano,'0');
});

test('rotating V3 to V4 keeps network orders and isolates overlapping NFT indices across a restart',async t=>{
  const f=archive(t);
  const old={...f.settings,contractVersion:3,partsCollection:addr('older release'),original:addr('older original'),originalCollection:addr('older gift collection'),
    partsCollectionCodeHash:digest('older code'),itemCodeHash:digest('older item'),depositedAt:1,depositTxHash:digest('older receipt')};
  const at=unix(),oldState={...old,collectionCodeHash:old.partsCollectionCodeHash,depositTx:old.depositTxHash,unitPriceNano:String(price),
    phase:'primary',nextIndex:1,sold:1,headLt:'10',endsAt:at+86400,tradingEndsAt:at+86400,holdingsAt:at};
  f.db.prepare('INSERT INTO snapshot VALUES(1,?,?)').run(JSON.stringify(oldState),at);
  f.db.prepare('INSERT INTO holdings VALUES(0,?,?)').run(addr('older part'),owner);
  const oldQuote=id=>createQuote(f.db,1,{quantity:1,requestId:id},old,()=>releaseState(f.db,old),{ensure:async()=>{}},f.read);
  const paid=await oldQuote('old-paid'),pending=await oldQuote('old-pending');
  f.db.prepare("UPDATE order_batches SET accepted_lt='10',accepted_tx=? WHERE purchase=?").run(digest('older paid'),paid.id);
  f.db.prepare(`INSERT INTO referral_trades(collection,kind,idx,nonce,buyer,previous_gross,gross,fee_nano,reward_nano,message,tx_hash)
    VALUES(?,0,0,?,?,'0',?,'0','0',?,?)`).run(old.partsCollection,paid.batches[0].orderId,owner,String(price),digest('older log'),digest('older mint'));
  // Exercise the production migration from the singleton cache before the first V4 scan.
  f.restart();assert.equal(f.release().phase,'prelaunch');
  const start=async settings=>{
    const origin='https://rotation.example',web=createApp({settings,dir:f.dir,base:'/test',origin,read:f.read,token:null,webhookSecret:null});
    await new Promise(ok=>web.app.listen(0,'127.0.0.1',ok));
    t.after(async()=>{await new Promise(ok=>web.app.close(ok));await web.registrar.stop();web.db.close();});
    const key=createSession(web.db,getUser(web.db,1)),url='http://127.0.0.1:'+web.app.address().port+'/test/api/';
    return async path=>{const response=await fetch(url+path,{headers:{authorization:'Bearer '+key}});assert.equal(response.status,200);return response.json();};
  };
  const fromOld=await start(old),fromNew=await start(f.settings);
  assert.equal((await fromOld('holders')).holders[0].owner,owner);assert.deepEqual((await fromNew('holders')).holders,[]);
  const history=(await fromNew('orders')).orders;
  assert.equal(history.length,2);assert.equal(history.find(o=>o.id===paid.id).status,'confirmed');
  assert.ok(history.every(o=>o.network==='-3' && o.collection===old.partsCollection && o.archived && o.batches[0].transaction===null));
  f.attest(custodian);f.attest(registrar);f.issue();f.owners.get(f.itemAddress(0)).owner=other;
  const waiting=async(path,args)=>path.includes('/nft/items')?{nft_items:[]}:f.read(path,args);
  await syncReferralIndex(f.db,f.settings,{codeHash,itemCode:item,read:waiting});
  assert.equal((await fromNew('release')).holdingsIndexedAt,null);assert.deepEqual((await fromNew('holders')).holders,[]);
  await f.sync();const current=await f.quote();
  assert.equal((await fromNew('holders')).holders[0].owner,other);assert.equal((await fromOld('holders')).holders[0].owner,owner);
  assert.deepEqual((await fromNew('profile')).parts,[]);assert.equal((await fromOld('profile')).parts[0].address,addr('older part'));
  assert.deepEqual(f.page().eligibleOpenIndices,[]);assert.deepEqual(f.page(2).eligibleOpenIndices,[]);
  const orders=(await fromNew('orders')).orders;
  assert.ok(orders.find(o=>o.id===current.id).batches[0].transaction);
  assert.equal(orders.find(o=>o.id===pending.id).batches[0].transaction,null);
  assert.equal((await fromOld('orders')).orders.find(o=>o.id===current.id).batches[0].transaction,null);
  await assert.rejects(createQuote(f.db,1,{quantity:1,requestId:'old-paid'},f.settings,f.release,{ensure:async()=>{}},f.read),{status:409});
  f.restart();assert.equal(f.page(2).eligibleOpenIndices.length,0);
  assert.equal((await fromNew('orders')).orders.find(o=>o.id===paid.id).confirmed,1);
});

test('V4 HTTP routes use the verified holder, preserve name opt-out and return the contract-specific quote',async t=>{
  const f=archive(t);f.attest(custodian);f.attest(registrar);f.issue();await f.sync();
  const origin='https://gift.example',web=createApp({settings:f.settings,dir:f.dir,base:'/test',origin,read:f.read,token:null,webhookSecret:null,submitReferral:async()=>assert.fail()});
  await new Promise(ok=>web.app.listen(0,'127.0.0.1',ok));
  t.after(async()=>{await new Promise(ok=>web.app.close(ok));await web.registrar.stop();web.db.close();});
  const key=createSession(f.db,getUser(f.db,1)),base='http://127.0.0.1:'+web.app.address().port+'/test/api/';
  async function request(path,body,auth=true) {
    const headers={origin,'content-type':'application/json'};
    if (auth) headers.authorization='Bearer '+key;
    const r=await fetch(base+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    assert.equal(r.status,200);return r.json();
  }
  assert.equal((await request('holders')).holders[0].name,'Test Holder');assert.equal((await request('profile')).publicName,true);
  assert.deepEqual(await request('public-name',{enabled:false}),{ok:true,publicName:false});
  assert.equal((await request('holders')).holders[0].name,null);
  register(f.db,{id:1,name:'New Test Name'});assert.equal((await request('profile')).publicName,false);
  assert.equal((await request('release')).phase,'primary');
  assert.equal((await request('voting',null,false)).canOpen,false);
  assert.deepEqual((await request('voting')).eligibleOpenIndices,[]);
  for(let i=1;i<11;i++) f.issue();await f.sync();
  assert.equal((await request('voting')).eligibleOpenIndices.length,11);
  const vote=await request('voting',{action:'open',round:1,index:0});
  assert.equal(vote.transaction.from,owner);assert.equal(vote.reserveNano,'60000000');
  const order=await request('orders',{requestId:'http-gift',quantity:1});
  assert.equal(order.batches[0].transaction.network,'-3');
  f.add(null);
  assert.equal((await request('orders')).orders[0].batches[0].transaction,null);
  assert.equal((await request('profile')).orders[0].batches[0].transaction,null);
  await f.sync();
  assert.equal((await request('orders')).orders[0].batches[0].transaction.network,'-3');
});

test('mainnet prepares one wallet signature carrying eleven ordered collection indices',async t=>{
  const profile={network:'-239',custodian,registrar,treasury:addr('treasury'),feeWallet:addr('fee'),giftCommitment:commitment,
    primaryPriceNano:String(price),primaryFeeBps:100,secondaryFeeBps:200,settlementFeeBps:123,referralShareBps:8000,primaryEndsAt:0};
  const plan=prepare(profile),f=archive(t,'-239',plan);
  f.attest(custodian);f.attest(registrar);f.settings.proof=(await verify(plan,f.read)).proof;
  for(let i=0;i<11;i++) f.issue();await f.sync();
  const quote=await f.action({action:'open',index:10,round:1});
  assert.equal(quote.transaction.messages.length,1);
  const [message]=quote.transaction.messages,body=Cell.fromBase64(message.payload).beginParse();
  assert.equal(message.amount,'160000000');assert.equal(Address.parse(message.address).toRawString(),f.itemAddress(0));
  assert.equal(body.loadUint(32),0x44500515);assert.equal(body.loadUint(32),1);
  const parts=body.loadRef().beginParse();body.endParse();
  assert.deepEqual(Array.from({length:11},()=>parts.loadUint(16)),quote.indices);parts.endParse();
  assert.equal(quote.index,10);
  f.owners.get(f.itemAddress(10)).owner=other;await f.sync();
  assert.equal(f.page().canOpen,false);await assert.rejects(f.action({action:'open',index:0,round:1}),{status:409});
});

test('V5 checkout mints the first card to the buyer and reads later prices directly from the same collection',async t=>{
  const offer={...loadRelease(),treasury:custodian,feeWallet:registrar,giftCommitment:commitment};
  const plan=prepare({...offer,custodian,registrar}),f=archive(t,'-239',plan),opening=3490000000n;
  const dir=join(f.dir,'activation');mkdirSync(dir);
  writeFileSync(join(dir,'verified.json'),JSON.stringify({contractVersion:4}));
  assert.equal(restoredActivation(offer,dir),offer);
  const activation=createActivation(offer,dir,f.read);
  activation.prove('first',custodian);
  await activation.handle({hash:'first'},{wallet:custodian},{action:'status'});
  f.attest(custodian);f.attest(registrar);assert.equal(await activation.refresh(),true);
  const live=restoredActivation(offer,dir);
  assert.equal(live.contractVersion,5);assert.equal(live.partsCollection,plan.settings.partsCollection);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'verified.json'))),{contractVersion:4});
  Object.assign(f.settings,{proof:live.proof,walletActivation:true});
  await f.sync();
  const previous=addr('retired collection');
  f.db.prepare('INSERT INTO holdings(idx,address,owner) VALUES(0,?,?)').run(addr('retired part'),other);
  f.db.prepare(`INSERT INTO purchase_orders(id,user_id,request_id,network,collection,wallet,quantity,unit_price,valid_until,created)
    VALUES('v4-order',1,'old','-239',?,?,1,'4200000000',?,?)`).run(previous,owner,unix()+180,unix());
  f.db.prepare('INSERT INTO order_batches(purchase,position,collection,wallet,nonce,quantity,body_hash) VALUES(?,?,?,?,?,?,?)')
    .run('v4-order',0,previous,owner,'123',1,digest('old quote'));
  const origin='https://durov.test',web=createApp({settings:f.settings,dir:f.dir,origin,read:f.read,activationDir:dir});
  await new Promise(ok=>web.app.listen(0,'127.0.0.1',ok));
  try {
    const url='http://127.0.0.1:'+web.app.address().port,key=createSession(web.db,getUser(web.db,1));
    const headers={origin,authorization:'Bearer '+key,'content-type':'application/json'};
    const api=async(name,body)=>{
      const reply=await fetch(url+'/api/'+name,{headers,...(body && {method:'POST',body:JSON.stringify(body)})});
      const result=await reply.json();assert.equal(reply.status,200,JSON.stringify(result));return result;
    };
    const release=await api('release');
    assert.equal(release.primaryPriceNano,String(opening));assert.equal(release.priceRevision,0);
    assert.equal(release.sold,0);assert.equal(release.availablePrimary,1000);
    assert.equal(release.secondaryUnlocked,false);
    register(web.db,{id:3});
    web.db.prepare('UPDATE users SET referred_by=3 WHERE id=1').run();
    const first=await api('orders',{requestId:'first',quantity:1});
    assert.equal(getUser(web.db,1).referred_by,3);
    assert.equal(web.db.prepare('SELECT count(*) AS n FROM referral_bindings').get().n,0);
    const spare=await api('orders',{requestId:'unused',quantity:1});
    const batch=first.batches[0],wire=batch.transaction.messages[0],details=Cell.fromBase64(wire.payload).beginParse();
    assert.equal(Address.parse(wire.address).toRawString(),f.collection);assert.equal(wire.amount,'3610000000');
    assert.equal(details.loadUint(32),0x44500602);assert.equal(String(details.loadUintBig(64)),batch.orderId);
    assert.equal(details.loadAddress().toRawString(),owner);assert.equal(details.loadInt(32),-239);
    assert.equal(details.loadUint(32),batch.transaction.validUntil);assert.equal(details.loadUint(16),1);
    assert.equal(details.loadCoins(),opening);assert.equal(details.loadCoins(),opening);assert.equal(details.loadUint(32),0);details.endParse();
    f.add(Cell.fromBase64(wire.payload),owner,BigInt(wire.amount));await f.sync();
    const ownerPanel=createActivation(f.settings,dir,f.read);ownerPanel.prove('keeper',custodian);ownerPanel.prove('witness',registrar);
    const edit={action:'set-price',revision:0,price:'3,95'};
    const action=body=>ownerPanel.handle({hash:'keeper'},{wallet:custodian},body);
    await assert.rejects(ownerPanel.handle({hash:'witness'},{wallet:registrar},edit),{status:403});
    const admin={action:'admin-status'};
    for(const [session,wallet] of [['witness',registrar],['unverified',custodian],['keeper',owner]]) {
      await assert.rejects(ownerPanel.handle({hash:session},{wallet},admin),{status:403});
      await assert.rejects(ownerPanel.handle({hash:session},{wallet},edit),{status:403});
    }
    const panel=await action(admin);
    assert.equal(panel.priceNano,String(opening));
    assert.deepEqual(panel.sales,{issued:0,remaining:1000,pending:0,treasuryCreditNano:'0'});
    assert.equal((await action({action:'status'})).primaryPricing.unitPriceNano,String(opening));
    const tx=(await action(edit)).transaction;
    assert.equal(tx.from,custodian);assert.equal(Address.parse(tx.messages[0].address).toRawString(),f.collection);
    f.rate=3950000000n;f.revision=1;f.add(Cell.fromBase64(tx.messages[0].payload),custodian);
    f.issue(BigInt(batch.orderId),opening,owner);await f.sync();
    const history=(await api('orders')).orders;
    assert.equal(history.find(o=>o.id===spare.id).batches[0].transaction,null);
    const archived=history.find(o=>o.id==='v4-order');
    assert.equal(archived.archived,true);assert.equal(archived.batches[0].transaction,null);
    const holders=await api('holders');assert.equal(holders.holders.length,1);assert.equal(holders.holders[0].owner,owner);
    const settled=history.find(o=>o.id===first.id);
    assert.equal(settled.status,'confirmed');assert.equal(settled.unitPriceNano,String(opening));
    assert.deepEqual(settled.issuedParts,[{index:0,transactionHash:f.txs.at(-1).hash}]);
    const p=await api('profile');assert.equal(p.partCount,1);assert.equal(p.parts[0].address,f.itemAddress(0));
    assert.equal(p.canManagePrice,false);
    for (const [wallet,allowed] of [[custodian,true],[registrar,false],[owner,false]]) {
      web.db.prepare('UPDATE users SET wallet=? WHERE id=1').run(wallet);
      assert.equal((await api('profile')).canManagePrice,allowed);
    }
    const changed=await action(admin);
    assert.equal(changed.primaryPricing.revision,1);assert.equal(changed.priceNano,'3950000000');
    assert.equal(changed.sales.issued,1);assert.equal(changed.sales.remaining,999);
    assert.equal(f.owners.get(f.itemAddress(0)).owner,owner);
    assert.equal((await api('release')).availablePrimary,999);assert.equal((await api('market')).open,false);
    const next=await api('orders',{requestId:'next',quantity:2});
    assert.equal(next.unitPriceNano,'3950000000');assert.equal(next.totalNano,'7900000000');assert.equal(next.priceRevision,1);
    assert.equal(Address.parse(next.batches[0].transaction.messages[0].address).toRawString(),f.collection);
    await assert.rejects(action(edit),{status:409});
    for (const index of [0,416,999]) {
      const response=await fetch(url+'/nft/v5/item-'+index+'.json');assert.equal(response.status,200);
      const card=await response.json(),old=JSON.parse(readFileSync('var/mainnet-nft/puzzle-01/item-'+index+'.json'));
      assert.equal(card.name,old.name);assert.equal(card.image,old.image);assert.deepEqual(card.attributes,old.attributes);
      assert.equal(card.durov_parts.contractVersion,5);assert.equal(card.durov_parts.governance.votesPerPartPerRound,1);
    }
    f.allocated=2;f.credits.set(a(custodian),3315500000n);f.credits.set(a(registrar),174500000n);
    assert.deepEqual((await action(admin)).sales,{issued:1,remaining:998,pending:1,treasuryCreditNano:'3315500000'});
    f.allocated=1000;
    const exhausted=await action(admin);
    assert.equal(exhausted.priceNano,'3950000000');assert.equal(exhausted.primaryPricing,undefined);
    await assert.rejects(action({action:'set-price',price:'4.10',revision:1}),{status:409});
  } finally {await new Promise(ok=>web.app.close(ok));await web.registrar.stop();web.db.close();}
});
