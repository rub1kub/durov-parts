import "@stdlib/strings"
import "@v3/errors"
import "@network/settings"
import "@v3/fees-management"
import "@v3/messages"
import "@v3/release-accounting"
import "@v3/release-exchange"
import "@v3/types"
import "gift-governance"
import "gift-messages"
import "gift-trading"
import "gift-types"

contract NftCollection {
    version: "4.0.0"
    description: "Testnet fractional parts of a Telegram gift held by a designated custodian"
    storage: GiftStorage
    storageAtDeployment: GiftInit
    incomingMessages: GiftMessage
    outgoingMessages: MintPart | DeliverPart | MarketEnabled | ReferralWithdrawal
    emittedEvents: TradeSettled
}

type GiftMessage =
    | ConfirmGift
    | AttestGift
    | HolderRoundAck
    | GiftVoteAck
    | FinishGiftVote
    | ReportGiftExecution
    | FundGiftProceeds
    | EnablePartMarket
    | BindReferral
    | BuyParts
    | MintAck
    | RetryMint
    | Withdraw
    | PartInCustody
    | PartDelivered
    | CancelLot
    | BuyLot
    | RetryLot
    | NotificationForNewOwner

fun onInternalMessage(in: InMessage) {
    val data = contract.getData();
    if (data.beginParse().preloadUint(8) == 0) {
        assert (in.body.isEmpty()) throw Errors.WrongPhase;
        val init = GiftInit.fromCell(data);
        val c = init.config.load();
        val gift = c.gift.load();
        val wallets = c.wallets.load();
        val terms = c.terms.load();
        val network = blockchain.configParam(19);
        assert (
            network != null && network.beginParse().loadInt(32) == RELEASE_NETWORK_ID && terms.networkId == RELEASE_NETWORK_ID
        ) throw Errors.InvalidConfig;
        requireWallet(gift.custodian);
        requireWallet(wallets.registrar);
        requireWallet(wallets.treasury);
        requireWallet(wallets.feeWallet);
        assert (
            gift.commitment != 0 && gift.custodian != wallets.registrar &&
            wallets.treasury != wallets.feeWallet &&
            terms.unitPrice > 0 &&
            terms.primaryFeeBps <= BPS &&
            terms.marketFeeBps <= BPS &&
            terms.settlementFeeBps <
            BPS
        ) throw Errors.InvalidConfig;
        assert (
            contract.getOriginalBalance() >= RELEASE_STORAGE + CALL_GAS
        ) throw Errors.TooSmallRestAmount;
        GiftStorage {
            config: init.config,
            book: PrimaryBook {}.toCell(),
            ledger: Ledger {}.toCell(),
            exchange: GiftExchange {
                ballot: GiftBallot {}.toCell(),
                execution: GiftExecution { amounts: ExecutionMoney {}.toCell() }.toCell(),
            }.toCell(),
        }.save();
        return;
    }
    if (in.body.isEmpty()) {
        return;
    }
    var s = GiftStorage.fromCell(data);
    val c = lazy s.config.load();
    val oldLiabilities = s.ledger.load().liabilities;
    val oldBalance = contract.getOriginalBalance() - in.valueCoins;
    var changeTo: address? = in.senderAddress;
    val msg = lazy GiftMessage.fromSlice(in.body);
    match (msg) {
        ConfirmGift => {
            assert (in.senderAddress == c.gift.load().custodian) throw Errors.WrongSender;
            assert (
                in.valueCoins >= CALL_GAS && msg.giftCommitment == c.gift.load().commitment
            ) throw Errors.WrongReceipt;
            s.custodianReady = true;
        }
        AttestGift => {
            assert (in.senderAddress == c.wallets.load().registrar) throw Errors.WrongSender;
            assert (
                in.valueCoins >= CALL_GAS && msg.giftCommitment == c.gift.load().commitment
            ) throw Errors.WrongReceipt;
            s.registrarReady = true;
        }
        HolderRoundAck => {
            s.openGiftRound(in.senderAddress, msg);
            changeTo = msg.holder;
        }
        GiftVoteAck => {
            s.voteGift(in.senderAddress, msg);
            changeTo = msg.holder;
        }
        FinishGiftVote => {
            assert (in.valueCoins >= CALL_GAS) throw Errors.TooSmallRestAmount;
            s.finishGift(msg.round);
        }
        ReportGiftExecution => {
            assert (in.valueCoins >= CALL_GAS) throw Errors.TooSmallRestAmount;
            s.reportGift(in.senderAddress, msg);
        }
        FundGiftProceeds => {
            s.fundGift(in.senderAddress, in.valueCoins, msg);
        }
        NotificationForNewOwner => {
            return;
        }
        EnablePartMarket => {
            assert (s.soldCount == PARTS && s.trading()) throw Errors.WrongPhase;
            assert (msg.index < PARTS) throw Errors.LimitExceeded;
            assert (in.valueCoins >= CALL_GAS + RECEIPT_VALUE) throw Errors.TooSmallRestAmount;
            val enable = createMessage({
                bounce: BounceMode.Only256BitsOfBody,
                dest: partDestination(msg.index).calculateAddress(),
                value: RECEIPT_VALUE,
                body: MarketEnabled { changeTo: in.senderAddress },
            });
            enable.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
        }
        BindReferral => {
            assert (in.senderAddress == c.wallets.load().registrar) throw Errors.WrongSender;
            requireWallet(msg.buyer);
            if (msg.referrer != null) {
                requireWallet(msg.referrer);
                assert (msg.buyer != msg.referrer) throw Errors.InvalidReferral;
            }
            var book = s.book.load();
            val entry = book.referrals.get(msg.buyer);
            val attribution = Attribution { referrer: msg.referrer };
            if (entry.isFound) {
                assert (
                    entry.loadValue().toCell().hash() == attribution.toCell().hash()
                ) throw Errors.AlreadyBound;
            } else {
                book.referrals.set(msg.buyer, attribution);
                s.book = book.toCell();
            }
        }
        BuyParts => {
            s.buy(in.senderAddress, in.valueCoins, msg);
        }
        MintAck => {
            changeTo = s.acknowledgeMint(in.senderAddress, msg);
        }
        RetryMint => {
            s.retryMint(in.valueCoins, msg.index);
        }
        Withdraw => {
            s.withdraw(in.senderAddress, in.valueCoins);
        }
        PartInCustody => {
            s.receivePart(in.senderAddress, msg);
            changeTo = msg.seller;
        }
        PartDelivered => {
            s.acknowledgeDelivery(in.senderAddress, msg);
            val lot = s.exchange.load().lots.mustGet(msg.index).load();
            changeTo = lot.buyer ?? lot.seller;
        }
        CancelLot => {
            assert (in.valueCoins >= CALL_GAS + DELIVERY_VALUE) throw Errors.TooSmallRestAmount;
            s.cancelLot(in.senderAddress, msg);
        }
        BuyLot => {
            s.buyLot(in.senderAddress, in.valueCoins, msg);
        }
        RetryLot => {
            assert (in.valueCoins >= CALL_GAS + DELIVERY_VALUE) throw Errors.TooSmallRestAmount;
            val lot = s.exchange.load().lotAt(msg.index, msg.sequence);
            assert (
                lot.state == LotState.Selling || lot.state == LotState.Returning
            ) throw Errors.StaleLot;
            sendPart(msg.index, lot);
        }
        else => {
            throw 0xFFFF;
        }
    }
    if (s.phase == GiftPhase.AwaitingReadiness && s.custodianReady && s.registrarReady) {
        s.phase = GiftPhase.Trading;
    }
    s.save();
    val liabilities = s.ledger.load().liabilities;
    val rentReserve = RELEASE_STORAGE + s.nextIndex * RELEASE_RENT_PER_PART;
    val floor = max(liabilities + rentReserve, oldBalance + liabilities - oldLiabilities);
    reserveToncoinsOnBalance(floor, RESERVE_MODE_EXACT_AMOUNT | RESERVE_MODE_BOUNCE_ON_ACTION_FAIL);
    if (changeTo != null) {
        val refund = createMessage({ bounce: BounceMode.NoBounce, dest: changeTo, value: 0 });
        // SAFETY: The liability balance, rent floor and pre-existing operating funds are already reserved.
        refund.send(
            SEND_MODE_CARRY_ALL_BALANCE | SEND_MODE_IGNORE_ERRORS,
        );
    }
}

fun onBouncedMessage(_in: InMessageBounced) {}

get fun get_collection_data(): CollectionDataReply {
    val s = GiftStorage.load();
    return {
        nextItemIndex: s.nextIndex,
        collectionMetadata: s
            .config
            .load()
            .content
            .load()
            .collectionUri
            .prefixWith01() as unknown as cell,
        ownerAddress: address.fromWorkchainAndHash(BASECHAIN, 0),
    };
}

get fun get_nft_address_by_index(index: int): address {
    assert (index >= 0 && index < PARTS) throw Errors.LimitExceeded;
    return partDestination(index).calculateAddress();
}

get fun get_nft_content(_index: int, individualContent: string): cell {
    val content = GiftStorage.load().config.load().content.load();
    var uri = StringBuilder.create();
    return uri
        .append(content.itemBaseUri)
        .append(individualContent)
        .build()
        .prefixWith01() as unknown as cell;
}

get fun get_release_status(): GiftReleaseStatus {
    val s = GiftStorage.load();
    return {
        phase: s.phase as int,
        custodianReady: s.custodianReady,
        registrarReady: s.registrarReady,
        nextIndex: s.nextIndex,
        soldCount: s.soldCount,
        denominator: PARTS,
        secondaryUnlocked: s.soldCount == PARTS,
        tradingOpen: s.trading(),
    };
}

get fun get_release_config(): Cell<GiftConfig> {
    return GiftStorage.load().config;
}

get fun get_order(buyer: address, orderId: uint64): Order? {
    val entry = GiftStorage.load().book.load().orders.get(OrderKey { buyer, orderId });
    return entry.isFound ? entry.loadValue() : null;
}

get fun get_unit(index: uint16): Unit? {
    val entry = GiftStorage.load().book.load().units.get(index);
    return entry.isFound ? entry.loadValue() : null;
}

get fun get_lot(index: uint16): Lot? {
    val entry = GiftStorage.load().exchange.load().lots.get(index);
    return entry.isFound ? entry.loadValue().load() : null;
}

get fun get_credit(account: address): coins {
    return GiftStorage.load().ledger.load().balanceOf(account);
}

get fun get_referral_credit(account: address): coins {
    return GiftStorage.load().ledger.load().referralBalanceOf(account);
}

get fun get_attribution(account: address): Attribution? {
    val entry = GiftStorage.load().book.load().referrals.get(account);
    return entry.isFound ? entry.loadValue() : null;
}

get fun get_ledger(): Ledger {
    return GiftStorage.load().ledger.load();
}

get fun get_gift_governance(): GiftGovernanceReply {
    val s = GiftStorage.load();
    val b = s.exchange.load().ballot.load();
    return {
        version: 4,
        round: b.round,
        state: b.state as int,
        openedAt: b.openedAt,
        endsAt: b.endsAt,
        nextOpenAt: b.nextOpenAt,
        keepVotes: b.keepVotes,
        sellVotes: b.sellVotes,
        upgradeSellVotes: b.upgradeSellVotes,
        threshold: SALE_MAJORITY,
        total: PARTS,
        canRequestRound: s.canRequest(b),
    };
}

get fun get_part_vote(round: uint32, index: uint16): int {
    assert (index < PARTS) throw Errors.LimitExceeded;
    val b = GiftStorage.load().exchange.load().ballot.load();
    if (b.round != round) {
        return -1;
    }
    val v = b.votes.get(index);
    return v.isFound ? v.loadValue() : -1;
}

get fun get_gift_execution(): GiftExecutionReply {
    val s = GiftStorage.load();
    val e = s.exchange.load().execution.load();
    val m = e.amounts.load();
    return {
        phase: s.phase as int,
        custodianReady: s.custodianReady,
        registrarReady: s.registrarReady,
        round: e.round,
        choice: e.choice,
        reportedAt: e.reportedAt,
        fundedAt: e.fundedAt,
        gross: m.gross,
        upgradeCost: m.upgradeCost,
        expectedDeposit: m.expectedDeposit,
        deposited: m.deposited,
        platformFee: m.platformFee,
        distributable: m.distributable,
        perPart: m.perPart,
        redeemed: e.redeemed,
        evidenceHash: e.evidenceHash,
    };
}
