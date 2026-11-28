import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { atomicJson, journalAt, publicDir } from '../files.mjs';
import { live } from '../live.mjs';
import { PilotError, requireThat } from '../model.mjs';
import { readPrivate } from '../wallets.mjs';
import { checkedPlan, layoutV4, setupMessages, testAddress } from './model.mjs';
import { inspectV4, verifyV4 } from './read.mjs';
import { runV4, signingKeys, holderAction, prepareOperator } from './operator.mjs';
import { exportRegistrar, registrarMain } from './registrar.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(
    [
      'input',
      'out',
      'plan',
      'private',
      'operator',
      'signer',
      'holder',
      'role',
      'index',
      'indices',
      'round',
      'choice',
    ].map((k) => [k, { type: 'string' }]),
  ),
});
const command = positionals[0];
function jsonFile(path) {
  requireThat(path, 'A public input or plan file is required.');
  return JSON.parse(readFileSync(path, 'utf8'));
}
function outputDirectory(p, privatePaths = []) {
  const dir = publicDir(values.out, privatePaths);
  for (const name of ['pilot-plan.json', 'release.testnet.json', 'governance.testnet.json']) {
    const file = join(dir, name);
    if (existsSync(file))
      requireThat(
        jsonFile(file).partsCollection === p.plan.partsCollection,
        'The output directory belongs to a different release.',
      );
  }
  return dir;
}
function parseIndices(text) {
  requireThat(
    typeof text === 'string' && /^(?:0|[1-9]\d{0,2})(?:,(?:0|[1-9]\d{0,2}))*$/.test(text),
    'Expected comma-separated part indices 0 through 999.',
  );
  const ids = text.split(',').map(Number);
  requireThat(new Set(ids).size === ids.length, 'Select each NFT once.');
  return ids;
}
async function main() {
  if (command === 'bind-referral') return registrarMain();
  if (command === 'help' || !command) {
    return {
      commands: [
        'plan --input PUBLIC_JSON --out DIR',
        'prepare-operator --plan PLAN --private EXISTING_WALLETS --operator NEWFILE',
        'run --plan PLAN --private WALLETS --out DIR',
        'verify --plan PLAN --out DIR',
        'export-registrar --plan PLAN --private WALLETS --signer NEWFILE',
        'governance --plan PLAN [--holder ADDRESS --indices 0,1] [--out DIR]',
        'open --plan PLAN --private WALLETS --index 0 --round 1 [--role buyer]',
        'vote --plan PLAN --private WALLETS --indices 0,1 --round 1 --choice keep|sell|upgrade_sell [--role buyer]',
        'registration-request --plan PLAN --out DIR',
        'emulate [--out DIR]',
      ],
    };
  }
  if (command === 'emulate') {
    const { emulateV4 } = await import('./emulator.mjs');
    const snapshots = {};
    const summary = await emulateV4((name, h) => {
      snapshots[name] = {
        phase: h.phase,
        sold: h.sold,
        governance: h.governance,
        execution: h.execution,
        parts: (h.parts ?? []).map(({ address, ...part }) => part),
      };
    }, !!values.out);
    if (values.out)
      atomicJson(
        join(publicDir(values.out, []), 'governance.preview.json'),
        { scope: 'local TVM', contractVersion: 4, snapshots },
        0o644,
      );
    return summary;
  }
  if (command === 'plan') {
    const p = layoutV4(jsonFile(values.input)),
      out = outputDirectory(p),
      path = join(out, 'pilot-plan.json');
    if (existsSync(path))
      requireThat(
        checkedPlan(jsonFile(path)).release.equals(p.release),
        'Output already contains another V4 pilot.',
      );
    atomicJson(path, p.plan, 0o644);
    atomicJson(join(out, 'pilot-setup.json'), setupMessages(p), 0o644);
    return { ok: true, contractVersion: 4, unsignedSetupMessages: 3 };
  }
  const p = checkedPlan(jsonFile(values.plan));
  if (command === 'prepare-operator') {
    await prepareOperator(p, values.private, values.operator);
    return { ok: true, contractVersion: 4, prepared: true };
  }
  if (command === 'export-registrar') {
    await exportRegistrar(p, values.private, values.signer);
    return { ok: true, role: 'registrar' };
  }
  if (command === 'registration-request') {
    requireThat(p.wallets.buyer && p.wallets.referrer, 'Smoke pair is missing.');
    const out = outputDirectory(p);
    atomicJson(
      join(out, 'registration-request.json'),
      {
        network: '-3',
        collection: p.release.toRawString(),
        buyer: p.wallets.buyer.toRawString(),
        referrer: p.wallets.referrer.toRawString(),
      },
      0o644,
    );
    return { ok: true };
  }
  if (command === 'governance') {
    const holder = values.holder ? testAddress(values.holder) : null,
      ids = values.indices ? parseIndices(values.indices) : [];
    requireThat(!!holder === !!ids.length, 'Supply both --holder and --indices.');
    const head = await inspectV4(live(process.env.TONCENTER_TESTNET_API_KEY), p, holder, ids);
    if (values.out) atomicJson(join(outputDirectory(p), 'governance.testnet.json'), head, 0o644);
    return {
      ok: true,
      phase: head.phase,
      ...head.governance,
      execution: head.execution,
      parts: head.parts.map(({ address, ...part }) => part),
    };
  }
  requireThat(['run', 'verify', 'open', 'vote'].includes(command), 'Unknown V4 operator command.');
  const write = command !== 'verify';
  const cfg = write ? readPrivate(values.private) : null;
  const net = live(cfg?.toncenterApiKey || process.env.TONCENTER_TESTNET_API_KEY);
  const prefix = write
    ? (process.env.TESTNET_V4_STATE || values.private) + '.v4-' + p.release.hash.toString('hex')
    : null;
  const journal = write ? journalAt(prefix) : null;
  const log = (id) => console.error('V4 testnet ' + id);
  if (command === 'open' || command === 'vote') {
    const out = values.out ? outputDirectory(p, [values.private, prefix + '.pending']) : null;
    const role = values.role || 'buyer';
    const keys = await signingKeys(cfg, p, [role]),
      round = Number(values.round);
    const ids = parseIndices(command === 'open' ? values.index : values.indices);
    let choice;
    if (command === 'vote') {
      choice = ['keep', 'sell', 'upgrade_sell'].indexOf(values.choice);
      requireThat(choice >= 0, 'Unknown gift choice.');
    }
    const h = await holderAction(net, p, keys[role], journal, { round, indices: ids, choice }, log);
    if (out) atomicJson(join(out, 'governance.testnet.json'), h, 0o644);
    return {
      ok: true,
      round: h.governance.round,
      state: h.governance.state,
      indices: ids,
      keep: h.governance.keepVotes,
      sell: h.governance.sellVotes,
      upgradeSell: h.governance.upgradeSellVotes,
    };
  }
  const out = outputDirectory(p, write ? [values.private, prefix + '.pending'] : []),
    target = join(out, 'release.testnet.json');
  const result =
    command === 'run'
      ? await runV4(
          net,
          p,
          await signingKeys(cfg, p, ['sponsor', 'custodian', 'registrar', 'buyer']),
          journal,
          log,
        )
      : await verifyV4(net, p);
  atomicJson(target, result, 0o644);
  return {
    ok: true,
    phase: result.phase,
    sold: result.sold,
    version: 4,
    confirmedSmoke: !!result.proof.tradeTxHash,
  };
}
main()
  .then((r) => console.log(JSON.stringify(r)))
  .catch((e) => {
    const message =
      e instanceof PilotError
        ? e.message
        : 'V4 operator command failed. Check the inputs, permissions or testnet RPC.';
    console.error(message.replace(/(?:-?\d:[0-9a-f]{64}|[A-Za-z0-9_-]{48})/gi, '[address]'));
    process.exitCode = 1;
  });
