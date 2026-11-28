// Test-only SDK boundary. The caller scripts a wallet decision. No bridge or signer is used.
export class TonConnect {
  constructor(options) { this.manifestUrl = options.manifestUrl; }
}

export class UserRejectsError extends Error {
  constructor() {
    super('The test wallet declined the request');
    this.code = 300;
  }
}

export class TonConnectUI {
  constructor(options) {
    const wallet = globalThis.durovTestWallet;
    this.account = wallet.account;
    this.connected = true;
    this.connectionRestored = Promise.resolve();
    this.modalState = {status: 'closed'};
    this.singleWalletModalState = {status: 'closed'};
    wallet.opened(options.connector.manifestUrl, options.actionsConfiguration.twaReturnUrl);
  }

  async sendTransaction(transaction, ui) {
    const choice = await globalThis.durovTestWallet.prompt(transaction, ui);
    if (choice === 'decline') throw new UserRejectsError();
    // An empty BoC is sufficient: a wallet return has no authority to settle an order.
    return {boc: 'te6cckEBAQEAAgAAAEysuc0='};
  }
}
