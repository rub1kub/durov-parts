import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Address, beginCell, external, internal, SendMode, storeMessage } from '@ton/core';
import { mnemonicNew, mnemonicValidate, mnemonicToPrivateKey, keyPairFromSeed } from '@ton/crypto';
import { WalletContractV4, WalletContractV5R1 } from '@ton/ton';
import { checkSpec, friendly, network, requireThat, roles } from './model.mjs';

export function readPrivate(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    requireThat(
      st.isFile() && (st.mode & 0o077) === 0 && st.size < 128000,
      'Private JSON must be a regular owner-only file (0600).',
    );
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}
export async function walletFor(role, record) {
  let pair;
  if (record?.secretKeyHex) {
    requireThat(
      /^[0-9a-f]{64}([0-9a-f]{64})?$/i.test(record.secretKeyHex),
      'Invalid Ed25519 test key for ' + role + '.',
    );
    const bytes = Buffer.from(record.secretKeyHex, 'hex');
    pair = keyPairFromSeed(bytes.subarray(0, 32));
    requireThat(
      bytes.length === 32 || bytes.equals(pair.secretKey),
      'Invalid Ed25519 public suffix for ' + role + '.',
    );
  } else {
    const words = Array.isArray(record?.mnemonic)
      ? record.mnemonic
      : typeof record?.mnemonic === 'string'
        ? record.mnemonic.trim().split(/\s+/)
        : [];
    requireThat(
      words.length === 24 && (await mnemonicValidate(words)),
      'Expected a valid 24-word TON mnemonic for ' + role + '.',
    );
    pair = await mnemonicToPrivateKey(words);
  }
  const version = (record.version ?? (role === 'sponsor' ? 'v4r2' : 'v5r1')).toLowerCase();
  requireThat(['v4r2', 'v5r1'].includes(version), 'Unknown wallet version for ' + role + '.');
  const wallet =
    version === 'v4r2'
      ? WalletContractV4.create({ workchain: 0, publicKey: pair.publicKey, walletId: record.walletId })
      : WalletContractV5R1.create({
          publicKey: pair.publicKey,
          walletId: {
            networkGlobalId: -3,
            context: { workchain: 0, walletVersion: 'v5r1', subwalletNumber: record.subwalletNumber ?? 0 },
          },
        });
  if (record.address) {
    const expected = Address.parseFriendly(record.address);
    requireThat(
      expected.isTestOnly && expected.address.equals(wallet.address),
      'Derived testnet address differs for ' + role + '. Check version and wallet ID.',
    );
  }
  return { wallet, secretKey: pair.secretKey };
}
export async function keysAndSpec(config) {
  requireThat(config.network === network && config.wallets, 'Expected network "-3" and wallets.');
  const keys = {},
    wallets = {};
  for (const role of roles) {
    keys[role] = await walletFor(role, config.wallets[role]);
    wallets[role] = friendly(keys[role].wallet.address, false);
  }
  return {
    keys,
    spec: {
      network,
      ...(config.contractVersion === undefined ? {} : { contractVersion: config.contractVersion }),
      pilotId: config.pilotId,
      primaryEndsAt: config.primaryEndsAt,
      wallets,
    },
  };
}
export async function initPrivate(inputPath, privatePath, pilotId) {
  const input = inputPath ? readPrivate(inputPath) : {};
  requireThat(!input.network || input.network === network, 'Only testnet input is supported.');
  const wallets = {};
  for (const role of roles) {
    wallets[role] = input.wallets?.[role] ?? {
      version: role === 'sponsor' ? 'v4r2' : 'v5r1',
      mnemonic: await mnemonicNew(24),
    };
  }
  const config = {
    network,
    contractVersion: 3,
    pilotId: pilotId ?? input.pilotId,
    primaryEndsAt: input.primaryEndsAt ?? Math.floor(Date.now() / 1000) + 90 * 86400,
    wallets,
  };
  if (input.toncenterApiKey) config.toncenterApiKey = input.toncenterApiKey;
  const result = await keysAndSpec(config);
  requireThat(
    typeof config.pilotId === 'string' && /^[a-z0-9][a-z0-9-]{2,63}$/.test(config.pilotId),
    'Pass --id with a stable lowercase pilot ID.',
  );
  requireThat(
    Number.isSafeInteger(config.primaryEndsAt) && config.primaryEndsAt > Math.floor(Date.now() / 1000),
    'Invalid initial primaryEndsAt.',
  );
  checkSpec(result.spec);
  for (const role of roles) wallets[role].address = result.spec.wallets[role];
  mkdirSync(dirname(privatePath), { recursive: true, mode: 0o700 });
  writeFileSync(privatePath, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return result.spec;
}
export function signedEnvelope(key, seqno, needsInit, action, now) {
  const transfer = key.wallet.createTransfer({
    seqno,
    secretKey: key.secretKey,
    timeout: now + 120,
    sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
    messages: [
      internal({
        to: action.to,
        value: action.value,
        bounce: action.bounce ?? true,
        init: action.init,
        body: action.body,
      }),
    ],
  });
  const msg = external({
    to: key.wallet.address,
    init: needsInit ? key.wallet.init : undefined,
    body: transfer,
  });
  return beginCell().store(storeMessage(msg)).endCell();
}
