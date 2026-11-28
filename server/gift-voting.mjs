import { beginCell } from '@ton/core';
import { ownedParts } from './release-cache.mjs';
import { fail } from './auth.mjs';
import { giftConfigured } from './config.mjs';
import { check,hash } from './chain-data.mjs';
import { giftGovernance,choices } from './gift-governance.mjs';
import { getter,tvmAddress,tvmInt } from './governance-state.mjs';
import { getUser,unix } from './store.mjs';
import { networkAddress } from './ton.mjs';
import { freshAccount,stale,verifiedHead,verifiedPart } from './verified-chain.mjs';

const unavailable=()=>fail('Voting is unavailable for this release or round.',409);
const ineligible=()=>fail('This NFT cannot vote in this round.',409);
const isIndex=i=>Number.isInteger(i) && i>=0 && i<1000;
export const proposerParts=11;

export function giftVotingPage(db,snapshot,user) {
  const g=snapshot?.governance,now=unix();
  if (g?.version!==4 || snapshot.releaseIndexedAt<now-120) return {supported:false,indexedAt:snapshot?.releaseIndexedAt??null};
  const {backing,voted,locked,...summary}=g;
  const owned=user?.wallet && snapshot.indexedAt>=now-120?
    ownedParts(db,snapshot,user.wallet).map(row=>row.idx):[];
  const custody=new Set(locked),cast=new Set(voted),free=owned.filter(i=>!custody.has(i));
  const open=g.canRequestRound && now>=g.nextOpenAt,active=g.state==='open' && now>g.openedAt && now<g.endsAt;
  const eligibleOpenIndices=open && free.length>=proposerParts?free:[],eligibleIndices=active?free.filter(i=>!cast.has(i)):[];
  return {supported:true,...summary,minProposerParts:proposerParts,canOpen:eligibleOpenIndices.length>0,eligibleOpenIndices,canVote:eligibleIndices.length>0,eligibleIndices,
    canFinish:g.state==='open' && now>=g.endsAt,indexedAt:snapshot.releaseIndexedAt};
}

async function ownedPart(db,settings,collection,index,wallet,read) {
  const issue=db.prepare('SELECT nonce,buyer FROM referral_trades WHERE collection=? AND kind=0 AND idx=?').get(collection,index);
  if (!issue) ineligible();
  const part=await verifiedPart(settings,collection,index,read);
  if (part.owner!==wallet || part.custody) ineligible();
  const nft=await getter(read,part.address,'get_nft_data');
  check(nft.length===5 && tvmInt(nft[0])===-1n && tvmInt(nft[1])===BigInt(index) && tvmAddress(nft[2])===collection &&
    tvmAddress(nft[3])===wallet,'NFT owner getter differs from its verified state.');
  // Tolk returns Unit? as buyer, orderId, confirmed and the optional struct tag.
  const unit=await getter(read,collection,'get_unit',[['num',String(index)]]);
  if (unit.length!==4 || tvmInt(unit[3])===0n || tvmInt(unit[2])!==-1n ||
      tvmInt(unit[1])!==BigInt(issue.nonce) || tvmAddress(unit[0])!==issue.buyer) ineligible();
  return part.address;
}

export async function giftVotingAction(db,userId,input,settings,read) {
  if (!giftConfigured(settings)) unavailable();
  const {action='cast',round,choice,index,indices}=input;
  const keys={open:['action','round','index'],cast:['action','round','choice','indices'],finish:['action','round']};
  if (!Object.hasOwn(keys,action) || !Number.isInteger(round) || round<1 || round>0xffffffff ||
      Object.keys(input).some(k=>!keys[action].includes(k)) || (action==='open' && !isIndex(index)) ||
      (action==='cast' && (!choices.includes(choice) || !Array.isArray(indices) || !indices.length || indices.length>4 ||
        !indices.every(isIndex) || new Set(indices).size!==indices.length))) fail('Invalid voting action.');
  const wallet=getUser(db,userId)?.wallet;
  if (!wallet) fail('Connect and verify your wallet before requesting a quote.',409);
  const {head,collection,snapshot}=await verifiedHead(db,settings,read),g=await giftGovernance(db,head,settings,collection,read);
  let proof=[];
  if (action==='open') {
    const eligible=giftVotingPage(db,{...snapshot,governance:g},{wallet}).eligibleOpenIndices;
    if (!eligible?.includes(index)) ineligible();
    proof=[index,...eligible.filter(i=>i!==index).slice(0,proposerParts-1)].sort((a,b)=>a-b);
    // Pilot code is immutable. Recheck its remaining holders before quoting the original request.
    if (settings.network==='-3') {
      const rest=proof.filter(i=>i!==index);
      for (let start=0;start<rest.length;start+=3) {
        const parts=await Promise.all(rest.slice(start,start+3).map(i=>verifiedPart(settings,collection,i,read)));
        if (parts.some(part=>part.owner!==wallet || part.custody)) ineligible();
      }
    }
  }
  const group=action==='open' && settings.network==='-239';
  const targets=action==='open'?[group?proof[0]:index]:action==='cast'?indices:[];
  let validUntil=unix()+300;
  if (action==='open' && (!g.canRequestRound || round!==g.round+1 || unix()<g.nextOpenAt)) unavailable();
  if (action==='cast') {
    if (g.state!=='open' || round!==g.round || unix()<=g.openedAt || unix()>=g.endsAt) unavailable();
    validUntil=Math.min(validUntil,g.endsAt-1);
  }
  if (action==='finish' && (g.state!=='open' || round!==g.round || unix()<g.endsAt)) unavailable();
  const messages=[],network=settings.network;
  const add=(to,amount,payload)=>messages.push({address:networkAddress(to,network).toString({bounceable:true,testOnly:network==='-3'}),
    amount,payload:payload.endCell().toBoc().toString('base64')});
  for (const i of targets) {
    if (g.locked.includes(i) || (action==='cast' && g.voted.includes(i))) ineligible();
    const address=await ownedPart(db,settings,collection,i,wallet,read);
    const data=beginCell().storeUint(group?0x44500515:action==='open'?0x44500510:0x44500512,32).storeUint(round,32);
    if (group) {
      const parts=beginCell();
      for (const id of proof) parts.storeUint(id,16);
      data.storeRef(parts.endCell());
    }
    if (action==='cast') {
      const vote=await getter(read,collection,'get_part_vote',[['num',String(round)],['num',String(i)]]);
      if (vote.length!==1 || tvmInt(vote[0])!==-1n) ineligible();
      data.storeUint(choices.indexOf(choice),2);
    }
    add(address,group?'160000000':'60000000',data);
  }
  if (action==='finish') add(collection,'40000000',beginCell().storeUint(0x44500514,32).storeUint(round,32));
  if (getUser(db,userId)?.wallet!==wallet) fail('Reconnect the wallet used for this quote.',409);
  if (hash((await freshAccount(read,collection)).last_transaction_id.hash)!==head.hash) stale();
  if (validUntil<=unix()) unavailable();
  return {action,round,choice:action==='cast'?choice:null,...(action==='open'?{index}:{}),indices:action==='open'?proof:targets,weight:action==='cast'?targets.length:0,
    reserveNano:String(messages.reduce((n,m)=>n+BigInt(m.amount),0n)),transaction:{network,from:wallet,validUntil,messages}};
}
