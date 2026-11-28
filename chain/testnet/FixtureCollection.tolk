import "@stdlib/strings"
import "@contracts/messages"
import "@contracts/types"
import "@gen/NftItem.code"

struct FixtureStorage {
    holder: address
    instance: uint256
    confirmed: bool
    collectionUri: string
    itemUri: string
}

struct (0x4454f001) IssueTestOriginal {}

contract TestOriginalCollection {
    description: "One synthetic original for the public Durov Parts testnet pilot"
    storage: FixtureStorage
    incomingMessages: IssueTestOriginal | MintAck
}

fun original(s: FixtureStorage): AutoDeployAddress {
    return calcDeployedNftItem(0, contract.getAddress(), nftItemCompiledCode());
}

fun onInternalMessage(in: InMessage) {
    val network = blockchain.configParam(19);
    assert (network != null && network.beginParse().loadInt(32) == -3) throw 740;
    if (in.body.isEmpty()) {
        return;
    }
    var s = FixtureStorage.fromCell(contract.getData());
    val msg = lazy FixtureMessage.fromSlice(in.body);
    match (msg) {
        IssueTestOriginal => {
            assert (in.senderAddress == s.holder && in.valueCoins >= ton("0.10")) throw 741;
            if (!s.confirmed) {
                val mint = createMessage({
                    bounce: BounceMode.Only256BitsOfBody,
                    dest: original(s),
                    value: ton("0.07"),
                    body: MintPart {
                        orderId: 1,
                        buyer: s.holder,
                    },
                });
                mint.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
            }
        }
        MintAck => {
            assert (
                in.senderAddress == original(s).calculateAddress() && msg.index == 0 &&
                msg.orderId == 1
            ) throw 742;
            s.confirmed = true;
            contract.setData(s.toCell());
        }
        else => {
            throw 0xffff;
        }
    }
}

type FixtureMessage = IssueTestOriginal | MintAck

fun onBouncedMessage(_in: InMessageBounced) {}

get fun get_collection_data(): CollectionDataReply {
    val s = FixtureStorage.fromCell(contract.getData());
    return {
        nextItemIndex: s.confirmed ? 1 : 0,
        collectionMetadata: s.collectionUri.prefixWith01() as unknown as cell,
        ownerAddress: s.holder,
    };
}

get fun get_nft_address_by_index(index: int): address {
    assert (index == 0) throw 743;
    return original(FixtureStorage.fromCell(contract.getData())).calculateAddress();
}

get fun get_nft_content(index: int, _individual: cell): cell {
    assert (index == 0) throw 743;
    return FixtureStorage.fromCell(contract.getData()).itemUri.prefixWith01() as unknown as cell;
}
