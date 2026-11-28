import { walletAddress } from './address.js';

const domain = network => network === '-3' ? 'https://testnet.tonscan.org' : 'https://tonscan.org';

export function nftExplorer(address, network) {
  const friendly = walletAddress(address);
  return friendly ? domain(network) + '/nft/' + friendly : '';
}

export function transactionExplorer(hash, network) {
  return /^[a-f0-9]{64}$/.test(hash) ? domain(network) + '/tx/' + hash : '';
}
