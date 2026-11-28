import { Cell } from '@ton/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readPrivate, walletFor } from '../wallets.mjs';
import { journalAt } from '../files.mjs';
import { live } from '../live.mjs';
import { gas as tradingGas, hash, requireThat } from '../model.mjs';
import { submitWalletAction } from '../run.mjs';
import { beginMessage, checkedPlan, testAddress } from './model.mjs';
import { stateV4 } from './read.mjs';
import { signingKeys } from './operator.mjs';
export async function exportRegistrar(p, privateFile, path) {
  requireThat(path, 'Pass a new registrar-only file using --signer.');
  const cfg = readPrivate(privateFile);
  await signingKeys(cfg, p, ['registrar']);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(
    path,
    JSON.stringify(
      { format: 'durov-parts-testnet-gift-registrar-v4', plan: p.plan, wallet: cfg.wallets.registrar },
      null,
      2,
    ) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
}
export async function bindV4(net, p, key, journal, req) {
  requireThat(
    req?.network === '-3' &&
      testAddress(req.collection).equals(p.release) &&
      key.wallet.address.equals(p.wallets.registrar) &&
      (req.registrar === undefined || testAddress(req.registrar).equals(p.wallets.registrar)),
    'V4 registrar pin mismatch.',
  );
  const buyer = testAddress(req.buyer),
    referrer = req.referrer === null ? null : testAddress(req.referrer);
  requireThat(
    !buyer.equals(p.release) && !referrer?.equals(buyer) && !referrer?.equals(p.release),
    'Invalid V4 referral.',
  );
  const body = beginMessage(0x44500103).storeAddress(buyer).storeAddress(referrer).endCell();
  if (req.payload !== undefined)
    requireThat(
      typeof req.payload === 'string' && Cell.fromBase64(req.payload).equals(body),
      'V4 referral payload mismatch.',
    );
  await net.assertNetwork();
  const s = stateV4(await net.account(p.release), p),
    existing = s.referrals.get(buyer);
  requireThat(s.custodianReady && s.registrarReady, 'V4 gift readiness is incomplete.');
  const id = 'registrar-flight',
    intent = hash(body);
  if (existing !== undefined) {
    requireThat(
      referrer ? existing?.equals(referrer) : existing === null,
      'A different immutable V4 referral exists.',
    );
    if (journal.get(id)?.intent === intent) journal.clear(id);
    return 'confirmed';
  }
  requireThat(s.phase === 1, 'The V4 primary sale is closed.');
  return submitWalletAction(
    net,
    p,
    key,
    journal,
    id,
    { to: p.release, value: tradingGas.registrarCall, body },
    { intent },
  );
}
export async function registrarMain() {
  const path = process.env.TESTNET_REGISTRAR_FILE;
  requireThat(path, 'Missing V4 registrar credential.');
  const cfg = readPrivate(path);
  requireThat(
    cfg.format === 'durov-parts-testnet-gift-registrar-v4' && cfg.wallet && !cfg.wallets,
    'Use a V4 registrar-only credential.',
  );
  const p = checkedPlan(cfg.plan),
    key = await walletFor('registrar', cfg.wallet);
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    requireThat(size <= 4096, 'V4 registrar input too large.');
    chunks.push(chunk);
  }
  const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const journal = journalAt(
    (process.env.TESTNET_REGISTRAR_STATE || path) + '.v4-' + p.release.hash.toString('hex'),
  );
  const status = await bindV4(live(process.env.TONCENTER_TESTNET_API_KEY), p, key, journal, req);
  return { ok: true, status };
}
