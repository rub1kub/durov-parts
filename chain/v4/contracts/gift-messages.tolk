struct (0x44500501) ConfirmGift {
    giftCommitment: uint256
}

struct (0x44500502) AttestGift {
    giftCommitment: uint256
}

struct (0x44500510) RequestGiftRound {
    round: uint32
}

struct (0x44500511) HolderRoundAck {
    round: uint32
    index: uint16
    holder: address
    issuedAt: uint32
}

struct (0x44500512) CastGiftVote {
    round: uint32
    choice: uint2
}

struct (0x44500513) GiftVoteAck {
    round: uint32
    index: uint16
    choice: uint2
    holder: address
    issuedAt: uint32
}

struct (0x44500514) FinishGiftVote {
    round: uint32
}

struct (0x44500515) StartPartProposal {
    round: uint32
    parts: cell
}

struct (0x44500516) CheckPartProposal {
    round: uint32
    cursor: uint8
    holder: address
    issuedAt: uint32
    parts: cell
}

struct (0x44500520) ReportGiftExecution {
    round: uint32
    choice: uint2
    gross: coins
    upgradeCost: coins
    evidenceHash: uint256
}

struct (0x44500521) FundGiftProceeds {
    round: uint32
    amount: coins
    evidenceHash: uint256
}
