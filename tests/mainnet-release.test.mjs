import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Address, beginCell, Cell, contractAddress} from '@ton/core';
import {activationRequests,checkLegacyAtCutover,prepare,verify} from '../chain/mainnet/release.mjs';
import {walletAddress} from '../web/address.js';
import {matchesPriceChange} from '../web/price-signature.js';
import {primaryPriceRequest} from '../server/primary-pricing.mjs';
import {priceNanoFromInput} from '../server/price-input.mjs';

const wallet=role=>new Address(0,createHash('sha256').update('fixture '+role).digest());
const base={network:'-239',custodian:wallet('custodian').toRawString(),registrar:wallet('registrar').toRawString(),
  treasury:wallet('treasury').toRawString(),feeWallet:wallet('fees').toRawString(),referralShareBps:8000,
  giftReference:'isolated mainnet emulator gift',primaryPriceNano:'1000000000',primaryFeeBps:300,secondaryFeeBps:500,settlementFeeBps:0};

test('the price form accepts exactly the requested TON message and fresh revision',()=>{
  const settings={...base,contractVersion:5,partsCollection:wallet('collection').toRawString()},now=2_000_000_000;
  const current={unitPrice:3490000000n,revision:7};
  for(const input of ['0.01','1','3,95','999999999999999.99']) {
    const nano=priceNanoFromInput(input),tx=primaryPriceRequest(settings,current,input,7,now);
    const accept=(wire=tx,amount=nano,revision=7)=>matchesPriceChange(wire,settings.treasury,settings.partsCollection,revision,amount,now);
    assert.equal(accept(),true);
    assert.equal(accept(tx,nano+10000000n),false);assert.equal(accept(tx,nano,6),false);
    assert.equal(accept({...tx,validUntil:tx.validUntil-5}),false);
    assert.equal(accept({...tx,from:settings.feeWallet}),false);
    assert.equal(accept({...tx,messages:[{...tx.messages[0],address:settings.feeWallet}]}),false);
    assert.equal(accept({...tx,messages:[...tx.messages,...tx.messages]}),false);
    assert.equal(accept({...tx,messages:[{...tx.messages[0],amount:'50000000'}]}),false);
    assert.equal(accept({...tx,messages:[{...tx.messages[0],stateInit:'unused'}]}),false);
    const body=Cell.fromBase64(tx.messages[0].payload).beginParse();
    assert.equal(body.loadUint(32),0x44500601);assert.equal(body.loadUint(32),7);
    assert.equal(body.loadUint(32),tx.validUntil);assert.equal(body.loadCoins(),nano);body.endParse();
  }
  for(const input of ['0','3.49','3,499','-1','4e1']) assert.throws(()=>primaryPriceRequest(settings,current,input,7,now));
});

test('mainnet preparation binds the exact gift, code, price and metadata, independently of the pilot',async()=>{
  const {settings,layout}=prepare(base);
  const testnet=JSON.parse(readFileSync(new URL('../config/testnet.json',import.meta.url)));
  assert.notEqual(settings.partsCollectionCodeHash,testnet.partsCollectionCodeHash);
  assert.notEqual(settings.itemCodeHash,testnet.itemCodeHash);
  const cell=Cell.fromBoc(layout.config.toBoc())[0].beginParse();
  const gift=cell.loadRef().beginParse(),roles=cell.loadRef().beginParse(),terms=cell.loadRef().beginParse(),content=cell.loadRef().beginParse();
  assert.ok(gift.loadAddress().equals(wallet('custodian')));assert.equal(gift.loadBuffer(32).toString('hex'),settings.giftCommitment);
  for(const role of ['treasury','fees','registrar']) assert.ok(roles.loadAddress().equals(wallet(role)));
  assert.equal(terms.loadInt(32),-239);assert.equal(terms.loadCoins(),1000000000n);
  assert.deepEqual([terms.loadUint(16),terms.loadUint(16),terms.loadUint(16)],[300,500,0]);
  assert.equal(content.loadRef().beginParse().loadStringTail(),settings.metadataBase+'collection.json');
  assert.equal(content.loadRef().beginParse().loadStringTail(),'https://durov.grampump.app/nft/');
  const target=Address.parse(settings.partsCollection);
  assert.ok(contractAddress(0,{code:Cell.fromBoc(layout.init.code.toBoc())[0],data:beginCell().storeUint(0,8).storeRef(Cell.fromBoc(layout.config.toBoc())[0]).endCell()}).equals(target));
  assert.throws(()=>prepare({...base,registrar:base.custodian}));
  assert.throws(()=>prepare({...base,network:'-3'}));assert.throws(()=>prepare({...base,primaryPriceNano:null}));
  assert.throws(()=>prepare({...base,treasury:wallet('treasury').toString({testOnly:true})}));
  await assert.rejects(verify({settings,layout},async()=>({last:{global_id:-3}})),/mainnet/);
  await assert.rejects(verify({settings,layout},async path=>path.includes('masterchainInfo')?{last:{global_id:-239}}:{ok:true,result:{state:'uninitialized'}}),/not deployed/);
});

test('UQ display normalizes raw, bounceable, testnet and legacy base64 addresses without changing the wallet',()=>{
  for (const role of ['account','referral','purchase','NFT']) {
    const account=wallet(role),canonical=account.toString({bounceable:false,urlSafe:true});
    for(const address of [account.toRawString(),canonical,account.toString(),account.toString({testOnly:true}),account.toString({testOnly:true,bounceable:false,urlSafe:false})])
      assert.equal(walletAddress(address),canonical);
  }
  assert.equal(walletAddress('UQ'+'0'.repeat(46)),'');assert.equal(walletAddress('0:12345'),'');
});

test('the approved replacement collection directly mints the same edition at the new address',async()=>{
  const offer=JSON.parse(readFileSync(new URL('../config/release.json',import.meta.url)));
  const roles={custodian:offer.treasury,registrar:offer.feeWallet};
  const current=prepare({...offer,...roles});
  const old=prepare({...offer,...roles,contractVersion:4,primaryPriceNano:'4200000000'});
  assert.equal(old.settings.partsCollection,'UQDjBxoE7cRpm_6BWCoc_efhAd1JnBstWvDbMmvwJ0718qxY');
  assert.equal(current.settings.partsCollection,'UQADFssmg8PdWB1Lg3NBQLZQaBW7HfW04dSobQuvBf9TT12_');
  assert.equal(old.settings.itemCodeHash,current.settings.itemCodeHash);
  assert.equal(old.settings.giftCommitment,current.settings.giftCommitment);
  assert.notEqual(old.settings.partsCollectionCodeHash,current.settings.partsCollectionCodeHash);
  for (const index of [0,416,999]) assert.ok(!old.layout.itemAt(index).equals(current.layout.itemAt(index)));
  assert.equal(current.settings.metadataBase,'https://durov.grampump.app/nft/v5/');
  const requests=activationRequests(current);
  assert.deepEqual(requests.map(r=>r.action),['deploy','confirm','attest']);
  assert.deepEqual(requests.map(r=>r.transaction.messages[0].amount),['180000000','40000000','40000000']);
  for (const {transaction} of requests) assert.ok(Address.parse(transaction.messages[0].address).equals(Address.parse(current.settings.partsCollection)));
  assert.throws(()=>activationRequests(prepare({...offer,...roles,contractVersion:4})),/approved edition/);
  assert.throws(()=>prepare({...offer,...roles,primaryPriceNano:'3950000000'}),/opens at/);
  const oldHead=n=>async path=>{
    assert.equal(new URL(path,'https://fixture').searchParams.get('address'),old.layout.release.toRawString());
    const bytes=beginCell().storeUint(4,8).storeUint(1,8).storeBit(1).storeBit(1).storeUint(n,16).storeUint(0,16)
      .storeRef(Cell.fromBoc(old.layout.config.toBoc())[0]).endCell();
    return {ok:true,result:{state:'active',code:old.layout.init.code.toBoc().toString('base64'),data:bytes.toBoc().toString('base64'),sync_utime:Math.floor(Date.now()/1000)}};
  };
  assert.deepEqual(await checkLegacyAtCutover(current,oldHead(0)),{allocated:0,confirmed:0});
  await assert.rejects(checkLegacyAtCutover(current,oldHead(1)),/allocated NFTs/);
});
