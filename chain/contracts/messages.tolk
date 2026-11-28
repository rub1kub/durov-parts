import "types"

struct (0x44500101) AttestOrigin {
    binding: Cell<OriginBinding>
}

struct (0x44500102) CheckOriginal {}

struct (0x44500103) BindReferral {
    buyer: address
    referrer: address?
}

struct (0x44500104) BuyParts {
    orderId: uint64
    buyer: address
    networkId: int32
    validUntil: uint32
    quantity: uint16
    unitPrice: coins
    maxTotal: coins
}

struct (0x44500105) MintPart {
    orderId: uint64
    buyer: address
}

struct (0x44500106) MintAck {
    orderId: uint64
    index: uint16
}

struct (0x44500107) RetryMint {
    index: uint16
}

struct (0x44500108) Withdraw {}

struct (0x44500201) ListPart {
    price: coins
}

struct (0x44500202) RedeemPart {}

struct (0x44500203) PartInCustody {
    index: uint16
    sequence: uint64
    seller: address
    intent: uint8
    price: coins
}

struct (0x44500204) DeliverPart {
    sequence: uint64
    receiver: address
}

struct (0x44500205) PartDelivered {
    index: uint16
    sequence: uint64
}

struct (0x44500206) SyncPart {}

struct (0x44500207) CancelLot {
    index: uint16
    sequence: uint64
}

struct (0x44500208) BuyLot {
    index: uint16
    sequence: uint64
    price: coins
    validUntil: uint32
}

struct (0x44500209) RetryLot {
    index: uint16
    sequence: uint64
}

struct (0x44500301) StartAuction {}

struct (0x44500302) Bid {
    round: uint32
    amount: coins
}

struct (0x44500303) FinishAuction {
    round: uint32
}

struct (0x44500304) RetryOriginal {
    round: uint32
}

struct (0x44500401) OpenVote {
    round: uint32
}

struct (0x44500402) CastVote {
    round: uint32
    sell: bool
}

struct (0x44500403) VoteAck {
    round: uint32
    index: uint16
    sell: bool
    voter: address
    castAt: uint32
}

struct (0x44500404) FinishVote {
    round: uint32
}

struct (0x2fcb26a2) RequestStaticData {
    queryId: uint64
}

struct (0x8b771735) ResponseStaticData {
    queryId: uint64
    itemIndex: uint256
    collectionAddress: address
}

struct (0b0) PayloadInline {
    value: RemainingBitsAndRefs
}

struct (0b1) PayloadInRef {
    value: Cell<RemainingBitsAndRefs>
}

struct (0x05138d91) NotificationForNewOwner {
    queryId: uint64
    oldOwnerAddress: address
    @abi.clientType(PayloadInline | PayloadInRef)
    payload: RemainingBitsAndRefs
}

struct (0xd53276db) ReturnExcessesBack {
    queryId: uint64
}

struct (0x5fcc3d14) AskToChangeOwnership {
    queryId: uint64
    newOwnerAddress: address
    sendExcessesTo: address?
    customPayload: cell?
    forwardTonAmount: coins
    @abi.clientType(PayloadInline | PayloadInRef)
    forwardPayload: RemainingBitsAndRefs
}

struct (0x44500109) RecoverDeposit {}

struct (0x4450020a) EnablePartMarket {
    index: uint16
}

struct (0x4450020b) MarketEnabled {
    changeTo: address
}

struct TradeAmounts {
    previousGross: coins
    gross: coins
    fee: coins
    reward: coins
}

struct (0x4450f101) TradeSettled {
    kind: uint8
    index: uint16
    nonce: uint64
    buyer: address
    referrer: address?
    amounts: Cell<TradeAmounts>
}

struct (0x4450f102) ReferralWithdrawal {
    beneficiary: address
    reward: coins
}
