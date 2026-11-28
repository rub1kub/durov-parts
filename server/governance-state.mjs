import { Cell,Dictionary } from '@ton/core';
import { check } from './chain-data.mjs';

export function tvmInt(entry) {
  check(entry?.[0]==='num' && typeof entry[1]==='string' && /^-?(?:0x[0-9a-f]+|\d+)$/i.test(entry[1]),'Invalid getter integer.');
  const value=entry[1];return value.startsWith('-')?-BigInt(value.slice(1)):BigInt(value);
}
export async function getter(read,address,method,stack=[]) {
  const r=await read('/api/v2/runGetMethod',{method:'POST',body:{address,method,stack}});
  check(r?.ok && r.result?.exit_code===0 && Array.isArray(r.result.stack),'Unverified contract getter.');
  return r.result.stack;
}
export function tvmAddress(entry) {
  check(['slice','cell'].includes(entry?.[0]) && typeof entry[1]?.bytes==='string','Invalid getter address.');
  return Cell.fromBase64(entry[1].bytes).beginParse().loadAddress().toRawString();
}
export function hasBallot(exchange) {
  const s=exchange.beginParse();s.loadMaybeRef();s.loadRef();
  return s.remainingBits===0 && s.remainingRefs===1;
}
export async function governanceState(head,collection,read) {
  const ex=head.exchange.beginParse();
  const lots=ex.loadDict(Dictionary.Keys.Uint(16),Dictionary.Values.Cell());ex.loadRef();
  const b=ex.loadRef().beginParse();ex.endParse();
  const round=b.loadUint(32),state=b.loadUint(8),openedAt=b.loadUint(32),endsAt=b.loadUint(32);
  const keepVotes=b.loadUint(16),sellVotes=b.loadUint(16),votes=b.loadDict(Dictionary.Keys.Uint(16),Dictionary.Values.Bool());b.endParse();
  const keep=[],sell=[],custody=[];
  for (const [index,yes] of votes) {
    check(index<1000,'Unknown voting NFT.');(yes?sell:keep).push(index);
  }
  for (const [index,lot] of lots) {
    const s=lot.beginParse();s.loadUintBig(64);s.loadAddress();s.loadCoins();if (s.loadUint(8)!==3) custody.push(index);
  }
  check(state<=3 && keep.length===keepVotes && sell.length===sellVotes && votes.size<=head.sold &&
    (round===0?state===0 && !openedAt && !endsAt && !votes.size:state>0 && openedAt>0 && endsAt===openedAt+604800) &&
    (state!==3 || sellVotes>=501) && (state!==2 || sellVotes<501),'Invalid ballot state.');
  const stack=(await getter(read,collection,'get_governance')).map(tvmInt);
  const fixed=[3,round,state,openedAt,endsAt,keepVotes,sellVotes,501,1000];
  check(stack.length===11 && fixed.every((n,i)=>BigInt(n)===stack[i]) &&
    [0n,-1n].includes(stack[9]) && [0n,-1n].includes(stack[10]),'Governance getter and storage differ.');
  const canOpen=stack[9]===-1n,canStartAuction=stack[10]===-1n;
  const mature=head.sold===1000 || (head.sold>=501 && head.asOf>=head.endsAt);
  check((!round || (head.sold>=501 && openedAt<=head.asOf && (state===1 || head.asOf>=endsAt))) &&
    canOpen===(head.phase===1 && (state===0 || state===2) && mature) && canStartAuction===(head.phase===1 && state===3 && head.sold===head.next),'Invalid governance permission.');
  return {version:3,round,state:['idle','open','keep','sell_approved'][state],openedAt,endsAt,keepVotes,sellVotes,
    threshold:501,total:1000,canOpen,canStartAuction,keep,sell,custody};
}
