import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Address, beginCell } from '@ton/core';
import { loadRelease } from '../../server/config.mjs';
import { createApp } from '../../server/main.mjs';
import { register, unix } from '../../server/store.mjs';
import { listedPart, localCollectionCodeHash, localItemCode, readReferralLedger } from './referral-ledger.mjs';

const localBotToken = 'local-only-checkout-fixture';
const digest = label => createHash('sha256').update(label).digest('hex');
const account = label => '0:' + digest(label);
const config = name => loadRelease(fileURLToPath(new URL('../../config/' + name, import.meta.url)));
const noNetwork = () => { throw Error('Unexpected external call from the local test'); };

export async function openLocalMounts({ checkout = false, pilotSettings, staticDir = process.env.DUROV_QA_DIST, launch } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'durov-pilot-browser-'));
  const router = createServer();
  router.listen(0, '127.0.0.1');
  await once(router, 'listening');
  const origin = 'http://127.0.0.1:' + router.address().port;
  const services = [];
  async function close() {
    await new Promise(done => router.close(done));
    for (const service of services) service.db.close();
    await rm(dir, {recursive: true, force: true});
  }
  try {
    // The local legacy ledger uses auction terms; a V4 live release has different storage.
    const legacyRelease = new URL('../../chain/testnet/archive/pilot-03.release.json', import.meta.url);
    const settings = pilotSettings || (checkout ? loadRelease(fileURLToPath(legacyRelease)) : config('testnet.json'));
    const chain = {wallet: account('local test buyer'), lt: '1', hash: digest('local archive head'), credit: 0n, sold: 0};
    if (checkout) {
      // A local index fixture supplies the starting quote. It represents no live deposit or sale.
      Object.assign(settings, {
        original: account('test original'), originalCollection: account('test gifts'),
        partsCollection: account('test parts'), registrar: account('test registrar'), depositedAt: 1,
        partsCollectionCodeHash: localCollectionCodeHash, itemCodeHash: localItemCode.hash().toString('hex'),
        itemCodeBoc: localItemCode.toBoc().toString('base64'),
        depositTxHash: digest('local fixture deposit'), originalIndex: '0', primaryEndsAt: unix() + 3600, contractVersion: 2
      });
    }
    function mount(settings, base, folder, read = noNetwork) {
      const service = createApp({settings, base, dir: join(dir, folder), origin, token: localBotToken,
        webhookSecret: null, botSend: noNetwork, read, submitReferral: noNetwork, staticDir, launch});
      services.push(service);
      return service;
    }
    const main = mount(config('release.json'), '', 'main');
    const pilot = mount(settings, '/test', 'pilot', checkout ? path => readReferralLedger(settings, chain, path) : noNetwork);
    if (checkout) {
      const snapshot = {
        network: '-3', contractVersion: 2, phase: 'primary', sold: 0, nextIndex: 0, headLt: chain.lt, endsAt: settings.primaryEndsAt,
        original: settings.original, originalCollection: settings.originalCollection, partsCollection: settings.partsCollection,
        registrar: settings.registrar, depositTx: settings.depositTxHash, collectionCodeHash: settings.partsCollectionCodeHash,
        itemCodeHash: settings.itemCodeHash, unitPriceNano: settings.primaryPriceNano
      };
      pilot.db.prepare('INSERT INTO snapshot(id,data,updated) VALUES(1,?,?)').run(JSON.stringify(snapshot), unix());
      pilot.db.prepare('INSERT INTO chain_reward_cursor(collection,code_hash,lt,tx_hash,deposit_tx) VALUES(?,?,?,?,?)')
        .run(settings.partsCollection,localCollectionCodeHash,chain.lt,chain.hash,settings.depositTxHash);
    }
    router.on('request', (req, res) => {
      const url = new URL(req.url, origin);
      if (url.pathname === '/test') {
        res.writeHead(308, {Location: '/test/' + url.search});
        res.end();
      } else {
        const service = url.pathname.startsWith('/test/') ? pilot : main;
        service.app.emit('request', req, res);
      }
    });
    return {origin, main, pilot, pilotSettings: settings, chain, close};
  } catch (error) {
    await close();
    throw error;
  }
}

export function checkoutBuyer(db, locale, { start = 'test', linked = true, id = 1 } = {}) {
  const address = account('local test buyer');
  register(db, {id, name: 'QA', languageCode: locale});
  if (linked) db.prepare('UPDATE users SET wallet=? WHERE id=?').run(address, id);
  const init = new URLSearchParams({auth_date: String(unix()), start_param: start,
    query_id: 'local QA +/&=', user: JSON.stringify({id, first_name: 'QA', language_code: locale})});
  init.sort();
  const key = createHmac('sha256', 'WebAppData').update(localBotToken).digest();
  const check = [...init].map(([k, v]) => k + '=' + v).join('\n');
  init.set('hash', createHmac('sha256', key).update(check).digest('hex'));
  const hash = '#' + new URLSearchParams({tgWebAppData: init.toString(), tgWebAppVersion: '8.0', tgWebAppPlatform: 'tdesktop'});
  return {address, hash};
}

// An offline sold-out release with a single lot offered by another wallet.
export function seedMarketListing(app,index=7) {
  const store = app.pilot.db;
  const snapshot = JSON.parse(store.prepare('SELECT data FROM snapshot WHERE id=1').get().data);
  const lot = listedPart(snapshot.partsCollection,index);
  app.chain.lot = lot;
  app.chain.sold = 1000;
  const current = {...snapshot,sold:1000,nextIndex:1000,phase:'secondary',marketLots:[lot]};
  store.prepare('UPDATE snapshot SET data=?,updated=? WHERE id=1').run(JSON.stringify(current),unix());
  return lot;
}

// Historical index state for a regular referrer: one sale was paid, two newer sales are available.
// No subsequent payout or receipt is inserted by the wallet or the browser test.
export function seedReferralHistory(db, wallet, release) {
  const referrer = db.prepare('SELECT id,code FROM users WHERE wallet=?').get(wallet);
  const friend = register(db, {id: 2, start: 'r_' + referrer.code});
  const buyer = account('referred shopper');
  db.prepare('UPDATE users SET wallet=? WHERE id=?').run(buyer, friend.id);
  const snapshot = JSON.parse(db.prepare('SELECT data FROM snapshot WHERE id=1').get().data);
  const collection = snapshot.partsCollection, gross = BigInt(snapshot.unitPriceNano);
  const fee = gross * BigInt(release.primaryFeeBps) / 10000n;
  const reward = fee * BigInt(release.referralShareBps) / 10000n;
  const previousPayout = digest('earlier paid referral message');
  const body = beginCell().storeUint(0x4450f102,32).storeAddress(Address.parse(wallet)).storeCoins(reward).endCell();
  db.prepare('INSERT INTO referral_withdrawals(collection,message,tx_hash,body_hash,beneficiary,reward_nano,total_nano,receipt_tx,received_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(collection,previousPayout,digest('earlier withdrawal'),body.hash().toString('hex'),wallet,String(reward),String(reward),digest('earlier receipt'),unix()-60);
  const add = db.prepare('INSERT INTO referral_trades(collection,kind,idx,nonce,buyer,beneficiary,user_id,previous_gross,gross,fee_nano,reward_nano,message,tx_hash,withdrawal) VALUES(?,0,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (let index = 0; index < 3; index++) {
    const settled = index === 0;
    add.run(collection,index,settled ? '10' : '11',buyer,wallet,referrer.id,index === 2 ? String(gross) : '0',
      String(gross),String(fee),String(reward),digest('sale message ' + index),digest('sale transaction ' + index),settled ? previousPayout : null);
  }
  db.prepare('UPDATE snapshot SET data=?,updated=? WHERE id=1')
    .run(JSON.stringify({...snapshot, sold: 3, nextIndex: 3}),unix());
  return {collection, rewards: {available: String(2n*reward), paid: String(reward), pending: '0', earned: String(3n*reward)}};
}
