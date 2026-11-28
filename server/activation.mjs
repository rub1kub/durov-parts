import {randomUUID} from 'node:crypto';
import {existsSync,linkSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {activationRequests,activationStep,editionCommitment,prepare,verify,checkLegacyAtCutover} from '../chain/mainnet/release.mjs';
import {fail} from './auth.mjs';
import {ownerPricing} from './owner-price.mjs';
import {loadRelease} from './config.mjs';
import {networkAddress} from './ton.mjs';

const wallet=value=>value&&networkAddress(value,'-239').toRawString();
const readJson=file=>JSON.parse(readFileSync(file,'utf8'));
const terms=['primaryPriceNano','primaryFeeBps','secondaryFeeBps','settlementFeeBps','referralShareBps'];
const roles={custodian:'treasury',registrar:'feeWallet'};

function saveOnce(file,document) {
  const temporary=file+'.'+randomUUID();
  writeFileSync(temporary,JSON.stringify(document)+'\n',{flag:'wx',mode:0o600});
  try{linkSync(temporary,file);return true;}catch(e){if(e.code!=='EEXIST')throw e;return false;}
  finally{unlinkSync(temporary);}
}

export const activationStateDir=(offer,base)=>base && offer.contractVersion===5?join(base,'v5'):base;

export function restoredActivation(offer,base) {
  const dir=activationStateDir(offer,base);
  if(!dir || !offer.walletActivation || offer.network!=='-239' || offer.partsCollection) return offer;
  const file=join(dir,'verified.json');
  if(!existsSync(file))return offer;
  const pinned=loadRelease(file),enrolment=readJson(join(dir,'gift.json'));
  if((offer.contractVersion===5 && pinned.giftCommitment!==(offer.giftCommitment??editionCommitment)) ||
     pinned.contractVersion!==offer.contractVersion || pinned.giftCommitment!==enrolment.giftCommitment || terms.some(k=>pinned[k]!==offer[k]) ||
     Object.entries(roles).some(([role,key])=>wallet(pinned[role])!==wallet(offer[key]) || wallet(pinned[key])!==wallet(offer[key]))) {
    throw Error('The saved activation belongs to different release terms.');
  }
  return {...pinned,walletActivation:true};
}

export function createActivation(offer,base,read,referrals=null) {
  const dir=activationStateDir(offer,base);
  if(!offer.walletActivation || offer.network!=='-239' || !dir)return null;
  const giftFile=join(dir,'gift.json'),verified=join(dir,'verified.json');
  const sessions=new Map();
  const prices=offer.contractVersion===5 && offer.partsCollection?ownerPricing(offer,read):null;
  function roleOf(value) {
    return value && Object.keys(roles).find(role=>wallet(offer[roles[role]])===wallet(value));
  }
  function prove(session,address) {
    const role=roleOf(address);
    if(role)sessions.set(role,{session,until:Date.now()+30*60*1000});
  }
  function loadGift(){return existsSync(giftFile)?readJson(giftFile):null;}
  function planFor(gift) {
    if (offer.contractVersion===5 && gift.giftCommitment!==(offer.giftCommitment??editionCommitment)) throw Error('Unexpected edition commitment.');
    return prepare({...offer,custodian:offer.treasury,registrar:offer.feeWallet,giftCommitment:gift.giftCommitment ?? ''});
  }
  async function stage(plan) {
    try{return await activationStep(plan,read);}catch{fail('Mainnet is updating.',503);}
  }
  let checking;
  async function finalize() {
    if(offer.partsCollection || existsSync(verified))return true;
    const gift=loadGift();
    if(!gift)return false;
    const plan=planFor(gift);
    if(await activationStep(plan,read)!=='verify')return false;
    const approved=await verify(plan,read);
    saveOnce(verified,approved);
    restoredActivation(offer,base);
    return true;
  }
  function refresh() {
    if(!checking)checking=finalize().finally(()=>{checking=undefined;});
    return checking;
  }
  async function handle(session,user,body) {
    const role=roleOf(user?.wallet),proof=sessions.get(role);
    if(!role || !proof || proof.session!==session.hash || proof.until<=Date.now()) fail('Connect the designated signing wallet again.',403);
    const action=body.action;
    if(!['status','enroll','sign','sign-referrals','admin-status','set-price'].includes(action))fail('Unknown activation action.');
    const result={role,complete:false,priceNano:offer.primaryPriceNano,primaryFeeBps:offer.primaryFeeBps,
      secondaryFeeBps:offer.secondaryFeeBps,settlementFeeBps:offer.settlementFeeBps,referralShareBps:offer.referralShareBps};
    if(action==='admin-status'){
      if(role!=='custodian')fail('Only the treasury can change the price.',403);
      if(!prices)fail('The collection is not active yet.',409);
      return {role,step:'complete',collection:offer.partsCollection,...await prices(action)};
    }
    if(action==='set-price'){
      if(role!=='custodian' || !prices)fail('Only the treasury can change the price.',403);
      return prices(action,body);
    }
    if(action==='status' && prices){
      const pricing=await prices(action);
      result.priceNano=pricing.priceNano;
      if(role==='custodian' && pricing.primaryPricing) result.primaryPricing=pricing.primaryPricing;
    }
    if(action==='sign-referrals'){
      if(role!=='registrar' || !offer.partsCollection || !referrals)fail('Only the registrar can confirm referrals.',403);
      return {...result,step:'referrals',complete:true,collection:offer.partsCollection,...await referrals.quote(body.capacity,body.batchId)};
    }
    if(offer.partsCollection || existsSync(verified)){
      const batch=role==='registrar' && offer.partsCollection && referrals && action==='status'?await referrals.preview(body.capacity):null;
      const inFlight=role==='registrar' && offer.partsCollection && referrals && action==='status'?referrals.pending():0;
      const step=batch?'referrals':inFlight?'referral-wait':'complete';
      return {...result,complete:true,step,collection:offer.partsCollection??null,referrals:batch||null};
    }
    // Earlier owner pages used enroll before signing. They can request the same plan as status.
    if(action==='enroll' && role!=='custodian')fail('Access denied.',403);
    let gift=loadGift();
    if(!gift){
      mkdirSync(dir,{recursive:true,mode:0o700});
      saveOnce(giftFile,{giftCommitment:offer.giftCommitment??editionCommitment});
      gift=readJson(giftFile);
    }
    const plan=planFor(gift);
    result.collection=plan.settings.partsCollection;
    result.step=await stage(plan);
    if(action==='sign'){
      const request=activationRequests(plan).find(x=>x.action===result.step && x.role===role);
      if(!request || result.step!==body.step)fail('Refresh the current signature step.',409);
      await checkLegacyAtCutover(plan,read);
      result.transaction=request.transaction;
    }
    return result;
  }
  async function wait(signal,onReady) {
    if(offer.partsCollection)return;
    while(!signal.aborted){
      try{if(await refresh()){if(!signal.aborted)onReady();return;}}catch{ /* Retry the same pinned release when TON has caught up. */ }
      try{await delay(15000,undefined,{signal,ref:false});}catch{if(signal.aborted)return;}
    }
  }
  return {prove,handle,wait,refresh};
}
