import "@stdlib/strings"
import "errors"
import "fees-management"
import "messages"
import "release-accounting"
import "release-exchange"
import "release-governance"
import "types"

contract NftCollection {
    version: "3.0.0"
    description: "Durov Parts release vault and NFT collection"
    storage: NftCollectionStorage
    storageAtDeployment: ReleaseInit
    incomingMessages: ReleaseMessage
    outgoingMessages: MintPart
        | RequestStaticData
        | AskToChangeOwnership
        | DeliverPart
        | MarketEnabled
        | ReferralWithdrawal
    emittedEvents: TradeSettled
}

type ReleaseMessage =
    | AttestOrigin
    | CheckOriginal
    | RecoverDeposit
    | EnablePartMarket
    | BindReferral
    | BuyParts
    | MintAck
    | RetryMint
    | Withdraw
    | NotificationForNewOwner
    | ResponseStaticData
    | PartInCustody
    | PartDelivered
    | CancelLot
    | BuyLot
    | RetryLot
    | OpenVote
    | VoteAck
    | FinishVote
    | StartAuction
    | Bid
    | FinishAuction
    | RetryOriginal
    | ReturnExcessesBack

const STATIC_QUERY = 0x4450524947494e

fun onInternalMessage(in: InMessage) {
    val data = contract.getData();
    if (data.beginParse().preloadUint(8) == 0) {
        assert (in.body.isEmpty()) throw Errors.WrongPhase;
        val initial = ReleaseInit.fromCell(data);
        initial.config.load().validate();
        assert (
            contract.getOriginalBalance() >= RELEASE_STORAGE + CALL_GAS
        ) throw Errors.TooSmallRestAmount;
        NftCollectionStorage {
            config: initial.config,
            book: PrimaryBook {}.toCell(),
            ledger: Ledger {}.toCell(),
            exchange: Exchange {
                auction: Auction {}.toCell(),
                ballot: Ballot {}.toCell(),
            }.toCell(),
        }.save();
        return;
    }
    if (in.body.isEmpty()) {
        return;
    }
    var s = NftCollectionStorage.fromCell(data);
    val oldLiabilities = s.ledger.load().liabilities;
    val oldBalance = contract.getOriginalBalance() - in.valueCoins;
    var changeTo: address? = in.senderAddress;
    val c = lazy s.config.load();
    val msg = lazy ReleaseMessage.fromSlice(in.body);
    match (msg) {
        AttestOrigin => {
            assert (in.senderAddress == c.wallets.load().registrar) throw Errors.WrongSender;
            assert (msg.binding.hash() == c.origin.hash()) throw Errors.WrongOriginal;
            s.attestedOrigin = true;
            s.checkBacking();
        }
        NotificationForNewOwner => {
            if (in.senderAddress != c.origin.load().original) {
                // Standard notifications from parts carry no authority over original custody.
                return;
            }
            if (s.phase != Phase.AwaitingDeposit) {
                return;
            }
            s.receivedOriginal = true;
            s.checkBacking();
            changeTo = msg.oldOwnerAddress;
        }
        RecoverDeposit => {
            assert (
                s.phase == Phase.AwaitingDeposit && !s.receivedOriginal
            ) throw Errors.WrongPhase;
            assert (
                in.valueCoins >= CALL_GAS + ORIGINAL_TRANSFER_VALUE
            ) throw Errors.TooSmallRestAmount;
            // The original can send a fresh notification for this self-transfer only if the vault already owns it.
            val request = createMessage({
                bounce: BounceMode.Only256BitsOfBody,
                dest: c.origin.load().original,
                value: ORIGINAL_TRANSFER_VALUE,
                body: AskToChangeOwnership {
                    queryId: STATIC_QUERY,
                    newOwnerAddress: contract.getAddress(),
                    sendExcessesTo: in.senderAddress,
                    customPayload: null,
                    forwardTonAmount: RECEIPT_VALUE,
                    forwardPayload: beginCell().storeBool(false).toSlice(),
                },
            });
            request.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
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
        CheckOriginal => {
            assert (in.valueCoins >= CALL_GAS + RECEIPT_VALUE) throw Errors.TooSmallRestAmount;
            assert (s.receivedOriginal && s.phase == Phase.AwaitingDeposit) throw Errors.WrongPhase;
            val request = createMessage({
                bounce: BounceMode.Only256BitsOfBody,
                dest: c.origin.load().original,
                value: RECEIPT_VALUE,
                body: RequestStaticData { queryId: STATIC_QUERY },
            });
            request.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
        }
        ResponseStaticData => {
            val origin = c.origin.load();
            assert (
                s.receivedOriginal && in.senderAddress == origin.original &&
                msg.queryId == STATIC_QUERY &&
                msg.itemIndex == origin.originalIndex &&
                msg.collectionAddress == origin.officialCollection
            ) throw Errors.WrongOriginal;
            s.verifiedStatic = true;
            s.checkBacking();
            changeTo = null;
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
        StartAuction => {
            assert (in.valueCoins >= CALL_GAS) throw Errors.TooSmallRestAmount;
            s.startAuction();
        }
        OpenVote => {
            assert (in.valueCoins >= CALL_GAS) throw Errors.TooSmallRestAmount;
            s.openVote(msg.round);
        }
        VoteAck => {
            s.recordVote(in.senderAddress, msg);
            changeTo = msg.voter;
        }
        FinishVote => {
            assert (in.valueCoins >= CALL_GAS) throw Errors.TooSmallRestAmount;
            s.finishVote(msg.round);
        }
        Bid => {
            s.bid(in.senderAddress, in.valueCoins, msg);
        }
        FinishAuction => {
            assert (
                in.valueCoins >= CALL_GAS + ORIGINAL_TRANSFER_VALUE
            ) throw Errors.TooSmallRestAmount;
            s.finishAuction(msg.round);
        }
        RetryOriginal => {
            val auction = s.exchange.load().auction.load();
            assert (
                s.phase == Phase.DeliveringOriginal && auction.round == msg.round
            ) throw Errors.WrongRound;
            assert (
                in.valueCoins >= CALL_GAS + ORIGINAL_TRANSFER_VALUE
            ) throw Errors.TooSmallRestAmount;
            sendOriginal(c.origin.load().original, auction);
        }
        ReturnExcessesBack => {
            if (
                in.senderAddress != c.origin.load().original ||
                (s.phase != Phase.DeliveringOriginal && s.phase != Phase.Settled)
            ) {
                return;
            }
            s.settleOriginal(in.senderAddress, msg.queryId);
            changeTo = null;
        }
        else => {
            throw 0xFFFF;
        }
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

// A bounced request proves no delivery receipt. Paid units, lots and bids remain recoverable.
fun onBouncedMessage(_in: InMessageBounced) {}

get fun get_collection_data(): CollectionDataReply {
    val s = NftCollectionStorage.load();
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
    val content = NftCollectionStorage.load().config.load().content.load();
    var uri = StringBuilder.create();
    return uri
        .append(content.itemBaseUri)
        .append(individualContent)
        .build()
        .prefixWith01() as unknown as cell;
}

get fun get_release_status(): ReleaseStatus {
    val s = NftCollectionStorage.load();
    return {
        phase: s.phase,
        receivedOriginal: s.receivedOriginal,
        verifiedStatic: s.verifiedStatic,
        attestedOrigin: s.attestedOrigin,
        nextIndex: s.nextIndex,
        soldCount: s.soldCount,
        denominator: PARTS,
        secondaryUnlocked: s.soldCount == PARTS,
        tradingOpen: s.trading(),
    };
}

get fun get_release_config(): Cell<ReleaseConfig> {
    return NftCollectionStorage.load().config;
}

get fun get_order(buyer: address, orderId: uint64): Order? {
    val entry = NftCollectionStorage.load().book.load().orders.get(OrderKey { buyer, orderId });
    return entry.isFound ? entry.loadValue() : null;
}

get fun get_unit(index: uint16): Unit? {
    val entry = NftCollectionStorage.load().book.load().units.get(index);
    return entry.isFound ? entry.loadValue() : null;
}

get fun get_lot(index: uint16): Lot? {
    val entry = NftCollectionStorage.load().exchange.load().lots.get(index);
    return entry.isFound ? entry.loadValue().load() : null;
}

get fun get_credit(account: address): coins {
    return NftCollectionStorage.load().ledger.load().balanceOf(account);
}

get fun get_referral_credit(account: address): coins {
    return NftCollectionStorage.load().ledger.load().referralBalanceOf(account);
}

get fun get_attribution(account: address): Attribution? {
    val entry = NftCollectionStorage.load().book.load().referrals.get(account);
    return entry.isFound ? entry.loadValue() : null;
}

get fun get_auction(): Auction {
    return NftCollectionStorage.load().exchange.load().auction.load();
}

get fun get_governance(): GovernanceStatus {
    val s = NftCollectionStorage.load();
    val b = s.exchange.load().ballot.load();
    return {
        version: 3,
        round: b.round,
        state: b.state as int,
        openedAt: b.openedAt,
        endsAt: b.endsAt,
        keepVotes: b.keepVotes,
        sellVotes: b.sellVotes,
        threshold: SALE_MAJORITY,
        total: PARTS,
        canOpen: s.canOpenVote(b),
        canStartAuction: s.phase == Phase.Trading && b.state == VoteState.SellApproved &&
        s.nextIndex == s.soldCount,
    };
}

get fun get_part_vote(round: uint32, index: uint16): int {
    assert (index < PARTS) throw Errors.LimitExceeded;
    val b = NftCollectionStorage.load().exchange.load().ballot.load();
    if (b.round != round) {
        return -1;
    }
    val vote = b.votes.get(index);
    if (!vote.isFound) {
        return -1;
    }
    return vote.loadValue() ? 1 : 0;
}

get fun get_ledger(): Ledger {
    return NftCollectionStorage.load().ledger.load();
}
