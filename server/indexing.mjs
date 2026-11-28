import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Cell } from '@ton/core';
import { hash } from './chain-data.mjs';
import {isGiftRelease, giftOwnershipConfigured } from './config.mjs';
import { syncReferralIndex } from './reward-indexer.mjs';
import { releaseReader, toncenter } from './ton.mjs';

export const configured=settings=>isGiftRelease(settings)?giftOwnershipConfigured(settings):Boolean(settings.original && settings.originalCollection && settings.partsCollection);

export function itemCodeFor(settings,root) {
  const item=settings.itemCodeBoc?{code_boc64:settings.itemCodeBoc,hash:settings.itemCodeHash}:
    JSON.parse(readFileSync(resolve(root,isGiftRelease(settings) ? (settings.network==='-239'?'chain/mainnet':'chain/v4')+'/build/NftItem.json' : 'chain/build/NftItem.json'),'utf8'));
  const code=Cell.fromBase64(item.code_boc64);
  if (code.hash().toString('hex')!==hash(item.hash) || (settings.itemCodeHash && hash(settings.itemCodeHash)!==hash(item.hash))) {
    throw Error('NFT item artifact does not match its release pin.');
  }
  return code;
}
export function releaseScanner(db,settings,root,read=releaseReader(settings.network)) {
  let pins;
  return async () => {
    if (!configured(settings)) return {status:'prelaunch'};
    if (!pins) {
      // Release pins come from the reviewed build, independently of the provider.
      const artifact=name=>JSON.parse(readFileSync(resolve(root,'chain/build/'+name+'.json'),'utf8'));
      const codeHash=settings.partsCollectionCodeHash??artifact('NftCollection').hash;
      pins={codeHash,itemCode:itemCodeFor(settings,root)};
    }
    return syncReferralIndex(db,settings,{...pins,read});
  };
}

export async function monitorRelease(db,settings,root,signal,onHoldings) {
  if (!configured(settings)) return;
  const read=(path,options)=>toncenter(path,{...options,network:settings.network,signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])});
  const scan=releaseScanner(db,settings,root,read);
  let last;
  while (!signal.aborted) {
    let status;
    try {
      const result=await scan();
      if (result.holdings==='current') onHoldings?.();
      status=result.status==='indexed' ? 'indexed / holdings '+result.holdings : result.status;
    } catch (error) {
      if (signal.aborted) return;
      status=error.status===503?'provider unavailable':error.code==='ENOENT'?'release artifacts missing':'chain evidence rejected';
    }
    if (status!==last) console.info('Durov Parts index:',status);
    last=status;
    try { await delay(30000,undefined,{signal,ref:false}); } catch (error) { if (!signal.aborted) throw error; }
  }
}
