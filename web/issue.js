import {request,useSession} from './api.js';
import {walletAddress} from './address.js';
import {followMiniAppLink,openTelegramViewport} from './environment.js';
import {priceNanoFromInput} from '../server/price-input.mjs';
import {matchesPriceChange} from './price-signature.js';
import {locale} from './i18n.js';
import {nanoAmount} from './ui.js';
import {withSignatureLock} from './transaction.js';
import {appVersion,checkVersion,clearOldAssets} from './version.js';
import {linkWallet,signTransaction,walletMessageCapacity} from './wallet.js';

const ru=locale==='ru',txt=(en,russian)=>ru?russian:en;
const telegram=window.Telegram?.WebApp;
const admin=document.documentElement.dataset.ownerPage==='admin';
const href='https://t.me/'+document.documentElement.dataset.bot+'?startapp='+(admin?'admin':'issue');
const el=id=>document.getElementById(id);
const headings={
  'referral-wait':txt('Waiting for TON','Ожидаем TON'),
  referrals:txt('Referral registrations','Реферальные привязки'),
  deploy:txt('Deploy the collection','Развернуть коллекцию'),
  confirm:txt('Confirm custody','Подтвердить хранение'),attest:txt('Approve the release','Подтвердить выпуск'),
  verify:txt('Checking signatures','Проверяем подписи'),complete:txt('Collection activated','Коллекция активирована')};
const prompts={
  'referral-wait':txt('TON is checking the referral requests. Declined or expired requests return to the queue within two minutes.',
    'TON проверяет реферальные привязки. При отказе кошелька или истечении времени запрос вернётся в очередь в течение двух минут.'),
  deploy:txt('Deploy the contract for the 1,000 numbered Parts. The wallet attaches 0.18 TON plus its network fee.',
    'Разверните контракт коллекции из 1 000 NFT. Кошелёк приложит 0,18 TON и покажет сетевую комиссию.'),
  confirm:txt('Confirm that you hold this specific figurine in Telegram. The wallet attaches 0.04 TON plus its network fee.',
    'Подтвердите, что храните именно эту фигурку в Telegram. Кошелёк приложит 0,04 TON и покажет сетевую комиссию.'),
  attest:txt('Confirm that the custodian holds the Durov Figurine and approve sales. The wallet attaches 0.04 TON plus its network fee.',
    'Подтвердите, что фигурка Дурова у хранителя, и разрешите продажу долей. Кошелёк приложит 0,04 TON и покажет сетевую комиссию.'),
  verify:txt('TON is confirming both signatures. Sales open automatically after verification.','TON подтверждает обе подписи. После проверки продажи откроются автоматически.'),
  complete:txt('Both custody receipts have been verified on TON mainnet.','Оба подтверждения по подарку проверены в основной сети TON.')};
const signer={deploy:'custodian',confirm:'custodian',attest:'registrar',referrals:'registrar'};
const waiting={
  custodian:txt('Waiting for the treasury wallet to sign.','Ожидаем подпись кошелька казны.'),
  registrar:txt('Waiting for the fee wallet to sign.','Ожидаем подпись кошелька комиссий.')};
const roleName=role=>role==='custodian'?txt('Treasury wallet','Кошелёк казны'):txt('Fee wallet','Кошелёк комиссий');
let view,account='',connected=false,busy=false,polling=null,connection=0,sessionReady=false,publicTerms,capacity=1;
const sentRequests=new Map();
document.documentElement.lang=locale;
el('telegram').href=href;el('telegram').textContent=txt('Open in Telegram','Открыть в Telegram');
el('switch').textContent=txt('Switch wallet','Сменить кошелёк');
el('feedback').textContent='';
if(admin){
  for(const id of ['terms','fees','role'])el(id).hidden=true;
  const theme=()=>document.documentElement.classList.toggle('dark',telegram?.colorScheme==='dark');
  theme();telegram?.onEvent?.('themeChanged',theme);
  const labels={
    title:txt('Admin panel','Админ-панель'),
    'current-label':txt('Current price per Part','Текущая цена доли'),
    'issued-label':txt('NFTs issued','Выпущено NFT'),
    'remaining-label':txt('Still available','Осталось NFT'),
    'pending-label':txt('Awaiting delivery','Ожидают выдачи'),
    'funds-label':txt('Available to withdraw','Доступно к выводу'),
    'funds-link':txt('Withdraw in Market','Вывести в Market'),
  };
  for(const [id,label] of Object.entries(labels))el(id).textContent=label;
  el('funds-link').addEventListener('click',event=>followMiniAppLink(event,event.currentTarget));
  if(telegram?.BackButton && telegram.isVersionAtLeast?.('6.1') && telegram.initData){
    telegram.BackButton.onClick(()=>location.assign('/?tab=profile'+location.hash));
    telegram.BackButton.show();
  }
}
function receiptKey(stage,wallet){
  if(!wallet || !stage?.collection || signer[stage.step]!==stage.role)return null;
  return ['dp.issue.sent',stage.collection,wallet,stage.step,stage.referrals?.id||''].join('.');
}
function pending(key){
  if(!key)return false;
  let until=sentRequests.get(key)||0;
  try{until=Math.max(until,Number(sessionStorage.getItem(key))||0);}catch{}
  return until>Date.now()/1000;
}
function priceKey(){
  const pricing=view?.primaryPricing;
  return pricing && account ? ['dp.price.sent',pricing.address,pricing.revision,account].join('.') : null;
}
function remember(key,until){
  sentRequests.set(key,until);
  try{sessionStorage.setItem(key,String(until));}catch{}
}
function showPrice(){
  const pricing=view?.primaryPricing;
  el('price-form').hidden=!pricing;
  if(!pricing)return;
  const awaiting=pending(priceKey()),field=el('new-price'),nano=priceNanoFromInput(field.value.trim());
  el('price-label').textContent=txt('New price per Part','Новая цена доли');
  field.placeholder=nanoAmount(pricing.unitPriceNano);
  field.disabled=awaiting||busy;
  el('set-price').textContent=awaiting?txt('Waiting for TON','Ждём подтверждения в TON'):txt('Sign price change','Подписать изменение цены');
  el('set-price').disabled=busy||awaiting||!nano||nano===BigInt(pricing.unitPriceNano);
}
function showAdmin(){
  const sales=view?.sales;
  el('admin-summary').hidden=el('admin-funds').hidden=!sales;
  el('instruction').hidden=Boolean(sales && view.primaryPricing);
  el('instruction').textContent=sales?txt('Primary sales are closed.','Первичная продажа закрыта.'):
    txt('Connect the treasury wallet to manage the price.','Подключите кошелёк казны, чтобы управлять ценой.');
  if(sales){
    el('current-price').textContent=nanoAmount(view.priceNano);
    el('issued-count').textContent=sales.issued.toLocaleString(locale);
    el('remaining-count').textContent=sales.remaining.toLocaleString(locale);
    el('pending-mints').hidden=!sales.pending;
    el('pending-count').textContent=sales.pending.toLocaleString(locale);
    el('funds-amount').textContent=nanoAmount(sales.treasuryCreditNano)+' TON';
    el('funds-link').hidden=BigInt(sales.treasuryCreditNano)===0n;
  }
  el('telegram').hidden=Boolean(telegram?.initData);
  el('action').hidden=!telegram?.initData||Boolean(sales);
  el('action').disabled=busy||!sessionReady;
  el('action').textContent=txt('Connect treasury wallet','Подключить кошелёк казны');
  el('switch').hidden=!sales;
  el('switch').disabled=busy;
  showPrice();
}
function showReferrals(batch) {
  const list=el('referrals');
  list.hidden=!batch;
  if(!batch){list.replaceChildren();delete list.dataset.batch;return;}
  if(list.dataset.batch===batch.id)return;
  list.dataset.batch=batch.id;list.replaceChildren();
  const short=address=>address.slice(0,6)+'…'+address.slice(-4);
  for(const entry of batch.entries){
    const row=document.createElement('li'),details=document.createElement('details'),summary=document.createElement('summary');
    summary.textContent=short(entry.buyer)+' → '+short(entry.referrer);details.append(summary);
    for(const [label,address] of [[txt('Buyer','Покупатель'),entry.buyer],[txt('Referrer','Реферер'),entry.referrer]]){
      const title=document.createElement('small'),value=document.createElement('bdi');
      title.textContent=label;value.textContent=address;details.append(title,value);
    }
    row.append(details);list.append(row);
  }
}
function show(){
  if(admin){showAdmin();return;}
  const terms=view||publicTerms,step=view?.step,own=!!step && signer[step]===view.role;
  const sent=pending(receiptKey(view,account));
  el('title').textContent=headings[step]||txt('Collection release','Выпуск коллекции');
  if(terms){
    const num=n=>n.toLocaleString(locale,{maximumFractionDigits:4});
    const nano=terms.priceNano||terms.offerPriceNano||terms.primaryPriceNano||publicTerms?.primaryPriceNano;
    const price=typeof nano==='string' && /^\d+$/.test(nano)?nanoAmount(nano):'—';
    el('terms').textContent=txt(price+' TON per Part · 1,000 NFTs',price+' TON за Part · 1 000 NFT');
    const fees=[txt('Primary sale','Первичная продажа'),txt('Resale','Перепродажа'),txt('Gift proceeds','Продажа фигурки')];
    el('fees').textContent=[terms.primaryFeeBps,terms.secondaryFeeBps,terms.settlementFeeBps].map((n,i)=>fees[i]+' '+num(n/100)+'%').join(' · ');
  }
  el('role').textContent=view?roleName(view.role):'';
  el('account').hidden=!view?.collection;if(view?.collection)el('account').textContent=txt('Collection','Коллекция')+' · '+view.collection;
  el('instruction').textContent=step ? (signer[step] && !own ? waiting[signer[step]] : prompts[step]) :
    txt('Connect the treasury wallet to deploy the collection. The fee wallet gives the final approval.',
      'Подключите кошелёк казны для развёртывания коллекции. Кошелёк комиссий подтверждает выпуск последним.');
  showReferrals(view?.referrals);
  showPrice();
  if(step==='referrals'){
    const count=view.referrals.entries.length,total=nanoAmount(view.referrals.totalNano);
    el('instruction').textContent=txt('Waiting buyers · '+count+'. The wallet will attach '+total+' TON to the collection.','Покупателей в очереди — '+count+'. Для привязки рефералов кошелёк приложит к контракту '+total+' TON.');
  }
  el('switch').hidden=!connected;
  el('telegram').hidden=Boolean(telegram?.initData);
  el('action').hidden=!telegram?.initData || (view && !own);
  el('action').disabled=busy || !sessionReady || sent;
  el('action').textContent=!view?txt('Connect wallet','Подключить кошелёк'):sent?txt('Sent · awaiting TON','Отправлено · ожидаем TON'):txt('Sign in wallet','Подписать в кошельке');
}
async function status(){
  const current=connection;
  if(!connected || polling===current)return;
  polling=current;
  try{
    const fresh=await request('activation',admin?{action:'admin-status'}:{action:'status',capacity});
    if(current!==connection)return;
    if(view?.primaryPricing && fresh.primaryPricing?.revision>view.primaryPricing.revision)
      el('feedback').textContent=txt('Price updated on TON.','Цена обновлена в TON.');
    else if(fresh.step!==view?.step || fresh.referrals?.id!==view?.referrals?.id)el('feedback').textContent='';
    view=fresh;show();
  }catch(e){
    if(current===connection && (e.status===401||e.status===403)){
      view=null;connected=false;account='';show();
      if(admin && e.status===403)throw Error(txt('A fresh treasury wallet connection is required.','Подключите кошелёк казны и подтвердите владение.'));
    }
    throw e;
  }finally{if(polling===current)polling=null;}
}
async function connect(){
  connection++;view=null;connected=false;account='';el('new-price').value='';show();
  const profile=await linkWallet({request,network:'-239',returnUrl:href,signal:new AbortController().signal,
    onStage:message=>{el('feedback').textContent=message;},onModal:()=>{}});
  account=profile.wallet;capacity=walletMessageCapacity();connected=true;el('feedback').textContent='';
  await status();
}
async function next(){
  if(!view)return connect();
  const stage=view,wallet=account,key=receiptKey(stage,wallet);
  if(!key || pending(key))return;
  await withSignatureLock('activation-'+stage.collection+'-'+stage.step,async()=>{
    const plan=await request('activation',stage.step==='referrals'?{action:'sign-referrals',capacity,batchId:stage.referrals.id}:{action:'sign',step:stage.step});
    if(!plan?.transaction || walletAddress(plan.transaction.from)!==walletAddress(wallet))throw Error(txt('Reconnect the signing wallet.','Подключите подписывающий кошелёк заново.'));
    const result=await signTransaction(plan.transaction,wallet,href,()=>{});
    if(result==='declined'){el('feedback').textContent=txt('Signature declined.','Подпись отклонена.');return;}
    if(result!=='submitted'){
      el('feedback').textContent=txt('The wallet did not confirm sending. Check its history before signing again.','Кошелёк не подтвердил отправку. Проверьте его историю перед повторной подписью.');
      await status();return;
    }
    remember(key,plan.transaction.validUntil);
    if(key===receiptKey(view,account))el('feedback').textContent=txt('Checking confirmation on TON.','Проверяем подтверждение в TON.');
  });
}
async function act(fn){
  if(busy)return;busy=true;show();
  try{await fn();}catch(e){el('feedback').textContent=e.message;}
  finally{busy=false;show();}
}
el('price-form').addEventListener('submit',event=>{
  event.preventDefault();
  void act(async()=>{
    const stage=view,wallet=account,price=el('new-price').value.trim(),revision=stage?.primaryPricing?.revision;
    const nano=priceNanoFromInput(price),key=priceKey();
    if(!key || !Number.isInteger(revision) || !nano || nano===BigInt(stage.primaryPricing.unitPriceNano) || pending(key))return;
    await withSignatureLock('primary-price-'+stage.primaryPricing.address,async()=>{
      let plan;
      try{plan=await request('activation',{action:'set-price',price,revision});}
      catch(e){if([401,403,409].includes(e.status))await status();throw e;}
      const tx=plan?.transaction;
      if(walletAddress(stage.collection)!==walletAddress(stage.primaryPricing.address) ||
          !matchesPriceChange(tx,wallet,stage.collection,revision,nano))
        throw Error(txt('The wallet request does not match this price change.','Данные для подписи расходятся с изменением цены.'));
      const sent=await signTransaction(tx,wallet,href,()=>{});
      el('feedback').textContent=sent==='submitted'?txt('Sent. Waiting for on-chain confirmation.','Отправлено. Ждём подтверждения в TON.'):
        sent==='declined'?txt('Signature declined.','Подпись отклонена.'):txt('Check your wallet history.','Проверьте историю кошелька.');
      if(sent!=='declined')remember(key,tx.validUntil);
      if(sent==='submitted')el('new-price').value='';
    });
    await status();
  });
});
el('action').addEventListener('click',()=>act(next));el('switch').addEventListener('click',()=>act(connect));
el('new-price').addEventListener('input',showPrice);
show();openTelegramViewport();
if(appVersion){
  void clearOldAssets();
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden)void checkVersion(()=>!busy && !el('new-price').value && !pending(priceKey()) && !pending(receiptKey(view,account)));
  });
}
async function boot(){
  try{if(telegram?.initData){const auth=await request('session',{initData:telegram.initData});useSession(auth.session);sessionReady=true;}
    if(!admin)publicTerms=await request('release');}
  catch(e){el('feedback').textContent=e.message;}show();
}
void boot();
setInterval(()=>{if(!document.hidden && connected && (admin||view?.step!=='complete'||view?.role==='registrar'||view?.primaryPricing) && !busy)status().catch(e=>{el('feedback').textContent=e.message;});},6000);
