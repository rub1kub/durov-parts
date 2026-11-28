#!/usr/bin/env node
import { mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beginCell } from '@ton/core';
import { keyPairFromSeed, sign } from '@ton/crypto';
import { giftConfigured, loadRelease } from '../../server/config.mjs';
import { releaseReader } from '../../server/ton.mjs';
import { authorizationCell, externalBoc, readAccount, readBinding, readExtensionState, readWalletState, referralExtension } from './referral-extension.mjs';

async function run() {
  process.umask(0o077);
  const chunks=[];
  let length=0;
  for await (const chunk of process.stdin) {
    length+=chunk.length;
    if (length>4096) throw Error('Referral request is too large.');
    chunks.push(chunk);
  }
  const request=JSON.parse(Buffer.concat(chunks));
  const settings=loadRelease(process.env.MAINNET_REGISTRAR_PLAN);
  if (!giftConfigured(settings)) throw Error('The mainnet release is not pinned.');
  const credentialDir=process.env.CREDENTIALS_DIRECTORY;
  const keyPath=process.env.MAINNET_REGISTRAR_KEY_FILE || (credentialDir && join(credentialDir,'referral-operator'));
  const statePath=process.env.MAINNET_REGISTRAR_STATE;
  if (!isAbsolute(keyPath??'') || !isAbsolute(statePath??'')) throw Error('Missing registrar configuration.');
  const seed=readFileSync(keyPath);
  if (seed.length!==32) throw Error('Invalid registrar credential.');
  const {publicKey,secretKey}=keyPairFromSeed(seed);
  seed.fill(0);
  let submission;
  try {
    const extension=referralExtension(settings,publicKey);
    const {buyer,referrer}=readBinding(request,extension);
    const read=releaseReader('-239');
    const [walletState,extensionState]=await Promise.all([
      readAccount(read,extension.wallet),readAccount(read,extension.address),
    ]);
    if (!readWalletState(walletState,extension).installed) throw Error('Install the registrar on the commission wallet.');
    const {seqno,balance}=readExtensionState(extensionState,extension);
    // Leave enough for the capped 0.06 TON message, its fees and the extension's storage.
    if (balance<85000000n) throw Error('The referral gas balance needs a top-up.');
    mkdirSync(statePath,{recursive:true,mode:0o700});
    const db=new DatabaseSync(join(statePath,'extension-outbox.sqlite'));
    try {
      db.exec(`PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS extension_outbox (
        extension TEXT PRIMARY KEY, seqno INTEGER NOT NULL, id TEXT NOT NULL, expires INTEGER NOT NULL, boc TEXT NOT NULL)`);
      const address=extension.address.toRawString();
      db.exec('BEGIN IMMEDIATE');
      const now=Math.floor(Date.now()/1000);
      const pending=db.prepare('SELECT seqno,id,expires,boc FROM extension_outbox WHERE extension=?').get(address);
      if (pending?.seqno>seqno) throw Error('The extension read is behind the outbox.');
      if (pending?.seqno===seqno && pending.expires+5>=now) {
        if (pending.id!==request.id || pending.expires<=now) throw Error('An earlier referral awaits its receipt.');
        submission=pending.boc;
      } else {
        const expires=Math.min(now+90,request.transaction.validUntil);
        const authorization=authorizationCell(extension,seqno,expires,buyer,referrer);
        const body=beginCell().storeBuffer(sign(authorization.hash(),secretKey)).storeRef(authorization).endCell();
        submission=externalBoc(extension.address,body);
        db.prepare(`INSERT INTO extension_outbox VALUES(?,?,?,?,?) ON CONFLICT(extension) DO UPDATE SET
          seqno=excluded.seqno,id=excluded.id,expires=excluded.expires,boc=excluded.boc`).run(address,seqno,request.id,expires,submission);
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
  } finally {
    secretKey.fill(0);
  }
  const response=await releaseReader('-239')('/api/v2/sendBoc',{method:'POST',body:{boc:submission}});
  if (!response?.ok) throw Error('The registrar message was not submitted.');
}

try { await run(); }
catch {
  // The queue retries rejected and uncertain submissions without printing keys, requests or RPC payloads.
  console.error('The automatic referral registrar could not submit a request.');
  process.exitCode=1;
}
