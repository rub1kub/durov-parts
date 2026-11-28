import { Dictionary } from '@ton/core';
import { check,hash,partAddress,raw,uint } from './chain-data.mjs';
import { getter,tvmInt } from './governance-state.mjs';

export const choices=['keep','sell','upgrade_sell'];
export const giftStates=['idle','open','no_majority','keep','sell','upgrade_sell'];
const phases=['awaiting_readiness','trading','awaiting_custodian_report','awaiting_proceeds','settled'];
const CONFIRM=0x44500501,ATTEST=0x44500502,OPEN=0x44500511,VOTE=0x44500513,FINISH=0x44500514,REPORT=0x44500520,FUND=0x44500521;
const read256=s=>s.loadUintBig(256).toString(16).padStart(64,'0');
const row=(db,collection,kind,round=0,idx=-1)=>db.prepare('SELECT * FROM gift_events WHERE collection=? AND kind=? AND round=? AND idx=?').get(collection,kind,round,idx);
const canApprove=counts=>counts.findIndex(n=>n>=501);
const uint16=Dictionary.Keys.Uint(16);

export function recordGiftMessage(db,tx,op,s,settings,collection,itemCode) {
  if (![CONFIRM,ATTEST,OPEN,VOTE,FINISH,REPORT,FUND].includes(op)) return;
  const msg=tx.in_msg,from=raw(msg.source,settings.network);
  check(msg.bounced===false && raw(msg.destination,settings.network)===collection,'Wrong gift message destination.');
  let round=0,idx=-1,choice=null,actor=from,commitment=null,gross=null,cost=null,amount=null,kind;
  if (op===CONFIRM || op===ATTEST) {
    kind=op===CONFIRM?'confirm':'attest';commitment=read256(s);
    check(from===raw(op===CONFIRM?settings.custodian:settings.registrar,settings.network) && commitment===settings.giftCommitment,'Unpinned gift attestation.');
  } else {
    round=s.loadUint(32);check(round>0,'Invalid gift round.');
    if (op===OPEN || op===VOTE) {
      const index=s.loadUint(16);
      check(index<1000 && itemCode && from===partAddress(collection,index,itemCode) &&
        db.prepare('SELECT 1 FROM referral_trades WHERE collection=? AND kind=0 AND idx=?').get(collection,index),'Unconfirmed gift voting NFT.');
      kind=op===OPEN?'open':'vote';
      if (op===VOTE) { idx=index;choice=s.loadUint(2);check(choice<3,'Unknown gift choice.'); }
      actor=raw(s.loadAddress().toRawString());
      const issued=s.loadUint(32);
      check(actor!==collection && issued<=tx.now,'Invalid gift NFT acknowledgement.');
      if (op===OPEN) {
        const previous=row(db,collection,'finish',round-1);
        check(tx.now-issued<=300 && (round===1 || previous && previous.choice<=0 && issued>=previous.at+86400),'Invalid gift round opening.');
      } else {
        const open=row(db,collection,'open',round);
        check(open && issued>open.at && tx.now<open.at+604800,'Vote outside the confirmed round.');
      }
    } else if (op===FINISH) {
      kind='finish';
      const opened=row(db,collection,'open',round);
      check(opened && tx.now>=opened.at+604800,'Gift vote finished early.');
      const counts=voteCounts(db,collection,round);
      choice=canApprove(counts);
    } else {
      check(from===raw(settings.custodian,settings.network),'Wrong gift execution reporter.');
      const closed=row(db,collection,'finish',round);
      check(closed && [1,2].includes(closed.choice),'No confirmed sale resolution.');
      if (op===REPORT) {
        kind='report';choice=s.loadUint(2);gross=String(s.loadCoins());cost=String(s.loadCoins());commitment=read256(s);
        check(commitment!=='0'.repeat(64) && choice===closed.choice && BigInt(gross)>BigInt(cost) && (choice===2 || cost==='0'),'Invalid external sale report.');
      } else {
        kind='fund';amount=String(s.loadCoins());commitment=read256(s);
        const report=row(db,collection,'report',round);
        check(report && report.commitment===commitment && BigInt(amount)===BigInt(report.gross)-BigInt(report.cost) &&
          uint(msg.value,120)>=BigInt(amount)+40000000n,'Unfunded gift sale.');
      }
    }
  }
  s.endParse();
  if (op!==OPEN && op!==VOTE) check(uint(msg.value,120)>=40000000n,'Underfunded gift message.');
  const previous=row(db,collection,kind,round,idx);
  if (previous) {
    check(previous.choice===choice && previous.commitment===commitment && previous.gross===gross && previous.cost===cost &&
      previous.amount===amount,'Conflicting gift event.');
    if (op!==CONFIRM && op!==ATTEST) return;
  }
  db.prepare(`INSERT INTO gift_events(collection,kind,round,idx,choice,actor,commitment,gross,cost,amount,at,tx_hash)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(collection,kind,round,idx,choice,actor,commitment,gross,cost,amount,tx.now,hash(tx.hash));
}

function voteCounts(db,collection,round) {
  const counts=[0,0,0];
  for (const r of db.prepare("SELECT choice,COUNT(*) AS n FROM gift_events WHERE collection=? AND kind='vote' AND round=? GROUP BY choice").all(collection,round)) counts[r.choice]=r.n;
  return counts;
}

export async function giftGovernance(db,head,settings,collection,read) {
  const get=async method=>(await getter(read,collection,method)).map(tvmInt);
  const g=await get('get_gift_governance'),x=await get('get_gift_execution');
  check(g.length===12 && g[0]===4n && x.length===16,'Unknown gift governance ABI.');
  const [version,round,state,openedAt,endsAt,nextOpenAt,keepVotes,sellVotes,upgradeSellVotes,threshold,total]=g.slice(0,11).map(Number);
  const [phase,cr,ar,executionRound,decision,reportedAt,fundedAt]=x.slice(0,7).map(Number);
  const [gross,upgradeCost,expected,deposit,fee,distributable,perPart,redeemed,evidence]=x.slice(7);
  check(giftStates[state] && phases[phase] && head.phase===phase && threshold===501 && total===1000 &&
    [cr,ar].every(v=>v===0||v===-1) && [0n,-1n].includes(g[11]) &&
    [round,openedAt,endsAt,nextOpenAt,executionRound,reportedAt,fundedAt].every(v=>Number.isSafeInteger(v) && v>=0 && v<=0xffffffff) &&
    x.slice(7,15).every(v=>v>=0n) && evidence>=0n && evidence<1n<<256n,'Invalid gift status.');
  const exchange=head.exchange.beginParse(),lots=exchange.loadDict(uint16,Dictionary.Values.Cell());
  const ballot=exchange.loadRef().beginParse(),exec=exchange.loadRef().beginParse();exchange.endParse();
  const ballotFields=[32,8,32,32,32,16,16,16].map(bits=>ballot.loadUintBig(bits));
  const votes=ballot.loadDict(uint16,Dictionary.Values.Uint(2));ballot.endParse();
  const executionFields=[exec.loadUintBig(32),exec.loadIntBig(8),exec.loadUintBig(32),exec.loadUintBig(32)];
  const claimed=exec.loadUintBig(16),digest=exec.loadUintBig(256),money=exec.loadRef().beginParse();exec.endParse();
  const amounts=Array.from({length:7},()=>money.loadCoins());money.endParse();
  check(ballotFields.every((v,i)=>v===g[i+1]) && executionFields.every((v,i)=>v===x[i+3]) &&
    amounts.every((v,i)=>v===x[i+7]) && claimed===redeemed && digest===evidence,'Gift getters differ from pinned storage.');
  const attestation=(kind,label)=>{
    const pin=settings.proof?.[label]?.txHash;
    if (!pin) return row(db,collection,kind);
    return db.prepare('SELECT * FROM gift_events WHERE collection=? AND kind=? AND tx_hash=?').get(collection,kind,pin);
  };
  const custodian=attestation('confirm','custodianReady'),registrar=attestation('attest','registrarReady');
  check(Boolean(cr)===head.custodianReady && Boolean(ar)===head.registrarReady && Boolean(cr)===Boolean(custodian) && Boolean(ar)===Boolean(registrar) &&
    (!custodian || custodian.commitment===settings.giftCommitment) && (!registrar || registrar.commitment===settings.giftCommitment) &&
    (phase!==0)===(!!custodian && !!registrar),'Missing gift custody evidence.');
  const counts=voteCounts(db,collection,round),open=row(db,collection,'open',round),closed=row(db,collection,'finish',round);
  check(counts.every((v,i)=>v===[keepVotes,sellVotes,upgradeSellVotes][i]) && counts.reduce((n,v)=>n+v,0)<=head.sold &&
    (round===0?state===0 && !openedAt && !endsAt:open && openedAt===open.at && endsAt===openedAt+604800) &&
    (state<2?!closed:closed && state===closed.choice+3),'Unverified gift ballot.');
  const canRequestRound=g[11]===-1n;
  check((state===2 || state===3 ? nextOpenAt===closed.at+86400 : nextOpenAt===0) &&
    (!canRequestRound || (phase===1 && head.sold>=(settings.network==='-239'?11:1) && [0,2,3].includes(state) && head.asOf+30>=nextOpenAt)),
    'Unexpected gift opening authority.');
  const report=row(db,collection,'report',executionRound),fund=row(db,collection,'fund',executionRound);
  check((!settings.proof?.executionReport || settings.proof.executionReport.txHash===report?.tx_hash) &&
    (!settings.proof?.proceedsDeposit || settings.proof.proceedsDeposit.txHash===fund?.tx_hash),'Gift proceeds differ from registry receipts.');
  const evidenceHash=evidence===0n?null:evidence.toString(16).padStart(64,'0');
  check(redeemed<=BigInt(head.sold) && (closed?executionRound===round && decision===closed.choice:executionRound===0 && decision===-1) &&
    ((phase>=2)===([4,5].includes(state))) &&
    (phase>=3?report && report.choice===decision && report.at===reportedAt && report.commitment===evidenceHash &&
      report.gross===String(gross) && report.cost===String(upgradeCost) && expected===gross-upgradeCost:
      !report && !reportedAt && gross===0n && upgradeCost===0n && expected===0n && evidence===0n) &&
    (phase===4?fund && fund.at===fundedAt && fund.amount===String(deposit) && deposit===expected &&
      fee===deposit*BigInt(head.settlementBps)/10000n && distributable===deposit-fee && perPart===distributable/1000n:
      !fund && !fundedAt && deposit===0n && fee===0n && distributable===0n && perPart===0n && redeemed===0n),'Unverified gift execution.');
  const custody={custodian:raw(settings.custodian,settings.network),giftCommitment:settings.giftCommitment,custodianReady:!!cr,
    registrarReady:!!ar,custodianTxHash:custodian?.tx_hash??null,registrarTxHash:registrar?.tx_hash??null};
  const execution={phase:phases[phase],round:executionRound,choice:choices[decision]??null,reportedAt,fundedAt,evidenceHash,
    grossNano:String(gross),upgradeCostNano:String(upgradeCost),expectedDepositNano:String(expected),depositedNano:String(deposit),
    platformFeeNano:String(fee),distributableNano:String(distributable),perPartNano:String(perPart),redeemed:Number(redeemed),
    reportTxHash:report?.tx_hash??null,fundingTxHash:fund?.tx_hash??null};
  const last=db.prepare("SELECT * FROM gift_events WHERE collection=? AND kind='finish' ORDER BY round DESC LIMIT 1").get(collection);
  const lastDecision=last?{round:last.round,outcome:choices[last.choice]??'no_majority',closedAt:last.at,txHash:last.tx_hash}:null;
  const recorded=db.prepare("SELECT idx,choice FROM gift_events WHERE collection=? AND kind='vote' AND round=? ORDER BY idx").all(collection,round);
  check(recorded.length===votes.size && recorded.every(r=>votes.get(r.idx)===r.choice),'Gift vote receipts differ from storage.');
  const voted=recorded.map(r=>r.idx),locked=[];
  let redeemedLots=0;
  for (const [index,lot] of lots) {
    const s=lot.beginParse();s.loadUintBig(64);s.loadAddress();s.loadCoins();const lotState=s.loadUint(8);
    check(index<1000 && lotState<=4,'Invalid gift lot.');
    if (lotState!==3) locked.push(index);
    if (lotState===4) redeemedLots++;
  }
  check(BigInt(redeemedLots)===redeemed,'Redeemed gift parts disagree with the exchange.');
  return {version,round,state:giftStates[state],openedAt,endsAt,nextOpenAt,keepVotes,sellVotes,upgradeSellVotes,threshold,total,
    canRequestRound,execution,lastDecision,backing:custody,voted,locked};
}
