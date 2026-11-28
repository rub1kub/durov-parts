import { createHash, createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { Cell, loadStateInit } from '@ton/core';
import { WalletContractV1R1,WalletContractV1R2,WalletContractV1R3,WalletContractV2R1,WalletContractV2R2,WalletContractV3R1,WalletContractV3R2,WalletContractV4,WalletContractV5Beta,WalletContractV5R1 } from '@ton/ton';
import { networkAddress, networkId, toncenter } from './ton.mjs';

export const sha = data => createHash('sha256').update(data).digest();
export function fail(message, status=400) { throw Object.assign(new Error(message),{status}); }
export function equal(a,b) {return typeof a==='string' && typeof b==='string' && timingSafeEqual(sha(a),sha(b));}
export function telegramIdentity(raw, token, now=Math.floor(Date.now()/1000)) {
  if (!token || typeof raw!=='string' || raw.length>16384) fail('Open the app in Telegram.',401);
  const params=new URLSearchParams(raw), hash=params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/.test(hash) || new Set(params.keys()).size!==params.size) fail('Invalid Telegram sign-in data.',401);
  params.delete('hash');params.sort();
  const check=[...params].map(([k,v])=>`${k}=${v}`).join('\n');
  const key=createHmac('sha256','WebAppData').update(token).digest();
  const expected=createHmac('sha256',key).update(check).digest('hex');
  const date=Number(params.get('auth_date'));
  if (!equal(hash,expected) || !Number.isSafeInteger(date) || date<now-3600 || date>now+60) fail('Reopen the app in Telegram to sign in again.',401);
  let user;try {user=JSON.parse(params.get('user'));} catch {fail('Invalid Telegram sign-in data.',401);}
  if(!Number.isSafeInteger(user?.id)||user.id<=0) fail('Sign in with a personal Telegram account.',401);
  let photoUrl = null;
  if (typeof user.photo_url === 'string' && user.photo_url.length <= 2048) {
    try {
      const url = new URL(user.photo_url);
      if (url.protocol === 'https:' && !url.username && !url.password) photoUrl = url.href;
    } catch { /* An optional photo does not affect a signed identity. */ }
  }
  return {id:user.id,name:String(user.first_name||'').slice(0,80),start:params.get('start_param'),photoUrl,languageCode:user.language_code};
}
// V4 R1 uses the same fixed-key data layout as the SDK's V4 R2.
const wallets=new Map([['64dd54805522c5be8a9db59cea0105ccf0d08786ca79beb8cb79e880a8d7322d',64]]);
for(const [ctor,offset] of [[WalletContractV1R1,32],[WalletContractV1R2,32],[WalletContractV1R3,32],[WalletContractV2R1,32],[WalletContractV2R2,32],[WalletContractV3R1,64],[WalletContractV3R2,64],[WalletContractV4,64],[WalletContractV5Beta,113],[WalletContractV5R1,65]]) {
  const wallet=ctor.create({workchain:0,publicKey:Buffer.alloc(32)});wallets.set(wallet.init.code.hash().toString('hex'),offset);
}
// TON Connect's reviewed WalletTg trampoline. Its signing key can rotate.
const walletTgCodeHash = '9149ae51c1e4689710cebf7830297b16acfbadb363a920a537893e7ffeeca768';
export async function walletIdentity(input, challenge, domain, resolveKey, now=Math.floor(Date.now()/1000), network='-239') {
  const {account,proof}=input || {};
  if(!account || account.chain!==networkId(network)) fail(network==='-3'?'Select TON testnet in your wallet.':'Select TON mainnet in your wallet.');
  const time = typeof proof?.timestamp === 'string' && /^[0-9]{1,12}$/.test(proof.timestamp)
    ? Number(proof.timestamp) : proof?.timestamp;
  if(!proof || !challenge || proof.payload!==challenge || proof.domain?.value!==domain || proof.domain.lengthBytes!==Buffer.byteLength(domain) || !Number.isSafeInteger(time) || time<now-300 || time>now+30) fail('Reconnect your wallet and confirm the request again.');
  if(typeof account.walletStateInit!=='string'||account.walletStateInit.length>24000 || typeof proof.signature!=='string' || !/^[A-Za-z0-9+/]{86}==$/.test(proof.signature)) fail('Invalid wallet proof.');
  let address, codeHash, key;
  try {
    address=networkAddress(account.address,network);
    const state=Cell.fromBase64(account.walletStateInit);
    const slice=state.beginParse();
    const init=loadStateInit(slice);
    slice.endParse();
    if(!init.code || !init.data || !state.hash().equals(address.hash)) throw Error();
    codeHash=init.code.hash().toString('hex');
    const offset=wallets.get(codeHash);
    if(offset!==undefined){const s=init.data.beginParse();s.skip(offset);key=s.loadBuffer(32);}
  } catch {fail('The wallet address does not match its initial state.');}
  if (!key) {
    if (codeHash !== walletTgCodeHash) fail('This wallet type is not supported yet.',422);
    key = await resolveKey(address.toRawString());
  }
  if(!Buffer.isBuffer(key)||key.length!==32) fail('Could not verify the wallet key.');
  if (account.publicKey !== undefined && (typeof account.publicKey !== 'string' || account.publicKey.toLowerCase() !== key.toString('hex'))) fail('The wallet public key does not match.');
  const wc=Buffer.alloc(4),len=Buffer.alloc(4),ts=Buffer.alloc(8);wc.writeInt32BE(address.workChain);len.writeUInt32LE(Buffer.byteLength(domain));ts.writeBigUInt64LE(BigInt(time));
  const inner=sha(Buffer.concat([Buffer.from('ton-proof-item-v2/'),wc,address.hash,len,Buffer.from(domain),ts,Buffer.from(challenge)]));
  const digest=sha(Buffer.concat([Buffer.from([255,255]),Buffer.from('ton-connect'),inner]));
  const pub=createPublicKey({format:'der',type:'spki',key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),key])});
  if(!verify(null,digest,pub,Buffer.from(proof.signature,'base64'))) fail('The wallet signature is invalid.');
  return address.toRawString();
}
export async function providerKey(address, {network='-239', fetchImpl, signal=AbortSignal.timeout(6000)} = {}) {
  const state = await toncenter('/api/v2/getAddressInformation?address=' + encodeURIComponent(address), { network, fetchImpl, signal });
  if (!state?.ok) fail('Wallet state is temporarily unavailable.',503);
  let liveCode;
  if (state.result?.state === 'active' && typeof state.result.code === 'string') {
    try { liveCode = Cell.fromBase64(state.result.code).hash().toString('hex'); } catch { /* invalid provider data */ }
  }
  if (liveCode !== walletTgCodeHash) fail('Could not verify the active wallet contract.',422);
  const j = await toncenter('/api/v2/runGetMethod', { method:'POST', network, fetchImpl, signal, body:{address,method:'get_public_key',stack:[]} });
  const val=j?.result?.stack?.[0];
  if(!j?.ok||j.result?.exit_code!==0||val?.[0]!=='num'||typeof val[1]!=='string'||!/^0x[0-9a-f]{1,64}$/i.test(val[1])) fail('The wallet key is currently unavailable.',422);
  return Buffer.from(val[1].slice(2).padStart(64,'0'),'hex');
}
