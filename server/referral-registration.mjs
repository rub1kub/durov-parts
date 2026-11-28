import { spawn } from 'node:child_process';
import { isAbsolute,join } from 'node:path';
import { fail } from './auth.mjs';
import { attribution,deploymentState } from './chain-data.mjs';
import { networkAddress } from './ton.mjs';
import { getUser, transact, unix } from './store.mjs';
import { giftConfigured } from './config.mjs';
import { activationStateDir } from './activation.mjs';

const pending='Referral registration is being confirmed. Retry the quote shortly.';
const conflict='This wallet has another referral attribution.';
const signerTimeout=210000;

function commandFor(network) {
  if (network==='-239') return process.env.MAINNET_REGISTRAR_COMMAND;
  if (network==='-3') return process.env.TESTNET_REGISTRAR_COMMAND;
}
// Each network has its own registrar and dispatch journal.
export async function registrarCommand(intent,signal) {
  const command=commandFor(intent.network);
  if (!command || !isAbsolute(command)) fail('The referral registrar is unavailable.',503);
  const mainnet=intent.network==='-239';
  const prefix=mainnet?'MAINNET_':'TESTNET_';
  const keys=['PATH','TMPDIR',mainnet?'TONCENTER_API_KEY':'TONCENTER_TESTNET_API_KEY',
    ...(mainnet?['CREDENTIALS_DIRECTORY']:[]),
    ...Object.keys(process.env).filter(key=>key.startsWith(prefix+'REGISTRAR_'))];
  const env=Object.fromEntries(keys.filter(key=>process.env[key]!=null).map(key=>[key,process.env[key]]));
  if (mainnet && !env.MAINNET_REGISTRAR_PLAN) {
    const activationDir=activationStateDir(intent,process.env.MAINNET_ACTIVATION_STATE);
    const pinned=process.env.RELEASE_CONFIG || (activationDir && join(activationDir,'verified.json'));
    if(pinned)env.MAINNET_REGISTRAR_PLAN=pinned;
  }
  await new Promise((resolve,reject)=>{
    const child=spawn(command,[],{env,stdio:['pipe','ignore','ignore'],shell:false,signal,timeout:signerTimeout,killSignal:'SIGKILL'});
    child.stdin.on('error',()=>{});
    child.once('error',reject);
    child.once('close',code=>code===0?resolve():reject(Error('Signer unavailable.')));
    child.stdin.end(JSON.stringify(intent)+'\n');
  });
}

export function createReferralRegistrar(db,settings,read,submit=registrarCommand) {
  const {network}=settings;
  const target=settings.partsCollection;
  const collection=target && networkAddress(target,network).toRawString();
  const canSubmit=(network==='-3' || (network==='-239' && giftConfigured(settings))) &&
    (submit!==registrarCommand || isAbsolute(commandFor(network)??''));
  const controller=new AbortController();
  let running=null;

  async function bound(job) {
    const response=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(collection));
    if (!response?.ok) fail('TON is temporarily unavailable. Please try again.',503);
    const head=deploymentState(response.result,settings,settings.partsCollectionCodeHash);
    if (!head || head.asOf<unix()-120) fail('The release index is catching up. Retry shortly.',503);
    const current=attribution(head.book,job.buyer);
    if (current===undefined) return false;
    if (current!==job.referrer) fail(conflict,409);
    return true;
  }

  function claim() {
    return transact(db,()=>{
      const now=unix();
      if (db.prepare("SELECT 1 FROM referral_bindings WHERE state='running' AND retry_at>? LIMIT 1").get(now)) return;
      const job=db.prepare(`SELECT * FROM referral_bindings WHERE collection=? AND state IN ('queued','running','wallet')
        AND retry_at<=? ORDER BY retry_at,rowid LIMIT 1`).get(collection,now);
      if (!job) return;
      db.prepare("UPDATE referral_bindings SET state='running',attempted=?,retry_at=? WHERE collection=? AND buyer=?")
        .run(now,now+300,collection,job.buyer);
      return {...job,attempted:now};
    });
  }

  async function drain() {
    while (!controller.signal.aborted) {
      const job=claim();
      if (!job) return;
      let state='queued';
      try {
        const linked=db.prepare('SELECT referred_by FROM users WHERE wallet=?').get(job.buyer);
        if (linked?.referred_by!==job.inviter) state='idle';
        else {
          if (!(await bound(job))) {
            await submit({network,collection,contractVersion:settings.contractVersion,buyer:job.buyer,referrer:job.referrer},controller.signal);
            if (!(await bound(job))) throw Error('Confirmation pending.');
          }
          state='verified';
        }
      } catch (error) {
        if (error.message===conflict && error.status===409) state='conflict';
      }
      // A crash leaves a lease for the successor. Ambiguous submissions are retried through the signer's journal.
      db.prepare(`UPDATE referral_bindings SET state=?,retry_at=? WHERE collection=? AND buyer=?
        AND state='running' AND attempted=?`).run(state,state==='queued'?unix()+30:0,collection,job.buyer,job.attempted);
    }
  }

  function run() {
    if (!running && canSubmit && collection && !controller.signal.aborted) {
      running=Promise.resolve().then(drain).catch(()=>{}).finally(()=>{running=null;});
    }
    return running??Promise.resolve();
  }
  const timer=canSubmit && collection ? setInterval(run,5000).unref() : null;
  if (timer) void run(); // Resume unfinished requests after a restart.

  async function ensure(user) {
    if (user.referred_by==null) return;
    const buyer=user.wallet;
    const job=transact(db,()=>{
      if (getUser(db,user.id)?.wallet!==buyer) fail('Reconnect the wallet used for this quote.',409);
      const existing=db.prepare('SELECT * FROM referral_bindings WHERE collection=? AND buyer=?').get(collection,buyer);
      if (existing) {
        if (existing.inviter!==user.referred_by || existing.state==='conflict') fail(conflict,409);
        if (existing.state==='idle') db.prepare("UPDATE referral_bindings SET state='queued',retry_at=0 WHERE collection=? AND buyer=?").run(collection,buyer);
        return existing;
      }
      const referrer=getUser(db,user.referred_by)?.wallet;
      // Keep the Telegram referral so future orders can bind it once a payout wallet is linked.
      if (!referrer) return;
      if (referrer===buyer) fail(conflict,409);
      db.prepare('INSERT INTO referral_bindings(collection,buyer,inviter,referrer) VALUES(?,?,?,?)').run(collection,buyer,user.referred_by,referrer);
      return {buyer,referrer,state:'queued'};
    });
    if (!job || job.state==='verified') return;
    if (job.state==='wallet' && await bound(job)) {
      db.prepare("UPDATE referral_bindings SET state='verified',retry_at=0 WHERE collection=? AND buyer=? AND referrer=?").run(collection,buyer,job.referrer);
      return;
    }
    if (!canSubmit) {
      if (await bound(job)) {
        db.prepare("UPDATE referral_bindings SET state='verified' WHERE collection=? AND buyer=?").run(collection,buyer);
        return;
      }
      fail('The referral registrar is unavailable.',503);
    }
    void run();
    throw Object.assign(new Error(pending),{status:409,code:'referral_pending'});
  }
  async function stop() {
    if (timer) clearInterval(timer);
    controller.abort();
    if (running) await running;
  }
  return {ensure,run,stop};
}
