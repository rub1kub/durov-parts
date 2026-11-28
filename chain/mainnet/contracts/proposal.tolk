import "@v3/errors"
import "@v3/fees-management"
import "@v3/types"
import "@contracts/gift-messages"

const PROPOSER_PARTS = 11
const PROPOSAL_VALUE = ton("0.16")
const PROPOSAL_TTL = 300

// The deployed pilot retains its historical layout. Mainnet appends the acquisition
// timestamp after the standard NFT history so public ownership getters stay compatible.
struct ProposalHistory {
    history: ItemHistory
    ownedSince: uint32
}

fun historyWithTime(history: ItemHistory, since: uint32): Cell<ItemHistory> {
    return ProposalHistory { history, ownedSince: since }.toCell() as cell as Cell<ItemHistory>;
}

fun proposalIndex(parts: cell, cursor: int): uint16 {
    var indices = parts.beginParse();
    indices.skipBits(cursor * 16);
    return indices.loadUint(16);
}

fun sendProposal<T>(to: address, message: T) {
    val step = createMessage({bounce: BounceMode.RichBounce, dest: to, value: 0, body: message});
    // SAFETY: The item reserved its pre-message balance before forwarding the caller-funded proof.
    step.send(SEND_MODE_CARRY_ALL_BALANCE);
}

fun refundProposalBounce(bounced: slice) {
    if (bounced.remainingBitsCount() < 32 || bounced.preloadUint(32) != 0xfffffffe) { return; }
    val rich = lazy RichBounceBody.fromSlice(bounced);
    val body = rich.originalBody.beginParse();
    val op = body.preloadUint(32);
    var holder: address;
    if (op == 0x44500516) { holder = CheckPartProposal.fromSlice(body).holder; }
    else if (op == 0x44500511) { holder = HolderRoundAck.fromSlice(body).holder; }
    else { return; }
    val refund = createMessage({bounce: BounceMode.NoBounce, dest: holder, value: 0});
    refund.send(SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE | SEND_MODE_IGNORE_ERRORS);
}

fun processProposal(s: NftItemStorage, history: ProposalHistory, sender: address, value: coins, body: slice) {
    val now = blockchain.now();
    var proof: CheckPartProposal;
    if (body.preloadUint(32) == 0x44500515) {
        val request = StartPartProposal.fromSlice(body);
        assert (sender == s.ownerAddress && sender != s.collectionAddress) throw Errors.NotFromOwner;
        assert (value >= PROPOSAL_VALUE) throw Errors.TooSmallRestAmount;
        var indices = request.parts.beginParse();
        val (bits, refs) = indices.remainingBitsAndRefsCount();
        assert (bits == PROPOSER_PARTS * 16 && refs == 0) throw Errors.InvalidIntent;
        var previous = -1;
        repeat (PROPOSER_PARTS) {
            val index = indices.loadUint(16);
            assert (index > previous && index < PARTS) throw Errors.InvalidIntent;
            previous = index;
        }
        proof = {round: request.round, cursor: 0, holder: sender, issuedAt: now, parts: request.parts};
    } else {
        proof = CheckPartProposal.fromSlice(body);
        assert (proof.cursor > 0 && proof.cursor < PROPOSER_PARTS) throw Errors.InvalidIntent;
        val previous = proposalIndex(proof.parts, proof.cursor - 1);
        assert (sender == calcDeployedNftItem(previous, s.collectionAddress, contract.getCode()).calculateAddress()) throw Errors.WrongSender;
    }
    assert (s.itemIndex == proposalIndex(proof.parts, proof.cursor)) throw Errors.WrongReceipt;
    // Continuous ownership since before the first hop proves simultaneous ownership at issuedAt.
    // A transfer while messages are in flight may invalidate the request; its unused funds go back.
    if (history.history.custody != null || s.ownerAddress != proof.holder || history.ownedSince >= proof.issuedAt ||
        proof.issuedAt > now || now - proof.issuedAt > PROPOSAL_TTL) {
        val refund = createMessage({bounce: BounceMode.NoBounce, dest: proof.holder, value: 0});
        // SAFETY: The item reserved its pre-message balance. The unused proof budget returns to its holder.
        refund.send(SEND_MODE_CARRY_ALL_BALANCE);
        return;
    }
    if (proof.cursor + 1 == PROPOSER_PARTS) {
        sendProposal(s.collectionAddress, HolderRoundAck {
            round: proof.round, index: s.itemIndex, holder: proof.holder, issuedAt: proof.issuedAt,
        });
    } else {
        proof.cursor += 1;
        val next = calcDeployedNftItem(proposalIndex(proof.parts, proof.cursor), s.collectionAddress, contract.getCode());
        sendProposal(next.calculateAddress(), proof);
    }
}
