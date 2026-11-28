import { expectedNetwork } from './environment.js';
import { copy } from './i18n.js';

export const isNano = value => typeof value === 'string' && /^\d+$/.test(value);

export function signableTransaction(tx, wallet) {
  return !!(tx?.network === expectedNetwork && wallet && tx.from === wallet &&
    Number.isSafeInteger(tx.validUntil) && tx.validUntil > Date.now() / 1000 &&
    Array.isArray(tx.messages) && tx.messages.length && tx.messages.every(message =>
      typeof message.address === 'string' && message.address && isNano(message.amount) && BigInt(message.amount) > 0n &&
      typeof message.payload === 'string' && message.payload));
}

export async function withSignatureLock(key, work) {
  if (!navigator.locks) return work();
  return navigator.locks.request('dp.sign.' + expectedNetwork + '.' + key, { ifAvailable: true }, lock => {
    if (!lock) throw new Error(copy.busyElsewhere);
    return work();
  });
}
