import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Address, beginCell, Cell, contractAddress, storeStateInit } from '@ton/core';
import { WalletContractV4 } from '@ton/ton';
import { createApp } from '../server/main.mjs';
import { providerKey, sha, walletIdentity } from '../server/auth.mjs';
import { createSession, openStore, register, unix } from '../server/store.mjs';
import { toncenter } from '../server/ton.mjs';
import { loadRelease,releaseBase } from '../server/config.mjs';
import launchConfig from '../config/launch.json' with {type:'json'};
const launchPlan={...launchConfig,storefrontClosed:false,telegramIds:[101,102,103,104]};

const origin='https://mini.example', domain='mini.example', fixtureToken='offline-test-token';

function telegramData(id, {start, time=unix(), name='Member',languageCode}={}) {
  const params=new URLSearchParams({
    auth_date:String(time), user:JSON.stringify({id,first_name:name,language_code:languageCode,photo_url:'https://images.example/avatar.png'})
  });
  if (start) params.set('start_param',start);
  params.sort();
  const key=createHmac('sha256','WebAppData').update(fixtureToken).digest();
  const hash=createHmac('sha256',key).update([...params].map(([k,v])=>k+'='+v).join('\n')).digest('hex');
  params.set('hash',hash);
  return params.toString();
}

function newWallet() {
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const key=publicKey.export({format:'der',type:'spki'}).subarray(-32);
  const wallet=WalletContractV4.create({workchain:0,publicKey:key});
  return {privateKey,key,wallet};
}

function proofFor({privateKey,key,wallet}, payload, time=unix()) {
  const address=wallet.address;
  const wc=Buffer.alloc(4), size=Buffer.alloc(4), seconds=Buffer.alloc(8);
  wc.writeInt32BE(address.workChain);
  size.writeUInt32LE(Buffer.byteLength(domain));
  seconds.writeBigUInt64LE(BigInt(time));
  const inner=sha(Buffer.concat([Buffer.from('ton-proof-item-v2/'),wc,address.hash,size,Buffer.from(domain),seconds,Buffer.from(payload)]));
  const digest=sha(Buffer.concat([Buffer.from([255,255]),Buffer.from('ton-connect'),inner]));
  return {
    account:{chain:'-239',address:address.toRawString(),publicKey:key.toString('hex'),
      walletStateInit:beginCell().store(storeStateInit(wallet.init)).endCell().toBoc().toString('base64')},
    proof:{domain:{value:domain,lengthBytes:Buffer.byteLength(domain)},timestamp:String(time),payload,
      signature:sign(null,digest,privateKey).toString('base64')}
  };
}

async function server(t,options={}) {
  const dir=mkdtempSync(join(tmpdir(),'durov-api-'));
  const {app,db}=createApp({origin,dir,staticDir:dir,token:fixtureToken,webhookSecret:'fixture-hook',botSend:async()=>{},...options});
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  const local='http://127.0.0.1:'+app.address().port;
  t.after(async()=>{
    await new Promise(done=>app.close(done));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const get=(path,headers={})=>fetch(local+path,{headers});
  const post=(path,body,cookie='',extra={})=>fetch(local+'/api/'+path,{
    method:'POST',headers:{origin,'Content-Type':'application/json',cookie,...extra},body:JSON.stringify(body)
  });
  const login=async(id,opts)=>{
    const res=await post('session',{initData:telegramData(id,opts)});
    assert.equal(res.status,200);
    const header=res.headers.get('set-cookie');
    assert.match(header,/HttpOnly/i);
    assert.match(header,/Secure/i);
    assert.match(header,/SameSite=None/i);
    return {cookie:header.split(';')[0],auth:await res.json()};
  };
  const webhook=update=>fetch(local+'/telegram/webhook',{method:'POST',headers:{
    'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'fixture-hook'},body:JSON.stringify(update)});
  return {dir,db,get,post,login,webhook};
}

test('storefront shutdown blocks new orders and trading while keeping buyers’ profile and order history',async t=>{
  const {dir,get,post,login}=await server(t,{launch:{...launchPlan,storefrontClosed:true}});
  writeFileSync(join(dir,'index.html'),'<html data-storefront-closed="false">');
  const html=await get('/');
  assert.equal(html.headers.get('cache-control'),'no-store');
  assert.match(await html.text(),/data-storefront-closed="true"/);
  const release=await (await get('/api/release')).json();
  assert.equal(release.phase,'closed');
  assert.equal(release.availablePrimary,0);
  const {cookie}=await login(41);
  const order=await post('orders',{quantity:1,requestId:'closed'},cookie,{'Accept-Language':'ru'});
  assert.equal(order.status,410);
  assert.equal((await order.json()).error,'Продажи Durov Parts закрыты.');
  assert.equal((await post('market',{action:'buy'},cookie)).status,410);
  assert.equal((await get('/api/profile',{cookie})).status,200);
  assert.equal((await get('/api/orders',{cookie})).status,200);
});

test('scheduled access checks current Telegram sessions and opens exactly at the announced time',async t=>{
  const opens=Date.parse(launchPlan.opensAt);
  t.mock.timers.enable({apis:['Date'],now:opens-60000});
  const {db,get,post,login}=await server(t,{launch:launchPlan});
  assert.equal((await (await get('/api/launch')).json()).remainingMs,60000);
  const visitor=41;
  const oldSession=createSession(db,register(db,{id:visitor,name:'Earlier visitor'}));
  for(const path of ['release','market','holders','voting','profile','orders']){
    const response=await get('/api/'+path,{Authorization:'Bearer '+oldSession});
    assert.equal(response.status,403);
    assert.equal((await response.json()).code,'launch_closed');
  }
  for(const path of ['orders','wallet/challenge','wallet/link','activation','chat','market','voting','rewards/withdraw']){
    assert.equal((await post(path,{},'dp_session='+oldSession)).status,403);
  }
  const guest=await get('/api/release',{'Accept-Language':'ru'});
  assert.equal(guest.status,403);
  assert.equal((await guest.json()).error,launchPlan.notice.ru);
  assert.equal((await post('session',{initData:telegramData(visitor)})).status,403);
  assert.equal((await post('session',{})).status,401);
  assert.equal(launchPlan.telegramIds.length,4);
  for(const id of launchPlan.telegramIds){
    const {auth,cookie}=await login(id);
    assert.equal((await get('/api/release',{Authorization:'Bearer '+auth.session})).status,200);
    assert.equal((await get('/api/profile',{cookie})).status,200);
  }
  t.mock.timers.setTime(opens-1);
  assert.equal((await get('/api/release')).status,403);
  t.mock.timers.setTime(opens);
  assert.equal((await (await get('/api/launch')).json()).remainingMs,0);
  assert.equal((await get('/api/release')).status,200);
  assert.equal((await post('session',{initData:telegramData(visitor)})).status,200);
});

test('before launch signed visitors receive their own stable invite and keep the first referral through opening',async t=>{
  const opens=Date.parse(launchPlan.opensAt);
  t.mock.timers.enable({apis:['Date'],now:opens-90000});
  const {db,get,post,login}=await server(t,{launch:launchPlan});
  const info=await (await get('/api/launch')).json();
  assert.equal(info.referralShareBps,8000);
  assert.equal(info.invite,undefined);
  const enter=async(id,start)=>{
    const res=await post('session',{initData:telegramData(id,{start})});
    assert.equal(res.status,403);assert.equal(res.headers.get('set-cookie'),null);
    const result=await res.json();assert.equal(result.session,undefined);
    assert.equal(result.code,'launch_closed');
    return new URL(result.invite).searchParams.get('start');
  };
  const inviter=await enter(21), other=await enter(22);
  assert.match(inviter,/^r_[\w-]{16}$/);
  assert.notEqual(inviter,other);
  const friend=await enter(23,inviter);
  assert.equal(await enter(23,other),friend);
  assert.equal(db.prepare('SELECT referred_by FROM users WHERE id=23').get().referred_by,21);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sessions').get().total,0);
  assert.equal((await get('/api/profile')).status,403);
  t.mock.timers.setTime(opens);
  const {cookie}=await login(23,{start:other});
  assert.equal(new URL((await (await get('/api/profile',{cookie})).json()).invite).searchParams.get('start'),friend);
  assert.equal(db.prepare('SELECT referred_by FROM users WHERE id=23').get().referred_by,21);
});

test('a verified visitor session stays behind the gate and can sign in when the countdown outlives Telegram init data',async t=>{
  const opens=Date.parse(launchPlan.opensAt);
  t.mock.timers.enable({apis:['Date'],now:opens-90*60000});
  const {get,post}=await server(t,{launch:launchPlan});
  const initData=telegramData(41);
  const waiting=await post('session',{initData,waitForOpening:true});
  assert.equal(waiting.status,403);
  assert.equal(waiting.headers.get('set-cookie'),null);
  const {waitingSession}=await waiting.json();
  assert.match(waitingSession,/^[\w-]{43}$/);
  const headers={Authorization:'Bearer '+waitingSession};
  const locked=await get('/api/profile',headers);
  assert.equal(locked.status,403);
  assert.equal((await locked.json()).waitingSession,undefined);
  assert.equal((await post('orders',{},'',headers)).status,403);
  t.mock.timers.setTime(opens);
  assert.equal((await post('session',{initData,waitForOpening:true})).status,401);
  assert.equal((await get('/api/profile',headers)).status,200);
});

test('prelaunch API ignores unbacked holdings and accepts only signed Telegram attribution',async t=>{
  const {dir,db,get,post,login,webhook}=await server(t);
  db.prepare('INSERT INTO snapshot VALUES(1,?,?)').run('{"phase":"secondary","sold":1000}',unix());
  const release=await (await get('/api/release')).json();
  assert.equal(release.phase,'prelaunch');
  for (const key of ['sold','indexedAt','primaryPriceNano']) assert.equal(release[key],null);
  assert.equal(release.secondaryUnlocked,false);
  assert.equal(release.referralShareBps,8000);
  assert.deepEqual(await (await get('/api/voting')).json(),{supported:false,indexedAt:null});
  assert.equal((await (await get('/api/market')).json()).open,false);
  assert.equal((await get('/api/release')).headers.get('access-control-allow-origin'),null);
  const manifest=await get('/tonconnect-manifest.json');
  assert.equal(manifest.headers.get('access-control-allow-origin'),'*');
  const iconPath=new URL((await manifest.json()).iconUrl).pathname;
  mkdirSync(join(dir,'media'));
  writeFileSync(join(dir,iconPath),Buffer.from('89504e470d0a1a0a','hex'));
  assert.equal((await get(iconPath)).headers.get('access-control-allow-origin'),'*');
  for (const path of ['/tonconnect-manifest.json',iconPath]) {
    const head=await fetch(new URL(path,manifest.url),{method:'HEAD'});
    assert.equal(head.status,200);assert.equal(head.headers.get('access-control-allow-origin'),'*');
    assert.equal(await head.text(),'');
  }
  assert.deepEqual(await (await get('/api/holders')).json(),{holders:[],more:false,indexedAt:null});
  const en=await get('/api/profile',{'accept-language':'en'});
  const ru=await get('/api/profile',{'accept-language':'en;q=0.5,ru-RU;q=0.9'});
  assert.equal(en.status,401);
  assert.equal(ru.status,401);
  assert.equal(ru.headers.get('content-language'),'ru');
  assert.match((await ru.json()).error,/Телеграм|Telegram/);
  assert.doesNotMatch((await en.json()).error,/[А-Яа-я]/);
  assert.equal((await post('session',null)).status,400);
  assert.equal((await post('session',{initData:telegramData(11,{time:unix()-4000})})).status,401);
  assert.equal((await post('session',{initData:telegramData(11)+'&start_param=r_FAKE'})).status,401);
  const inviter=await login(11,{languageCode:'ru-RU'});
  const profile=async cookie=>(await get('/api/profile',{cookie})).json();
  const p=await profile(inviter.cookie);
  const start=new URL(p.invite).searchParams.get('start');
  const member=await login(22,{start});
  await login(11,{start});
  await login(22);
  assert.equal((await profile(inviter.cookie)).invited,1);
  assert.equal((await profile(inviter.cookie)).locale,'ru');
  assert.equal((await profile(member.cookie)).locale,'en');
  assert.equal((await profile(member.cookie)).invited,0);
  assert.equal(p.photoUrl,'https://images.example/avatar.png');
  assert.equal(p.partCount,null);
  assert.deepEqual(p.rewards,{pending:'0',available:'0',paid:'0',earned:'0'});
  assert.equal((await get('/api/profile',{authorization:'Bearer '+member.auth.session})).status,200);

  assert.equal((await post('notifications',{enabled:true},member.cookie)).status,404);
  assert.equal((await post('public-name',{enabled:true},member.cookie,{origin:'https://other.example'})).status,403);
  assert.equal((await profile(member.cookie)).publicName,true);
  assert.deepEqual(await (await post('public-name',{enabled:false},member.cookie)).json(),{ok:true,publicName:false});
  await login(22);
  assert.equal((await profile(member.cookie)).publicName,false);
  assert.equal((await post('public-name',{enabled:true},member.cookie)).status,200);
  assert.equal((await profile(member.cookie)).publicName,true);
  assert.equal(Object.hasOwn(await profile(member.cookie),'notify'),false);
  for (const path of ['orders','market','chat']) assert.equal((await post(path,{},member.cookie)).status,409);
  assert.equal((await post('rewards',{amount:'123'},member.cookie)).status,404);
  copyFileSync(new URL('../web/fonts/dm-sans-latin.woff2',import.meta.url),join(dir,'dm-sans.woff2'));
  const font=await get('/dm-sans.woff2');
  assert.equal(font.headers.get('content-type'),'font/woff2');
  assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0,4).toString(),'wOF2');
});

test('wallet links require a single-use proof bound to the account, network, domain and session',async t=>{
  const {get,post,login,db}=await server(t);
  const first=await login(31), second=await login(32);
  const wallet=newWallet();
  const challenge=async cookie=>(await (await post('wallet/challenge',{},cookie)).json()).payload;
  const nonce=await challenge(first.cookie);
  const signed=proofFor(wallet,nonce);
  db.prepare('INSERT INTO holdings(idx,address,owner) VALUES(0,?,?)').run('0:'+'01'.repeat(32),signed.account.address);
  const invalid=[
    {...signed,account:{...signed.account,chain:'-3'}},
    {...signed,account:{...signed.account,publicKey:'00'.repeat(32)}},
    {...signed,account:{...signed.account,address:newWallet().wallet.address.toRawString()}},
    {...signed,proof:{...signed.proof,domain:{value:'other.example',lengthBytes:13}}},
    {...signed,proof:{...signed.proof,signature:Buffer.alloc(64).toString('base64')}},
    proofFor(wallet,nonce,unix()-600)
  ];
  for (const body of invalid) assert.equal((await post('wallet/link',body,first.cookie)).status,400);
  const linked=await post('wallet/link',signed,first.cookie);
  assert.equal(linked.status,200);
  const linkedProfile=await linked.json();
  assert.equal(linkedProfile.wallet,wallet.wallet.address.toRawString());
  assert.deepEqual(linkedProfile.parts,[]);
  assert.equal(linkedProfile.partCount,null);
  assert.equal((await post('rewards/withdraw',{},first.cookie)).status,409); // Mainnet prelaunch.
  assert.equal((await post('wallet/link',signed,first.cookie)).status,400);
  const next=await challenge(second.cookie);
  assert.equal((await post('wallet/link',proofFor(wallet,next),second.cookie)).status,409);
  const obsolete=await challenge(first.cookie);
  await post('wallet/unlink',{},first.cookie);
  assert.equal((await post('wallet/link',proofFor(wallet,obsolete),first.cookie)).status,400);
  assert.equal((await (await get('/api/profile',{cookie:first.cookie})).json()).wallet,null);
  assert.equal(db.prepare('SELECT count(*) n FROM wallet_links WHERE unlinked_at IS NULL').get().n,0);
});

test('isolated pilot signs per-batch TON quotes after Telegram and network-bound wallet proof',async t=>{
  const account=n=>'0:'+n.repeat(64);
  const settings={name:'Durov Parts Testnet',botUsername:'fixture_bot',network:'-3',primaryPriceNano:'20000001',referralShareBps:8000,
    treasury:account('1'),feeWallet:account('2'),registrar:account('3'),original:account('4'),originalCollection:account('5'),
    partsCollection:account('6'),depositedAt:1,partsCollectionCodeHash:'a'.repeat(64),itemCodeHash:'b'.repeat(64)};
  const {dir,db,get,post,login,webhook}=await server(t,{settings,base:'/test',read:async()=>({ok:false}),submitReferral:()=>assert.fail('must verify the pinned state')});
  const configFile=join(dir,'release.json');writeFileSync(configFile,JSON.stringify(settings));
  assert.deepEqual(loadRelease(configFile),settings);
  assert.equal(releaseBase(settings,'/test/'),'/test');
  assert.throws(()=>releaseBase(settings,''),/APP_BASE/);
  assert.throws(()=>openStore(dir,'-239'),/another TON network/);
  assert.equal((await webhook({})).status,404);
  assert.equal((await get('/api/orders')).status,401);
  assert.equal((await post('orders',{quantity:1,requestId:'first'})).status,401);
  assert.equal((await post('rewards/withdraw',{})).status,401);
  const manifest=await (await get('/test/tonconnect-manifest.json')).json();
  assert.equal(manifest.name,'Durov Parts Testnet');
  assert.equal(manifest.url,origin+'/test');
  assert.equal(manifest.iconUrl,origin+'/test/media/icon-192.png');
  const signed=await post('session',{initData:telegramData(81,{start:'test'})});
  const cookie=signed.headers.get('set-cookie');assert.match(cookie,/Path=\/test\/api;/);
  const auth={cookie:cookie.split(';')[0]};
  const p=await (await get('/test/api/profile',auth)).json();
  const invite=new URL(p.invite).searchParams.get('startapp');assert.match(invite,/^test_r_[a-zA-Z0-9_-]{16}$/);
  assert.equal((await post('session',{initData:telegramData(82)+'&start_param='+invite})).status,401);
  const invited=await login(82,{start:invite});await login(83,{start:invite.slice(5)});
  assert.equal((await (await get('/api/profile',auth)).json()).invited,1);
  assert.deepEqual(await (await get('/api/orders',{cookie:invited.cookie})).json(),{orders:[]});
  const quote={quantity:17,requestId:'buy-first-17'};
  assert.equal((await post('orders',quote,auth.cookie)).status,409);
  assert.equal((await post('rewards/withdraw',{},auth.cookie)).status,409);
  const wallet=newWallet(),payload=(await (await post('wallet/challenge',{},auth.cookie)).json()).payload;
  const proof=proofFor(wallet,payload);
  assert.equal((await post('wallet/link',proof,auth.cookie)).status,400);
  proof.account.chain='-3';proof.account.address=wallet.wallet.address.toString({testOnly:true});
  assert.equal((await post('wallet/link',proof,auth.cookie)).status,200);
  assert.equal((await post('orders',quote,auth.cookie)).status,409);
  const snapshot={network:'-3',phase:'primary',sold:4,nextIndex:982,headLt:'345',unitPriceNano:settings.primaryPriceNano,
    endsAt:unix()+86400,original:settings.original,originalCollection:settings.originalCollection,partsCollection:settings.partsCollection,
    depositTx:'c'.repeat(64),collectionCodeHash:settings.partsCollectionCodeHash,itemCodeHash:settings.itemCodeHash,registrar:settings.registrar,holdingsAt:null};
  const update=(s,at=unix())=>db.prepare('INSERT OR REPLACE INTO snapshot VALUES(1,?,?)').run(JSON.stringify(s),at);
  for (const bad of [{network:'-239'},{unitPriceNano:'1'},{depositTx:''},{collectionCodeHash:'f'.repeat(64)},
      {itemCodeHash:'f'.repeat(64)},{registrar:account('8')},{original:account('9')}]) {
    update({...snapshot,...bad});
    assert.equal((await (await get('/api/release')).json()).primaryPriceNano,null);
    assert.notEqual((await post('orders',quote,auth.cookie)).status,200);
  }
  update(snapshot,unix()-200);
  assert.equal((await post('orders',quote,auth.cookie)).status,503);
  update(snapshot);
  const childProof=proofFor(newWallet(),(await (await post('wallet/challenge',{},invited.cookie)).json()).payload);
  childProof.account.chain='-3';assert.equal((await post('wallet/link',childProof,invited.cookie)).status,200);
  const pending=await post('orders',{quantity:1,requestId:'with-referrer'},invited.cookie);
  assert.equal(pending.status,409);assert.equal(pending.headers.get('retry-after'),'4');
  assert.equal((await pending.json()).code,'referral_pending');
  assert.equal((await post('orders',{...quote,unitPriceNano:'1'},auth.cookie)).status,400);
  assert.equal((await post('orders',{quantity:1001,requestId:'a'},auth.cookie)).status,400);
  const replies=await Promise.all([post('orders',quote,auth.cookie),post('orders',quote,auth.cookie)]);
  assert.deepEqual(replies.map(r=>r.status),[200,200]);
  const [order,replay]=await Promise.all(replies.map(r=>r.json()));assert.deepEqual(order,replay);
  assert.equal(order.quantity,17);assert.equal(order.status,'quoted');assert.equal(order.confirmed,0);
  assert.equal(order.totalNano,'340000017');assert.equal(order.reserveNano,'1440000000');
  assert.deepEqual(order.batches.map(b=>b.quantity),[16,1]);
  assert.equal(new Set(order.batches.map(b=>b.orderId)).size,2);
  for (const b of order.batches) {
    const tx=b.transaction,[m]=tx.messages,price=20000001n;
    assert.equal(tx.network,'-3');assert.equal(tx.from,wallet.wallet.address.toRawString());
    assert.equal(Address.parseFriendly(m.address).isTestOnly,true);
    assert.equal(Address.parse(m.address).toRawString(),settings.partsCollection);
    assert.equal(BigInt(m.amount),BigInt(b.quantity)*(price+80000000n)+40000000n);
    const s=Cell.fromBase64(m.payload).beginParse();
    assert.equal(s.loadUint(32),0x44500104);assert.equal(String(s.loadUintBig(64)),b.orderId);
    assert.equal(s.loadAddress().toRawString(),tx.from);assert.equal(s.loadInt(32),-3);
    assert.equal(s.loadUint(32),tx.validUntil);assert.equal(s.loadUint(16),b.quantity);
    assert.equal(s.loadCoins(),price);assert.equal(s.loadCoins(),price*BigInt(b.quantity));s.endParse();
  }
  assert.equal((await post('orders',{...quote,quantity:1},auth.cookie)).status,409);
  const attempts=await Promise.all(['A','B'].map(requestId=>post('orders',{quantity:1,requestId},auth.cookie)));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
  assert.equal((await (await get('/api/orders',auth)).json()).orders.length,2);
  assert.equal((await (await get('/api/profile',auth)).json()).orders.find(o=>o.id===order.id).confirmed,0);
  assert.equal((await (await get('/api/orders',{cookie:invited.cookie})).json()).orders.length,0);
  await post('wallet/unlink',{},auth.cookie);
  assert.ok((await (await get('/api/orders',auth)).json()).orders.every(o=>o.batches.every(b=>b.transaction===null)));
  const urls=[];
  for (const network of ['-3','-239']) await toncenter('/api/v2/getMasterchainInfo',{network,
    fetchImpl:async url=>{urls.push(new URL(url).hostname);return Response.json({ok:true});}});
  assert.deepEqual(urls,['testnet.toncenter.com','toncenter.com']);
  const signals=[];
  await toncenter('/api/v3/masterchainInfo',{network:'-3',fetchImpl:async(url,{signal})=>{
    signals.push(signal);
    return signals.length===1?new Response('',{status:429,headers:{'retry-after':'0'}}):Response.json({ok:true});
  }});
  assert.equal(signals.length,2);assert.equal(signals[0],signals[1]);
});

test('WalletTg reads the active trampoline before the getter and shares one provider deadline',async()=>{
  const wallet=newWallet();
  const code=Cell.fromHex('b5ee9c7241010101001a000030ff00209821d7498308b9f240df8085f833d0ed1e20ed53d969427e39');
  const data=beginCell().storeUint(0,32).storeUint(0x7fff7f11,32).storeBuffer(wallet.key).endCell();
  const init={code,data};
  const address=contractAddress(0,init);
  const fixture={...wallet,wallet:{address,init}};
  const signed=proofFor(fixture,'test-session');
  const signals=[];
  const fetchImpl=async(url,options)=>{
    signals.push(options.signal);
    const result=url.includes('getAddressInformation')?{state:'active',code:code.toBoc().toString('base64')}:
      {exit_code:0,stack:[['num','0x'+wallet.key.toString('hex')]]};
    return Response.json({ok:true,result});
  };
  assert.equal(await walletIdentity(signed,'test-session',domain,addr=>providerKey(addr,{fetchImpl})),address.toRawString());
  assert.equal(signals.length,2);
  assert.ok(signals[0] instanceof AbortSignal);
  assert.equal(signals[0],signals[1]);
  await assert.rejects(providerKey(address.toRawString(),{fetchImpl:async()=>Response.json({ok:true,result:{state:'uninitialized'}})}),{status:422});
  await assert.rejects(providerKey(address.toRawString(),{fetchImpl:async()=>{throw Error('network');}}),{status:503});
  await assert.rejects(providerKey(address.toRawString(),{signal:AbortSignal.timeout(20),
    fetchImpl:async (_url,options)=>{await delay(1000,null,{signal:options.signal});}}),{status:503});
});
