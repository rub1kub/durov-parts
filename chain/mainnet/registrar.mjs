#!/usr/bin/env node
// Non-custodial bridge for a registrar wallet. A wallet/HSM signs only a locally reconstructed binding request.
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { bindingMessage } from '../../server/manual-referrals.mjs';
import {attribution} from '../../server/chain-data.mjs';
import { deploymentState } from '../../server/chain-data.mjs';
import { loadRelease, giftConfigured } from '../../server/config.mjs';
import { networkAddress, releaseReader } from '../../server/ton.mjs';

const address=value=>networkAddress(value,'-239');
async function run() {
  let bytes=0;const blocks=[];
  for await (const block of process.stdin) {bytes+=block.length;if(bytes>4096)throw Error('Invalid input.');blocks.push(block);}
  const req=JSON.parse(Buffer.concat(blocks).toString());
  const settings=loadRelease(process.env.MAINNET_REGISTRAR_PLAN);
  if(req.network!=='-239' || !giftConfigured(settings) || settings.network!=='-239' || !address(req.collection).equals(address(settings.partsCollection))) throw Error('Wrong mainnet release.');
  const destination=address(req.collection), buyer=address(req.buyer), ref=address(req.referrer);
  if(buyer.equals(ref)||buyer.equals(destination)||ref.equals(destination))throw Error('Invalid account roles.');
  const read=releaseReader('-239');
  async function bound() {
    const response=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(destination.toRawString()));
    const head=response.ok && deploymentState(response.result,settings,settings.partsCollectionCodeHash);
    if(!head || (head.phase!==1 || !head.custodianReady || !head.registrarReady) || head.asOf<Date.now()/1000-120)throw Error('Registry is not ready.');
    const existing=attribution(head.book,buyer.toRawString());
    if(existing!==undefined && existing!==ref.toRawString())throw Error('Conflicting attribution.');
    return existing===ref.toRawString();
  }
  if(await bound()) return;
  const {id,message}=bindingMessage(req.collection,req.buyer,req.referrer);
  const request={id,transaction:{network:'-239',from:address(settings.registrar).toRawString(),validUntil:Math.floor(Date.now()/1000)+300,
    messages:[message]}};
  const command=process.env.MAINNET_REGISTRAR_SIGNER;
  if(command) {
    if(!isAbsolute(command))throw Error('Use an absolute path for the registrar signer.');
    await new Promise((ok,bad)=>{
      const child=spawn(command,[],{shell:false,stdio:['pipe','ignore','ignore'],timeout:95000});
      child.stdin.on('error',()=>{});child.once('error',bad);
      child.once('close',code=>code===0?ok():bad(Error('Registrar signature pending.')));
      child.stdin.end(JSON.stringify(request)+'\n');
    });
    // A successful send is not yet a recorded binding. Give both on-chain hops time to settle.
    for (let i=0;i<10;i++) {
      if (await bound()) return;
      await delay(2000);
    }
  } else {
    const dir=process.env.MAINNET_REGISTRAR_STATE;
    if(!dir || !isAbsolute(dir))throw Error('Configure the registrar wallet or request directory.');
    await mkdir(dir,{recursive:true,mode:0o700});
    const { messages, network, from }=request.transaction;
    try {await writeFile(join(dir,id+'.json'),JSON.stringify({id,network,from,messages},null,2)+'\n',{flag:'wx',mode:0o600});}
    catch(e){if(e.code!=='EEXIST')throw e;}
  }
  if(!await bound())throw Error('Awaiting registrar confirmation.');
}
try {await run();} catch(e){console.error(e.message);process.exitCode=1;}
