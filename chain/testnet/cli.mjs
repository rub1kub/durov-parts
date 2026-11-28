import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { Address } from '@ton/core';
import { checkSpec, chainDir, compiled, layout, PilotError, publicPlan, requireThat } from './model.mjs';
import { initPrivate, keysAndSpec, readPrivate } from './wallets.mjs';
import { atomicJson, journalAt, publicDir } from './files.mjs';
import { live } from './live.mjs';
import { claimPilot, governancePilot, runPilot, verifyPilot } from './run.mjs';
import { registrationRequest } from './registrar.mjs';

const options = Object.fromEntries(
  ['private', 'input', 'id', 'out', 'plan', 'signer', 'holder', 'indices'].map((name) => [
    name,
    { type: 'string' },
  ]),
);
const { positionals, values } = parseArgs({ allowPositionals: true, options });
const command = positionals[0];
const print = (j) => console.log(JSON.stringify(j, null, 2));
async function main() {
  if (!command || command === 'help') {
    console.log(
      'pilot build | emulate | init --input FILE --private NEWFILE --id ID | plan/run/claim --private FILE --out DIR | verify --plan FILE --out DIR | governance --plan FILE [--holder ADDRESS --indices 0,1] | export-registrar --private FILE --signer NEWFILE | registration-request --plan FILE',
    );
    return;
  }
  if (command === 'build') {
    for (const args of [
      ['build'],
      ['compile', 'testnet/FixtureCollection.tolk', '--boc', 'build/testnet-original.boc'],
    ]) {
      const run = spawnSync('acton', args, { cwd: chainDir, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
      requireThat(
        !run.error && run.status === 0,
        'Acton 1.1.0 compilation failed: ' + (run.stderr || 'install/check the pinned toolchain').slice(-900),
      );
    }
    const code = compiled();
    print(Object.fromEntries(Object.entries(code).map(([n, c]) => [n, c.hash().toString('hex')])));
    return;
  }
  if (command === 'emulate') {
    const { emulate } = await import('./emulator.mjs');
    print(await emulate());
    return;
  }
  if (command === 'init') {
    requireThat(values.private, 'Pass --private for the new owner-only JSON.');
    const spec = await initPrivate(values.input, values.private, values.id);
    checkSpec(spec);
    print(spec);
    return;
  }
  if (['verify', 'registration-request', 'governance'].includes(command)) {
    requireThat(values.plan, 'Pass a public --plan.');
    const saved = JSON.parse(readFileSync(values.plan, 'utf8')),
      p = layout(saved),
      expected = publicPlan(p);
    for (const name of [
      'format',
      'original',
      'originalCollection',
      'partsCollection',
      'partsCollectionCodeHash',
      'itemCodeHash',
      'originalCollectionCodeHash',
    ])
      requireThat(saved[name] === expected[name], 'Plan pin mismatch for ' + name + '.');
    if (command === 'registration-request') {
      console.log(JSON.stringify(registrationRequest(p, p.wallets.buyer, p.wallets.referrer)));
      return;
    }
    const transport = live(process.env.TONCENTER_TESTNET_API_KEY);
    if (command === 'governance') {
      let holder,
        indices = [];
      if (values.holder !== undefined || values.indices !== undefined) {
        requireThat(
          values.holder && /^(?:0|[1-9]\d{0,2})(?:,(?:0|[1-9]\d{0,2}))*$/.test(values.indices ?? ''),
          'Pass --holder and a comma-separated list of indices.',
        );
        requireThat(
          Address.isRaw(values.holder) || Address.parseFriendly(values.holder).isTestOnly,
          'Expected a testnet holder.',
        );
        holder = Address.parse(values.holder);
        indices = values.indices.split(',').map(Number);
      }
      print(await governancePilot(transport, p, holder, indices));
      return;
    }
    const result = await verifyPilot(transport, p);
    const out = publicDir(values.out, []);
    atomicJson(join(out, 'release.testnet.json'), result, 0o644);
    print(result);
    return;
  }
  requireThat(
    ['plan', 'run', 'claim', 'export-registrar'].includes(command) && values.private,
    'Unknown command or missing --private.',
  );
  const privateConfig = readPrivate(values.private),
    { keys, spec } = await keysAndSpec(privateConfig),
    p = layout(spec);
  if (command === 'export-registrar') {
    requireThat(values.signer, 'Pass --signer for the new registrar-only JSON.');
    const file = {
      format: 'durov-parts-testnet-registrar-v1',
      spec,
      release: publicPlan(p).partsCollection,
      codeHash: publicPlan(p).partsCollectionCodeHash,
      wallet: privateConfig.wallets.registrar,
    };
    mkdirSync(dirname(resolve(values.signer)), { recursive: true, mode: 0o700 });
    writeFileSync(values.signer, JSON.stringify(file, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    print({ registrar: spec.wallets.registrar, release: file.release });
    return;
  }
  const out = publicDir(values.out, [values.private, values.private + '.pending']);
  const plan = publicPlan(p),
    planPath = join(out, 'pilot-plan.json');
  if (existsSync(planPath))
    requireThat(
      JSON.parse(readFileSync(planPath, 'utf8')).partsCollection === plan.partsCollection,
      'Output directory belongs to another pilot.',
    );
  else atomicJson(planPath, plan, 0o644);
  if (command === 'plan') {
    print(plan);
    return;
  }
  const transport = live(privateConfig.toncenterApiKey || process.env.TONCENTER_TESTNET_API_KEY);
  const result =
    command === 'claim'
      ? await claimPilot(transport, p, keys, journalAt(values.private))
      : await runPilot(transport, p, keys, journalAt(values.private), (step) =>
          console.error('Testnet: ' + step),
        );
  atomicJson(join(out, 'release.testnet.json'), result, 0o644);
  print(result);
}
main().catch((error) => {
  console.error(
    error instanceof PilotError
      ? error.message
      : 'Operator command failed (' +
          (error.code || error.name) +
          '). Check file permissions, format, toolchain and installed dependencies.',
  );
  process.exitCode = 1;
});
