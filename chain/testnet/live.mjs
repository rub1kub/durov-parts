import { TonClient } from '@ton/ton';
import { Cell } from '@ton/core';
import { PilotError, requireThat } from './model.mjs';
const base = 'https://testnet.toncenter.com/api/v2';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pageSize = 32;

function preceding(tx) {
  if (tx.prevTransactionLt === 0n) return null;
  const hash = Buffer.from(tx.prevTransactionHash.toString(16).padStart(64, '0'), 'hex');
  return { lt: String(tx.prevTransactionLt), hash: hash.toString('base64') };
}

export async function* accountHistory(address, head, readPage) {
  requireThat(head === null || (head?.lt && head.hash), 'Missing testnet account history head.');
  const account = BigInt('0x' + address.hash.toString('hex'));
  let cursor = head,
    preferArchive = false;
  while (cursor) {
    let page, next;
    const errors = [];
    for (const archival of [preferArchive, !preferArchive]) {
      try {
        const entries = await readPage({ ...cursor, limit: pageSize, inclusive: true, archival });
        requireThat(entries.length > 0 && entries.length <= pageSize, 'Missing transaction page.');
        let expected = cursor;
        for (const tx of entries) {
          requireThat(
            expected &&
              tx.address === account &&
              tx.lt === BigInt(expected.lt) &&
              tx.hash().toString('base64') === expected.hash &&
              tx.prevTransactionLt < tx.lt,
            'Broken transaction chain at the requested cursor.',
          );
          expected = preceding(tx);
        }
        page = entries;
        next = expected;
        preferArchive = archival || entries.length < pageSize;
        break;
      } catch (err) {
        const reason = err instanceof PilotError ? err.message : 'Page unavailable.';
        errors.push((archival ? 'archival: ' : 'recent: ') + reason);
      }
    }
    requireThat(
      page,
      'Testnet account history unavailable at LT ' + cursor.lt + ' (' + errors.join(', ') + ').',
    );
    yield* page;
    cursor = next;
  }
}

export function live(apiKey) {
  const client = new TonClient({ endpoint: base + '/jsonRPC', apiKey, timeout: 15000 });
  let next = 0;
  async function rpc(call, attempts = 4) {
    for (let i = 0; i < attempts; i++) {
      await sleep(Math.max(0, next - Date.now()));
      next = Date.now() + (apiKey ? 160 : 1300);
      try {
        return await call();
      } catch (error) {
        const code = error.response?.status;
        if (i + 1 === attempts || (code && code !== 429 && code < 500))
          throw new PilotError(
            'Testnet RPC request failed' + (code ? ' (HTTP ' + code + ')' : '. Retry the same command.'),
          );
        await sleep(1500 * 2 ** i);
      }
    }
  }
  return {
    now: () => Math.floor(Date.now() / 1000),
    pollMs: 3500,
    waitMs: 100000,
    async assertNetwork() {
      const cfg = await rpc(async () => {
        const res = await fetch(base + '/getConfigParam?config_id=19', {
          headers: apiKey ? { 'X-API-Key': apiKey } : {},
          signal: AbortSignal.timeout(12000),
          redirect: 'error',
        });
        requireThat(res.ok, 'Testnet network identity unavailable.');
        return res.json();
      });
      requireThat(
        cfg.ok && Cell.fromBase64(cfg.result.config.bytes).beginParse().loadInt(32) === -3,
        'Endpoint global_id differs from -3.',
      );
    },
    async account(a) {
      const s = await rpc(() => client.getContractState(a));
      return {
        state: s.state,
        balance: s.balance,
        code: s.code && Cell.fromBoc(s.code)[0],
        data: s.data && Cell.fromBoc(s.data)[0],
      };
    },
    async get(a, name, args = []) {
      return (await rpc(() => client.runMethod(a, name, args))).stack;
    },
    async submit(boc) {
      await rpc(() => client.sendFile(Buffer.from(boc, 'base64')));
    },
    async *transactions(a) {
      const state = await rpc(() => client.getContractState(a));
      yield* accountHistory(a, state.lastTransaction, (options) =>
        rpc(() => client.getTransactions(a, options), 1),
      );
    },
  };
}
