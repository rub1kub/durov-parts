import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Address } from '@ton/core';
import { accountHistory } from './live.mjs';

const account = Address.parseRaw('0:' + '01'.repeat(32));
const asNumber = (b) => BigInt('0x' + b.toString('hex'));
const hash = (lt) => createHash('sha256').update(String(lt)).digest();
const tx = (lt) => ({
  address: asNumber(account.hash),
  lt: BigInt(lt),
  hash: () => hash(lt),
  prevTransactionLt: BigInt(lt - 1),
  prevTransactionHash: lt === 1 ? 0n : asNumber(hash(lt - 1)),
});
const head = { lt: '3', hash: hash(3).toString('base64') };
const capture = (read) => Array.fromAsync(accountHistory(account, head, read));

test('recent head works when archival workers are unavailable', async () => {
  const page = [tx(3), tx(2), tx(1)];
  assert.deepEqual(
    await capture(async (opts) => {
      assert.deepEqual(opts, { ...head, inclusive: true, limit: 32, archival: false });
      return page;
    }),
    page,
  );
  assert.deepEqual(await Array.fromAsync(accountHistory(account, null, () => assert.fail())), []);
});

test('switches between backends using the same LT and hash, including across short pages', async () => {
  const calls = [];
  const result = await capture(async ({ lt, hash: cursorHash, archival, inclusive }) => {
    calls.push([lt, archival]);
    assert.equal(cursorHash, hash(lt).toString('base64'));
    assert.equal(inclusive, true);
    if (lt === '3' && !archival) return [];
    if (lt === '2' && archival) throw Error('HTTP 542: no archival workers');
    return [tx(Number(lt))];
  });
  assert.deepEqual(
    result.map((entry) => entry.lt),
    [3n, 2n, 1n],
  );
  assert.deepEqual(calls, [
    ['3', false],
    ['3', true],
    ['2', true],
    ['2', false],
    ['1', true],
  ]);
});

test('retries the whole page after a hash, account or chain mismatch', async () => {
  const good = [tx(3), tx(2), tx(1)];
  for (const bad of [
    [tx(2), tx(1)],
    [tx(3), tx(1)],
    [tx(3), { ...tx(2), hash: () => hash(99) }],
    [{ ...tx(3), address: 0n }],
  ]) {
    const modes = [];
    assert.deepEqual(
      await capture(async ({ archival }) => {
        modes.push(archival);
        return archival ? good : bad;
      }),
      good,
    );
    assert.deepEqual(modes, [false, true]);
  }
});

test('an unreachable nonzero cursor fails after one request per backend', async () => {
  const modes = [];
  await assert.rejects(
    () =>
      capture(async ({ archival }) => {
        modes.push(archival);
        if (archival) return [];
        throw Error('read failed');
      }),
    /history unavailable at LT 3/,
  );
  assert.deepEqual(modes, [false, true]);
});
