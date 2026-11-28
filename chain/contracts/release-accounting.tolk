import "@gen/NftItem.code"
import "errors"
import "fees-management"
import "messages"
import "types"

fun partDestination(index: uint16): AutoDeployAddress {
    return calcDeployedNftItem(index, contract.getAddress(), nftItemCompiledCode());
}

fun requirePart(sender: address, index: uint16) {
    assert (
        index < PARTS && sender == partDestination(index).calculateAddress()
    ) throw Errors.WrongSender;
}

fun requireWallet(a: address) {
    assert (
        a.getWorkchain() == BASECHAIN && a != contract.getAddress() &&
        a != address.fromWorkchainAndHash(BASECHAIN, 0)
    ) throw Errors.InvalidConfig;
}

fun ReleaseConfig.validate(self) {
    val w = self.wallets.load();
    val t = self.terms.load();
    val origin = self.origin.load();
    requireWallet(w.treasury);
    requireWallet(w.feeWallet);
    requireWallet(w.registrar);
    requireWallet(origin.original);
    requireWallet(origin.officialCollection);
    assert (
        w.treasury != w.feeWallet && origin.original != origin.officialCollection
    ) throw Errors.InvalidConfig;
    assert (
        t.unitPrice > 0 && t.primaryEndsAt > blockchain.now() && t.auctionDuration > 0 &&
        t.auctionReserve > 0 &&
        t.primaryFeeBps <= BPS &&
        t.marketFeeBps <= BPS &&
        t.auctionFeeBps <
        BPS
    ) throw Errors.InvalidConfig;
    assert (
        t.auctionReserve - t.auctionReserve * t.auctionFeeBps / BPS >= PARTS
    ) throw Errors.InvalidConfig;
}

fun NftCollectionStorage.trading(self): bool {
    return self.phase == Phase.Trading &&
    self.exchange.load().ballot.load().state != VoteState.SellApproved;
}

fun NftCollectionStorage.checkBacking(mutate self) {
    if (
        self.phase == Phase.AwaitingDeposit && self.receivedOriginal && self.verifiedStatic &&
        self.attestedOrigin
    ) {
        self.phase = Phase.Trading;
    }
}

fun Ledger.balanceOf(self, account: address): coins {
    val entry = self.credits.get(account);
    return entry.isFound ? entry.loadValue() : 0;
}

fun Ledger.credit(mutate self, account: address, amount: coins) {
    if (amount > 0) {
        self.credits.set(account, self.balanceOf(account) + amount);
    }
}

fun PrimaryBook.referrerOf(self, buyer: address): address? {
    val entry = self.referrals.get(buyer);
    return entry.isFound ? entry.loadValue().referrer : null;
}

fun Ledger.referralBalanceOf(self, account: address): coins {
    val entry = self.referralCredits.get(account);
    return entry.isFound ? entry.loadValue() : 0;
}

fun TradeSettled.emit(self) {
    val log = createExternalLogMessage({ dest: createAddressNone(), body: self });
    log.send(SEND_MODE_REGULAR);
}

// Cumulative differences preserve rounding over the complete order regardless of ACK order.
fun Ledger.settleTrade(
    mutate self,
    recipient: address,
    platform: address,
    referrer: address?,
    unit: coins,
    feeBps: uint16,
    previousGross: coins,
): TradeAmounts {
    val previousFee = mulDivFloor(previousGross, feeBps, BPS);
    val totalFee = mulDivFloor(previousGross + unit, feeBps, BPS);
    val fee = totalFee - previousFee;
    var reward = 0;
    if (referrer != null) {
        reward = mulDivFloor(totalFee, REFERRAL_BPS, BPS) -
        mulDivFloor(previousFee, REFERRAL_BPS, BPS);
        if (reward > 0) {
            self.credit(referrer, reward);
            self.referralCredits.set(referrer, self.referralBalanceOf(referrer) + reward);
        }
    }
    self.credit(recipient, unit - fee);
    self.credit(platform, fee - reward);
    return {
        previousGross,
        gross: unit,
        fee,
        reward,
    };
}

fun startMint(index: uint16, orderId: uint64, buyer: address) {
    val mint = createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: partDestination(index),
        value: MINT_VALUE,
        body: MintPart { orderId, buyer },
    });
    mint.send(SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
}

fun NftCollectionStorage.buy(mutate self, sender: address, value: coins, msg: BuyParts) {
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

fun NftCollectionStorage.acknowledgeMint(mutate self, sender: address, msg: MintAck): address {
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

fun NftCollectionStorage.retryMint(self, value: coins, index: uint16) {
    assert (value >= CALL_GAS + MINT_VALUE) throw Errors.TooSmallRestAmount;
    val unit = self.book.load().units.mustGet(index, Errors.WrongReceipt);
    assert (!unit.confirmed) throw Errors.WrongReceipt;
    startMint(index, unit.orderId, unit.buyer);
}

fun NftCollectionStorage.withdraw(mutate self, sender: address, value: coins) {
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
