import { withdrawalView } from './rewards.js';
import { cardURL } from './card-preview.js';
import { expectedNetwork, pilot } from './environment.js';
import { copy, format } from './i18n.js';
import { isNano, signableTransaction, withSignatureLock } from './transaction.js';
import { escapeHtml as esc, fact, nanoAmount, number, partNumber, remember, stored, telegramLink } from './ui.js';

export const newTrade = () => ({ edit: false, index: null, price: '', quote: null, consent: false, message: '' });
const captions = () => ({ buy: copy.buy, list: copy.listPart, enable: copy.enableMarket, cancel: copy.cancelLot, retry: copy.retryDelivery });
const amount = (value, state) => nanoAmount(value) + ' ' + state.release.ticker;
const keyFor = state => 'market.' + state.release?.partsCollection + '.' + state.profile?.wallet;
const button = (action, label, disabled = '', type = 'secondary') => '<button class="' + type + '" data-action="' + action + '" ' + disabled + '>' + esc(label) + '</button>';
function toNano(value) {
  const match = /^(\d{1,27})(?:[.,](\d{1,9}))?$/.exec(value.trim());
  if (!match) return null;
  const result = BigInt(match[1]) * 1000000000n + BigInt((match[2] || '').padEnd(9, '0'));
  return result > 0n ? String(result) : null;
}
function hints(state) {
  if (!state.release?.partsCollection || !state.profile?.wallet) return [];
  try {
    const saved=JSON.parse(stored(keyFor(state),'null'));
    const list=Array.isArray(saved)?saved:saved?[saved]:[];
    return list.filter(h=>Number.isInteger(h?.index) && h.until>Date.now()/1000);
  } catch { return []; }
}
function saveHint(state, key, index, hint) {
  if (key!==keyFor(state)) return;
  const next=hints(state).filter(h=>h.index!==index);
  if (hint) next.push(hint);
  remember(key,JSON.stringify(next));
}
export function reconcileMarket(state) {
  const account=state.profile?.market, saved=hints(state);
  if (!account || !saved.length) return;
  const remaining=saved.filter(h=>{
    const transfer=account.transfers.find(t=>t.index===h.index && t.sequence===(h.nextSequence??h.sequence));
    const wallet=state.profile.wallet;
    let message;
    if (h.action==='list' && account.lots.some(l=>l.index===h.index && l.priceNano===h.price && l.sequence===h.nextSequence)) message=copy.listedConfirmed;
    if (h.action==='buy' && transfer?.status==='sold' && transfer.buyer===wallet) message=copy.boughtConfirmed;
    if (h.action==='cancel' && transfer?.status==='returned' && transfer.seller===wallet) message=copy.returnedConfirmed;
    if (h.action==='list' && transfer?.status==='sold' && transfer.seller===wallet) message=copy.soldConfirmed;
    if (h.action==='retry' && transfer?.status==='sold') message=transfer.buyer===wallet?copy.boughtConfirmed:copy.soldConfirmed;
    if (h.action==='retry' && transfer?.status==='returned') message=copy.returnedConfirmed;
    if (message && !state.trade.quote && !state.trade.edit) state.trade.message=format(message,{part:partNumber(h.index)});
    return !message;
  });
  if (remaining.length!==saved.length) remember(keyFor(state),JSON.stringify(remaining));
}
const ownLots = state => state.profile?.market?.lots??[];
const inDelivery = state => (state.profile?.market?.transfers??[]).filter(t=>['selling','returning'].includes(t.status));
function availableParts(state) {
  const inEscrow=new Set([...ownLots(state),...inDelivery(state)].map(l=>l.index));
  return (state.profile?.parts??[]).filter(p=>!inEscrow.has(p.idx));
}
function findLot(state,index) {
  return ownLots(state).find(l=>l.index===index)??state.market.data?.lots.find(l=>l.index===index);
}
function mayTrade(state, intent) {
  if (state.releaseError || state.release?.network!==expectedNetwork || !state.profile?.wallet || !intent) return false;
  const data=state.market.data,wallet=state.profile.wallet;
  if (!data || data.current===false || data.sold!==data.limit) return false;
  if (intent.action==='retry') return inDelivery(state).some(t=>t.index===intent.index && t.sequence===intent.sequence);
  const lot=findLot(state,intent.index);
  if (intent.action==='cancel') return lot?.seller===wallet && lot.sequence===intent.sequence;
  if (!data.open) return false;
  if (intent.action==='buy') return lot && lot.seller!==wallet && lot.sequence===intent.sequence && lot.priceNano===intent.priceNano;
  return !lot && ['list','enable'].includes(intent.action) && availableParts(state).some(p=>p.idx===intent.index);
}
function valid(state, q) {
  if (!mayTrade(state,q) || !isNano(q.reserveNano) || !signableTransaction(q.transaction,state.profile.wallet) || q.transaction.messages.length!==1) return false;
  if (['list','buy'].includes(q.action)) {
    if (!isNano(q.priceNano) || !isNano(q.feeNano) || !isNano(q.sellerNetNano) || !Number.isInteger(q.feeBps) || q.feeBps<0 || q.feeBps>10000) return false;
    const gross=BigInt(q.priceNano), fee=gross*BigInt(q.feeBps)/10000n;
    if (BigInt(q.feeNano)!==fee || BigInt(q.sellerNetNano)!==gross-fee) return false;
  }
  return BigInt(q.transaction.messages[0].amount)===BigInt(q.action==='buy'?q.priceNano:'0')+BigInt(q.reserveNano);
}
function blocked(state, action, index) {
  return hints(state).some(h=>h.index===index && !(h.action==='enable' && action==='list'));
}
export function nftImage(state,index) {
  if (!pilot) return cardURL(index+1);
  const dir=pilot && state.release?.contractVersion<4?'/test/nft/images/':'/nft/images/';
  return dir+'part-'+partNumber(index)+'.webp';
}
export const collectionImage=()=>pilot?'/nft/images/collection.webp':'/nft/puzzle-01/images/collection.webp';
function picture(state,index,size) {
  return '<img loading="lazy" decoding="async" src="'+nftImage(state,index)+'" alt="" width="'+size+'" height="'+size+'">';
}
function lotCard(state,lot) {
  const wallet=state.profile?.wallet, own=wallet===lot.seller, data=state.market.data;
  let action='';
  if (data.open || own) {
    const disabled=state.busy || blocked(state,own?'cancel':'buy',lot.index)?'disabled':'';
    if (wallet) action='<button class="lot-action" data-lot="'+lot.index+'" '+disabled+'>'+(own?copy.cancelLot:copy.buy)+'</button>';
    else if (state.profile) action=button('connect-wallet',copy.connect,disabled,'lot-action');
    else if (state.auth==='guest') action=telegramLink(state.telegramEntry,copy.buy,'lot-action');
  }
  return '<li class="market-lot">'+picture(state,lot.index,256)+'<div><h3>Part #'+partNumber(lot.index)+'</h3><p>'+esc(amount(lot.priceNano,state))+'</p>'+action+'</div></li>';
}
export function pricePreview(state) {
  const price=toNano(state.trade.price),bps=state.market.data?.feeBps;
  if (!price || !Number.isInteger(bps)) return '';
  const fee=BigInt(price)*BigInt(bps)/10000n;
  return fact(format(copy.marketFee,{percent:number(bps/100)}),amount(fee,state))+fact(copy.sellerReceives,amount(BigInt(price)-fee,state));
}
function listingForm(state) {
  const t=state.trade, disabled=state.busy?'disabled':'', owned=availableParts(state);
  if (!owned.some(p=>p.idx===t.index)) return '<p class="note">'+copy.quoteChanged+'</p>'+button('close-market-form',copy.cancel);
  const options=owned.map(p=>'<option value="'+p.idx+'" '+(p.idx===t.index?'selected':'')+'>Part #'+partNumber(p.idx)+'</option>').join('');
  return '<div class="market-part-head">'+picture(state,t.index,88)+'<label class="market-field">'+copy.sellPart+'<select id="market-item" '+disabled+'>'+options+'</select></label></div>'+
    '<label class="input-label" for="market-price">'+copy.askingPrice+'</label><div class="market-price"><input id="market-price" inputmode="decimal" autocomplete="off" maxlength="37" placeholder="0" value="'+esc(t.price)+'" '+disabled+'><span>'+esc(state.release.ticker)+'</span></div>'+
    '<div id="market-net" class="details">'+pricePreview(state)+'</div>'+
    (state.market.data.open?'':'<p class="note">'+copy.whenMarket+'</p>')+
    button('quote-list',copy.reviewListing,disabled || !state.market.data.open || !toNano(t.price)?'disabled':'','primary')+button('close-market-form',copy.cancel,'','text-button');
}
function personalMarket(state) {
  const p=state.profile;
  if (!p) return state.auth==='guest'?telegramLink(state.telegramEntry,copy.openTelegram,'primary'):'<p class="note">'+copy.openingProfile+'</p>';
  if (!p.wallet) return button('connect-wallet',copy.connect,state.busy?'disabled':'','primary');
  const lots=ownLots(state), transfers=inDelivery(state), owned=availableParts(state);
  const account=p.market, maxPage=Math.max(0,Math.ceil(owned.length/16)-1), page=Math.min(state.market.ownPage??0,maxPage);
  let html='';
  if (account && (BigInt(account.balanceNano??0)>0n || BigInt(account.pendingNano)>0n || state.withdrawal.quote)) {
    html='<div class="market-balance"><span>'+copy.marketBalance+'</span><strong>'+esc(amount(account.balanceNano??0,state))+'</strong>'+withdrawalView(state,'market')+'</div>';
  } else html+=withdrawalView(state,'market');
  if (lots.length) {
    const last=Math.ceil(lots.length/16)-1, current=Math.min(state.market.lotPage??0,last);
    html+='<h2>'+copy.myListings+'</h2><ul class="lot-grid">'+lots.slice(current*16,(current+1)*16).map(l=>lotCard(state,l)).join('')+'</ul>';
    if (last) html+='<div class="pager">'+button('own-lots-prev',copy.previousPage,current?'':'disabled')+button('own-lots-next',copy.next,current<last?'':'disabled')+'</div>';
  }
  if (transfers.length) html+='<h2>'+copy.deliveryInProgress+'</h2><div class="wallet-nfts">'+transfers.map(t=>
    '<div class="market-item">'+picture(state,t.index,52)+'<span>Part #'+partNumber(t.index)+'</span><button class="text-button" data-retry-lot="'+t.index+'" '+(state.busy || blocked(state,'retry',t.index)?'disabled':'')+'>'+copy.retryDelivery+'</button></div>').join('')+'</div>';
  if (!owned.length) {
    if (lots.length || transfers.length) return html;
    return html+'<p class="section-copy">'+(p.indexedAt?copy.noParts:copy.partsAfterLaunch)+'</p>'+button(state.market.data?.sold===1000?'market-browse':'choose-parts',copy.buyParts,'','primary');
  }
  html+='<h2>'+copy.inWallet+'</h2><div class="wallet-nfts">'+owned.slice(page*16,(page+1)*16).map(part=>
    '<button class="market-item" data-sell-part="'+part.idx+'">'+picture(state,part.idx,52)+'<strong>Part #'+partNumber(part.idx)+'</strong><span>'+copy.sell+'</span></button>').join('')+'</div>';
  if (maxPage) html+='<div class="pager">'+button('wallet-prev',copy.previousPage,page?'':'disabled')+button('wallet-next',copy.next,page<maxPage?'':'disabled')+'</div>';
  return html;
}
export function marketControls(state) {
  const t=state.trade,data=state.market.data,q=t.quote;
  if (!data || !state.release) return '';
  const disabled=state.busy?'disabled':'';
  let note=t.message?'<p class="note" role="status">'+esc(t.message)+'</p>':'';
  if (hints(state).length) note+='<div class="inline-status"><p class="note" role="status">'+copy.marketWaiting+'</p>'+button('refresh-market',copy.refresh,disabled,'text-button')+'</div>';
  if (q && !valid(state,q)) return note+'<p class="note">'+copy.quoteChanged+'</p>'+button('close-market-form',copy.back);
  if (q) {
    const title=captions()[q.action], attached=q.transaction.messages[0].amount;
    return note+(t.reconnect?button('connect-wallet',copy.connect,disabled):'')+'<div class="market-part-head">'+picture(state,q.index,88)+'<div><p>'+esc(title)+'</p><h2>Part #'+partNumber(q.index)+'</h2></div></div>'+
      (q.action==='enable'?'<p class="note">'+copy.enableOnce+'</p>':'')+'<div class="details">'+
      (q.priceNano?fact(copy.unitPrice,amount(q.priceNano,state)):'')+
      (q.action==='list'?fact(format(copy.marketFee,{percent:number(q.feeBps/100)}),amount(q.feeNano,state))+fact(copy.sellerReceives,amount(q.sellerNetNano,state)):'')+
      fact(copy.signingAmount,amount(attached,state))+'</div><label class="consent"><input id="market-consent" type="checkbox" '+
      (t.consent?'checked ':'')+disabled+'><span>'+esc(format(copy.marketConsent,{action:title,part:partNumber(q.index),sum:amount(attached,state)}))+
      '</span></label>'+button('sign-market',copy.signOrder,!t.consent || state.busy?'disabled':'','primary')+button('close-market-form',copy.cancel,'','text-button');
  }
  if (t.edit) return note+listingForm(state);
  if (state.market.mine) return note+personalMarket(state);
  return note+(data.lots.length?'<ul class="lot-grid">'+data.lots.map(l=>lotCard(state,l)).join('')+'</ul>':data.open?'<p class="section-copy">'+copy.noListings+'</p>':'');
}
export function tradeActions(state, { api, render, runAction, loadMarket, refreshProfile, visible }) {
  const update = () => Promise.all([loadMarket(state.market.page),state.auth==='ready' && refreshProfile()]);
  function prepare(intent) {
    return runAction('market-quote', async () => {
      const t = state.trade;
      t.message = ''; t.consent = false; t.reconnect=false;
      if (!mayTrade(state, intent) || blocked(state, intent.action, intent.index)) { t.message=copy.quoteChanged; return; }
      try {
        let q;
        try { q=await api('market',intent); }
        catch (error) {
          if (intent.action!=='list' || error.code!=='market_enable_required') throw error;
          if (blocked(state,'enable',intent.index)) { t.message=copy.marketWaiting; return; }
          intent={action:'enable',index:intent.index};
          q=await api('market',intent);
        }
        if (!visible() || t!==state.trade) return;
        if (!valid(state, q) || intent.action !== q.action || intent.index !== q.index ||
            (intent.sequence != null && intent.sequence !== q.sequence) || (intent.priceNano != null && intent.priceNano !== q.priceNano)) throw new Error(copy.quoteChanged);
        if (q.action==='list' && hints(state).some(h=>h.index===q.index && h.action==='enable')) saveHint(state,keyFor(state),q.index,null);
        t.quote = q;
      } catch (e) {
        if (visible() && t===state.trade) t.message = e.message;
      }
    });
  }
  function lot(index) {
    const l = findLot(state,index);
    if (!l) return;
    const action = l.seller === state.profile?.wallet ? 'cancel' : 'buy';
    return prepare({ action, index, sequence: l.sequence, ...(action === 'buy' ? { priceNano: l.priceNano } : {}) });
  }
  function retry(index) {
    const t=inDelivery(state).find(item=>item.index===index);
    if (t) return prepare({action:'retry',index,sequence:t.sequence});
  }
  function listing() {
    const t = state.trade, price = toNano(t.price);
    if (!price) { t.message = copy.invalidPrice; render(); return; }
    return prepare({ action:'list', index:t.index, priceNano:price });
  }
  function sign() {
    return runAction('market-sign', async () => {
      const t = state.trade, q = t.quote, key = keyFor(state);
      const approved = () => visible() && t.consent && t.quote === q && valid(state, q) && !blocked(state, q.action, q.index) && key === keyFor(state);
      if (!approved()) return;
      try { await withSignatureLock(key + '.' + q.index, async () => {
        await update();
        if (!approved() || state.market.error) { t.consent = false; t.message = copy.quoteChanged; return; }
        const { signTransaction } = await import('./wallet.js');
        const outcome = await signTransaction(q.transaction, state.profile.wallet, state.telegramEntry, () => {
          if (!approved()) throw new Error(copy.quoteChanged);
          saveHint(state,key,q.index,{action:q.action,index:q.index,sequence:q.sequence,nextSequence:q.nextSequence,price:q.priceNano,until:q.transaction.validUntil});
        }, copy.reconnectMarket);
        t.consent = false;
        if (outcome === 'declined') { saveHint(state,key,q.index,null); t.message = copy.rewardDeclined; }
        else { t.quote = null; t.edit = q.action === 'enable'; t.message = ''; }
        await update();
      }); } catch (error) {
        t.consent=false;
        if (error.message!==copy.reconnectMarket) throw error;
        t.reconnect=true;t.message=copy.reconnectMarket;
      }
    });
  }
  return { update, lot, retry, listing, sign, validPrice:()=>Boolean(toNano(state.trade.price)) };
}
