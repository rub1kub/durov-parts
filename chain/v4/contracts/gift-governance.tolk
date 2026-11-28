import "@v3/errors"
import "@v3/fees-management"
import "@v3/release-accounting"
import "@v3/types"
import "gift-messages"
import "gift-types"
import "@network/settings"

const NEXT_ROUND_DELAY = 86400
const OPEN_PROOF_TTL = 300

fun GiftStorage.canRequest(self, b: GiftBallot): bool {
    return self.trading() && (RELEASE_NETWORK_ID == -239 ? self.soldCount > 10 : self.soldCount > 0) && blockchain.now() >= b.nextOpenAt &&
    (b.state == GiftVoteState.Idle || b.state == GiftVoteState.NoMajority ||
    b.state == GiftVoteState.Keep);
}

fun GiftStorage.requireHolderProof(self, sender: address, index: uint16, holder: address) {
    requirePart(sender, index);
    requireWallet(holder);
    val unit = self.book.load().units.mustGet(index, Errors.WrongReceipt);
    assert (unit.confirmed) throw Errors.PendingMint;
}

fun GiftStorage.openGiftRound(mutate self, sender: address, m: HolderRoundAck) {
    self.requireHolderProof(sender, m.index, m.holder);
    var x = self.exchange.load();
    val old = x.ballot.load();
    assert (self.canRequest(old)) throw Errors.VoteUnavailable;
    assert (m.round == old.round + 1) throw Errors.WrongRound;
    val now = blockchain.now();
    assert (
        m.issuedAt >= old.nextOpenAt && m.issuedAt <= now && now - m.issuedAt <= OPEN_PROOF_TTL
    ) throw Errors.TooEarly;
    x.ballot = GiftBallot {
        round: m.round,
        state: GiftVoteState.Open,
        openedAt: now,
        endsAt: now + VOTE_WINDOW,
    }.toCell();
    x.execution = GiftExecution { amounts: ExecutionMoney {}.toCell() }.toCell();
    self.exchange = x.toCell();
}

fun GiftStorage.voteGift(mutate self, sender: address, m: GiftVoteAck) {
    self.requireHolderProof(sender, m.index, m.holder);
    var x = self.exchange.load();
    var b = x.ballot.load();
    assert (
        self.trading() && b.state == GiftVoteState.Open && b.round == m.round
    ) throw Errors.WrongRound;
    val now = blockchain.now();
    assert (
        m.issuedAt > b.openedAt && m.issuedAt <= now && now < b.endsAt
    ) throw Errors.VoteUnavailable;
    assert (m.choice <= 2) throw Errors.InvalidIntent;
    val previous = b.votes.get(m.index);
    if (previous.isFound) {
        assert (previous.loadValue() == m.choice) throw Errors.AlreadyVoted;
        return;
    }
    b.votes.set(m.index, m.choice);
    if (m.choice == 0) {
        b.keepVotes += 1;
    } else if (m.choice == 1) {
        b.sellVotes += 1;
    } else {
        b.upgradeSellVotes += 1;
    }
    x.ballot = b.toCell();
    self.exchange = x.toCell();
}

fun GiftStorage.finishGift(mutate self, round: uint32) {
    var x = self.exchange.load();
    var b = x.ballot.load();
    assert (
        self.trading() && b.state == GiftVoteState.Open && b.round == round
    ) throw Errors.WrongRound;
    assert (blockchain.now() >= b.endsAt) throw Errors.TooEarly;
    var choice = -1;
    if (b.keepVotes >= SALE_MAJORITY) {
        choice = 0;
        b.state = GiftVoteState.Keep;
    } else if (b.sellVotes >= SALE_MAJORITY) {
        choice = 1;
        b.state = GiftVoteState.Sell;
    } else if (b.upgradeSellVotes >= SALE_MAJORITY) {
        choice = 2;
        b.state = GiftVoteState.UpgradeSell;
    } else {
        b.state = GiftVoteState.NoMajority;
    }
    if (choice > 0) {
        self.phase = GiftPhase.AwaitingReport;
    } else {
        b.nextOpenAt = blockchain.now() + NEXT_ROUND_DELAY;
    }
    x.execution = GiftExecution {
        round,
        choice,
        amounts: ExecutionMoney {}.toCell(),
    }.toCell();
    x.ballot = b.toCell();
    self.exchange = x.toCell();
}

fun GiftStorage.reportGift(mutate self, sender: address, m: ReportGiftExecution) {
    val c = self.config.load();
    assert (sender == c.gift.load().custodian) throw Errors.WrongSender;
    assert (self.phase == GiftPhase.AwaitingReport) throw Errors.WrongPhase;
    assert (self.soldCount == self.nextIndex) throw Errors.PendingMint;
    var x = self.exchange.load();
    var e = x.execution.load();
    assert (
        e.round == m.round && e.choice == m.choice && (m.choice == 1 || m.choice == 2)
    ) throw Errors.WrongRound;
    assert (
        m.evidenceHash != 0 && m.gross > m.upgradeCost && (m.choice == 2 || m.upgradeCost == 0)
    ) throw Errors.InvalidIntent;
    val due = m.gross - m.upgradeCost;
    val fee = mulDivFloor(due, c.terms.load().settlementFeeBps, BPS);
    assert (due - fee >= PARTS) throw Errors.TooSmallRestAmount;
    e.reportedAt = blockchain.now();
    e.evidenceHash = m.evidenceHash;
    e.amounts = ExecutionMoney {
        gross: m.gross,
        upgradeCost: m.upgradeCost,
        expectedDeposit: due,
    }.toCell();
    x.execution = e.toCell();
    self.exchange = x.toCell();
    self.phase = GiftPhase.AwaitingProceeds;
}

fun GiftStorage.fundGift(mutate self, sender: address, value: coins, m: FundGiftProceeds) {
    val c = self.config.load();
    assert (sender == c.gift.load().custodian) throw Errors.WrongSender;
    assert (self.phase == GiftPhase.AwaitingProceeds) throw Errors.WrongPhase;
    var x = self.exchange.load();
    var e = x.execution.load();
    var money = e.amounts.load();
    assert (
        e.round == m.round && e.evidenceHash == m.evidenceHash && money.expectedDeposit == m.amount
    ) throw Errors.WrongReceipt;
    assert (value >= m.amount + CALL_GAS) throw Errors.TooSmallRestAmount;
    money.deposited = m.amount;
    money.platformFee = mulDivFloor(m.amount, c.terms.load().settlementFeeBps, BPS);
    money.distributable = m.amount - money.platformFee;
    val (unit, dust) = divMod(money.distributable, PARTS);
    money.perPart = unit;
    var ledger = self.ledger.load();
    ledger.liabilities += m.amount;
    val w = c.wallets.load();
    ledger.credit(w.feeWallet, money.platformFee);
    // check-disable-next-line divide-before-multiply
    ledger.credit(w.treasury, dust + (PARTS - self.soldCount) * unit);
    self.ledger = ledger.toCell();
    e.fundedAt = blockchain.now();
    e.amounts = money.toCell();
    x.execution = e.toCell();
    self.exchange = x.toCell();
    self.phase = GiftPhase.Settled;
}
