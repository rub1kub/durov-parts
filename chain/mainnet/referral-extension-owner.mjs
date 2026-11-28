import { beginCell, internal, SendMode, storeOutList, toNano } from '@ton/core';
import { signVerify } from '@ton/crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { giftConfigured, loadRelease } from '../../server/config.mjs';
import { releaseReader } from '../../server/ton.mjs';
import { externalBoc, readAccount, readWalletState, referralExtension } from './referral-extension.mjs';

export function walletPermission(extension, wallet, validUntil, funding, remove=false) {
  const outgoing=funding===0n ? null : beginCell().store(storeOutList([{
    type:'sendMsg',
    mode:SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
    outMsg:internal({to:extension.address,value:funding,bounce:false,init:extension.init}),
  }])).endCell();
  return beginCell().storeUint(0x7369676e,32).storeInt(wallet.walletId,32)
    .storeUint(validUntil,32).storeUint(wallet.seqno,32).storeMaybeRef(outgoing)
    .storeBit(true).storeUint(remove?3:2,8).storeAddress(extension.address).endCell();
}

async function main() {
  const [action,key,fundingArg,seqnoArg,untilArg,signatureArg,...extra]=process.argv.slice(2);
  if (!['prepare','submit','prepare-remove','submit-remove'].includes(action) ||
      !/^[0-9a-f]{64}$/i.test(key??'') || extra.length) throw Error('Invalid registrar enrollment command.');
  const remove=action.endsWith('-remove');
  if (!/^\d{1,3}(?:\.\d{1,9})?$/.test(fundingArg??'')) throw Error('Specify funding in TON.');
  const funding=toNano(fundingArg);
  if (remove ? funding!==0n : funding<85000000n) throw Error('Unexpected referral budget.');
  const settings=loadRelease(process.env.MAINNET_REGISTRAR_PLAN);
  if (!giftConfigured(settings)) throw Error('The mainnet release is not pinned.');
  const extension=referralExtension(settings,Buffer.from(key,'hex'));
  const read=releaseReader('-239');
  const account=await readAccount(read,extension.wallet);
  const wallet=readWalletState(account,extension);
  if (!wallet.signatureEnabled || (remove?!wallet.installed:wallet.installed)) throw Error('The wallet extension state does not match the request.');
  const now=Math.floor(Date.now()/1000);
  if (action.startsWith('prepare')) {
    if (seqnoArg!=null || BigInt(account.balance)<funding+10000000n) throw Error('Invalid request or insufficient balance for the proposed funding.');
    const validUntil=now+600;
    const payload=walletPermission(extension,wallet,validUntil,funding,remove);
    const link=new URL('tonsign://v1/');
    link.searchParams.set('network','ton');
    link.searchParams.set('tn','mainnet');
    link.searchParams.set('v','v5r1');
    link.searchParams.set('pk',wallet.publicKey.toString('hex'));
    link.searchParams.set('body',payload.toBoc().toString('hex'));
    link.searchParams.set('seqno',String(wallet.seqno));
    console.log(JSON.stringify({
      operation:remove?'remove-extension':'install-extension',
      wallet:extension.wallet.toString({bounceable:false}),extension:extension.address.toString({bounceable:false}),
      fundingTon:fundingArg,seqno:wallet.seqno,validUntil,signerLink:link.href,
    }));
    return;
  }
  const validUntil=Number(untilArg);
  if (!/^\d+$/.test(seqnoArg??'') || Number(seqnoArg)!==wallet.seqno ||
      !Number.isSafeInteger(validUntil) || validUntil<=now || validUntil>now+600 ||
      !/^[0-9a-f]{128}$/i.test(signatureArg??'')) throw Error('The signature request expired or was replaced.');
  const payload=walletPermission(extension,wallet,validUntil,funding,remove);
  const signature=Buffer.from(signatureArg,'hex');
  if (!signVerify(payload.hash(),signature,wallet.publicKey)) throw Error('The signature does not approve this exact wallet operation.');
  const body=beginCell().storeSlice(payload.beginParse()).storeBuffer(signature).endCell();
  const reply=await read('/api/v2/sendBoc',{method:'POST',body:{boc:externalBoc(extension.wallet,body)}});
  if (!reply?.ok) throw Error('The owner-signed wallet message was not submitted.');
  console.log(JSON.stringify({submitted:true,operation:remove?'remove-extension':'install-extension'}));
}

if (process.argv[1] && process.argv[1]!=='-' && import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href) {
  try { await main(); }
  catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
