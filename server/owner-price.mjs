import {deploymentState,ledgerBalances} from './chain-data.mjs';
import {freshAccount} from './verified-chain.mjs';
import {networkAddress} from './ton.mjs';
import {primaryPriceRequest} from './primary-pricing.mjs';
import {fail} from './auth.mjs';

export function ownerPricing(settings,read) {
  const address=settings.partsCollection,account=networkAddress(address,settings.network).toRawString();
  return async (action,body={})=>{
    const head=deploymentState(await freshAccount(read,account),settings,settings.partsCollectionCodeHash);
    if (!head?.pinnedFromInit || !head.pricing) fail('Mainnet is updating.',503);
    const open=head.phase===1 && head.next<1000 && head.custodianReady && head.registrarReady;
    if (action==='status' || action==='admin-status') {
      const priceNano=String(head.price);
      const result={priceNano,...(open && {primaryPricing:{address,revision:head.pricing.revision,unitPriceNano:priceNano}})};
      if (action==='admin-status') {
        const treasury=networkAddress(settings.treasury,settings.network).toRawString();
        result.sales={issued:head.sold,remaining:1000-head.next,pending:head.next-head.sold,
          treasuryCreditNano:ledgerBalances(head.ledger)[treasury]??'0'};
      }
      return result;
    }
    if (!open) fail('Primary sales are closed.',409);
    if (body.revision!==head.pricing.revision) fail('The price changed. Refresh before signing.',409);
    try {return {transaction:primaryPriceRequest(settings,head.pricing,body.price,body.revision,Math.floor(Date.now()/1000))};}
    catch(error){fail(error.message,400);}
  };
}
