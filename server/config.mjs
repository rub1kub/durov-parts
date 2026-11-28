import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {checkEditionForSigning,metadataRootFor} from './issued-edition.mjs';
import { networkAddress, networkId } from './ton.mjs';

export const root=fileURLToPath(new URL('../',import.meta.url));
export const isGiftRelease = settings => [4,5].includes(settings.contractVersion);
export function loadRelease(path=process.env.RELEASE_CONFIG || resolve(root,'config/release.json')) {
  const settings=JSON.parse(readFileSync(resolve(path),'utf8'));
  settings.network=networkId(settings.network);
  if (settings.contractVersion!=null && ![2,3,4,5].includes(settings.contractVersion)) throw Error('Unsupported release contract version.');
  if (settings.contractVersion===5 && (settings.network!=='-239' || settings.primaryPriceNano!=='3490000000')) throw Error('Invalid initial V5 terms.');
  if (!settings.botUsername) settings.botUsername=JSON.parse(readFileSync(resolve(root,'config/release.json'),'utf8')).botUsername;
  for (const key of ['partsCollectionCodeHash','itemCodeHash','depositTxHash','giftCommitment']) {
    if (settings[key]!=null) {
      if (!/^[a-f0-9]{64}$/i.test(settings[key])) throw Error('Invalid release hash for '+key);
      settings[key]=settings[key].toLowerCase();
    }
  }
  const address=value=>networkAddress(value,settings.network);
  if (address(settings.treasury).equals(address(settings.feeWallet))) throw Error('Settlement wallets must be distinct.');
  for (const key of ['treasury','feeWallet','original','originalCollection','partsCollection','registrar','custodian']) {
    if (settings[key]!=null) address(settings[key]);
  }
  if (isGiftRelease(settings) && (!giftModel(settings) || settings.giftCommitment==='0'.repeat(64) ||
      (settings.custodian && settings.registrar && address(settings.custodian).equals(address(settings.registrar))))) {
    throw Error('Invalid gift custody configuration.');
  }
  if (isGiftRelease(settings) && settings.network==='-239' && !giftOwnershipConfigured(settings) &&
      ['partsCollection','custodian','giftCommitment'].some(key=>settings[key]!=null)) throw Error('Use an unbound preview or pin both mainnet ownership receipts.');
  if (settings.network==='-239' && isGiftRelease(settings) && settings.partsCollection) {
    checkEditionForSigning(settings);
    if (settings.metadataBase!==metadataRootFor(settings.contractVersion)) throw Error('Wrong mainnet collection metadata URL.');
    for (const [field,contract] of [['partsCollectionCodeHash','NftCollection'],['itemCodeHash','NftItem']]) {
      const compiled=JSON.parse(readFileSync(resolve(root,contract==='NftCollection' && settings.contractVersion===5?'chain/v5/build':'chain/mainnet/build',contract+'.json'),'utf8'));
      if (settings[field]!==compiled.hash.toLowerCase()) throw Error('The mainnet contract differs from the reviewed build.');
    }
  }
  if (isGiftRelease(settings) && settings.proof!=null) {
    for (const k of ['custodianReady','registrarReady','executionReport','proceedsDeposit']) {
      if (settings.proof[k]!=null && !/^[a-f0-9]{64}$/.test(settings.proof[k].txHash)) throw Error('Invalid gift registry receipt.');
    }
  }
  return settings;
}
function giftModel(s) {
  return s.custodyModel==='telegram-gift' && s.exitPolicy==='holder-vote-telegram' && s.original==null && s.originalCollection==null;
}
function giftPins(s) {
  return isGiftRelease(s) && giftModel(s) && !!s.partsCollection && !!s.custodian && !!s.registrar &&
    [s.partsCollectionCodeHash,s.itemCodeHash,s.giftCommitment].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)) &&
    s.giftCommitment!=='0'.repeat(64);
}
export function giftConfigured(s) {
  if (!giftOwnershipConfigured(s)) return false;
  if (s.network==='-3') return true;
  const bps = n=>Number.isInteger(n) && n>=0 && n<=10000;
  return typeof s.primaryPriceNano==='string' && /^[1-9]\d{0,35}$/.test(s.primaryPriceNano) &&
    bps(s.primaryFeeBps) && bps(s.secondaryFeeBps) && bps(s.settlementFeeBps) &&
    s.settlementFeeBps<10000 && s.referralShareBps===8000;
}
export function giftOwnershipConfigured(s) {
  if (s.network==='-3') return giftPins(s);
  const proof=s.proof;
  return s.network==='-239' && giftPins(s) && proof?.network===s.network &&
    [proof.custodianReady,proof.registrarReady].every(r=>r && /^[a-f0-9]{64}$/.test(r.txHash)) &&
    proof.custodianReady.txHash!==proof.registrarReady.txHash;
}
export function releaseBase(settings,base=process.env.APP_BASE || '') {
  base=base.replace(/\/$/,'');
  if (base!==(networkId(settings.network)==='-3'?'/test':'')) throw Error('APP_BASE does not match the release network.');
  return base;
}
export function dataDirectory(settings) {
  return process.env.DATA_DIR || resolve(root,settings.network==='-3'?'var/test-data':'var/data');
}
