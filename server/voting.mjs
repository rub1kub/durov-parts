import {isGiftRelease} from './config.mjs';
import { beginCell } from '@ton/core';
import { ownedParts } from './release-cache.mjs';
import { giftVotingAction,giftVotingPage,proposerParts } from './gift-voting.mjs';
import { fail } from './auth.mjs';
import { check } from './chain-data.mjs';
import { confirmedSnapshot,getUser,unix } from './store.mjs';
import { networkAddress } from './ton.mjs';
import { verifiedHead,verifiedPart,stale } from './verified-chain.mjs';
import { getter,governanceState,tvmAddress,tvmInt } from './governance-state.mjs';

export function votingPage(db,settings,user) {
  const snapshot=confirmedSnapshot(db,settings),g=snapshot?.governance;
  if (isGiftRelease(settings)) return giftVotingPage(db,snapshot,user);
  if ((settings.contractVersion??snapshot?.contractVersion)!==3 || !settings.partsCollectionCodeHash || !settings.itemCodeHash ||
      g?.version!==3 || snapshot.releaseIndexedAt<unix()-120)
    return {supported:false,indexedAt:snapshot?.releaseIndexedAt??null};
  const {keep,sell,custody,...summary}=g;
  const active=g.state==='open' && unix()>=g.openedAt && unix()<g.endsAt;
  const blocked=new Set([...keep,...sell,...custody]);
  const owned=user?.wallet && snapshot.indexedAt>=unix()-120?
    ownedParts(db,snapshot,user.wallet):[];
  return {supported:true,...summary,minProposerParts:proposerParts,canOpen:g.canOpen && owned.filter(x=>!custody.includes(x.idx)).length>=proposerParts,canVote:active,canFinish:g.state==='open' && unix()>=g.endsAt,
    eligibleIndices:active?owned.map(x=>x.idx).filter(i=>!blocked.has(i)):[],indexedAt:snapshot.releaseIndexedAt};
}
const unavailable=()=>fail('Voting is unavailable for this release or round.',409);
export async function votingAction(db,userId,input,settings,read) {
  if (isGiftRelease(settings)) return giftVotingAction(db,userId,input,settings,read);
  const page=votingPage(db,settings);
  if (!page.supported) unavailable();
  const user=getUser(db,userId),wallet=user.wallet;
  if (!wallet) fail('Connect and verify your wallet before requesting a quote.',409);
  const {action='cast',round,choice,indices}=input;
  if (!Number.isInteger(round) || round<1 || round>0xffffffff || !['open','finish','cast'].includes(action) ||
      Object.keys(input).some(k=>!(action==='cast'?['action','round','choice','indices']:['action','round']).includes(k)) ||
      (action==='cast' && (!['keep','sell'].includes(choice) || !Array.isArray(indices) || !indices.length || indices.length>4 ||
        !indices.every(i=>Number.isInteger(i) && i>=0 && i<1000) || new Set(indices).size!==indices.length))) fail('Invalid voting action.');
  const {head,collection}=await verifiedHead(db,settings,read),g=await governanceState(head,collection,read);
  const network=settings.network,messages=[];
  const add=(to,amount,cell)=>messages.push({address:networkAddress(to,network).toString({bounceable:true,testOnly:network==='-3'}),
    amount,payload:cell.endCell().toBoc().toString('base64')});
  let validUntil=unix()+300;
  if (action==='open') {
    if (!g.canOpen || round!==g.round+1 || !votingPage(db,settings,user).canOpen) unavailable();
    add(collection,'40000000',beginCell().storeUint(0x44500401,32).storeUint(round,32));
  } else if (action==='finish') {
    if (g.state!=='open' || round!==g.round || unix()<g.endsAt) unavailable();
    add(collection,'40000000',beginCell().storeUint(0x44500404,32).storeUint(round,32));
  } else {
    if (g.state!=='open' || round!==g.round || unix()<g.openedAt || unix()>=g.endsAt) unavailable();
    validUntil=Math.min(validUntil,g.endsAt-1);
    const excluded=new Set([...g.keep,...g.sell,...g.custody]);
    for (const index of indices) {
      if (excluded.has(index) || !db.prepare('SELECT 1 FROM referral_trades WHERE collection=? AND kind=0 AND idx=?').get(collection,index))
        fail('This NFT cannot vote in this round.',409);
      const part=await verifiedPart(settings,collection,index,read);
      if (part.owner!==wallet || part.custody) fail('This NFT cannot vote in this round.',409);
      const nft=await getter(read,part.address,'get_nft_data');
      check(nft.length===5 && tvmInt(nft[0])===-1n && tvmInt(nft[1])===BigInt(index) && tvmAddress(nft[2])===collection &&
        tvmAddress(nft[3])===wallet,'NFT owner getter differs from its verified state.');
      const vote=await getter(read,collection,'get_part_vote',[['num',String(round)],['num',String(index)]]);
      if (vote.length!==1 || tvmInt(vote[0])!==-1n) fail('This NFT cannot vote in this round.',409);
      add(part.address,'60000000',beginCell().storeUint(0x44500402,32).storeUint(round,32).storeBit(choice==='sell'));
    }
  }
  if (getUser(db,userId)?.wallet!==wallet) fail('Reconnect the wallet used for this quote.',409);
  if (validUntil<=unix()) unavailable();
  if (!votingPage(db,settings).supported) stale();
  return {action,round,choice:action==='cast'?choice:null,indices:action==='cast'?indices:[],weight:action==='cast'?indices.length:0,
    reserveNano:String(messages.reduce((n,m)=>n+BigInt(m.amount),0n)),transaction:{network,from:wallet,validUntil,messages}};
}
