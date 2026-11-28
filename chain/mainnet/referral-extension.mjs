import { readFileSync } from 'node:fs';
import { beginCell, Cell, contractAddress, Dictionary, external, storeMessage } from '@ton/core';
import { WalletContractV5R1 } from '@ton/ton';
import { networkAddress } from '../../server/ton.mjs';

const mainnetAddress = value => networkAddress(value, '-239');
const v5CodeHash = WalletContractV5R1.create({publicKey:Buffer.alloc(32)}).init.code.hash();
const build = JSON.parse(readFileSync(new URL('../v5/build/ReferralExtension.json', import.meta.url), 'utf8'));
const code = Cell.fromBase64(build.code_boc64);
if (code.hash().toString('hex') !== build.hash.toLowerCase()) throw Error('Unexpected referral extension build.');

export function referralExtension(settings, publicKey) {
  if (settings.network !== '-239' || settings.contractVersion !== 5 || publicKey.length !== 32)
    throw Error('The referral extension requires the V5 mainnet release and an Ed25519 public key.');
  const wallet = mainnetAddress(settings.registrar);
  const collection = mainnetAddress(settings.partsCollection);
  if (!wallet.equals(mainnetAddress(settings.feeWallet)) || wallet.equals(mainnetAddress(settings.treasury)))
    throw Error('The referral extension requires the commission wallet.');
  const data = beginCell().storeAddress(wallet).storeAddress(collection).storeBuffer(publicKey).storeUint(0,32).endCell();
  const init = {code,data};
  return {address:contractAddress(0,init),wallet,collection,publicKey,init};
}

export function readWalletState(account, extension) {
  if (account?.state !== 'active' || !Cell.fromBase64(account.code).hash().equals(v5CodeHash))
    throw Error('The commission wallet must be an active Wallet V5 R1.');
  const data=Cell.fromBase64(account.data).beginParse();
  const signatureEnabled=data.loadBit(),seqno=data.loadUint(32),walletId=data.loadInt(32),publicKey=data.loadBuffer(32);
  const extensions=data.loadDict(Dictionary.Keys.BigUint(256),Dictionary.Values.Int(1));
  data.endParse();
  const extensionHash=BigInt('0x'+extension.address.hash.toString('hex'));
  return {signatureEnabled,seqno,walletId,publicKey,installed:extensions.has(extensionHash)};
}

export function readExtensionState(account, extension) {
  if (account?.state !== 'active' || !Cell.fromBase64(account.code).equals(extension.init.code))
    throw Error('The expected referral extension is not deployed.');
  const data=Cell.fromBase64(account.data).beginParse();
  if (!data.loadAddress().equals(extension.wallet) || !data.loadAddress().equals(extension.collection) ||
      !data.loadBuffer(32).equals(extension.publicKey)) throw Error('Unexpected referral extension configuration.');
  const seqno=data.loadUint(32);
  data.endParse();
  return {seqno,balance:BigInt(account.balance)};
}

export async function readAccount(read, address) {
  const response=await read('/api/v2/getAddressInformation?address='+encodeURIComponent(address.toRawString()));
  if (!response?.ok || !Number.isSafeInteger(response.result?.sync_utime) ||
      Math.abs(response.result.sync_utime-Math.floor(Date.now()/1000))>30) throw Error('Fresh TON account state is unavailable.');
  return response.result;
}

export function authorizationCell(extension, seqno, deadline, buyer, referrer) {
  return beginCell().storeUint(0x44500701,32).storeAddress(extension.address)
    .storeUint(seqno,32).storeUint(deadline,32).storeAddress(buyer).storeAddress(referrer).endCell();
}

export function externalBoc(address, body) {
  return beginCell().store(storeMessage(external({to:address,body}))).endCell().toBoc().toString('base64');
}

export function readBinding(request, extension) {
  const tx=request.transaction;
  if (!tx || tx.network!=='-239' || !mainnetAddress(tx.from).equals(extension.wallet) || tx.messages?.length!==1 ||
      !Number.isSafeInteger(tx.validUntil) || tx.validUntil<=Date.now()/1000 ||
      typeof request.id!=='string' || !/^[0-9a-f]{64}$/.test(request.id)) throw Error('Invalid referral request.');
  const message=tx.messages[0];
  if (message.amount!=='45000000' || !mainnetAddress(message.address).equals(extension.collection) ||
      Object.keys(message).some(key=>!['address','amount','payload'].includes(key))) throw Error('Invalid referral message.');
  const body=Cell.fromBase64(message.payload).beginParse();
  if (body.loadUint(32)!==0x44500103) throw Error('Invalid referral operation.');
  const buyer=body.loadAddress(),referrer=body.loadAddress();
  body.endParse();
  if (buyer.workChain!==0 || referrer.workChain!==0 || buyer.equals(referrer) ||
      buyer.equals(extension.collection) || referrer.equals(extension.collection)) throw Error('Invalid referral roles.');
  return {buyer,referrer};
}
