import "errors"
import "fees-management"
import "messages"
import "release-accounting"
import "types"

fun sendPart(index: uint16, lot: Lot) {
    val receiver = lot.state == LotState.Selling ? lot.buyer! : lot.seller;
    val delivery = createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: partDestination(index).calculateAddress(),
        value: DELIVERY_VALUE,
        body: DeliverPart {
            sequence: lot.sequence,
            receiver,
        },
    });
    delivery.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
}

fun NftCollectionStorage.receivePart(mutate self, sender: address, msg: PartInCustody) {
    requirePart(sender, msg.index);
    var ex = self.exchange.load();
    val prev = ex.lots.get(msg.index);
    var lastSequence = 0;
    if (prev.isFound) {
        val previous = prev.loadValue().load();
        if (msg.sequence <= previous.sequence) {
            return;
        }
        assert (previous.state == LotState.Closed) throw Errors.StaleLot;
        lastSequence = previous.sequence;
    }
    assert (msg.sequence == lastSequence + 1) throw Errors.StaleLot;
    val unit = self.book.load().units.mustGet(msg.index, Errors.WrongReceipt);
    var lot = Lot {
        sequence: msg.sequence,
        seller: msg.seller,
        price: msg.price,
        state: LotState.Returning,
    };
    if (msg.intent == LIST_INTENT && msg.price > 0 && self.soldCount == PARTS && self.trading()) {
        lot.state = LotState.Listed;
    } else if (msg.intent == REDEEM_INTENT && self.phase == Phase.Settled && unit.confirmed) {
        var auction = ex.auction.load();
        var ledger = self.ledger.load();
        ledger.credit(msg.seller, auction.payoutPerPart);
        auction.claimed += 1;
        ex.auction = auction.toCell();
        self.ledger = ledger.toCell();
        lot.state = LotState.Redeemed;
    } else {
        sendPart(msg.index, lot);
    }
    ex.lots.set(msg.index, lot.toCell());
    self.exchange = ex.toCell();
}

fun Exchange.lotAt(self, index: uint16, sequence: uint64): Lot {
    val lot = self.lots.mustGet(index, Errors.StaleLot).load();
    assert (lot.sequence == sequence) throw Errors.StaleLot;
    return lot;
}

fun NftCollectionStorage.cancelLot(mutate self, sender: address, msg: CancelLot) {
    var ex = self.exchange.load();
    var lot = ex.lotAt(msg.index, msg.sequence);
    assert (lot.state == LotState.Listed && sender == lot.seller) throw Errors.StaleLot;
    lot.state = LotState.Returning;
    ex.lots.set(msg.index, lot.toCell());
    self.exchange = ex.toCell();
    sendPart(msg.index, lot);
}

fun NftCollectionStorage.buyLot(mutate self, sender: address, value: coins, msg: BuyLot) {
    assert (self.soldCount == PARTS && self.trading()) throw Errors.WrongPhase;
    requireWallet(sender);
    var ex = self.exchange.load();
    var lot = ex.lotAt(msg.index, msg.sequence);
    assert (
        lot.state == LotState.Listed && lot.price == msg.price && sender != lot.seller &&
        msg.validUntil >= blockchain.now()
    ) throw Errors.InvalidQuote;
    assert (value >= lot.price + CALL_GAS + DELIVERY_VALUE) throw Errors.TooSmallRestAmount;
    lot.state = LotState.Selling;
    lot.buyer = sender;
    lot.referrer = self.book.load().referrerOf(sender);
    ex.lots.set(msg.index, lot.toCell());
    self.exchange = ex.toCell();
    var ledger = self.ledger.load();
    ledger.liabilities += lot.price;
    self.ledger = ledger.toCell();
    sendPart(msg.index, lot);
}

fun NftCollectionStorage.acknowledgeDelivery(mutate self, sender: address, msg: PartDelivered) {
    requirePart(sender, msg.index);
    var ex = self.exchange.load();
    val entry = ex.lots.get(msg.index);
    assert (entry.isFound) throw Errors.StaleLot;
    var lot = entry.loadValue().load();
    if (
        msg.sequence < lot.sequence ||
        (msg.sequence == lot.sequence && lot.state == LotState.Closed)
    ) {
        return;
    }
    assert (
        msg.sequence == lot.sequence &&
        (lot.state == LotState.Selling || lot.state == LotState.Returning)
    ) throw Errors.StaleLot;
    if (lot.state == LotState.Selling) {
        var ledger = self.ledger.load();
        val c = self.config.load();
        val amounts = ledger.settleTrade(
            lot.seller,
            c.wallets.load().feeWallet,
            lot.referrer,
            lot.price,
            c.terms.load().marketFeeBps,
            0,
        );
        TradeSettled {
            kind: 1,
            index: msg.index,
            nonce: msg.sequence,
            buyer: lot.buyer!,
            referrer: lot.referrer,
            amounts: amounts.toCell(),
        }.emit();
        ledger.marketGross += lot.price;
        self.ledger = ledger.toCell();
    }
    lot.state = LotState.Closed;
    ex.lots.set(msg.index, lot.toCell());
    self.exchange = ex.toCell();
}

fun NftCollectionStorage.startAuction(mutate self) {
    val t = self.config.load().terms.load();
    assert (self.phase == Phase.Trading) throw Errors.WrongPhase;
    assert (self.soldCount == self.nextIndex) throw Errors.PendingMint;
    var ex = self.exchange.load();
    assert (ex.ballot.load().state == VoteState.SellApproved) throw Errors.SaleNotApproved;
    var auction = ex.auction.load();
    auction.round += 1;
    auction.endsAt = blockchain.now() + t.auctionDuration;
    ex.auction = auction.toCell();
    self.exchange = ex.toCell();
    self.phase = Phase.Bidding;
}

fun NftCollectionStorage.bid(mutate self, sender: address, value: coins, msg: Bid) {
    requireWallet(sender);
    var ex = self.exchange.load();
    var auction = ex.auction.load();
    val t = self.config.load().terms.load();
    assert (
        self.phase == Phase.Bidding && auction.round == msg.round && blockchain.now() <
        auction.endsAt
    ) throw Errors.WrongRound;
    assert (msg.amount >= t.auctionReserve && msg.amount > auction.bid) throw Errors.InvalidBid;
    assert (value >= msg.amount + CALL_GAS) throw Errors.TooSmallRestAmount;
    var ledger = self.ledger.load();
    if (auction.bidder != null) {
        ledger.credit(auction.bidder, auction.bid);
    }
    ledger.liabilities += msg.amount;
    self.ledger = ledger.toCell();
    auction.bidder = sender;
    auction.bid = msg.amount;
    ex.auction = auction.toCell();
    self.exchange = ex.toCell();
}

fun sendOriginal(original: address, auction: Auction) {
    // TEP-62 excesses is emitted by the original only after its successful transfer.
    val transfer = createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: original,
        value: ORIGINAL_TRANSFER_VALUE,
        body: AskToChangeOwnership {
            queryId: auction.deliveryId,
            newOwnerAddress: auction.bidder!,
            sendExcessesTo: contract.getAddress(),
            customPayload: null,
            forwardTonAmount: ton("0.01"),
            forwardPayload: beginCell().storeBool(false).toSlice(),
        },
    });
    transfer.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
}

fun NftCollectionStorage.finishAuction(mutate self, round: uint32) {
    var ex = self.exchange.load();
    var auction = ex.auction.load();
    assert (self.phase == Phase.Bidding && auction.round == round) throw Errors.WrongRound;
    assert (blockchain.now() >= auction.endsAt) throw Errors.TooEarly;
    if (auction.bidder == null) {
        self.phase = Phase.Trading;
        return;
    }
    // Fresh correlation after escrow has held the original throughout bidding.
    random.initialize();
    auction.deliveryId = random.range(1 << 64);
    ex.auction = auction.toCell();
    self.exchange = ex.toCell();
    self.phase = Phase.DeliveringOriginal;
    sendOriginal(self.config.load().origin.load().original, auction);
}

fun NftCollectionStorage.settleOriginal(mutate self, sender: address, receipt: uint64) {
    val c = self.config.load();
    var ex = self.exchange.load();
    var auction = ex.auction.load();
    assert (
        sender == c.origin.load().original && receipt == auction.deliveryId
    ) throw Errors.WrongReceipt;
    if (self.phase == Phase.Settled) {
        return;
    }
    assert (self.phase == Phase.DeliveringOriginal) throw Errors.WrongPhase;
    val w = c.wallets.load();
    val fee = auction.bid * c.terms.load().auctionFeeBps / BPS;
    val netAmount = auction.bid - fee;
    val (perPart, dust) = divMod(netAmount, PARTS);
    auction.payoutPerPart = perPart;
    var ledger = self.ledger.load();
    ledger.credit(w.feeWallet, fee);
    // The holder right is one whole-number payout per unit. The treasury receives the unissued units and dust.
    // check-disable-next-line divide-before-multiply
    ledger.credit(w.treasury, dust + (PARTS - self.soldCount) * perPart);
    ledger.auctionGross = auction.bid;
    self.ledger = ledger.toCell();
    ex.auction = auction.toCell();
    self.exchange = ex.toCell();
    self.phase = Phase.Settled;
}
