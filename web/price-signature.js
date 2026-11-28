import {walletAddress} from './address.js';

// SetPrimaryPrice is a single ordinary cell. Rebuild this one wallet message from
// the visible price, including its coin length and TON's trailing padding bit.
function pricePayload(revision,validUntil,nano) {
  const uint32=n=>n.toString(16).padStart(8,'0');
  let coins=nano.toString(16);
  if (coins.length%2) coins='0'+coins;
  const size=coins.length/2;
  const body='44500601'+uint32(revision)+uint32(validUntil)+size.toString(16)+coins+'8';
  const bytes=body.length/2;
  const byte=n=>n.toString(16).padStart(2,'0');
  const boc='b5ee9c720101010100'+byte(bytes+2)+'0000'+byte(2*bytes-1)+body;
  return btoa(String.fromCharCode(...boc.match(/../g).map(pair=>parseInt(pair,16))));
}

export function matchesPriceChange(tx, wallet, collection, revision, nano, now=Math.floor(Date.now()/1000)) {
  const signer=walletAddress(wallet),destination=walletAddress(collection);
  const msg=tx?.messages?.[0];
  return Boolean(signer && destination && tx?.network==='-239' && walletAddress(tx.from)===signer &&
    Array.isArray(tx.messages) && tx.messages.length===1 && msg && walletAddress(msg.address)===destination &&
    msg.amount==='40000000' && !msg.stateInit && Number.isInteger(tx.validUntil) &&
    tx.validUntil>now && tx.validUntil<=Math.min(now+330,0xffffffff) &&
    Number.isInteger(revision) && revision>=0 && revision<0xffffffff && typeof nano==='bigint' && nano>0n &&
    msg.payload===pricePayload(revision,tx.validUntil,nano));
}
