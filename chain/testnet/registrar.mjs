import { Address, Cell } from '@ton/core';
import {
  body,
  friendly,
  gas,
  hash,
  layout,
  network,
  op,
  PilotError,
  releaseState,
  requireThat,
} from './model.mjs';
import { journalAt } from './files.mjs';
import { readPrivate, walletFor } from './wallets.mjs';
import { live } from './live.mjs';
import { submitWalletAction } from './run.mjs';
import { pathToFileURL } from 'node:url';

function participant(value) {
  requireThat(typeof value === 'string', 'Expected a testnet wallet address.');
  const raw = Address.isRaw(value);
  const parsed = raw ? { isTestOnly: true, address: Address.parseRaw(value) } : Address.parseFriendly(value);
  requireThat(
    parsed.isTestOnly && parsed.address.workChain === 0 && !parsed.address.hash.equals(Buffer.alloc(32)),
    'Invalid testnet basechain participant.',
  );
  return parsed.address;
}
function bindBody(buyer, referrer) {
  return body(op.bind).storeAddress(buyer).storeAddress(referrer).endCell();
}
export function registrationRequest(p, buyer, referrer) {
  return {
    network,
    collection: p.release.toRawString(),
    buyer: buyer.toRawString(),
    referrer: referrer?.toRawString() ?? null,
  };
}
export async function bind(net, p, key, journal, request) {
  requireThat(request?.network === network, 'Registrar input must select testnet -3.');
  const release = participant(request.collection);
  requireThat(
    release.equals(p.release) &&
      key.wallet.address.equals(p.wallets.registrar) &&
      (request.registrar === undefined || participant(request.registrar).equals(key.wallet.address)),
    'Registrar release or signer pin mismatch.',
  );
  const buyer = participant(request.buyer),
    referrer = request.referrer === null ? null : participant(request.referrer);
  requireThat(
    !buyer.equals(release) && !referrer?.equals(release) && !referrer?.equals(buyer),
    'Invalid self-referral or vault participant.',
  );
  const message = bindBody(buyer, referrer);
  if (request.payload !== undefined)
    requireThat(
      typeof request.payload === 'string' && Cell.fromBase64(request.payload).equals(message),
      'Registrar payload differs from the requested BindReferral.',
    );
  await net.assertNetwork();
  const state = releaseState(await net.account(release), p, buyer);
  requireThat(
    state && state.received && state.attested && state.verified,
    'The testnet release is not backed.',
  );
  const slot = 'registrar-flight',
    intent = hash(message);
  let status;
  if (state.attribution === undefined) {
    status = await submitWalletAction(
      net,
      p,
      key,
      journal,
      slot,
      { to: release, value: gas.registrarCall, body: message },
      { intent },
    );
  } else {
    requireThat(
      referrer ? state.attribution?.equals(referrer) : state.attribution === null,
      'A conflicting immutable referral already exists.',
    );
    if (journal.get(slot)?.intent === intent) journal.clear(slot);
    status = 'confirmed';
  }
  return {
    ok: true,
    status,
    network,
    collection: friendly(release),
    buyer: buyer.toRawString(),
    referrer: referrer?.toRawString() ?? null,
  };
}
async function main() {
  const path = process.env.TESTNET_REGISTRAR_FILE;
  requireThat(path, 'Missing registrar-only JSON.');
  const cfg = readPrivate(path);
  requireThat(
    cfg.format === 'durov-parts-testnet-registrar-v1' && cfg.wallet && !cfg.wallets,
    'A dedicated registrar-only signer file is required.',
  );
  const p = layout(cfg.spec),
    key = await walletFor('registrar', cfg.wallet);
  requireThat(
    friendly(p.release) === cfg.release && hash(p.code.release) === cfg.codeHash,
    'Registrar deployment pin mismatch.',
  );
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    requireThat(size <= 4096, 'Registrar input too large.');
    chunks.push(chunk);
  }
  const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const journal = journalAt(process.env.TESTNET_REGISTRAR_STATE || path);
  const result = await bind(live(process.env.TONCENTER_TESTNET_API_KEY), p, key, journal, request);
  console.log(JSON.stringify(result));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(e instanceof PilotError ? e.message : 'Testnet registrar rejected the request.');
    process.exitCode = 1;
  });
