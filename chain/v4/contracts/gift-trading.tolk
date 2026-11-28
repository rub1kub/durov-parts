import "@v3/errors"
import "@v3/fees-management"
import "@v3/messages"
import "@v3/release-accounting"
import "@v3/release-exchange"
import "@v3/types"
import "gift-types"

fun GiftStorage.buy(mutate self, sender: address, value: coins, msg: BuyParts) {
    assert (self.trading()) throw Errors.WrongPhase;
    requireWallet(sender);
    val t = self.config.load().terms.load();
    val total = t.unitPrice * msg.quantity;
    assert (
        msg.buyer == sender && msg.networkId == t.networkId && blockchain.now() <= msg.validUntil &&
        t.unitPrice == msg.unitPrice &&
        total <= msg.maxTotal
    ) throw Errors.InvalidQuote;
    assert (
        msg.quantity > 0 && msg.quantity <= MAX_BATCH && self.nextIndex + msg.quantity <= PARTS
    ) throw Errors.LimitExceeded;
    assert (value >= total + CALL_GAS + msg.quantity * MINT_BUDGET) throw Errors.TooSmallRestAmount;
    var book = self.book.load();
    val key = OrderKey {
        buyer: sender,
        orderId: msg.orderId,
    };
    assert (
        book
            .orders
            .addIfNotExists(
                key,
                Order {
                    firstIndex: self.nextIndex,
                    quantity: msg.quantity,
                    referrer: book.referrerOf(sender),
                },
            )
    ) throw Errors.DuplicateOrder;
    repeat (msg.quantity) {
        book
            .units
            .set(
                self.nextIndex,
                Unit {
                    buyer: sender,
                    orderId: msg.orderId,
                },
            );
        startMint(self.nextIndex, msg.orderId, sender);
        self.nextIndex += 1;
    }
    self.book = book.toCell();
    var ledger = self.ledger.load();
    ledger.liabilities += total;
    self.ledger = ledger.toCell();
}

fun GiftStorage.acknowledgeMint(mutate self, sender: address, msg: MintAck): address {
    requirePart(sender, msg.index);
    var book = self.book.load();
    var unit = book.units.mustGet(msg.index, Errors.WrongReceipt);
    assert (msg.orderId == unit.orderId) throw Errors.WrongReceipt;
    if (!unit.confirmed) {
        val key = OrderKey {
            buyer: unit.buyer,
            orderId: unit.orderId,
        };
        var order = book.orders.mustGet(key);
        val c = self.config.load();
        val t = c.terms.load();
        val w = c.wallets.load();
        var ledger = self.ledger.load();
        val amounts = ledger.settleTrade(
            w.treasury,
            w.feeWallet,
            order.referrer,
            t.unitPrice,
            t.primaryFeeBps,
            order.confirmed * t.unitPrice,
        );
        TradeSettled {
            kind: 0,
            index: msg.index,
            nonce: msg.orderId,
            buyer: unit.buyer,
            referrer: order.referrer,
            amounts: amounts.toCell(),
        }.emit();
        ledger.primaryGross += t.unitPrice;
        self.ledger = ledger.toCell();
        unit.confirmed = true;
        order.confirmed += 1;
        book.units.set(msg.index, unit);
        book.orders.set(key, order);
        self.book = book.toCell();
        self.soldCount += 1;
    }
    return unit.buyer;
}

fun GiftStorage.retryMint(self, value: coins, index: uint16) {
    assert (value >= CALL_GAS + MINT_VALUE) throw Errors.TooSmallRestAmount;
    val unit = self.book.load().units.mustGet(index, Errors.WrongReceipt);
    assert (!unit.confirmed) throw Errors.WrongReceipt;
    startMint(index, unit.orderId, unit.buyer);
}

fun GiftStorage.withdraw(mutate self, sender: address, value: coins) {
    assert (value >= CALL_GAS) throw Errors.TooSmallRestAmount;
    var ledger = self.ledger.load();
    val credit = ledger.credits.deleteAndGetDeleted(sender);
    assert (credit.isFound) throw Errors.NothingToWithdraw;
    val amount = credit.loadValue();
    val referral = ledger.referralCredits.deleteAndGetDeleted(sender);
    val payoutBody = referral.isFound
        ? ReferralWithdrawal {
            beneficiary: sender,
            reward: referral.loadValue(),
        }.toCell() as cell
        : createEmptyCell();
    ledger.liabilities -= amount;
    self.ledger = ledger.toCell();
    // Non-bounce pays the exact account, including wallets without initialized code.
    val payment = createMessage({ bounce: BounceMode.NoBounce, dest: sender, value: amount, body: payoutBody });
    payment.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
}

fun GiftStorage.receivePart(mutate self, sender: address, msg: PartInCustody) {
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
    } else if (msg.intent == REDEEM_INTENT && self.phase == GiftPhase.Settled && unit.confirmed) {
        var execution = ex.execution.load();
        var ledger = self.ledger.load();
        ledger.credit(msg.seller, execution.amounts.load().perPart);
        execution.redeemed += 1;
        ex.execution = execution.toCell();
        self.ledger = ledger.toCell();
        lot.state = LotState.Redeemed;
    } else {
        sendPart(msg.index, lot);
    }
    ex.lots.set(msg.index, lot.toCell());
    self.exchange = ex.toCell();
}

fun GiftExchange.lotAt(self, index: uint16, sequence: uint64): Lot {
    val lot = self.lots.mustGet(index, Errors.StaleLot).load();
    assert (lot.sequence == sequence) throw Errors.StaleLot;
    return lot;
}

fun GiftStorage.cancelLot(mutate self, sender: address, msg: CancelLot) {
    var ex = self.exchange.load();
    var lot = ex.lotAt(msg.index, msg.sequence);
    assert (lot.state == LotState.Listed && sender == lot.seller) throw Errors.StaleLot;
    lot.state = LotState.Returning;
    ex.lots.set(msg.index, lot.toCell());
    self.exchange = ex.toCell();
    sendPart(msg.index, lot);
}

fun GiftStorage.buyLot(mutate self, sender: address, value: coins, msg: BuyLot) {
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

fun GiftStorage.acknowledgeDelivery(mutate self, sender: address, msg: PartDelivered) {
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
