// Public release preparation and read-only verification. All outbound transfers are signed in the owner's wallet.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Address, beginCell, Cell, initialGiftState, storeStateInit } from '../testnet/v4/layout.mjs';
import { loadRelease } from '../../server/config.mjs';
import { bodyOf, hash } from '../../server/chain-data.mjs';
import { openStore, confirmedSnapshot } from '../../server/store.mjs';
import { releaseScanner } from '../../server/indexing.mjs';
import { releaseReader } from '../../server/ton.mjs';

import {metadataRootFor,existingCollection,editionCommitment,checkEditionForSigning} from '../../server/issued-edition.mjs';
export {editionCommitment,checkEditionForSigning};
const checkedJson = path => JSON.parse(readFileSync(path, 'utf8'));
const check = (condition, message) => { if (!condition) throw new Error(message); };
const publicAddress = a => a.toString({ bounceable: false, testOnly: false, urlSafe: true });
const cellB64 = cell => cell.toBoc().toString('base64');

function roleAddress(value) {
  check(typeof value === 'string', 'Supply both public role addresses and both payout wallets.');
  if (!Address.isRaw(value)) check(!Address.parseFriendly(value).isTestOnly, 'A mainnet wallet is required.');
  const address = Address.parse(value);
  check(address.workChain === 0 && !address.hash.equals(Buffer.alloc(32)), 'Expected a basechain wallet.');
  return address;
}

function artifact(name,version) {
  const dir=version===5 && name==='NftCollection'?'../v5/build/':'./build/';
  const built = checkedJson(new URL(dir + name + '.json', import.meta.url));
  const cell = Cell.fromBase64(built.code_boc64);
  check(cell.hash().toString('hex') === built.hash.toLowerCase(), 'Invalid compiled ' + name);
  return cell;
}

export function prepare(profile) {
  check(profile.network === '-239' && profile.testOnly !== true, 'Use a TON mainnet profile.');
  const version=profile.contractVersion??4;
  check(version===4 || version===5,'Unsupported mainnet release.');
  if (version===5) check(profile.primaryPriceNano==='3490000000','V5 opens at 3.49 TON.');
  const amt = profile.primaryPriceNano;
  check(typeof amt === 'string' && /^[1-9]\d{0,35}$/.test(amt) && BigInt(amt) < (1n << 120n), 'Set primaryPriceNano in nanoton.');
  for (const field of ['primaryFeeBps','secondaryFeeBps','settlementFeeBps']) {
    const n = profile[field];
    check(Number.isInteger(n) && n >= 0 && n <= (field === 'settlementFeeBps' ? 9999 : 10000), 'Set ' + field + ' in basis points.');
  }
  check(profile.referralShareBps === 8000, 'The contract awards referrers 80% of the collected fee.');
  const referenceHash = typeof profile.giftReference === 'string' && profile.giftReference.trim() ?
    createHash('sha256').update(profile.giftReference).digest('hex') : null;
  const identifier = profile.giftCommitment ?? referenceHash ?? editionCommitment;
  check(typeof identifier === 'string' && /^[a-f0-9]{64}$/i.test(identifier) && !/^0+$/.test(identifier), 'Invalid release identifier.');
  const giftCommitment = identifier.toLowerCase();
  check(!referenceHash || referenceHash === giftCommitment, 'The supplied identifiers refer to different releases.');
  const wallets = { custodian: roleAddress(profile.custodian), registrar: roleAddress(profile.registrar),
    treasury: roleAddress(profile.treasury), fees: roleAddress(profile.feeWallet) };
  check(!wallets.custodian.equals(wallets.registrar) && !wallets.treasury.equals(wallets.fees), 'The two custody roles and the two payout wallets must be distinct.');
  const primaryEndsAt = profile.primaryEndsAt ?? 0;
  check(Number.isInteger(primaryEndsAt) && primaryEndsAt >= 0 && primaryEndsAt <= 0xffffffff, 'Invalid primary reference time.');
  const code = {release: artifact('NftCollection',version), item: artifact('NftItem',version)};
  const metadataBase=metadataRootFor(version);
  const layout = initialGiftState({wallets, giftCommitment, network:-239, unitPrice:BigInt(amt),
    primaryFeeBps:profile.primaryFeeBps, secondaryFeeBps:profile.secondaryFeeBps, settlementFeeBps:profile.settlementFeeBps,
    primaryEndsAt, metadataBase, code});
  const settings = {name:'Durov Parts',network:'-239',contractVersion:version,version:'durov-parts-mainnet-v'+version,domain:'durov.grampump.app',
    botUsername:'durovparts_app',ticker:'TON',limit:1000,custodyModel:'telegram-gift',exitPolicy:'holder-vote-telegram',
    original:null,originalCollection:null,giftCommitment,partsCollection:publicAddress(layout.release),
    partsCollectionCodeHash:code.release.hash().toString('hex'),itemCodeHash:code.item.hash().toString('hex'),itemCodeBoc:cellB64(code.item),
    custodian:publicAddress(wallets.custodian),registrar:publicAddress(wallets.registrar),treasury:publicAddress(wallets.treasury),feeWallet:publicAddress(wallets.fees),
    primaryPriceNano:amt,primaryFeeBps:profile.primaryFeeBps,secondaryFeeBps:profile.secondaryFeeBps,settlementFeeBps:profile.settlementFeeBps,
    referralShareBps:8000,primaryEndsAt,metadataBase};
  return {settings,layout,wallets};
}

export function activationRequests(plan) {
  checkEditionForSigning(plan.settings);
  const {settings,layout,wallets} = plan;
  const dst = layout.release.toString({bounceable:true,testOnly:false});
  const message = (action,role,tx) => ({action,role,transaction:{network:'-239',from:wallets[role].toRawString(),
    validUntil:Math.floor(Date.now()/1000)+900,messages:[tx]}});
  const call = op => cellB64(beginCell().storeUint(op,32).storeUint(BigInt('0x'+settings.giftCommitment),256).endCell());
  return [
    message('deploy','custodian',{address:publicAddress(layout.release),amount:'180000000',stateInit:cellB64(beginCell().store(storeStateInit(layout.init)).endCell())}),
    message('confirm','custodian',{address:dst,amount:'40000000',payload:call(0x44500501)}),
    message('attest','registrar',{address:dst,amount:'40000000',payload:call(0x44500502)}),
  ];
}

// Before the owner signs the replacement release, verify there are no existing allocations to reconcile.
export async function checkLegacyAtCutover(plan,read=releaseReader('-239')) {
  if (plan.settings.contractVersion!==5 || plan.settings.giftCommitment!==editionCommitment) return;
  const original=prepare({...plan.settings,contractVersion:4,primaryPriceNano:'4200000000'});
  check(original.layout.release.equals(Address.parse(existingCollection)),'Unexpected previous collection.');
  const answer=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(original.layout.release.toRawString()));
  const info=answer?.result;
  check(answer?.ok && info?.state==='active' && Number.isSafeInteger(info.sync_utime) &&
    Math.abs(Date.now()/1000-info.sync_utime)<=120 && Cell.fromBase64(info.code).equals(original.layout.init.code),'Previous collection state is unavailable.');
  const s=Cell.fromBase64(info.data).beginParse();
  check(s.loadUint(8)===4,'Unexpected previous collection state.');
  s.skip(10);
  const allocated=s.loadUint(16),confirmed=s.loadUint(16);
  check(s.loadRef().equals(original.layout.config),'Unexpected previous collection terms.');
  check(allocated===0 && confirmed===0,'The previous collection has allocated NFTs. Review existing holders before activating the new edition.');
  return {allocated,confirmed};
}

// An operator can sign the next step before the independent receipts required by the sales index exist.
export async function activationStep(plan,read=releaseReader('-239')) {
  const {settings,layout}=plan;
  checkEditionForSigning(settings);
  const {last}=await read('/api/v3/masterchainInfo');
  check(String(last?.global_id)==='-239','TON provider is not serving mainnet.');
  const answer=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(layout.release.toRawString()));
  const info=answer?.result,now=Math.floor(Date.now()/1000);
  check(answer?.ok && Number.isSafeInteger(info?.sync_utime) && Math.abs(now-info.sync_utime)<=120,'Mainnet is updating.');
  if (['uninitialized','uninit','nonexist'].includes(info.state)) return 'deploy';
  check(info.state==='active' && Cell.fromBase64(info.code).hash().toString('hex')===settings.partsCollectionCodeHash,'Unexpected collection state.');
  let data=Cell.fromBase64(info.data).beginParse();
  const tag=data.loadUint(8);
  check(tag===0 || tag===settings.contractVersion,'Unknown collection version.');
  if (tag===0) {
    check(data.loadRef().equals(layout.config),'Unexpected initial terms.');
    return 'confirm';
  }
  if (tag===5) {
    const inner=data.loadRef();data.loadRef();data.endParse();data=inner.beginParse();
    check(data.loadUint(8)===4,'Unknown gift state.');
  }
  const phase=data.loadUint(8),custodian=data.loadBoolean(),registrar=data.loadBoolean();
  data.skip(32);
  check(data.loadRef().equals(layout.config) && (phase!==0)===(custodian && registrar),'Unexpected release terms.');
  return !custodian?'confirm':!registrar?'attest':'verify';
}

export async function verify(plan, read=releaseReader('-239')) {
  const {settings,layout}=plan, account=layout.release.toRawString();
  checkEditionForSigning(settings);
  const {last}=await read('/api/v3/masterchainInfo');
  check(String(last?.global_id)==='-239','TON provider is not serving mainnet.');
  const current=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(account));
  check(current?.ok && current.result?.state==='active' && Cell.fromBase64(current.result.code).hash().toString('hex')===settings.partsCollectionCodeHash,
    'The expected collection is not deployed on mainnet.');
  const roles=new Map([[0x44500501,['custodianReady',settings.custodian]],[0x44500502,['registrarReady',settings.registrar]]]);
  const proof={network:'-239'},head=BigInt(current.result.last_transaction_id.lt);
  let after=0n;
  while (after<head && (!proof.custodianReady || !proof.registrarReady)) {
    const q=new URLSearchParams({account,start_lt:String(after+1n),end_lt:String(head),sort:'asc',limit:'100'});
    const {transactions}=await read('/api/v3/transactions?'+q);
    check(Array.isArray(transactions) && transactions.length,'Archive has not indexed the collection.');
    for(const tx of transactions) {
      const lt=BigInt(tx.lt);check(lt>after && lt<=head,'Invalid archive sequence.');after=lt;
      const msg=tx.in_msg;
      if (!Number.isInteger(tx.mc_block_seqno) || tx.mc_block_seqno<=0 || tx.description?.aborted!==false ||
          !tx.description.compute_ph?.success || !tx.description.action?.success || msg?.bounced!==false || !msg.source || !msg.message_content?.body) continue;
      const body=bodyOf(msg);if(body.remainingBits!==288 || body.remainingRefs) continue;
      const role=roles.get(body.loadUint(32));if(!role || proof[role[0]]) continue;
      if(Address.parse(tx.account).equals(layout.release) && Address.parse(msg.destination).equals(layout.release) &&
          Address.parse(msg.source).equals(Address.parse(role[1])) && body.loadUintBig(256)===BigInt('0x'+settings.giftCommitment)) proof[role[0]]={txHash:hash(tx.hash)};
    }
  }
  check(proof.custodianReady && proof.registrarReady,'Waiting for both custody signatures on mainnet.');
  await checkLegacyAtCutover(plan,read);
  const pinned={...settings,proof},dir=mkdtempSync(join(tmpdir(),'durov-activation-')),db=openStore(dir,'-239');
  try {
    const scan=releaseScanner(db,pinned,process.cwd(),read);
    const result=await scan();
    check(result.status==='indexed' && result.holdings==='current' && ['primary','secondary'].includes(confirmedSnapshot(db,pinned)?.phase),
      'The ledger has not confirmed an open mainnet sale.');
    return pinned;
  } finally {db.close();rmSync(dir,{recursive:true,force:true});}
}

async function run() {
  const [action,input,destination]=process.argv.slice(2);
  check(input && (action==='status' || (['prepare','verify'].includes(action) && destination)),
    'Use status INPUT.json or prepare|verify INPUT.json NEW_OUTPUT.json');
  const profile=checkedJson(input);
  const plan=prepare(profile.walletActivation?{...profile,custodian:profile.custodian??profile.treasury,registrar:profile.registrar??profile.feeWallet}:profile);
  // The unauthenticated public reader is shared. Space out the CLI's sequential archive reads.
  const rpc=releaseReader('-239');
  let nextRead=0;
  const read=async(path,options)=>{
    if (!process.env.TONCENTER_API_KEY) {
      const slot=Math.max(Date.now(),nextRead);
      nextRead=slot+1500;
      if (slot>Date.now()) await delay(slot-Date.now());
    }
    return rpc(path,options);
  };
  if (action==='status') {
    const step=await activationStep(plan,read);
    const previous=step==='verify'?undefined:await checkLegacyAtCutover(plan,read);
    console.log(JSON.stringify({network:plan.settings.network,collection:plan.settings.partsCollection,step,
      initialPriceNano:plan.settings.primaryPriceNano,previous},null,2));
    return;
  }
  if (action==='prepare') await checkLegacyAtCutover(plan,read);
  const document=action==='prepare'?{settings:plan.settings,requests:activationRequests(plan)}:await verify(plan,read);
  writeFileSync(destination,JSON.stringify(document,null,2)+'\n',{flag:'wx',mode:0o600});
  if(action==='verify') loadRelease(destination);
  console.log(action==='prepare'?'Three unsigned mainnet requests prepared.':'Mainnet deployment and both custody receipts verified.');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {await run();} catch(error) {console.error(error.message);process.exitCode=1;}
}
