import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@acton/types/message"
import "@contracts/errors"
import "@contracts/fees-management"
import "@contracts/messages"
import "@contracts/types"
import "@tests/fixtures"
import "@wrappers/NftCollection.gen"
import "@wrappers/NftItem.gen"
import "@wrappers/utils"

get fun `test 1000 genuine paid items unlock the market only on the final ACK then settle sale once`() {
    val f = makeFixture();
    activate(f);
    val seller = testing.treasury("first collector").address;
    val buyer = testing.treasury("market buyer").address;
    val referrer = testing.treasury("market referrer").address;
    sendBody(f.registrar, f.vault.address, BindReferral { buyer, referrer });
    var order = 1;
    repeat (62) {
        buy(f.vault, seller, order, MAX_BATCH);
        order += 1;
    }
    buy(f.vault, seller, order, 7);
    expect(f.vault.getReleaseStatus().soldCount).toEqual(999);
    val last = openOrder(f.vault, seller, 7000, 1);
    last.executeTill<MintPart>({ to: f.vault.getNftAddressByIndex(999) });
    expect(f.vault.getReleaseStatus().nextIndex).toEqual(1000);
    expect(f.vault.getReleaseStatus().secondaryUnlocked).toBeFalse();
    val price = 1000000007;
    val part = NftItem.fromAddress(f.vault.getNftAddressByIndex(0));
    expect(
        sendBody(seller, f.vault.address, EnablePartMarket { index: 0 }),
    ).toHaveFailedTx<EnablePartMarket>({ exitCode: Errors.WrongPhase });
    expect(buy(f.vault, buyer, 1, 1)).toHaveFailedTx<BuyParts>({ exitCode: Errors.LimitExceeded });
    val early = testing.createTraceIterationCursor(
        seller,
        createMessage({
            bounce: true,
            dest: part.address,
            value: ton("0.22"),
            body: AskToChangeOwnership {
                queryId: 3,
                newOwnerAddress: f.vault.address,
                sendExcessesTo: null,
                customPayload: null,
                forwardTonAmount: 0,
                forwardPayload: beginCell().storeBool(false).storeAny(ListPart { price }).toSlice(),
            },
        }),
    );
    early.executeTill<AskToChangeOwnership>({ to: part.address });
    last.executeAllRemaining();
    expect(f.vault.getReleaseStatus().soldCount).toEqual(1000);
    expect(f.vault.getReleaseStatus().secondaryUnlocked).toBeTrue();
    sendBody(seller, f.vault.address, EnablePartMarket { index: 0 });
    expect(part.getItemHistory().marketEnabled).toBeTrue();
    early.executeAllRemaining();
    expect(part.getNftData().ownerAddress!).toEqual(seller);
    expect(f.vault.getGovernance().canOpen).toBeTrue();
    sendBody(seller, f.vault.address, OpenVote { round: 1 });
    testing.setNow(TEST_NOW + 1);
    voteUnits(
        f.vault,
        seller,
        1,
        true,
        0,
        1,
    );
    expect(f.vault.getLot(0)!.state as int).toEqual(LotState.Closed as int);
    expect(buy(f.vault, buyer, 1, 1)).toHaveFailedTx<BuyParts>({ exitCode: Errors.LimitExceeded });
    putInVault(f, 0, seller, ListPart { price });
    expect(f.vault.getLot(0)!.state as int).toEqual(LotState.Listed as int);
    sendBody(
        seller,
        f.vault.address,
        CancelLot {
            index: 0,
            sequence: 2,
        },
    );
    expect(part.getNftData().ownerAddress!).toEqual(seller);
    putInVault(f, 0, seller, ListPart { price });
    expect(part.getNftData().ownerAddress!).toEqual(f.vault.address);
    expect(
        sendBody(
            buyer,
            f.vault.address,
            BuyLot {
                index: 0,
                sequence: 2,
                price,
                validUntil: CLOSE_AT,
            },
            price + ton("0.2"),
        ),
    ).toHaveFailedTx<BuyLot>({ exitCode: Errors.StaleLot });
    val platformBefore = f.vault.getCredit(f.platform);
    val sale = BuyLot {
        index: 0,
        sequence: 3,
        price,
        validUntil: CLOSE_AT,
    };
    val tx = testing.createTraceIterationCursor(
        buyer,
        createMessage({
            bounce: true,
            dest: f.vault.address,
            value: price + ton("0.2"),
            body: sale,
        }),
    );
    tx.executeTill<DeliverPart>({ to: part.address });
    tx.close();
    expect(part.getNftData().ownerAddress!).toEqual(buyer);
    expect(
        sendBody(
            buyer,
            part.address,
            CastVote {
                round: 1,
                sell: false,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<VoteAck>({ exitCode: Errors.AlreadyVoted });
    expect(f.vault.getGovernance().sellVotes).toEqual(1);
    expect(f.vault.getCredit(seller)).toEqual(0);
    expect(f.vault.getCredit(referrer)).toEqual(0);
    expect(f.vault.getLot(0)!.state as int).toEqual(LotState.Selling as int);
    val completed = sendBody(
        buyer,
        f.vault.address,
        RetryLot {
            index: 0,
            sequence: 3,
        },
    );
    val replay = sendBody(buyer, part.address, SyncPart {});
    expect(replay.findExternalOutMessage<TradeSettled>()).toBeNull();
    val event = completed
        .findExternalOutMessage<TradeSettled>({ from: f.vault.address })!
        .loadBody();
    val amounts = event.amounts.load();
    expect(event.kind).toEqual(1);
    expect(event.index).toEqual(0);
    expect(event.nonce).toEqual(3);
    expect(event.buyer).toEqual(buyer);
    expect(event.referrer!).toEqual(referrer);
    expect(amounts.previousGross).toEqual(0);
    expect(amounts.gross).toEqual(price);
    val fee = price * 251 / BPS;
    val reward = fee * 8000 / BPS;
    expect(amounts.fee).toEqual(fee);
    expect(amounts.reward).toEqual(reward);
    expect(f.vault.getCredit(seller)).toEqual(price - fee);
    expect(f.vault.getCredit(referrer)).toEqual(reward);
    expect(f.vault.getCredit(f.platform)).toEqual(platformBefore + fee - reward);
    expect(f.vault.getLedger().marketGross).toEqual(price);
    expect(f.vault.getLedger().primaryGross).toEqual(1000 * PRICE);
    expect(f.vault.getLot(0)!.state as int).toEqual(LotState.Closed as int);
    expect(f.vault.getReleaseStatus().soldCount).toEqual(1000);

    // The seller may also be the new buyer's inviter. Only the reward component is tagged.
    val nextBuyer = testing.treasury("next market buyer").address;
    sendBody(
        f.registrar,
        f.vault.address,
        BindReferral {
            buyer: nextBuyer,
            referrer: buyer,
        },
    );
    putInVault(f, 0, buyer, ListPart { price });
    sendBody(
        nextBuyer,
        f.vault.address,
        BuyLot {
            index: 0,
            sequence: 4,
            price,
            validUntil: CLOSE_AT,
        },
        price + ton("0.2"),
    );
    expect(f.vault.getReferralCredit(buyer)).toEqual(reward);
    expect(f.vault.getCredit(buyer)).toEqual(price - fee + reward);
    val payout = sendBody(buyer, f.vault.address, Withdraw {});
    expect(payout).toHaveSuccessfulTx<ReferralWithdrawal>({
        from: f.vault.address,
        to: buyer,
        value: price - fee + reward,
        body: ReferralWithdrawal {
            beneficiary: buyer,
            reward,
        }.toCell(),
    });
    expect(f.vault.getReferralCredit(buyer)).toEqual(0);
    expect(f.vault.getCredit(buyer)).toEqual(0);
}

get fun `test auction waits for pending mint restarts without bids refunds outbids settles and redeems once`() {
    val f = makeFixture(0);
    activate(f);
    val buyer = testing.treasury("part buyer").address;
    val holder = testing.treasury("current part holder").address;
    val first = testing.treasury("first bid").address;
    val winner = testing.treasury("winning bid").address;
    val delayed = openOrder(f.vault, buyer, 3, 2);
    delayed.executeTill<BuyParts>({ to: f.vault.address });
    delayed.close();
    testing.setNow(CLOSE_AT);
    expect(f.vault.getReleaseStatus().tradingOpen).toBeTrue();
    expect(
        sendBody(first, f.vault.address, StartAuction {}),
    ).toHaveFailedTx<StartAuction>({ exitCode: Errors.PendingMint });
    sendBody(holder, f.vault.address, RetryMint { index: 0 });
    sendBody(holder, f.vault.address, RetryMint { index: 1 });
    expect(
        sendBody(first, f.vault.address, StartAuction {}),
    ).toHaveFailedTx<StartAuction>({ exitCode: Errors.SaleNotApproved });
    expect(
        sendBody(first, f.vault.address, OpenVote { round: 1 }),
    ).toHaveFailedTx<OpenVote>({ exitCode: Errors.VoteUnavailable });
    testing.setNow(CLOSE_AT + 1);
    mintUnits(f.vault, buyer, 499, 100);
    expect(f.vault.getReleaseStatus().soldCount).toEqual(501);
    sendBody(first, f.vault.address, OpenVote { round: 1 });
    val voteEnd = f.vault.getGovernance().endsAt;
    testing.setNow(CLOSE_AT + 2);
    voteUnits(
        f.vault,
        buyer,
        1,
        true,
        0,
        501,
    );
    expect(f.vault.getGovernance().sellVotes).toEqual(501);
    expect(
        sendBody(first, f.vault.address, StartAuction {}),
    ).toHaveFailedTx<StartAuction>({ exitCode: Errors.SaleNotApproved });
    testing.setNow(voteEnd);
    sendBody(holder, f.vault.address, FinishVote { round: 1 });
    expect(f.vault.getGovernance().canStartAuction).toBeTrue();
    expect(buy(f.vault, buyer, 4, 1)).toHaveFailedTx<BuyParts>({ exitCode: Errors.WrongPhase });
    expect(
        sendBody(first, f.vault.address, StartAuction {}, CALL_GAS),
    ).toHaveSuccessfulTx<StartAuction>({ to: f.vault.address });
    expect(f.vault.getAuction().round).toEqual(1);
    expect(f.vault.getReleaseStatus().secondaryUnlocked).toBeFalse();
    expect(
        sendBody(first, f.vault.address, FinishAuction { round: 1 }),
    ).toHaveFailedTx<FinishAuction>({ exitCode: Errors.TooEarly });
    testing.setNow(voteEnd + DURATION);
    sendBody(first, f.vault.address, FinishAuction { round: 1 });
    expect(f.original.getNftData().ownerAddress!).toEqual(f.vault.address);
    sendBody(winner, f.vault.address, StartAuction {});
    val amount = ton("3") + 57;
    expect(
        sendBody(
            first,
            f.vault.address,
            Bid {
                round: 1,
                amount,
            },
            amount + CALL_GAS,
        ),
    ).toHaveFailedTx<Bid>({ exitCode: Errors.WrongRound });
    expect(
        sendBody(
            first,
            f.vault.address,
            Bid {
                round: 2,
                amount: ton("1"),
            },
            ton("1.1"),
        ),
    ).toHaveFailedTx<Bid>({ exitCode: Errors.InvalidBid });
    expect(
        sendBody(
            first,
            f.vault.address,
            Bid {
                round: 2,
                amount,
            },
        ),
    ).toHaveFailedTx<Bid>({ exitCode: Errors.TooSmallRestAmount });
    sendBody(
        first,
        f.vault.address,
        Bid {
            round: 2,
            amount: ton("2"),
        },
        ton("2") + CALL_GAS,
    );
    sendBody(
        winner,
        f.vault.address,
        Bid {
            round: 2,
            amount,
        },
        amount + CALL_GAS,
    );
    expect(f.vault.getCredit(first)).toEqual(ton("2"));
    sendBody(first, f.vault.address, Withdraw {});
    expect(f.vault.getCredit(first)).toEqual(0);
    expect(
        sendBody(first, f.vault.address, Withdraw {}),
    ).toHaveFailedTx<Withdraw>({ exitCode: Errors.NothingToWithdraw });
    testing.setNow(voteEnd + 2 * DURATION);
    val finish = testing.createTraceIterationCursor(
        first,
        createMessage({
            bounce: true,
            dest: f.vault.address,
            value: ton("0.17"),
            body: FinishAuction { round: 2 },
        }),
    );
    finish.executeTill<FinishAuction>({ to: f.vault.address });
    expect(f.vault.getReleaseStatus().phase as int).toEqual(Phase.DeliveringOriginal as int);
    expect(f.original.getNftData().ownerAddress!).toEqual(f.vault.address);
    // Drop the first outgoing transfer, then use the public relay and lose its callback.
    finish.close();
    val retry = testing.createTraceIterationCursor(
        holder,
        createMessage({
            bounce: true,
            dest: f.vault.address,
            value: ton("0.17"),
            body: RetryOriginal { round: 2 },
        }),
    );
    retry.executeTill<AskToChangeOwnership>({ to: f.original.address });
    retry.close();
    expect(f.original.getNftData().ownerAddress!).toEqual(winner);
    expect(f.vault.getLedger().auctionGross).toEqual(0);
    expect(f.vault.getCredit(f.treasury)).toEqual(PRICE * 501);
    val repeated = sendBody(holder, f.vault.address, RetryOriginal { round: 2 });
    expect(repeated).toHaveBouncedTx({ from: f.original.address, to: f.vault.address });
    expect(f.vault.getReleaseStatus().phase as int).toEqual(Phase.DeliveringOriginal as int);
    val receiptId = f.vault.getAuction().deliveryId;
    f
        .original
        .sendTransferPayloadInline(
            winner,
            receiptId,
            winner,
            f.vault.address,
            null,
            0,
            createEmptySlice(),
            { value: ton("0.09"), bounce: true },
        );
    expect(f.vault.getReleaseStatus().phase as int).toEqual(Phase.Settled as int);
    val netAmount = amount - amount * 300 / BPS;
    val share = netAmount / PARTS;
    expect(f.vault.getAuction().payoutPerPart).toEqual(share);
    expect(f.vault.getLedger().auctionGross).toEqual(amount);
    expect(f.vault.getCredit(f.treasury)).toEqual(PRICE * 501 + netAmount - 501 * share);
    expect(f.vault.getCredit(f.platform)).toEqual(amount - netAmount);
    val part = NftItem.fromAddress(f.vault.getNftAddressByIndex(0));
    part.sendTransferPayloadInline(
        buyer,
        3,
        holder,
        buyer,
        null,
        0,
        createEmptySlice(),
        { value: ton("0.06") },
    );
    putInVault(f, 0, holder, RedeemPart {});
    sendBody(first, part.address, SyncPart {});
    expect(f.vault.getLot(0)!.state as int).toEqual(LotState.Redeemed as int);
    expect(part.getNftData().ownerAddress!).toEqual(f.vault.address);
    expect(f.vault.getAuction().claimed).toEqual(1);
    expect(f.vault.getCredit(holder)).toEqual(share);
    expect(f.vault.getCredit(buyer)).toEqual(0);
    expect(f.vault.getReleaseStatus().nextIndex).toEqual(501);
    expect(testing.getAccountBalance(f.vault.address)).toBeGreaterOrEqual(
        f.vault.getLedger().liabilities + RELEASE_STORAGE,
    );
    val payout = sendBody(holder, f.vault.address, Withdraw {});
    expect(payout).toHaveTx({ from: f.vault.address, to: holder, value: share, bounce: false });
}
