import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@acton/types/big_array"
import "@acton/types/message"
import "@contracts/errors"
import "@contracts/fees-management"
import "@contracts/messages"
import "@contracts/types"
import "@tests/fixtures"
import "@wrappers/NftCollection.gen"
import "@wrappers/NftItem.gen"
import "@wrappers/utils"
import "../scripts/origin-check"

get fun `test independent official getter verifies both directions without signing`() {
    val f = makeFixture();
    activate(f);
    val holder = testing.treasury("parts holder").address;
    val part = nftFixture(f.vault, holder);
    var binding = OriginBinding {
        original: part.address,
        officialCollection: f.vault.address,
        originalIndex: 0,
    };
    expect(matchesOfficialCollection(binding)).toBeTrue();
    var config = f.vault.getReleaseConfig().load();
    config.origin = binding.toCell();
    val release = NftCollection.fromStorage({ config: config.toCell() });
    release.deploy(f.depositor, { value: ton("1"), bounce: false });
    sendBody(f.registrar, release.address, AttestOrigin { binding: binding.toCell() });
    expect(release.getReleaseStatus().tradingOpen).toBeFalse();
    part.sendTransferPayloadInline(
        holder,
        12,
        release.address,
        holder,
        null,
        ton("0.08"),
        createEmptySlice(),
        { value: ton("0.2"), bounce: true },
    );
    sendBody(holder, release.address, CheckOriginal {});
    expect(part.getNftData().ownerAddress!).toEqual(release.address);
    expect(release.getReleaseStatus().tradingOpen).toBeTrue();
    buy(release, holder, 9, 1);
    expect(release.getReleaseStatus().soldCount).toEqual(1);
    binding.originalIndex = 1;
    expect(matchesOfficialCollection(binding)).toBeFalse();
}

get fun `test missing deposit notification recovers only when the original is actually in custody`() {
    val f = makeFixture();
    sendBody(f.registrar, f.vault.address, AttestOrigin { binding: f.origin.toCell() });
    val missed = sendBody(f.depositor, f.vault.address, RecoverDeposit {});
    expect(missed).toHaveBouncedTx({ from: f.original.address, to: f.vault.address });
    expect(f.vault.getReleaseStatus().receivedOriginal).toBeFalse();
    f
        .original
        .sendTransferPayloadInline(
            f.depositor,
            1,
            f.vault.address,
            f.depositor,
            null,
            0,
            createEmptySlice(),
            { value: ton("0.09"), bounce: true },
        );
    expect(f.original.getNftData().ownerAddress!).toEqual(f.vault.address);
    expect(f.vault.getReleaseStatus().receivedOriginal).toBeFalse();
    sendBody(f.depositor, f.vault.address, RecoverDeposit {});
    expect(f.vault.getReleaseStatus().receivedOriginal).toBeTrue();
    sendBody(f.depositor, f.vault.address, CheckOriginal {});
    expect(f.vault.getReleaseStatus().tradingOpen).toBeTrue();
}

get fun `test external settlement ABI records the exact per-ACK deltas and excludes gas`() {
    val f = makeFixture();
    activate(f);
    val buyer = testing.treasury("order owner").address;
    val referrer = testing.treasury("inviter").address;
    sendBody(f.registrar, f.vault.address, BindReferral { buyer, referrer });
    val trace = openOrder(f.vault, buyer, 73, 3);
    val reservation = trace.executeTill<BuyParts>({ to: f.vault.address });
    expect(reservation.findExternalOutMessage<TradeSettled>()).toBeNull();
    var n = 0;
    repeat (3) {
        val fill = trace.executeTill<MintAck>({ to: f.vault.address });
        // Read the actual external wire body independently from the generated TradeSettled schema.
        val logs = fill.at(fill.size() - 1).externals;
        expect(logs.size()).toEqual(1);
        var wire = logs.at<RemainingBitsAndRefs>(0).loadBody();
        expect(wire.loadUint(32)).toEqual(0x4450f101);
        expect(wire.loadUint(8)).toEqual(0);
        expect(wire.loadUint(16)).toEqual(n);
        expect(wire.loadUint(64)).toEqual(73);
        expect(wire.loadAddress()).toEqual(buyer);
        expect(wire.loadAddress()).toEqual(referrer);
        var amounts = wire.loadRef().beginParse();
        expect(wire.isEmpty()).toBeTrue();
        val beforeFee = PRICE * n * 137 / BPS;
        val afterFee = PRICE * (n + 1) * 137 / BPS;
        expect(amounts.loadCoins()).toEqual(n * PRICE);
        expect(amounts.loadCoins()).toEqual(PRICE);
        expect(amounts.loadCoins()).toEqual(afterFee - beforeFee);
        expect(amounts.loadCoins()).toEqual(afterFee * 8000 / BPS - beforeFee * 8000 / BPS);
        expect(amounts.isEmpty()).toBeTrue();
        n += 1;
    }
    trace.executeAllRemaining();
    val reward = 3 * PRICE * 137 / BPS * 8000 / BPS;
    expect(f.vault.getReferralCredit(referrer)).toEqual(reward);
    val transfer = sendBody(referrer, f.vault.address, Withdraw {});
    val wireBody = beginCell()
        .storeUint(0x4450f102, 32)
        .storeAddress(referrer)
        .storeCoins(reward)
        .endCell();
    expect(transfer).toHaveSuccessfulTx<ReferralWithdrawal>({
        from: f.vault.address,
        to: referrer,
        value: reward,
        body: wireBody,
    });
    expect(f.vault.getReferralCredit(referrer)).toEqual(0);
    expect(
        sendBody(referrer, f.vault.address, Withdraw {}),
    ).toHaveFailedTx<Withdraw>({ exitCode: Errors.NothingToWithdraw });
}

get fun `test zero-fee unrelated buyer emits addr_none and plain treasury payout`() {
    val f = makeFixture(0);
    activate(f);
    val buyer = testing.treasury("unreferred buyer").address;
    val paid = buy(f.vault, buyer, 6, 1);
    val fill = paid.findExternalOutMessage<TradeSettled>({ from: f.vault.address })!.loadBody();
    expect(fill.referrer).toBeNull();
    expect(fill.amounts.load().fee).toEqual(0);
    expect(fill.amounts.load().reward).toEqual(0);
    val withdrawal = sendBody(f.treasury, f.vault.address, Withdraw {});
    expect(withdrawal).toHaveTx({
        from: f.vault.address,
        to: f.treasury,
        value: PRICE,
        body: createEmptyCell(),
    });
    expect(withdrawal).toNotHaveTx<ReferralWithdrawal>({ from: f.vault.address });
}
