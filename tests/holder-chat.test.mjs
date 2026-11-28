import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createHolderChat} from '../server/holder-chat.mjs';
import {createApp} from '../server/main.mjs';
import {saveReleaseIndex} from '../server/release-cache.mjs';
import {createSession,openStore,register,transact,unix} from '../server/store.mjs';
import {TelegramError} from '../server/telegram.mjs';

const address = n => '0:' + n.toString(16).padStart(64,'0');
const chat = '-1009876543210';
const settings = {name:'Local', network:'-239', contractVersion:2, holderChatId:chat, botUsername:'local_holder_bot',
  original:address(90),originalCollection:address(91),partsCollection:address(92),depositedAt:1,depositTxHash:'a'.repeat(64),referralShareBps:8000};
const fixtureDir = () => mkdtempSync(join(tmpdir(),'dp-holder-'));
function release(db, owners, at = unix(), sold = owners.length, phase = 'primary') {
  transact(db, () => saveReleaseIndex(db,settings.network,settings.partsCollection,
    {...settings,phase,sold,holdingsAt:at,depositTx:settings.depositTxHash},at,
    {rows: owners.map((id,index)=>({index,address:address(200+index),owner:address(id)}))}));
}
function identity(db,id) {
  register(db,{id,languageCode:id===11?'ru':'en'});
  db.prepare('UPDATE users SET wallet=? WHERE id=?').run(address(id),id);
}
function transport() {
  const calls=[], members=new Map();
  let serial=0, rejectDm=false, failRemoval=false;
  return {calls,members,blockDm(value){rejectDm=value;},failRemoval(value){failRemoval=value;},
    async send(method, data) {
      calls.push({method,...data});
      if (method==='createChatInviteLink') {
        assert.equal(data.creates_join_request,true);
        assert.equal(data.member_limit,undefined);
        return {invite_link:'https://t.me/+local_'+(++serial),creates_join_request:true,is_revoked:false};
      }
      if (method==='sendMessage' && rejectDm) throw new TelegramError('blocked',403);
      if (method==='getChatMember') return {status:members.get(data.user_id)||'left'};
      if (method==='approveChatJoinRequest') members.set(data.user_id,'member');
      if (method==='unbanChatMember') {
        assert.equal(data.only_if_banned,false);
        if (failRemoval) throw new TelegramError('retry',429,9);
        members.set(data.user_id,'left');
      }
      return true;
    }};
}
function joinRequest(user,url,time=unix()) {
  return {chat:{id:Number(chat)},from:{id:user,is_bot:false},date:time,
    invite_link:{invite_link:url,creates_join_request:true,name:'Durov Parts holder',creator:{username:settings.botUsername}}};
}
function fixture(t) {
  const dir=fixtureDir(),db=openStore(dir),tg=transport();
  let now=unix(), service=createHolderChat(db,settings,tg.send,()=>now);
  t.after(async()=>{await service.stop();db.close();rmSync(dir,{recursive:true,force:true});});
  return {db,tg,get service(){return service;},time:()=>now,advance(n){now+=n;},
    async restart(){await service.stop();service=createHolderChat(db,settings,tg.send,()=>now);}};
}

test('an existing personal link and its delivery state survive the receipt-tracking migration',async t=>{
  const dir=fixtureDir(),db=openStore(dir),tg=transport();
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  identity(db,11);release(db,[11]);
  db.exec(`CREATE TABLE holder_chat_access(chat TEXT NOT NULL,user INTEGER NOT NULL,entitled INTEGER DEFAULT 1,
    invite TEXT,expires INTEGER DEFAULT 0,retire INTEGER DEFAULT 0,delivered INTEGER DEFAULT 0,retry_at INTEGER DEFAULT 0,
    PRIMARY KEY(chat,user),UNIQUE(chat,invite))`);
  const existing='https://t.me/+existing';
  db.prepare('INSERT INTO holder_chat_access(chat,user,invite,expires,delivered) VALUES(?,?,?,?,1)').run(chat,11,existing,unix()+3600);
  const service=createHolderChat(db,settings,tg.send);
  await service.sync();assert.equal(await service.link(11),existing);assert.deepEqual(tg.calls,[]);await service.stop();
});

test('confirmed owners receive distinct personal links, forwarded links fail, and only the last sale removes access', async t=>{
  const f=fixture(t),{db,tg,service}=f;
  for (const id of [11,12]) identity(db,id);
  release(db,[11,11,12],f.time());
  await Promise.all([service.sync(),service.sync()]);
  const messages=tg.calls.filter(c=>c.method==='sendMessage');
  assert.equal(messages.length,2);
  assert.match(messages.find(c=>c.chat_id===11).text,/NFT-доля/);
  assert.match(messages.find(c=>c.chat_id===12).text,/NFT part/);
  const first=await service.link(11),second=await service.link(12);
  assert.notEqual(first,second);
  assert.equal(tg.calls.filter(c=>c.method==='createChatInviteLink').length,2);
  service.queueJoin(joinRequest(12,first),1);await service.sync();
  assert.equal(tg.calls.filter(c=>c.method==='declineChatJoinRequest' && c.user_id===12).length,1);
  assert.equal(tg.members.has(12),false);
  service.queueJoin(joinRequest(11,first),2);service.queueJoin(joinRequest(12,second),3);await service.sync();
  assert.equal(tg.members.get(11),'member');assert.equal(tg.members.get(12),'member');
  assert.deepEqual(new Set(tg.calls.filter(c=>c.method==='revokeChatInviteLink').map(c=>c.invite_link)),new Set([first,second]));
  release(db,[13,11,12],f.time());await service.sync();
  assert.equal(tg.calls.some(c=>c.method==='unbanChatMember'),false);
  release(db,[13,13,12],f.time());await service.sync();
  assert.equal(tg.members.get(11),'left');assert.equal(tg.members.get(12),'member');
  await assert.rejects(service.link(11),{status:403});
  release(db,[11,13,12],f.time());await service.sync();
  assert.equal(tg.calls.filter(c=>c.method==='sendMessage' && c.chat_id===11).length,2);
  assert.notEqual(await service.link(11),first);
  assert.equal(createHolderChat(db,{...settings,network:'-3'},tg.send),null);
});

test('stale and partial holdings defer actions; pending approvals and failed removals survive restarts',async t=>{
  const f=fixture(t);identity(f.db,11);release(f.db,[11],f.time());await f.service.sync();
  const url=await f.service.link(11);f.advance(180);
  f.service.queueJoin(joinRequest(11,url,f.time()),4);await f.service.sync();
  assert.equal(f.tg.members.has(11),false);
  await f.restart();release(f.db,[],f.time(),1);await f.service.sync();
  assert.equal(f.tg.members.has(11),false);
  await assert.rejects(f.service.link(11),{status:409});
  release(f.db,[11],f.time());await f.service.sync();assert.equal(f.tg.members.get(11),'member');
  release(f.db,[13],f.time());f.tg.failRemoval(true);await f.service.sync();
  assert.equal(f.tg.members.get(11),'member');
  await f.restart();f.tg.failRemoval(false);await f.service.sync();
  assert.equal(f.tg.members.get(11),'member');
  f.advance(10);await f.service.sync();assert.equal(f.tg.members.get(11),'left');
});

test('a blocked DM keeps its personal link, write permission resumes delivery and expired links cannot admit',async t=>{
  const f=fixture(t);identity(f.db,11);release(f.db,[11],f.time());f.tg.blockDm(true);
  await f.service.sync();const initial=await f.service.link(11);await f.restart();
  f.tg.blockDm(false);f.service.resumeDelivery(11);await f.service.sync();
  assert.equal(f.tg.calls.filter(c=>c.method==='sendMessage').length,2);
  assert.equal(f.tg.calls.filter(c=>c.method==='createChatInviteLink').length,1);
  f.advance(86401);release(f.db,[11],f.time());f.service.queueJoin(joinRequest(11,initial,f.time()),5);
  await f.service.sync();assert.equal(f.tg.members.has(11),false);
  assert.notEqual(await f.service.link(11),initial);
  f.tg.members.set(11,'administrator');release(f.db,[13],f.time());await f.service.sync();
  assert.equal(f.tg.members.get(11),'administrator');
  assert.equal(f.tg.calls.some(c=>c.method==='unbanChatMember'),false);
});

test('authenticated chat endpoint and Telegram webhook share the same personal invitation and durable decision',async t=>{
  const dir=fixtureDir(),tg=transport(),origin='http://127.0.0.1';
  const {app,db,chat:channel}=createApp({dir,settings,origin,webhookSecret:'fixture-secret',botSend:tg.send});
  app.listen(0,'127.0.0.1');await once(app,'listening');
  t.after(async()=>{await channel.stop();await new Promise(r=>app.close(r));db.close();rmSync(dir,{recursive:true,force:true});});
  const base=origin+':'+app.address().port;
  identity(db,11);release(db,[11]);const session=createSession(db,{id:11});
  const getLink=token=>fetch(base+'/api/chat',{method:'POST',headers:{origin,authorization:'Bearer '+token}});
  assert.equal((await getLink('unknown')).status,401);
  const got=await getLink(session);assert.equal(got.status,200);const {url}=await got.json();
  const push=(id,request)=>fetch(base+'/telegram/webhook',{method:'POST',headers:{'content-type':'application/json','x-telegram-bot-api-secret-token':'fixture-secret'},
    body:JSON.stringify({update_id:id,chat_join_request:request})});
  await push(6,{...joinRequest(99,url),chat:{id:-1001234567890}});await channel.sync();
  assert.equal(tg.calls.some(c=>c.method==='approveChatJoinRequest' || c.method==='declineChatJoinRequest'),false);
  await push(7,joinRequest(99,url));await channel.sync();
  assert.equal(tg.calls.filter(c=>c.method==='declineChatJoinRequest').length,1);
  await Promise.all([push(8,joinRequest(11,url)),push(8,joinRequest(11,url))]);await channel.sync();
  assert.equal(tg.calls.filter(c=>c.method==='approveChatJoinRequest').length,1);
});
