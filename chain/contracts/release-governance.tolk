import "errors"
import "fees-management"
import "messages"
import "release-accounting"
import "types"

fun NftCollectionStorage.canOpenVote(self, ballot: Ballot): bool {
    return self.phase == Phase.Trading &&
    (ballot.state == VoteState.Idle || ballot.state == VoteState.Keep) &&
    (self.soldCount == PARTS ||
    (self.soldCount >= SALE_MAJORITY &&
    blockchain.now() >= self.config.load().terms.load().primaryEndsAt));
}

fun NftCollectionStorage.openVote(mutate self, round: uint32) {
    var ex = self.exchange.load();
    val previous = ex.ballot.load();
    assert (self.canOpenVote(previous)) throw Errors.VoteUnavailable;
    assert (round == previous.round + 1) throw Errors.WrongRound;
    ex.ballot = Ballot {
        round,
        state: VoteState.Open,
        openedAt: blockchain.now(),
        endsAt: blockchain.now() + VOTE_WINDOW,
    }.toCell();
    self.exchange = ex.toCell();
}

fun NftCollectionStorage.recordVote(mutate self, sender: address, msg: VoteAck) {
    requirePart(sender, msg.index);
    requireWallet(msg.voter);
    var ex = self.exchange.load();
    var b = ex.ballot.load();
    assert (
        self.phase == Phase.Trading && b.state == VoteState.Open && msg.round == b.round
    ) throw Errors.WrongRound;
    assert (
        msg.castAt > b.openedAt && msg.castAt <= blockchain.now() && blockchain.now() < b.endsAt
    ) throw Errors.VoteUnavailable;
    val unit = self.book.load().units.mustGet(msg.index, Errors.WrongReceipt);
    assert (unit.confirmed) throw Errors.PendingMint;
    val previous = b.votes.get(msg.index);
    if (previous.isFound) {
        assert (previous.loadValue() == msg.sell) throw Errors.AlreadyVoted;
        return;
    }
    b.votes.set(msg.index, msg.sell);
    if (msg.sell) {
        b.sellVotes += 1;
    } else {
        b.keepVotes += 1;
    }
    ex.ballot = b.toCell();
    self.exchange = ex.toCell();
}

fun NftCollectionStorage.finishVote(mutate self, round: uint32) {
    var ex = self.exchange.load();
    var b = ex.ballot.load();
    assert (b.state == VoteState.Open && b.round == round) throw Errors.WrongRound;
    assert (blockchain.now() >= b.endsAt) throw Errors.TooEarly;
    b.state = b.sellVotes >= SALE_MAJORITY ? VoteState.SellApproved : VoteState.Keep;
    ex.ballot = b.toCell();
    self.exchange = ex.toCell();
}
