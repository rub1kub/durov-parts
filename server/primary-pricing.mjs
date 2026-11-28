import {beginCell} from '@ton/core';
import {networkAddress} from './ton.mjs';
import {priceNanoFromInput} from './price-input.mjs';

const check=(ok,message)=>{if(!ok) throw Error(message);};

export function primaryPriceRequest(settings,current,price,expectedRevision,now) {
  check(settings.contractVersion===5 && settings.network==='-239' && settings.treasury && settings.partsCollection,'Expected a collection with treasury-controlled pricing.');
  check(Number.isInteger(expectedRevision) && expectedRevision>=0 && expectedRevision<0xffffffff &&
    expectedRevision===current.revision,'The current price has changed. Refresh before signing.');
  const unitPrice=priceNanoFromInput(price);
  check(unitPrice!==null,'Enter the TON price with at most two decimals.');
  check(unitPrice>0n && unitPrice!==current.unitPrice,'Enter a different positive price.');
  const validUntil=now+300;
  const payload=beginCell().storeUint(0x44500601,32).storeUint(expectedRevision,32).storeUint(validUntil,32).storeCoins(unitPrice).endCell();
  return {network:settings.network,from:networkAddress(settings.treasury,settings.network).toRawString(),validUntil,
    messages:[{address:networkAddress(settings.partsCollection,settings.network).toString({bounceable:true}),
      amount:'40000000',payload:payload.toBoc({idx:false,crc32:false}).toString('base64')}]};
}
