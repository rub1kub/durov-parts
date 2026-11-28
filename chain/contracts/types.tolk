struct OriginBinding {
    original: address
    officialCollection: address
    originalIndex: uint256
}

struct ReleaseWallets {
    treasury: address
    feeWallet: address
    registrar: address
}

struct ReleaseTerms {
    networkId: int32
    unitPrice: coins
    primaryFeeBps: uint16
    marketFeeBps: uint16
    auctionFeeBps: uint16
    primaryEndsAt: uint32
    auctionDuration: uint32
    auctionReserve: coins
}

struct CollectionContent {
    collectionUri: string
    itemBaseUri: string
}

struct ReleaseConfig {
    origin: Cell<OriginBinding>
    wallets: Cell<ReleaseWallets>
    terms: Cell<ReleaseTerms>
    content: Cell<CollectionContent>
}

struct (0x00) ReleaseInit {
    config: Cell<ReleaseConfig>
}

struct OrderKey {
    buyer: address
    orderId: uint64
}

struct Order {
    firstIndex: uint16
    quantity: uint16
    confirmed: uint16 = 0
    referrer: address?
}

struct Unit {
    buyer: address
    orderId: uint64
    confirmed: bool = false
}

struct Attribution {
    referrer: address?
}

struct PrimaryBook {
    orders: map<OrderKey, Order> = []
    units: map<uint16, Unit> = []
    referrals: map<address, Attribution> = []
}

struct Ledger {
    credits: map<address, coins> = []
    referralCredits: map<address, coins> = []
    liabilities: coins = 0
    primaryGross: coins = 0
    marketGross: coins = 0
    auctionGross: coins = 0
}

enum Phase: uint8 {
    AwaitingDeposit
    Trading
    Bidding
    DeliveringOriginal
    Settled
}

enum LotState: uint8 {
    Listed
    Returning
    Selling
    Closed
    Redeemed
}

struct Lot {
    sequence: uint64
    seller: address
    price: coins
    state: LotState
    buyer: address? = null
    referrer: address? = null
}

struct Auction {
    round: uint32 = 0
    endsAt: uint32 = 0
    bidder: address? = null
    bid: coins = 0
    deliveryId: uint64 = 0
    payoutPerPart: coins = 0
    claimed: uint16 = 0
}

enum VoteState: uint8 {
    Idle
    Open
    Keep
    SellApproved
}

struct Ballot {
    round: uint32 = 0
    state: VoteState = VoteState.Idle
    openedAt: uint32 = 0
    endsAt: uint32 = 0
    keepVotes: uint16 = 0
    sellVotes: uint16 = 0
    votes: map<uint16, bool> = []
}

struct GovernanceStatus {
    version: int
    round: int
    state: int
    openedAt: int
    endsAt: int
    keepVotes: int
    sellVotes: int
    threshold: int
    total: int
    canOpen: bool
    canStartAuction: bool
}

struct Exchange {
    lots: map<uint16, Cell<Lot>> = []
    auction: Cell<Auction>
    ballot: Cell<Ballot>
}

struct (0x01) NftCollectionStorage {
    phase: Phase = Phase.AwaitingDeposit
    receivedOriginal: bool = false
    verifiedStatic: bool = false
    attestedOrigin: bool = false
    nextIndex: uint16 = 0
    soldCount: uint16 = 0
    config: Cell<ReleaseConfig>
    book: Cell<PrimaryBook>
    ledger: Cell<Ledger>
    exchange: Cell<Exchange>
}

fun NftCollectionStorage.load(): NftCollectionStorage {
    return NftCollectionStorage.fromCell(contract.getData());
}

fun NftCollectionStorage.save(self) {
    contract.setData(self.toCell());
}

struct ReleaseStatus {
    phase: Phase
    receivedOriginal: bool
    verifiedStatic: bool
    attestedOrigin: bool
    nextIndex: int
    soldCount: int
    denominator: int
    secondaryUnlocked: bool
    tradingOpen: bool
}

struct CollectionDataReply {
    nextItemIndex: int
    collectionMetadata: cell
    ownerAddress: address
}

struct NftItemStorageNotInitialized {
    itemIndex: uint16
    collectionAddress: address
}

struct Custody {
    previousOwner: address
    intent: uint8
    price: coins
}

struct ItemHistory {
    mintOrder: uint64
    initialBuyer: address
    sequence: uint64 = 0
    lastDelivered: uint64 = 0
    marketEnabled: bool = false
    custody: Cell<Custody>? = null
}

struct NftItemStorage {
    itemIndex: uint16
    collectionAddress: address
    ownerAddress: address
    content: string
    history: Cell<ItemHistory>
}

struct NftDataReply {
    isInitialized: bool
    itemIndex: int
    collectionAddress: address
    ownerAddress: address? = null
    content: string? = null
}

fun NftItemStorage.save(self) {
    contract.setData(self.toCell());
}

fun calcDeployedNftItem(index: uint16, collection: address, code: cell): AutoDeployAddress {
    val initial = NftItemStorageNotInitialized {
        itemIndex: index,
        collectionAddress: collection,
    };
    return { stateInit: { code, data: initial.toCell() } };
}
