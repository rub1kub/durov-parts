import "@stdlib/strings"
import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@acton/tlb/maybe"
import "@acton/types/transaction"
import "@contracts/errors"
import "@contracts/fees-management"
import "@contracts/messages"
import "@contracts/types"
import "@tests/fixtures"
import "@wrappers/NftCollection.gen"
import "@wrappers/NftItem.gen"
import "@wrappers/utils"

get fun `test backing requires actual transfer independent registration and static collection match`() {
    val f = makeFixture();
    val buyer = testing.treasury("buyer").address;
    val initial = f.vault.getReleaseStatus();
    expect(initial.denominator).toEqual(1000);
    expect(initial.secondaryUnlocked).toBeFalse();
    expect(buy(f.vault, buyer, 1, 1)).toHaveFailedTx<BuyParts>({ exitCode: Errors.WrongPhase });
    expect(
        sendBody(buyer, f.vault.address, AttestOrigin { binding: f.origin.toCell() }),
    ).toHaveFailedTx<AttestOrigin>({ exitCode: Errors.WrongSender });
    sendBody(
        buyer,
        f.vault.address,
        NotificationForNewOwner {
            queryId: 41,
            oldOwnerAddress: buyer,
            payload: beginCell().storeBool(false).toSlice(),
        },
    );
    expect(f.vault.getReleaseStatus().receivedOriginal).toBeFalse();
    val receipt = deposit(f);
    expect(receipt).toHaveSuccessfulTx<NotificationForNewOwner>({
        from: f.original.address,
        to: f.vault.address,
    });
    expect(f.original.getNftData().ownerAddress!).toEqual(f.vault.address);
    sendBody(buyer, f.vault.address, CheckOriginal {});
    expect(f.vault.getReleaseStatus().verifiedStatic).toBeTrue();
    expect(buy(f.vault, buyer, 1, 1)).toHaveFailedTx<BuyParts>({ exitCode: Errors.WrongPhase });
    sendBody(f.registrar, f.vault.address, AttestOrigin { binding: f.origin.toCell() });
    expect(f.vault.getReleaseStatus().tradingOpen).toBeTrue();
    expect(f.vault.getLedger().liabilities).toEqual(0);
}

get fun `test static reply after storage rent restores the NFT floor and verifies backing`() {
    val f = makeFixture();
    deposit(f);
    expect(testing.getAccountBalance(f.original.address)).toEqual(ITEM_STORAGE);
    testing.setNow(TEST_NOW + 3600);

    val trace = sendBody(f.depositor, f.vault.address, CheckOriginal {}, ton("0.08"));
    val request = trace.findTransaction<RequestStaticData>({
        from: f.vault.address,
        to: f.original.address,
        value: ton("0.025"),
    })!;
    val description = request.description.load();
    assert (description is TlbTransOrd) throw 9;
    expect(description.storagePh.unwrap().storageFeesCollected).toBeGreaterOrEqual(1);
    expect(description.action.unwrap().load().resultCode).toEqual(0);
    expect(trace).toHaveSuccessfulTx<ResponseStaticData>({
        from: f.original.address,
        to: f.vault.address,
    });
    expect(f.vault.getReleaseStatus().verifiedStatic).toBeTrue();
    expect(testing.getAccountBalance(f.original.address)).toEqual(ITEM_STORAGE);
}

get fun `test genuine original reporting different index keeps sale closed`() {
    val f = makeFixture(137, ORIGINAL_INDEX + 1);
    deposit(f);
    sendBody(f.registrar, f.vault.address, AttestOrigin { binding: f.origin.toCell() });
    expect(
        sendBody(f.depositor, f.vault.address, CheckOriginal {}),
    ).toHaveFailedTx<ResponseStaticData>({ exitCode: Errors.WrongOriginal });
    expect(f.vault.getReleaseStatus().tradingOpen).toBeFalse();
}

get fun `test authenticated referral cumulative rounding and exact backed withdrawal`() {
    val f = makeFixture();
    activate(f);
    val buyer = testing.treasury("buyer").address;
    val referrer = testing.treasury("referrer").address;
    val attribution = BindReferral { buyer, referrer };
    expect(
        sendBody(buyer, f.vault.address, attribution),
    ).toHaveFailedTx<BindReferral>({ exitCode: Errors.WrongSender });
    expect(
        sendBody(
            f.registrar,
            f.vault.address,
            BindReferral {
                buyer,
                referrer: buyer,
            },
        ),
    ).toHaveFailedTx<BindReferral>({ exitCode: Errors.InvalidReferral });
    sendBody(f.registrar, f.vault.address, attribution);
    sendBody(f.registrar, f.vault.address, attribution);
    expect(
        sendBody(
            f.registrar,
            f.vault.address,
            BindReferral {
                buyer,
                referrer: f.depositor,
            },
        ),
    ).toHaveFailedTx<BindReferral>({ exitCode: Errors.AlreadyBound });
    val count = 11;
    val result = buy(f.vault, buyer, 77, count);
    expect(result).toHaveSuccessfulTx<MintAck>({ from: f.vault.getNftAddressByIndex(10) });
    val gross = PRICE * count;
    val fee = gross * 137 / BPS;
    val reward = fee * 8000 / BPS;
    expect(f.vault.getCredit(f.treasury)).toEqual(gross - fee);
    expect(f.vault.getCredit(f.platform)).toEqual(fee - reward);
    expect(f.vault.getCredit(referrer)).toEqual(reward);
    expect(f.vault.getLedger().primaryGross).toEqual(gross);
    expect(f.vault.getLedger().liabilities).toEqual(gross);
    expect(f.vault.getOrder(buyer, 77)!.confirmed).toEqual(count);
    expect(
        buy(f.vault, buyer, 77, count),
    ).toHaveFailedTx<BuyParts>({ exitCode: Errors.DuplicateOrder });
    val payout = sendBody(referrer, f.vault.address, Withdraw {});
    expect(payout).toHaveTx({ from: f.vault.address, to: referrer, value: reward, bounce: false });
    expect(f.vault.getCredit(referrer)).toEqual(0);
    expect(f.vault.getLedger().liabilities).toEqual(gross - reward);
    expect(
        sendBody(referrer, f.vault.address, Withdraw {}),
    ).toHaveFailedTx<Withdraw>({ exitCode: Errors.NothingToWithdraw });
    expect(testing.getAccountBalance(f.vault.address)).toBeGreaterOrEqual(
        gross - reward + RELEASE_STORAGE,
    );
}

get fun `test zero fee pays only the treasury validated quotes bound funds and cap`() {
    val f = makeFixture(0);
    activate(f);
    val buyer = testing.treasury("buyer").address;
    sendBody(
        f.registrar,
        f.vault.address,
        BindReferral {
            buyer,
            referrer: f.depositor,
        },
    );
    var q = quote(buyer, 7, 1);
    q.networkId = -239;
    expect(
        sendBody(buyer, f.vault.address, q, purchaseValue(1)),
    ).toHaveFailedTx<BuyParts>({ exitCode: Errors.InvalidQuote });
    q = quote(buyer, 7, 1);
    q.maxTotal -= 1;
    expect(
        sendBody(buyer, f.vault.address, q, purchaseValue(1)),
    ).toHaveFailedTx<BuyParts>({ exitCode: Errors.InvalidQuote });
    q = quote(buyer, 7, 1);
    q.validUntil = TEST_NOW - 1;
    expect(
        sendBody(buyer, f.vault.address, q, purchaseValue(1)),
    ).toHaveFailedTx<BuyParts>({ exitCode: Errors.InvalidQuote });
    expect(
        sendBody(buyer, f.vault.address, quote(buyer, 7, 1), PRICE),
    ).toHaveFailedTx<BuyParts>({ exitCode: Errors.TooSmallRestAmount });
    expect(buy(f.vault, buyer, 7, 17)).toHaveFailedTx<BuyParts>({ exitCode: Errors.LimitExceeded });
    expect(f.vault.getReleaseStatus().nextIndex).toEqual(0);
    buy(f.vault, buyer, 7, 1);
    expect(f.vault.getCredit(f.treasury)).toEqual(PRICE);
    expect(f.vault.getCredit(f.depositor)).toEqual(0);
    expect(f.vault.getCredit(f.platform)).toEqual(0);
}

get fun `test lost mint and ACK recover without reassigning a transferred NFT or double payment`() {
    val f = makeFixture();
    activate(f);
    val buyer = testing.treasury("buyer").address;
    val holder = testing.treasury("subsequent holder").address;
    val cursor = openOrder(f.vault, buyer, 221, 2);
    cursor.executeTill<BuyParts>({ to: f.vault.address });
    expect(f.vault.getReleaseStatus().nextIndex).toEqual(2);
    expect(f.vault.getReleaseStatus().soldCount).toEqual(0);
    expect(f.vault.getCredit(f.treasury)).toEqual(0);
    val nft = NftItem.fromAddress(f.vault.getNftAddressByIndex(0));
    cursor.executeTill<MintPart>({ to: nft.address });
    cursor.close();
    expect(nft.getNftData().ownerAddress!).toEqual(buyer);
    nft.sendTransferPayloadInline(
        buyer,
        37,
        holder,
        buyer,
        null,
        0,
        createEmptySlice(),
        { value: ton("0.05") },
    );
    expect(
        sendBody(
            holder,
            f.vault.address,
            MintAck {
                orderId: 221,
                index: 0,
            },
        ),
    ).toHaveFailedTx<MintAck>({ exitCode: Errors.WrongSender });
    sendBody(holder, f.vault.address, RetryMint { index: 1 });
    val retry = testing.createTraceIterationCursor(
        holder,
        createMessage({
            bounce: false,
            dest: f.vault.address,
            value: ton("0.17"),
            body: RetryMint { index: 0 },
        }),
    );
    retry.executeTill<RetryMint>({ to: f.vault.address });
    sendBody(holder, f.vault.address, RetryMint { index: 0 });
    val duplicate = retry.executeAllRemaining();
    expect(duplicate.findExternalOutMessage<TradeSettled>()).toBeNull();
    expect(f.vault.getReleaseStatus().soldCount).toEqual(2);
    expect(f.vault.getLedger().primaryGross).toEqual(2 * PRICE);
    expect(f.vault.getOrder(buyer, 221)!.confirmed).toEqual(2);
    expect(nft.getNftData().ownerAddress!).toEqual(holder);
}

get fun `test standard getters reconstruct numbered TEP-64 URI`() {
    val f = makeFixture();
    activate(f);
    val buyer = testing.treasury("buyer").address;
    buy(f.vault, buyer, 1, MAX_BATCH);
    buy(f.vault, buyer, 2, 1);
    val data = NftItem.fromAddress(f.vault.getNftAddressByIndex(16)).getNftData();
    expect(data.itemIndex).toEqual(16);
    expect(data.content!.hash()).toEqual("item-16.json".hash());
    val prefix = f.vault.getCollectionData().collectionMetadata.beginParse();
    expect(prefix.preloadUint(8)).toEqual(1);
    var full = f.vault.getNftContent(16, data.content!).beginParse();
    expect(full.loadUint(8)).toEqual(1);
    expect(full.loadString().hash()).toEqual("https://example.invalid/parts/item-16.json".hash());
}

get fun `test early escrow returns to holder and lost return recovers with the same sequence`() {
    val f = makeFixture();
    activate(f);
    val seller = testing.treasury("holder").address;
    val part = nftFixture(f.vault, seller);
    val result = putInVault(f, 0, seller, ListPart { price: ton("1") });
    expect(result).toHaveSuccessfulTx<PartDelivered>({ from: part.address, to: f.vault.address });
    expect(part.getNftData().ownerAddress!).toEqual(seller);
    expect(f.vault.getLot(0)!.state as int).toEqual(LotState.Closed as int);
    expect(
        sendBody(
            seller,
            f.vault.address,
            BuyLot {
                index: 0,
                sequence: 1,
                price: ton("1"),
                validUntil: CLOSE_AT,
            },
        ),
    ).toHaveFailedTx<BuyLot>({ exitCode: Errors.WrongPhase });
    val tx = testing.createTraceIterationCursor(
        seller,
        createMessage({
            bounce: false,
            dest: part.address,
            value: ton("0.22"),
            body: AskToChangeOwnership {
                queryId: 4,
                newOwnerAddress: f.vault.address,
                sendExcessesTo: null,
                customPayload: null,
                forwardTonAmount: 0,
                forwardPayload: beginCell()
                    .storeBool(false)
                    .storeAny(ListPart { price: ton("1") })
                    .toSlice(),
            },
        }),
    );
    tx.executeTill<PartInCustody>({ to: f.vault.address });
    tx.close();
    expect(part.getNftData().ownerAddress!).toEqual(f.vault.address);
    expect(f.vault.getLot(0)!.state as int).toEqual(LotState.Returning as int);
    sendBody(
        seller,
        f.vault.address,
        RetryLot {
            index: 0,
            sequence: 2,
        },
    );
    expect(part.getNftData().ownerAddress!).toEqual(seller);
    expect(f.vault.getLot(0)!.state as int).toEqual(LotState.Closed as int);
}
