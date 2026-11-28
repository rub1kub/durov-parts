import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/gift-messages"
import "@contracts/gift-types"
import "@v3/errors"
import "@network/settings"
import "@v3/fees-management"
import "@v3/messages"
import "@v3/types"
import "@wrappers/NftCollection.gen"
import "@wrappers/NftItem.gen"

const NOW = 2000000000
const GIFT = 0x475446495854555245
const PRICE = ton("0.01")

struct Fixture {
    v: NftCollection
    c: address
    r: address
    t: address
    fee: address
    owner: address
    second: address
    config: Cell<GiftConfig>
}

fun networkIdForTest(id: int32) {
    var cfg = testing.getConfig();
    cfg.set(19, beginCell().storeInt(id, 32).endCell());
    expect(testing.setConfig(cfg)).toBeTrue();
}

fun fixture(marketFeeBps: uint16 = 500, unitPrice: coins = PRICE, primaryFeeBps: uint16 = 0): Fixture {
    networkIdForTest(RELEASE_NETWORK_ID);
    testing.setNow(NOW);
    val c = testing.treasury("custodian").address;
    val r = testing.treasury("registrar").address;
    val t = testing.treasury("treasury").address;
    val fee = testing.treasury("fees").address;
    val owner = testing.treasury("holder").address;
    val second = testing.treasury("second holder").address;
    val config = GiftConfig {
        gift: TelegramGift {
            custodian: c,
            commitment: GIFT,
        }.toCell(),
        wallets: ReleaseWallets {
            treasury: t,
            feeWallet: fee,
            registrar: r,
        }.toCell(),
        terms: GiftTerms {
            networkId: RELEASE_NETWORK_ID,
            unitPrice,
            primaryFeeBps,
            marketFeeBps,
            settlementFeeBps: 500,
            primaryEndsAt: NOW + 300,
        }.toCell(),
        content: CollectionContent {
            collectionUri: "https://durov.grampump.app/test/nft/collection.json",
            itemBaseUri: "https://durov.grampump.app/test/nft/",
        }.toCell(),
    }.toCell();
    val v = NftCollection.fromStorage({ config });
    expect(
        v.deploy(c, { value: ton("1"), bounce: false }),
    ).toHaveSuccessfulDeploy({ to: v.address });
    return {
        v,
        c,
        r,
        t,
        fee,
        owner,
        second,
        config,
    };
}

fun send<T>(from: address, to: address, msg: T, value: coins = CALL_GAS): SendResultList {
    return net.send(
        from,
        createMessage({ bounce: BounceMode.Only256BitsOfBody, dest: to, value, body: msg }),
    );
}

fun ready(f: Fixture) {
    send(f.c, f.v.address, ConfirmGift { giftCommitment: GIFT });
    send(f.r, f.v.address, AttestGift { giftCommitment: GIFT });
    expect(f.v.getGiftExecution().phase).toEqual(1);
}

fun mint(f: Fixture, count: int) {
    var left = count;
    var id = f.v.getReleaseStatus().nextIndex + 1;
    while (left > 0) {
        val n = min(left, MAX_BATCH);
        val purchase = BuyParts {
            orderId: id,
            buyer: f.owner,
            networkId: RELEASE_NETWORK_ID,
            validUntil: testing.getNow() + 300,
            quantity: n,
            unitPrice: PRICE,
            maxTotal: n * PRICE,
        };
        send(f.owner, f.v.address, purchase, n * (PRICE + MINT_BUDGET) + CALL_GAS);
        left -= n;
        id += 1;
    }
}

fun proposalParts(count: int, last: int = 10): cell {
    var entries = beginCell();
    var i = 0;
    repeat (count) {
        entries.storeUint(i == count - 1 ? last : i, 16);
        i += 1;
    }
    return entries.endCell();
}

fun open(f: Fixture, r: uint32) {
    val part = f.v.getNftAddressByIndex(0);
    if (RELEASE_NETWORK_ID == -239) {
        testing.setNow(testing.getNow() + 1);
        expect(send(f.owner, part, StartPartProposal {round: r, parts: proposalParts(11)}, ton("0.16")))
            .toHaveSuccessfulTx<HolderRoundAck>({to: f.v.address});
    } else {
        expect(send(f.owner, part, RequestGiftRound {round: r}, VOTE_VALUE))
            .toHaveSuccessfulTx<HolderRoundAck>({to: f.v.address});
    }
    expect(f.v.getGiftGovernance().round).toEqual(r);
    testing.setNow(testing.getNow() + 1);
}

fun votes(f: Fixture, r: uint32, choice: uint2, start: int, count: int) {
    var i = start;
    repeat (count) {
        send(
            f.owner,
            f.v.getNftAddressByIndex(i),
            CastGiftVote {
                round: r,
                choice,
            },
            VOTE_VALUE,
        );
        i += 1;
    }
}

fun closeRound(f: Fixture, r: uint32) {
    testing.setNow(f.v.getGiftGovernance().endsAt);
    expect(
        send(f.second, f.v.address, FinishGiftVote { round: r }),
    ).toHaveSuccessfulTx<FinishGiftVote>({ to: f.v.address });
}

fun transferPart(
    f: Fixture,
    index: int,
    from: address,
    dest: address,
    redeem: bool = false,
): SendResultList {
    var content = beginCell().storeBool(false);
    if (redeem) {
        content.storeAny(RedeemPart {});
    }
    return send(
        from,
        f.v.getNftAddressByIndex(index),
        AskToChangeOwnership {
            queryId: 1,
            newOwnerAddress: dest,
            sendExcessesTo: from,
            customPayload: null,
            forwardTonAmount: 0,
            forwardPayload: content.toSlice(),
        },
        ton("0.13"),
    );
}

fun reported(r: uint32, choice: uint2, cost: coins): ReportGiftExecution {
    return {
        round: r,
        choice,
        gross: 3000000059,
        upgradeCost: cost,
        evidenceHash: 0x123456,
    };
}

fun sale(f: Fixture, choice: uint2, cost: coins) {
    ready(f);
    mint(f, 501);
    open(f, 1);
    votes(f, 1, choice, 0, 501);
    expect(f.v.getGiftGovernance().state).toEqual(1);
    if (choice == 2) {
        val pending = testing.createTraceIterationCursor(
            f.owner,
            createMessage({
                bounce: true,
                dest: f.v.address,
                value: PRICE + MINT_BUDGET + CALL_GAS,
                body: BuyParts {
                    orderId: 8000,
                    buyer: f.owner,
                    networkId: RELEASE_NETWORK_ID,
                    validUntil: testing.getNow() + 60,
                    quantity: 1,
                    unitPrice: PRICE,
                    maxTotal: PRICE,
                },
            }),
        );
        pending.executeTill<BuyParts>({ to: f.v.address });
        pending.close();
    }
    expect(
        send(f.c, f.v.address, reported(1, choice, cost)),
    ).toHaveFailedTx<ReportGiftExecution>({ exitCode: Errors.WrongPhase });
    closeRound(f, 1);
    expect(f.v.getGiftGovernance().state).toEqual(choice == 1 ? 4 : 5);
    expect(f.v.getGiftExecution().phase).toEqual(2);
    expect(
        send(f.c, f.v.address, StartAuction {}),
    ).toHaveFailedTx<StartAuction>({ exitCode: 0xffff });
    expect(
        send(f.second, f.v.address, reported(1, choice, cost)),
    ).toHaveFailedTx<ReportGiftExecution>({ exitCode: Errors.WrongSender });
    if (choice == 2) {
        expect(
            send(f.c, f.v.address, reported(1, choice, cost)),
        ).toHaveFailedTx<ReportGiftExecution>({ exitCode: Errors.PendingMint });
        send(f.second, f.v.address, RetryMint { index: 501 }, CALL_GAS + MINT_VALUE);
    }
    expect(
        send(f.c, f.v.address, reported(2, choice, cost)),
    ).toHaveFailedTx<ReportGiftExecution>({ exitCode: Errors.WrongRound });
    expect(
        send(f.c, f.v.address, reported(1, choice == 1 ? 2 : 1, 0)),
    ).toHaveFailedTx<ReportGiftExecution>({ exitCode: Errors.WrongRound });
    if (choice == 1) {
        expect(
            send(f.c, f.v.address, reported(1, 1, 1)),
        ).toHaveFailedTx<ReportGiftExecution>({ exitCode: Errors.InvalidIntent });
    }
    send(f.c, f.v.address, reported(1, choice, cost));
    val proof = f.v.getGiftExecution();
    val due = 3000000059 - cost;
    expect(proof.phase).toEqual(3);
    expect(proof.choice).toEqual(choice);
    expect(proof.expectedDeposit).toEqual(due);
    expect(proof.deposited).toEqual(0);
    expect(proof.perPart).toEqual(0);
    transferPart(f, 0, f.owner, f.v.address, true);
    val item = NftItem.fromAddress(f.v.getNftAddressByIndex(0));
    expect(item.getNftData().ownerAddress!).toEqual(f.owner);
    val funding = FundGiftProceeds {
        round: 1,
        amount: due,
        evidenceHash: 0x123456,
    };
    expect(
        send(f.second, f.v.address, funding, due + CALL_GAS),
    ).toHaveFailedTx<FundGiftProceeds>({ exitCode: Errors.WrongSender });
    expect(
        send(f.c, f.v.address, funding, due + CALL_GAS - 1),
    ).toHaveFailedTx<FundGiftProceeds>({ exitCode: Errors.TooSmallRestAmount });
    expect(
        send(
            f.c,
            f.v.address,
            FundGiftProceeds {
                round: 1,
                amount: due - 1,
                evidenceHash: 0x123456,
            },
            due + CALL_GAS,
        ),
    ).toHaveFailedTx<FundGiftProceeds>({ exitCode: Errors.WrongReceipt });
    val before = f.v.getLedger().liabilities;
    expect(
        send(f.c, f.v.address, funding, due + CALL_GAS),
    ).toHaveSuccessfulTx<FundGiftProceeds>({ to: f.v.address });
    val ex = f.v.getGiftExecution();
    val fee = due * 500 / BPS;
    val netValue = due - fee;
    val unit = netValue / PARTS;
    expect(ex.phase).toEqual(4);
    expect(ex.deposited).toEqual(due);
    expect(ex.platformFee).toEqual(fee);
    expect(ex.distributable).toEqual(netValue);
    expect(ex.perPart).toEqual(unit);
    expect(f.v.getLedger().liabilities).toEqual(before + due);
    expect(f.v.getCredit(f.fee)).toEqual(fee);
    val sold = f.v.getReleaseStatus().soldCount;
    expect(f.v.getCredit(f.t)).toEqual(sold * PRICE + netValue - sold * unit);
    expect(
        send(f.c, f.v.address, funding, due + CALL_GAS),
    ).toHaveFailedTx<FundGiftProceeds>({ exitCode: Errors.WrongPhase });
    transferPart(f, 0, f.owner, f.second);
    transferPart(f, 0, f.second, f.v.address, true);
    expect(f.v.getGiftExecution().redeemed).toEqual(1);
    expect(f.v.getCredit(f.second)).toEqual(unit);
    send(f.second, item.address, SyncPart {}, ton("0.17"));
    expect(f.v.getGiftExecution().redeemed).toEqual(1);
    expect(send(f.second, f.v.address, Withdraw {})).toHaveTx({
        from: f.v.address,
        to: f.second,
        value: unit,
        bounce: false,
    });
    expect(f.v.getCredit(f.second)).toEqual(0);
    expect(f.v.getLedger().liabilities).toEqual(before + due - unit);
}

get fun `test holder proposal after both readiness proofs and one vote per NFT across ownership changes`() {
    val f = fixture();
    expect(f.v.getGiftExecution().phase).toEqual(0);
    mint(f, 1);
    expect(f.v.getReleaseStatus().soldCount).toEqual(0);
    expect(
        send(f.second, f.v.address, ConfirmGift { giftCommitment: GIFT }),
    ).toHaveFailedTx<ConfirmGift>({ exitCode: Errors.WrongSender });
    expect(
        send(f.c, f.v.address, ConfirmGift { giftCommitment: GIFT + 1 }),
    ).toHaveFailedTx<ConfirmGift>({ exitCode: Errors.WrongReceipt });
    send(f.r, f.v.address, AttestGift { giftCommitment: GIFT });
    expect(f.v.getGiftExecution().phase).toEqual(0);
    send(f.c, f.v.address, ConfirmGift { giftCommitment: GIFT });
    expect(f.v.getGiftGovernance().canRequestRound).toBeFalse();
    mint(f, RELEASE_NETWORK_ID == -239 ? 11 : 1);
    val a = f.v.getNftAddressByIndex(0);
    expect(
        send(f.owner, f.v.address, OpenVote { round: 1 }),
    ).toHaveFailedTx<OpenVote>({ exitCode: 0xffff });
    expect(
        send(f.t, a, RequestGiftRound { round: 1 }, VOTE_VALUE),
    ).toHaveFailedTx<RequestGiftRound>({ exitCode: RELEASE_NETWORK_ID == -239 ? 0xffff : Errors.NotFromOwner });
    expect(
        send(
            f.t,
            f.v.address,
            HolderRoundAck {
                round: 1,
                index: 0,
                holder: f.t,
                issuedAt: NOW,
            },
        ),
    ).toHaveFailedTx<HolderRoundAck>({ exitCode: Errors.WrongSender });
    open(f, 1);
    expect(
        send(
            f.c,
            f.v.address,
            GiftVoteAck {
                round: 1,
                index: 0,
                choice: 1,
                holder: f.c,
                issuedAt: testing.getNow(),
            },
        ),
    ).toHaveFailedTx<GiftVoteAck>({ exitCode: Errors.WrongSender });
    expect(
        send(
            f.owner,
            a,
            CastGiftVote {
                round: 1,
                choice: 3,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<CastGiftVote>({ exitCode: Errors.InvalidIntent });
    votes(f, 1, 2, 0, 1);
    transferPart(f, 0, f.owner, f.second);
    expect(
        send(
            f.owner,
            a,
            CastGiftVote {
                round: 1,
                choice: 1,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<CastGiftVote>({ exitCode: Errors.NotFromOwner });
    expect(
        send(
            f.second,
            a,
            CastGiftVote {
                round: 1,
                choice: 1,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<GiftVoteAck>({ exitCode: Errors.AlreadyVoted });
    send(
        f.second,
        a,
        CastGiftVote {
            round: 1,
            choice: 2,
        },
        VOTE_VALUE,
    );
    expect(f.v.getGiftGovernance().upgradeSellVotes).toEqual(1);
    closeRound(f, 1);
    expect(f.v.getGiftGovernance().state).toEqual(2);
    if (RELEASE_NETWORK_ID == -239) {
        transferPart(f, 0, f.second, f.owner);
        send(f.owner, a, StartPartProposal {round: 2, parts: proposalParts(11)}, ton("0.16"));
        expect(f.v.getGiftGovernance().round).toEqual(1);
        testing.setNow(f.v.getGiftGovernance().nextOpenAt);
        open(f, 2);
    } else {
        expect(send(f.second, a, RequestGiftRound {round: 2}, VOTE_VALUE))
            .toHaveFailedTx<HolderRoundAck>({exitCode: Errors.VoteUnavailable});
        testing.setNow(f.v.getGiftGovernance().nextOpenAt);
        send(f.second, a, RequestGiftRound {round: 2}, VOTE_VALUE);
    }
    expect(f.v.getGiftGovernance().round).toEqual(2);
    expect(f.v.getPartVote(2, 0)).toEqual(-1);
}

get fun `test secondary marketplace unlock cancellation resale and seller-only withdrawal`() {
    val f = fixture(250);
    ready(f);
    mint(f, 999);
    val index = 416;
    val item = NftItem.fromAddress(f.v.getNftAddressByIndex(index));
    val enable = EnablePartMarket { index };
    expect(send(f.owner, f.v.address, enable, ton("0.065"))).toHaveFailedTx<EnablePartMarket>({
        exitCode: Errors.WrongPhase,
    });
    mint(f, 1);
    send(f.owner, f.v.address, enable, ton("0.065"));
    val price = ton("4.200000001");
    val listing = AskToChangeOwnership {
        queryId: 42,
        newOwnerAddress: f.v.address,
        sendExcessesTo: f.owner,
        customPayload: null,
        forwardTonAmount: 0,
        forwardPayload: beginCell().storeBool(true).storeRef(ListPart { price }.toCell()).toSlice(),
    };
    send(f.owner, item.address, listing, ton("0.095"));
    expect(item.getNftData().ownerAddress!).toEqual(f.v.address);
    expect(f.v.getLot(index)!.state).toEqual(LotState.Listed);
    send(f.owner, f.v.address, CancelLot { index, sequence: 1 }, ton("0.09"));
    expect(item.getNftData().ownerAddress!).toEqual(f.owner);
    expect(f.v.getCredit(f.owner)).toEqual(0);
    send(f.owner, item.address, listing, ton("0.095"));
    val buy = BuyLot { index, sequence: 2, price, validUntil: testing.getNow() + 300 };
    send(f.second, f.v.address, buy, price + ton("0.09"));
    expect(item.getNftData().ownerAddress!).toEqual(f.second);
    expect(f.v.getLot(index)!.state).toEqual(LotState.Closed);
    val fee = price * 250 / 10000;
    expect(f.v.getCredit(f.fee)).toEqual(fee);
    expect(f.v.getCredit(f.owner)).toEqual(price - fee);
    expect(send(f.owner, f.v.address, Withdraw {}, ton("0.045"))).toHaveTx({
        from: f.v.address, to: f.owner, value: price - fee, bounce: false,
    });
    expect(f.v.getCredit(f.owner)).toEqual(0);
    expect(f.v.getLedger().marketGross).toEqual(price);
}

get fun `test 500 sell and 500 upgrade do not combine into a mandate and 501 keep is explicitly approved`() {
    val f = fixture();
    ready(f);
    mint(f, 1000);
    open(f, 1);
    votes(f, 1, 1, 0, 500);
    votes(f, 1, 2, 500, 500);
    val item = f.v.getNftAddressByIndex(999);
    send(f.second, f.v.address, EnablePartMarket { index: 999 }, CALL_GAS + RECEIPT_VALUE);
    send(
        f.owner,
        item,
        AskToChangeOwnership {
            queryId: 9,
            newOwnerAddress: f.v.address,
            sendExcessesTo: f.owner,
            customPayload: null,
            forwardTonAmount: 0,
            forwardPayload: beginCell()
                .storeBool(false)
                .storeAny(ListPart { price: PRICE })
                .toSlice(),
        },
        ton("0.13"),
    );
    send(
        f.second,
        f.v.address,
        BuyLot {
            index: 999,
            sequence: 1,
            price: PRICE,
            validUntil: testing.getNow() + 60,
        },
        PRICE + CALL_GAS + DELIVERY_VALUE,
    );
    expect(NftItem.fromAddress(item).getNftData().ownerAddress!).toEqual(f.second);
    expect(f.v.getLedger().marketGross).toEqual(PRICE);
    expect(
        send(
            f.second,
            item,
            CastGiftVote {
                round: 1,
                choice: 0,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<GiftVoteAck>({ exitCode: Errors.AlreadyVoted });
    closeRound(f, 1);
    expect(f.v.getGiftGovernance().state).toEqual(2);
    expect(f.v.getGiftExecution().choice).toEqual(-1);
    testing.setNow(f.v.getGiftGovernance().nextOpenAt);
    open(f, 2);
    votes(f, 2, 0, 0, 501);
    closeRound(f, 2);
    expect(f.v.getGiftGovernance().state).toEqual(3);
    expect(f.v.getGiftExecution().choice).toEqual(0);
    expect(f.v.getGiftExecution().phase).toEqual(1);
    expect(
        send(f.c, f.v.address, reported(2, 1, 0)),
    ).toHaveFailedTx<ReportGiftExecution>({ exitCode: Errors.WrongPhase });
}

get fun `test 501 sell approves only the custodian report and separately funded redemption`() {
    sale(fixture(), 1, 0);
}

get fun `test 501 upgrade sell records upgrade costs and distributes actual net deposits`() {
    sale(fixture(), 2, 600000003);
}

get fun `test release rejects a different global network on deployment`() {
    val f = fixture();
    var cfg = f.config.load();
    cfg.gift = TelegramGift {
        custodian: f.c,
        commitment: GIFT + 1,
    }.toCell();
    val other = NftCollection.fromStorage({ config: cfg.toCell() });
    networkIdForTest(RELEASE_NETWORK_ID == -3 ? -239 : -3);
    expect(
        other.deploy(f.c, { value: ton("0.2"), bounce: false }),
    ).toHaveFailedTx({ to: other.address, exitCode: Errors.InvalidConfig });
}

get fun `test mainnet proposal needs eleven distinct NFTs held together; voting needs one`() {
    if (RELEASE_NETWORK_ID != -239) { return; }
    val f = fixture();
    ready(f);
    mint(f, 10);
    val first = f.v.getNftAddressByIndex(0);
    val proof = StartPartProposal {round: 1, parts: proposalParts(11)};
    expect(f.v.getGiftGovernance().canRequestRound).toBeFalse();
    expect(send(f.owner, first, StartPartProposal {round: 1, parts: proposalParts(10, 9)}, ton("0.16")))
        .toHaveFailedTx<StartPartProposal>({exitCode: Errors.InvalidIntent});
    expect(send(f.owner, first, StartPartProposal {round: 1, parts: proposalParts(11, 9)}, ton("0.16")))
        .toHaveFailedTx<StartPartProposal>({exitCode: Errors.InvalidIntent});
    mint(f, 1);
    transferPart(f, 10, f.owner, f.second);
    testing.setNow(NOW + 2);
    send(f.owner, first, proof, ton("0.16"));
    expect(f.v.getGiftGovernance().round).toEqual(0);
    val cursor = testing.createTraceIterationCursor(f.owner, createMessage({
        bounce: true, dest: first, value: ton("0.16"), body: proof,
    }));
    cursor.executeTill<CheckPartProposal>({to: f.v.getNftAddressByIndex(3)});
    testing.setNow(NOW + 3);
    transferPart(f, 10, f.second, f.owner);
    cursor.executeAllRemaining();
    cursor.close();
    expect(f.v.getGiftGovernance().round).toEqual(0);
    open(f, 1);
    transferPart(f, 10, f.owner, f.second);
    send(f.second, f.v.getNftAddressByIndex(10), CastGiftVote {round: 1, choice: 0}, VOTE_VALUE);
    expect(f.v.getGiftGovernance().keepVotes).toEqual(1);
}

get fun `test retail purchase at 4.20 TON mints the numbered NFT and credits treasury and fees once`() {
    val f = fixture(250, ton("4.2"), 500);
    ready(f);
    val buy = BuyParts {
        orderId: 52, buyer: f.owner, networkId: RELEASE_NETWORK_ID, validUntil: NOW + 300,
        quantity: 1, unitPrice: ton("4.2"), maxTotal: ton("4.2"),
    };
    val value = ton("4.2") + MINT_BUDGET + CALL_GAS;
    expect(send(f.owner, f.v.address, buy, value)).toHaveSuccessfulTx<MintAck>({to: f.v.address});
    val item = NftItem.fromAddress(f.v.getNftAddressByIndex(0));
    expect(item.getNftData().ownerAddress!).toEqual(f.owner);
    expect(item.getNftData().content!).toEqual("item-0.json");
    expect(f.v.getUnit(0)!.confirmed).toBeTrue();
    send(f.owner, f.v.address, buy, value);
    expect(f.v.getReleaseStatus().soldCount).toEqual(1);
    expect(f.v.getCredit(f.t)).toEqual(ton("3.99"));
    expect(f.v.getCredit(f.fee)).toEqual(ton("0.21"));
}
