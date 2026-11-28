import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"

import "@contracts/fees-management"
import "@contracts/messages"
import "@contracts/types"
import "@wrappers/NftCollection.gen"
import "@wrappers/NftItem.gen"
import "@wrappers/utils"

const TEST_NOW = 2000000000
const CLOSE_AT = TEST_NOW + 90 * 86400
const DURATION = 7 * 86400
const PRICE = 100000019
const ORIGINAL_INDEX = 17
const TEST_NETWORK = -3

struct Fixture {
    vault: NftCollection
    original: NftItem
    registrar: address
    depositor: address
    treasury: address
    platform: address
    origin: OriginBinding
}

fun sendBody<T>(from: address, to: address, body: T, value: coins = ton("0.17")): SendResultList {
    return net.send(
        from,
        createMessage({ bounce: BounceMode.Only256BitsOfBody, dest: to, value, body }),
    );
}

fun makeFixture(primaryBps: uint16 = 137, expectedIndex: uint256 = ORIGINAL_INDEX): Fixture {
    testing.setNow(TEST_NOW);
    val official = testing.treasury("official fixture collection").address;
    val depositor = testing.treasury("original holder").address;
    val registrar = testing.treasury("registrar").address;
    val treasury = testing.treasury("shared treasury").address;
    val platform = testing.treasury("platform fee").address;
    // This local standard NFT is an independent account and performs a genuine TEP-62 transfer.
    val original = NftItem.fromStorage({ itemIndex: ORIGINAL_INDEX, collectionAddress: official });
    net.send(
        official,
        createMessage({
            bounce: BounceMode.NoBounce,
            dest: AutoDeployAddress { stateInit: original.stateInit! },
            value: ton("0.20"),
            body: MintPart {
                orderId: 9,
                buyer: depositor,
            },
        }),
    );
    val origin = OriginBinding {
        original: original.address,
        officialCollection: official,
        originalIndex: expectedIndex,
    };
    val config = ReleaseConfig {
        origin: origin.toCell(),
        wallets: ReleaseWallets {
            treasury,
            feeWallet: platform,
            registrar,
        }.toCell(),
        terms: ReleaseTerms {
            networkId: TEST_NETWORK,
            unitPrice: PRICE,
            primaryFeeBps: primaryBps,
            marketFeeBps: 251,
            auctionFeeBps: 300,
            primaryEndsAt: CLOSE_AT,
            auctionDuration: DURATION,
            auctionReserve: ton("2"),
        }.toCell(),
        content: CollectionContent {
            collectionUri: "https://example.invalid/collection.json",
            itemBaseUri: "https://example.invalid/parts/",
        }.toCell(),
    };
    val vault = NftCollection.fromStorage({ config: config.toCell() });
    expect(
        vault.deploy(depositor, { value: ton("1"), bounce: false }),
    ).toHaveSuccessfulDeploy({ to: vault.address });
    return {
        vault,
        original,
        registrar,
        depositor,
        treasury,
        platform,
        origin,
    };
}

fun deposit(f: Fixture): SendResultList {
    return f
        .original
        .sendTransferPayloadInline(
            f.depositor,
            41,
            f.vault.address,
            f.depositor,
            null,
            ton("0.08"),
            createEmptySlice(),
            { value: ton("0.2"), bounce: true },
        );
}

fun activate(f: Fixture) {
    sendBody(f.registrar, f.vault.address, AttestOrigin { binding: f.origin.toCell() });
    deposit(f);
    sendBody(f.depositor, f.vault.address, CheckOriginal {});
    expect(f.vault.getReleaseStatus().phase as int).toEqual(Phase.Trading as int);
    expect(f.original.getNftData().ownerAddress!).toEqual(f.vault.address);
}

fun quote(buyer: address, orderId: uint64, quantity: uint16): BuyParts {
    return {
        orderId,
        buyer,
        networkId: TEST_NETWORK,
        validUntil: max(CLOSE_AT, testing.getNow() + 300),
        quantity,
        unitPrice: PRICE,
        maxTotal: quantity * PRICE,
    };
}

fun purchaseValue(quantity: int): coins {
    return PRICE * quantity + CALL_GAS + MINT_BUDGET * quantity;
}

fun buy(vault: NftCollection, buyer: address, orderId: uint64, quantity: uint16): SendResultList {
    return sendBody(buyer, vault.address, quote(buyer, orderId, quantity), purchaseValue(quantity));
}

fun openOrder(vault: NftCollection, buyer: address, orderId: uint64, quantity: uint16): TxCursor {
    return testing.createTraceIterationCursor(
        buyer,
        createMessage({
            bounce: BounceMode.Only256BitsOfBody,
            dest: vault.address,
            value: purchaseValue(quantity),
            body: quote(buyer, orderId, quantity),
        }),
    );
}

fun mintUnits(vault: NftCollection, buyer: address, count: int, firstOrder: uint64) {
    var left = count;
    var id = firstOrder;
    while (left > 0) {
        val quantity = min(left, MAX_BATCH);
        buy(vault, buyer, id, quantity);
        left -= quantity;
        id += 1;
    }
}

fun voteUnits(
    vault: NftCollection,
    owner: address,
    round: uint32,
    sell: bool,
    first: int,
    count: int,
) {
    var index = first;
    repeat (count) {
        sendBody(owner, vault.getNftAddressByIndex(index), CastVote { round, sell }, VOTE_VALUE);
        index += 1;
    }
}

fun nftFixture(vault: NftCollection, buyer: address): NftItem {
    val index = vault.getCollectionData().nextItemIndex;
    buy(vault, buyer, index + 1, 1);
    val part = NftItem.fromAddress(vault.getNftAddressByIndex(index));
    expect(part.getNftData().ownerAddress!).toEqual(buyer);
    return part;
}

fun setupTest(): (NftCollection, address, OriginBinding) {
    val f = makeFixture();
    activate(f);
    return (f.vault, f.depositor, f.origin);
}

fun putInVault<T>(f: Fixture, index: int, seller: address, intent: T): SendResultList {
    val part = NftItem.fromAddress(f.vault.getNftAddressByIndex(index));
    return part.sendTransferPayloadInRef(
        seller,
        44,
        f.vault.address,
        seller,
        null,
        0,
        intent.toCell(),
        { value: ton("0.22"), bounce: true },
    );
}
