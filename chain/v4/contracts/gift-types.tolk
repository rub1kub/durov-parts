import "@v3/types"

struct TelegramGift {
    custodian: address
    commitment: uint256
}

struct GiftTerms {
    networkId: int32
    unitPrice: coins
    primaryFeeBps: uint16
    marketFeeBps: uint16
    settlementFeeBps: uint16
    primaryEndsAt: uint32
}

struct GiftConfig {
    gift: Cell<TelegramGift>
    wallets: Cell<ReleaseWallets>
    terms: Cell<GiftTerms>
    content: Cell<CollectionContent>
}

struct (0x00) GiftInit {
    config: Cell<GiftConfig>
}

enum GiftPhase: uint8 {
    AwaitingReadiness
    Trading
    AwaitingReport
    AwaitingProceeds
    Settled
}

enum GiftVoteState: uint8 {
    Idle
    Open
    NoMajority
    Keep
    Sell
    UpgradeSell
}

struct GiftBallot {
    round: uint32 = 0
    state: GiftVoteState = GiftVoteState.Idle
    openedAt: uint32 = 0
    endsAt: uint32 = 0
    nextOpenAt: uint32 = 0
    keepVotes: uint16 = 0
    sellVotes: uint16 = 0
    upgradeSellVotes: uint16 = 0
    votes: map<uint16, uint2> = []
}

struct ExecutionMoney {
    gross: coins = 0
    upgradeCost: coins = 0
    expectedDeposit: coins = 0
    deposited: coins = 0
    platformFee: coins = 0
    distributable: coins = 0
    perPart: coins = 0
}

struct GiftExecution {
    round: uint32 = 0
    choice: int8 = -1
    reportedAt: uint32 = 0
    fundedAt: uint32 = 0
    redeemed: uint16 = 0
    evidenceHash: uint256 = 0
    amounts: Cell<ExecutionMoney>
}

struct GiftExchange {
    lots: map<uint16, Cell<Lot>> = []
    ballot: Cell<GiftBallot>
    execution: Cell<GiftExecution>
}

struct (0x04) GiftStorage {
    phase: GiftPhase = GiftPhase.AwaitingReadiness
    custodianReady: bool = false
    registrarReady: bool = false
    nextIndex: uint16 = 0
    soldCount: uint16 = 0
    config: Cell<GiftConfig>
    book: Cell<PrimaryBook>
    ledger: Cell<Ledger>
    exchange: Cell<GiftExchange>
}

fun GiftStorage.save(self) {
    contract.setData(self.toCell());
}

fun GiftStorage.load(): GiftStorage {
    return GiftStorage.fromCell(contract.getData());
}

fun GiftStorage.trading(self): bool {
    return self.phase == GiftPhase.Trading;
}

struct GiftGovernanceReply {
    version: int
    round: int
    state: int
    openedAt: int
    endsAt: int
    nextOpenAt: int
    keepVotes: int
    sellVotes: int
    upgradeSellVotes: int
    threshold: int
    total: int
    canRequestRound: bool
}

struct GiftExecutionReply {
    phase: int
    custodianReady: bool
    registrarReady: bool
    round: int
    choice: int
    reportedAt: int
    fundedAt: int
    gross: coins
    upgradeCost: coins
    expectedDeposit: coins
    deposited: coins
    platformFee: coins
    distributable: coins
    perPart: coins
    redeemed: int
    evidenceHash: uint256
}

struct GiftReleaseStatus {
    phase: int
    custodianReady: bool
    registrarReady: bool
    nextIndex: int
    soldCount: int
    denominator: int
    secondaryUnlocked: bool
    tradingOpen: bool
}
