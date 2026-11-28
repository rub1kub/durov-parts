import "@stdlib/gas-payments"
import "@v3/messages"

const BINDING_VALUE = ton("0.045")
const WALLET_VALUE = ton("0.06")
const STORAGE_RESERVE = ton("0.02")
const MAX_REQUEST_AGE = 120

struct ReferralStorage {
    wallet: address
    collection: address
    publicKey: uint256
    seqno: uint32 = 0
}

struct (0x44500701) ReferralAuthorization {
    extension: address
    seqno: uint32
    expiresAt: uint32
    buyer: address
    referrer: address
}

struct SignedReferral {
    signature: bits512
    authorization: Cell<ReferralAuthorization>
}

// Wallet V5 R1 accepts a send action list followed by optional extension actions.
struct (0x0ec3c86d) WalletSendMessage {
    previous: cell
    mode: uint8
    message: cell
}

struct (0x6578746e) WalletReferralAction {
    queryId: uint64
    outgoing: Cell<WalletSendMessage>?
    hasExtensionActions: bool = false
}

contract ReferralExtension {
    storage: ReferralStorage
    storageAtDeployment: ReferralStorage
    incomingMessages: SignedReferral
    outgoingMessages: WalletReferralAction
}

fun onInternalMessage(in: InMessage) {
    assert (in.body.isEmpty()) throw 0xFFFF;
}

fun onBouncedMessage(_in: InMessageBounced) {}

fun onExternalMessage(body: slice) {
    val request = SignedReferral.fromSlice(body);
    val authorization = request.authorization.load();
    var storage = ReferralStorage.fromCell(contract.getData());
    assert (authorization.extension == contract.getAddress()) throw 101;
    assert (authorization.seqno == storage.seqno && storage.seqno < 0xffffffff) throw 102;
    val now = blockchain.now();
    assert (
        authorization.expiresAt > now && authorization.expiresAt <= now + MAX_REQUEST_AGE
    ) throw 103;
    assert (
        authorization.buyer != authorization.referrer &&
        authorization.buyer != storage.collection &&
        authorization.referrer != storage.collection &&
        authorization.buyer.getWorkchain() == 0 &&
        authorization.referrer.getWorkchain() == 0
    ) throw 104;
    assert (
        isSignatureValid(
            request.authorization.hash(),
            request.signature as slice,
            storage.publicKey,
        )
    ) throw 105;
    assert (contract.getOriginalBalance() >= WALLET_VALUE + STORAGE_RESERVE) throw 106;

    acceptExternalMessage();
    storage.seqno += 1;
    contract.setData(storage.toCell());

    val binding = createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: storage.collection,
        value: BINDING_VALUE,
        body: BindReferral {
            buyer: authorization.buyer,
            referrer: authorization.referrer,
        },
    });
    val actions = WalletSendMessage {
        previous: createEmptyCell(),
        mode: SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL,
        message: binding.messageCell,
    }.toCell();
    val requestToWallet = createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: storage.wallet,
        value: WALLET_VALUE,
        body: WalletReferralAction {
            queryId: authorization.seqno as uint64,
            outgoing: actions,
        },
    });
    requestToWallet.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
}

get fun seqno(): int {
    return ReferralStorage.fromCell(contract.getData()).seqno;
}
