import "@contracts/gift-types"
import "@v3/errors"
import "@v3/fees-management"
import "@v3/messages"
import "@v3/release-accounting"
import "@v3/types"

const OPENING_PRICE = ton("3.49")
const PRICE_STEP = ton("0.01")

struct (0x44500601) SetPrimaryPrice {
    expectedRevision: uint32
    validUntil: uint32
    unitPrice: coins
}

struct (0x44500602) BuyPricedParts {
    orderId: uint64
    buyer: address
    networkId: int32
    validUntil: uint32
    quantity: uint16
    unitPrice: coins
    maxTotal: coins
    priceRevision: uint32
}

struct PrimaryRate {
    revision: uint32 = 0
    unitPrice: coins = OPENING_PRICE
}

struct PrimaryPricing {
    rate: PrimaryRate = {}
    orderPrices: map<OrderKey, coins> = []
}

struct (0x05) PricedGift {
    gift: Cell<GiftStorage>
    pricing: Cell<PrimaryPricing>
}

fun PricedGift.save(self) {
    contract.setData(self.toCell());
}

fun readPricedGift(): GiftStorage {
    return PricedGift.fromCell(contract.getData()).gift.load();
}

fun PrimaryPricing.update(mutate self, msg: SetPrimaryPrice) {
    val now = blockchain.now();
    assert (
        msg.expectedRevision == self.rate.revision && self.rate.revision < 0xffffffff &&
        msg.validUntil > now &&
        msg.validUntil <= now + 900 &&
        msg.unitPrice > 0 &&
        msg.unitPrice != self.rate.unitPrice &&
        msg.unitPrice % PRICE_STEP == 0 &&
        msg.unitPrice <
        (1 << 120) / PARTS
    ) throw Errors.InvalidQuote;
    self.rate.revision += 1;
    self.rate.unitPrice = msg.unitPrice;
}

fun GiftStorage.buyPriced(
    mutate self,
    mutate pricing: PrimaryPricing,
    sender: address,
    value: coins,
    msg: BuyPricedParts,
) {
    assert (self.trading()) throw Errors.WrongPhase;
    requireWallet(sender);
    val t = self.config.load().terms.load();
    val unitPrice = pricing.rate.unitPrice;
    val total = unitPrice * msg.quantity;
    assert (
        msg.buyer == sender && msg.networkId == t.networkId && blockchain.now() < msg.validUntil &&
        unitPrice == msg.unitPrice &&
        msg.priceRevision == pricing.rate.revision &&
        msg.validUntil <= blockchain.now() + 300 &&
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
    pricing.orderPrices.set(key, unitPrice);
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

fun GiftStorage.acknowledgePricedMint(
    mutate self,
    pricing: PrimaryPricing,
    sender: address,
    msg: MintAck,
): address {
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
        val agreedPrice = pricing.orderPrices.mustGet(key, Errors.InvalidQuote);
        val c = self.config.load();
        val t = c.terms.load();
        val w = c.wallets.load();
        var ledger = self.ledger.load();
        val amounts = ledger.settleTrade(
            w.treasury,
            w.feeWallet,
            order.referrer,
            agreedPrice,
            t.primaryFeeBps,
            order.confirmed * agreedPrice,
        );
        TradeSettled {
            kind: 0,
            index: msg.index,
            nonce: msg.orderId,
            buyer: unit.buyer,
            referrer: order.referrer,
            amounts: amounts.toCell(),
        }.emit();
        ledger.primaryGross += agreedPrice;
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
