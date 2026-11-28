import {Address} from '@ton/core';
import {createHash} from 'node:crypto';

export const nftRoot='https://durov.grampump.app/nft/';
export const editionCommitment=createHash('sha256').update(nftRoot+'governance-11/collection.json').digest('hex');
export const existingCollection='UQDjBxoE7cRpm_6BWCoc_efhAd1JnBstWvDbMmvwJ0718qxY';

export const primaryCollection='UQADFssmg8PdWB1Lg3NBQLZQaBW7HfW04dSobQuvBf9TT12_';
export const metadataRootFor=version=>version===5?nftRoot+'v5/':nftRoot;

export function checkEditionForSigning(settings) {
  if (settings.network!=='-239' || settings.giftCommitment!==editionCommitment) return;
  const expected={4:existingCollection,5:primaryCollection}[settings.contractVersion];
  if (!expected || !settings.partsCollection || !Address.parse(settings.partsCollection).equals(Address.parse(expected))) {
    throw Error('The collection address differs from the approved edition and contract version.');
  }
}
