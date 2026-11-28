import { setTimeout as delay } from 'node:timers/promises';
import { Address } from '@ton/core';

export function networkId(value) {
  if (String(value)==='-239' || String(value)==='-3') return String(value);
  throw Error('Unsupported TON network.');
}
export function networkAddress(value,network) {
  network=networkId(network);
  if (typeof value !== 'string') throw Error('Enter a TON address.');
  if (/^0:[0-9a-f]{64}$/i.test(value)) return Address.parseRaw(value);
  if (Address.isFriendly(value)) {
    const { address, isTestOnly } = Address.parseFriendly(value);
    if ((!isTestOnly || network==='-3') && address.workChain === 0) return address;
  }
  throw Error('Invalid TON address for the release network.');
}
export const mainnetAddress=value=>networkAddress(value,'-239');
export const releaseReader=network=>(path,options)=>toncenter(path,{...options,network});

let nextPublicTestnetRead=0;
// Limit the entire operation, including the public RPC's rate limit and its response body.
export async function toncenter(path, { network='-239', signal, method = 'GET', body, fetchImpl = fetch } = {}) {
  if (!path.startsWith('/api/')) throw Error('Invalid TON Center path.');
  const headers = {};
  const testnet=networkId(network)==='-3';
  const apiKey=testnet ? process.env.TONCENTER_TESTNET_API_KEY : process.env.TONCENTER_API_KEY;
  if (apiKey) headers['X-API-Key']=apiKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    const deadline=signal??AbortSignal.timeout(6000);
    const request=async()=>{
      if (testnet && !apiKey && fetchImpl===fetch) {
        const now=Date.now(),slot=Math.max(now,nextPublicTestnetRead);
        if (slot-now>4200) throw Error('Public testnet reader is busy.');
        nextPublicTestnetRead=slot+1400;
        if (slot>now) await delay(slot-now,undefined,{signal:deadline});
      }
      return fetchImpl((testnet?'https://testnet.toncenter.com':'https://toncenter.com')+path,
        {method,headers,body:JSON.stringify(body),signal:deadline,redirect:'error'});
    };
    let res=await request();
    const retries=testnet && !apiKey?2:1;
    for (let i=0;i<retries && res.status===429 && (method==='GET' || path==='/api/v2/runGetMethod');i++) {
      const header=res.headers.get('retry-after');
      const date=header?Date.parse(header):NaN;
      const wait=header!=null && /^\d+(\.\d+)?$/.test(header)?Number(header)*1000:
        Number.isFinite(date)?Math.max(0,date-Date.now()):(i===0?1400:2200);
      if (wait>5000) throw Error();
      await res.body?.cancel();
      await delay(Math.max(50,wait),undefined,{signal:deadline});
      res=await request();
    }
    if (!res.ok) throw Error();
    return await res.json();
  } catch {
    throw Object.assign(new Error('TON is temporarily unavailable. Please try again.'), { status: 503 });
  }
}
