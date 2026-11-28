import { copy, locale } from './i18n.js';
import { TonConnect, TonConnectUI, UserRejectsError } from '@tonconnect/ui';
import { base, expectedNetwork, pilot } from './environment.js';

let ui;
const cancelled = () => new Error(copy.cancelled);
const memory = new Map();
const walletKey = key => 'dp.transport.' + expectedNetwork + '.' + key;
const transportStorage = {
  async getItem(key) { try { return localStorage.getItem(walletKey(key)) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; } },
  async setItem(key, value) { memory.set(key, value); try { localStorage.setItem(walletKey(key), value); } catch {} },
  async removeItem(key) { memory.delete(key); try { localStorage.removeItem(walletKey(key)); } catch {} },
};

function client(returnUrl) {
  const theme = document.documentElement.classList.contains('dark') ? 'DARK' : 'LIGHT';
  if (!ui) {
    ui = new TonConnectUI({
      connector: new TonConnect({ manifestUrl: location.origin + base + 'tonconnect-manifest.json', storage: transportStorage, analytics: { mode: 'off' } }),
      language: locale,
      uiPreferences: { theme },
      actionsConfiguration: { twaReturnUrl: returnUrl },
      enableAndroidBackHandler: false,
      analytics: { mode: 'off' },
    });
  } else ui.uiOptions = { uiPreferences: { theme }, language: locale };
  return ui;
}
export function walletMessageCapacity() {
  const feature=ui?.wallet?.device?.features?.find(item=>item && typeof item==='object' && item.name==='SendTransaction');
  return Number.isInteger(feature?.maxMessages)?Math.max(1,Math.min(4,feature.maxMessages)):1;
}
export function updateLanguage() {
  if (ui) ui.uiOptions = { language: locale };
}

export function closeWalletModal(reason = 'action-cancelled') {
  if (ui?.singleWalletModalState.status === 'opened') ui.closeSingleWalletModal(reason);
  else if (ui?.modalState.status === 'opened') ui.closeModal(reason);
  else return false;
  return true;
}

function selectWallet(sdk, signal, onModal) {
  return new Promise((resolve, reject) => {
    const subscriptions = [];
    const abort = () => finish(reject, cancelled());
    const timer = setTimeout(() => finish(reject, new Error(copy.proofExpired)), 300000);
    let settled = false;
    function finish(callback, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      subscriptions.forEach(unsubscribe => unsubscribe());
      closeWalletModal(callback === resolve ? 'wallet-selected' : 'action-cancelled');
      onModal(false);
      callback(value);
    }
    const watchModal = () => {
      let opened = false;
      return state => {
        if (state.status === 'opened') opened = true;
        onModal(sdk.modalState.status === 'opened' || sdk.singleWalletModalState.status === 'opened');
        if (opened && state.closeReason === 'action-cancelled') abort();
      };
    };
    subscriptions.push(sdk.onStatusChange(wallet => {
      if (wallet) finish(resolve, wallet);
    }, error => {
      const detail = /network|chain/i.test(error.name + error.message) ? (pilot ? copy.needTestnet : copy.wrongNetwork)
        : /reject|declin/i.test(error.name + error.message) ? copy.walletDeclined
        : copy.walletFailed;
      finish(reject, new Error(detail));
    }));
    subscriptions.push(sdk.onModalStateChange(watchModal()), sdk.onSingleWalletModalStateChange(watchModal()));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else sdk.openModal().catch(() => finish(reject, new Error(copy.walletListError)));
  });
}

export async function linkWallet({ request, network, returnUrl, signal, onStage, onModal }) {
  const sdk = client(returnUrl);
  await sdk.connectionRestored;
  if (signal.aborted) throw cancelled();
  // A restored transport carries no new proof for this Telegram session.
  if (sdk.connected) await sdk.disconnect();
  sdk.setConnectionNetwork(network);
  sdk.setConnectRequestParameters({ state: 'loading' });
  try {
    const { payload } = await request('wallet/challenge', {});
    if (signal.aborted) throw cancelled();
    sdk.setConnectRequestParameters({ state: 'ready', value: { tonProof: payload } });
    onStage(copy.confirmWallet);
    const wallet = await selectWallet(sdk, signal, onModal);
    if (wallet.account.chain !== network) throw new Error(pilot ? copy.needTestnet : copy.wrongNetwork);
    const proof = wallet.connectItems?.tonProof?.proof;
    if (!proof) throw new Error(copy.missingProof);
    onStage(copy.verifying);
    return await request('wallet/link', { account: wallet.account, proof: { ...proof, timestamp: Number(proof.timestamp) } });
  } finally {
    sdk.setConnectRequestParameters(null);
  }
}

export async function disconnectWallet(returnUrl) {
  const sdk = client(returnUrl);
  await sdk.connectionRestored;
  if (sdk.connected) await sdk.disconnect();
}

export async function signTransaction(transaction, verifiedWallet, returnUrl, beforeSend, mismatch = copy.reconnectBuyer) {
  const sdk = client(returnUrl);
  await sdk.connectionRestored;
  if (transaction.network !== expectedNetwork) throw new Error(pilot ? copy.needTestnet : copy.wrongNetwork);
  if (sdk.account?.chain !== transaction.network || !verifiedWallet || sdk.account?.address !== verifiedWallet || transaction.from !== verifiedWallet) {
    throw new Error(mismatch);
  }
  if (transaction.validUntil <= Date.now() / 1000) throw new Error(copy.quoteExpired);
  beforeSend();
  try {
    const receipt = await sdk.sendTransaction(transaction, { modals: ['before'], notifications: [] });
    return typeof receipt?.boc === 'string' && receipt.boc.length > 0 ? 'submitted' : 'unknown';
  } catch (error) {
    return error instanceof UserRejectsError || error?.code === 300 ? 'declined' : 'unknown';
  }
}
export { signTransaction as signBatch };
