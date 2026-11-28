import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

test('local SDK dialog declines and retries the same reviewed testnet transaction', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'durov-wallet-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const adapter = join(dir, 'wallet.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL('../web/wallet.js', import.meta.url))],
    alias: {'@tonconnect/ui': fileURLToPath(new URL('./fixtures/tonconnect-dialog.mjs', import.meta.url))},
    bundle: true, format: 'esm', platform: 'browser', outfile: adapter, logLevel: 'silent'
  });

  const globals = ['location', 'document', 'durovTestWallet'];
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  t.after(() => {
    globals.forEach((key, i) => {
      if (previous[i]) Object.defineProperty(globalThis, key, previous[i]);
      else delete globalThis[key];
    });
  });
  const site = 'http://mini.localhost';
  const returnUrl = 'https://t.me/durovparts_app?startapp=test';
  const buyer = '0:' + '1'.repeat(64);
  const quote = {
    validUntil: Math.floor(Date.now() / 1000) + 300, network: '-3', from: buyer,
    messages: [{address: '0:' + '2'.repeat(64), amount: '123000000', payload: 'te6cckEBAQEAAgAAAEysuc0='}]
  };
  const events = [];
  const choices = ['decline', 'approve'];
  globalThis.location = new URL('/test/', site);
  globalThis.document = {documentElement: {classList: {contains: () => false}}};
  globalThis.durovTestWallet = {
    account: {address: buyer, chain: '-3'},
    opened(manifest, destination) {
      events.push('open');
      assert.equal(manifest, site + '/test/tonconnect-manifest.json');
      assert.equal(destination, returnUrl);
    },
    prompt(transaction, ui) {
      events.push('dialog');
      assert.deepEqual(transaction, quote);
      assert.ok(ui.modals.includes('before'));
      return choices.shift();
    }
  };
  const {signBatch} = await import(pathToFileURL(adapter));
  const review = () => events.push('consent');
  assert.equal(await signBatch(quote, buyer, returnUrl, review), 'declined');
  assert.equal(await signBatch(quote, buyer, returnUrl, review), 'submitted');
  assert.deepEqual(events, ['open', 'consent', 'dialog', 'consent', 'dialog']);
});
