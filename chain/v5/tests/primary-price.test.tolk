import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@acton/build"
import "@acton/crypto"
import "@acton/fmt"
import "@contracts/gift-messages"
import "@contracts/gift-types"
import "@network/settings"
import "@v3/errors"
import "@v3/fees-management"
import "@v3/messages"
import "@v3/types"
import "@wrappers/NftCollection.gen"
import "@wrappers/NftItem.gen"
import "../contracts/primary-pricing"
import "../contracts/ReferralExtension"

const NOW = 2000000000
const GIFT = 0x475446495854555245
const PRICE = ton("4")

struct Fixture {
    v: NftCollection
    c: address
    r: address
    t: address
    fee: address
    owner: address
    second: address
    config: Cell<GiftConfig>
}

fun networkIdForTest(id: int32) {
    var cfg = testing.getConfig();
    cfg.set(19, beginCell().storeInt(id, 32).endCell());
    expect(testing.setConfig(cfg)).toBeTrue();
}

fun fixture(
    marketFeeBps: uint16 = 500,
    unitPrice: coins = ton("3.49"),
    primaryFeeBps: uint16 = 500,
    registrarWallet: address? = null,
): Fixture {
    networkIdForTest(RELEASE_NETWORK_ID);
    testing.setNow(NOW);
    val c = testing.treasury("custodian").address;
    val r = registrarWallet ?? testing.treasury("registrar").address;
    val t = testing.treasury("treasury").address;
    val fee = registrarWallet ?? testing.treasury("fees").address;
    val owner = testing.treasury("holder").address;
    val second = testing.treasury("second holder").address;
    val config = GiftConfig {
        gift: TelegramGift {
            custodian: c,
            commitment: GIFT,
        }.toCell(),
        wallets: ReleaseWallets {
            treasury: t,
            feeWallet: fee,
            registrar: r,
        }.toCell(),
        terms: GiftTerms {
            networkId: RELEASE_NETWORK_ID,
            unitPrice,
            primaryFeeBps,
            marketFeeBps,
            settlementFeeBps: 500,
            primaryEndsAt: NOW + 300,
        }.toCell(),
        content: CollectionContent {
            collectionUri: "https://durov.grampump.app/test/nft/collection.json",
            itemBaseUri: "https://durov.grampump.app/test/nft/",
        }.toCell(),
    }.toCell();
    val v = NftCollection.fromStorage({ config });
    expect(
        v.deploy(c, { value: ton("1"), bounce: false }),
    ).toHaveSuccessfulDeploy({ to: v.address });
    return {
        v,
        c,
        r,
        t,
        fee,
        owner,
        second,
        config,
    };
}

get fun `test delegated wallet V5 registration credits the referrer after a real primary mint`() {
    // Canonical Wallet V5 R1 code from the pinned @ton/ton SDK.
    val walletCode = parseCellFromBase64("te6cckECFAEAAoEAART/APSkE/S88sgLAQIBIAINAgFIAwQC3NAg10nBIJFbj2Mg1wsfIIIQZXh0br0hghBzaW50vbCSXwPgghBleHRuuo60gCDXIQHQdNch+kAw+kT4KPpEMFi9kVvg7UTQgQFB1yH0BYMH9A5voTGRMOGAQNchcH/bPOAxINdJgQKAuZEw4HDiEA8CASAFDAIBIAYJAgFuBwgAGa3OdqJoQCDrkOuF/8AAGa8d9qJoQBDrkOuFj8ACAUgKCwAXsyX7UTQcdch1wsfgABGyYvtRNDXCgCAAGb5fD2omhAgKDrkPoCwBAvIOAR4g1wsfghBzaWduuvLgin8PAeaO8O2i7fshgwjXIgKDCNcjIIAg1yHTH9Mf0x/tRNDSANMfINMf0//XCgAK+QFAzPkQmiiUXwrbMeHywIffArNQB7Dy0IRRJbry4IVQNrry4Ib4I7vy0IgikvgA3gGkf8jKAMsfAc8Wye1UIJL4D95w2zzYEAP27aLt+wL0BCFukmwhjkwCIdc5MHCUIccAs44tAdcoIHYeQ2wg10nACPLgkyDXSsAC8uCTINcdBscSwgBSMLDy0InXTNc5MAGk6GwShAe78uCT10rAAPLgk+1V4tIAAcAAkVvg69csCBQgkXCWAdcsCBwS4lIQseMPINdKERITAJYB+kAB+kT4KPpEMFi68uCR7UTQgQFB1xj0BQSdf8jKAEAEgwf0U/Lgi44UA4MH9Fvy4Iwi1woAIW4Bs7Dy0JDiyFADzxYS9ADJ7VQAcjDXLAgkji0h8uCS0gDtRNDSAFETuvLQj1RQMJExnAGBAUDXIdcKAPLgjuLIygBYzxbJ7VST8sCN4gAQk1vbMeHXTNC01sNe");
    val walletOwner = crypto.createMnemonic().toKeyPair();
    val signer = crypto.createMnemonic().toKeyPair();
    val walletId = 2147483409;
    val walletState = ContractState {
        code: walletCode,
        data: beginCell().storeBool(true).storeUint(0, 32).storeUint(walletId, 32)
            .storeUint(walletOwner.publicKey, 256).storeBool(false).endCell(),
    };
    val walletDeploy = AutoDeployAddress { stateInit: walletState };
    val wallet = walletDeploy.calculateAddress();
    val f = fixture(500, OPENING_PRICE, 500, wallet);
    ready(f);
    expect(net.send(f.t, createMessage({
        bounce: false, dest: walletDeploy, value: ton("0.4"),
    }))).toHaveSuccessfulDeploy({ to: wallet });
    val extensionState = ContractState {
        code: build("ReferralExtension"),
        data: ReferralStorage {
            wallet, collection: f.v.address, publicKey: signer.publicKey as uint256,
        }.toCell(),
    };
    val extensionDeploy = AutoDeployAddress { stateInit: extensionState };
    val extension = extensionDeploy.calculateAddress();
    val funding = createMessage({
        bounce: false, dest: extensionDeploy, value: ton("0.25"),
    });
    val outgoing = WalletSendMessage {
        previous: createEmptyCell(),
        mode: SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_IGNORE_ERRORS,
        message: funding.messageCell,
    }.toCell();

    val install = beginCell().storeUint(0x7369676e, 32).storeUint(walletId, 32)
        .storeUint(NOW + 60, 32).storeUint(0, 32)
        .storeBool(true).storeRef(outgoing).storeBool(true).storeUint(2, 8).storeAddress(extension).endCell();
    val installBody = beginCell().storeSlice(install.beginParse())
        .storeSlice(crypto.sign(walletOwner.privateKey, install)).endCell();
    expect(net.sendExternal(net.createExternalMessage(wallet, installBody)).unwrap())
        .toHaveSuccessfulDeploy({ to: extension });

    val auth = ReferralAuthorization {
        extension, seqno: 0, expiresAt: NOW + 60, buyer: f.owner, referrer: f.second,
    }.toCell();
    val invalid = SignedReferral {
        authorization: auth, signature: crypto.sign(walletOwner.privateKey, auth) as bits512,
    };
    expect(net.sendExternal(net.createExternalMessage(extension, invalid))).toBeNotAccepted();
    val signed = SignedReferral {
        authorization: auth, signature: crypto.sign(signer.privateKey, auth) as bits512,
    };
    val commissionWalletBalance = testing.getAccountBalance(wallet);
    val bind = net.sendExternal(net.createExternalMessage(extension, signed)).unwrap();
    expect(bind).toHaveSuccessfulTx<BindReferral>({ from: wallet, to: f.v.address });
    expect(testing.getAccountBalance(wallet) >= commissionWalletBalance).toBeTrue();
    expect(net.sendExternal(net.createExternalMessage(extension, signed))).toBeNotAccepted();
    expect(send(f.owner, f.v.address, order(f, 58, OPENING_PRICE, 0), OPENING_PRICE + MINT_BUDGET + CALL_GAS))
        .toHaveSuccessfulTx<MintAck>({ to: f.v.address });
    expect(f.v.getReferralCredit(f.second)).toEqual(ton("0.1396"));
}

fun send<T>(from: address, to: address, msg: T, value: coins = CALL_GAS): SendResultList {
    return net.send(
        from,
        createMessage({ bounce: BounceMode.Only256BitsOfBody, dest: to, value, body: msg }),
    );
}

fun ready(f: Fixture) {
    send(f.c, f.v.address, ConfirmGift { giftCommitment: GIFT });
    send(f.r, f.v.address, AttestGift { giftCommitment: GIFT });
    expect(f.v.getGiftExecution().phase).toEqual(1);
}

fun edit(value: coins, revision: uint32, deadline: uint32 = NOW + 120): SetPrimaryPrice {
    return {
        expectedRevision: revision,
        validUntil: deadline,
        unitPrice: value,
    };
}

fun order(
    f: Fixture,
    id: uint64,
    amount: coins,
    revision: uint32,
    qty: uint16 = 1,
): BuyPricedParts {
    return {
        orderId: id,
        buyer: f.owner,
        networkId: RELEASE_NETWORK_ID,
        validUntil: testing.getNow() + 180,
        quantity: qty,
        unitPrice: amount,
        maxTotal: amount * qty,
        priceRevision: revision,
    };
}

get fun `test opening price remains 3.49 until the treasury signs`() {
    val f = fixture();
    ready(f);
    testing.setNow(NOW + 30 * 86400);
    val q = order(f, 1, OPENING_PRICE, 0);
    expect(
        send(f.owner, f.v.address, q, OPENING_PRICE + MINT_BUDGET + CALL_GAS),
    ).toHaveSuccessfulTx<MintAck>({ to: f.v.address });
    expect(f.v.getReleaseStatus().soldCount).toEqual(1);
    val card = NftItem.fromAddress(f.v.getNftAddressByIndex(0)).getNftData();
    expect(card.ownerAddress!).toEqual(f.owner);
    expect(card.collectionAddress).toEqual(f.v.address);
    expect(card.itemIndex).toEqual(0);
    expect(f.v.getPrimaryPricing().unitPrice).toEqual(OPENING_PRICE);
    expect(f.v.getPrimaryPricing().revision).toEqual(0);
}

get fun `test only the treasury can edit and the contract rejects stale duplicate and imprecise edits`() {
    val f = fixture();
    ready(f);
    val change = edit(ton("4.25"), 0);
    expect(
        send(f.c, f.v.address, change),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.WrongSender });
    expect(
        send(f.r, f.v.address, change),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.WrongSender });
    expect(
        send(f.owner, f.v.address, change),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.WrongSender });
    expect(
        send(f.t, f.v.address, edit(0, 0)),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.InvalidQuote });
    expect(
        send(f.t, f.v.address, edit(ton("4.001"), 0)),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.InvalidQuote });
    expect(
        send(f.t, f.v.address, edit(PRICE, 0, NOW)),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.InvalidQuote });
    expect(
        send(f.t, f.v.address, edit(PRICE, 0, NOW + 901)),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.InvalidQuote });
    expect(send(f.t, f.v.address, change)).toHaveSuccessfulTx<SetPrimaryPrice>({ to: f.v.address });
    expect(
        send(f.t, f.v.address, change),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.InvalidQuote });
    expect(f.v.getPrimaryPricing().revision).toEqual(1);
}

get fun `test repricing invalidates old wallet quotes even after the price returns and preserves buyer limits`() {
    val f = fixture();
    ready(f);
    val initial = order(f, 1, OPENING_PRICE, 0);
    send(f.t, f.v.address, edit(PRICE, 0));
    send(f.t, f.v.address, edit(OPENING_PRICE, 1));
    val value = OPENING_PRICE + MINT_BUDGET + CALL_GAS;
    expect(
        send(f.owner, f.v.address, initial, value),
    ).toHaveFailedTx<BuyPricedParts>({ exitCode: Errors.InvalidQuote });
    val fresh = order(f, 1, OPENING_PRICE, 2);
    expect(
        send(f.owner, f.v.address, fresh, value - 1),
    ).toHaveFailedTx<BuyPricedParts>({ exitCode: Errors.TooSmallRestAmount });
    var capped = fresh;
    capped.maxTotal = OPENING_PRICE - 1;
    expect(
        send(f.owner, f.v.address, capped, value),
    ).toHaveFailedTx<BuyPricedParts>({ exitCode: Errors.InvalidQuote });
    testing.setNow(NOW + 181);
    expect(
        send(f.owner, f.v.address, fresh, value),
    ).toHaveFailedTx<BuyPricedParts>({ exitCode: Errors.InvalidQuote });
    expect(f.v.getReleaseStatus().soldCount).toEqual(0);
}

get fun `test pending mints settle at their accepted price after an edit and pay each beneficiary once`() {
    val f = fixture();
    ready(f);
    send(
        f.r,
        f.v.address,
        BindReferral {
            buyer: f.owner,
            referrer: f.second,
        },
    );
    send(f.t, f.v.address, edit(PRICE, 0));
    val first = order(f, 42, PRICE, 1, 2);
    val pending = testing.createTraceIterationCursor(
        f.owner,
        createMessage({
            bounce: true,
            dest: f.v.address,
            value: 2 * (PRICE + MINT_BUDGET) + CALL_GAS,
            body: first,
        }),
    );
    pending.executeTill<BuyPricedParts>({ to: f.v.address });
    expect(f.v.getReleaseStatus().nextIndex).toEqual(2);
    expect(f.v.getReleaseStatus().soldCount).toEqual(0);
    send(f.t, f.v.address, edit(ton("5.50"), 1));
    pending.executeAllRemaining();
    pending.close();
    expect(f.v.getCredit(f.t)).toEqual(ton("7.60"));
    expect(f.v.getReferralCredit(f.second)).toEqual(ton("0.32"));
    expect(f.v.getCredit(f.fee)).toEqual(ton("0.08"));
    val second = order(f, 43, ton("5.50"), 2);
    val value = ton("5.50") + MINT_BUDGET + CALL_GAS;
    expect(send(f.owner, f.v.address, second, value)).toHaveSuccessfulTx<MintAck>({ to: f
            .v
            .address });
    expect(
        send(f.owner, f.v.address, second, value),
    ).toHaveFailedTx<BuyPricedParts>({ exitCode: Errors.DuplicateOrder });
    expect(f.v.getCredit(f.t)).toEqual(ton("12.825"));
    expect(f.v.getLedger().primaryGross).toEqual(ton("13.50"));
}

get fun `test delayed primary delivery can be retried and the proceeds withdrawn exactly once`() {
    val f = fixture();
    ready(f);
    val purchase = testing.createTraceIterationCursor(f.owner, createMessage({
        bounce: true, dest: f.v.address, value: OPENING_PRICE + MINT_BUDGET + CALL_GAS,
        body: order(f, 57, OPENING_PRICE, 0),
    }));
    purchase.executeTill<BuyPricedParts>({ to: f.v.address });
    expect(f.v.getLedger().liabilities).toEqual(OPENING_PRICE);
    expect(f.v.getCredit(f.t)).toEqual(0);
    expect(send(f.second, f.v.address, RetryMint { index: 0 }, CALL_GAS + MINT_VALUE))
        .toHaveSuccessfulTx<MintAck>({ to: f.v.address });
    purchase.executeAllRemaining();
    purchase.close();
    val item = NftItem.fromAddress(f.v.getNftAddressByIndex(0));
    expect(item.getNftData().ownerAddress!).toEqual(f.owner);
    expect(f.v.getReleaseStatus().nextIndex).toEqual(1);
    expect(f.v.getReleaseStatus().soldCount).toEqual(1);
    val fee = OPENING_PRICE * 500 / BPS;
    expect(f.v.getCredit(f.t)).toEqual(OPENING_PRICE - fee);
    expect(f.v.getCredit(f.fee)).toEqual(fee);
    expect(send(f.second, f.v.address, Withdraw {}))
        .toHaveFailedTx<Withdraw>({ exitCode: Errors.NothingToWithdraw });
    expect(send(f.t, f.v.address, Withdraw {}))
        .toHaveTx({ from: f.v.address, to: f.t, value: OPENING_PRICE - fee, bounce: false });
    expect(send(f.fee, f.v.address, Withdraw {}))
        .toHaveTx({ from: f.v.address, to: f.fee, value: fee, bounce: false });
    expect(f.v.getLedger().liabilities).toEqual(0);
    expect(send(f.t, f.v.address, Withdraw {}))
        .toHaveFailedTx<Withdraw>({ exitCode: Errors.NothingToWithdraw });
}

get fun `test full edition at the opening price funds treasury and unlocks secondary only after the thousandth receipt`() {
    val f = fixture();
    ready(f);
    var remaining = 999;
    var id = 0;
    while (remaining > 0) {
        val n = min(remaining, MAX_BATCH);
        val batch = order(f, id, OPENING_PRICE, 0, n);
        send(f.owner, f.v.address, batch, n * (OPENING_PRICE + MINT_BUDGET) + CALL_GAS);
        remaining -= n;
        id += 1;
    }
    expect(f.v.getReleaseStatus().soldCount).toEqual(999);
    expect(f.v.getReleaseStatus().secondaryUnlocked).toEqual(false);
    val last = order(f, 1000, OPENING_PRICE, 0);
    val payment = OPENING_PRICE + MINT_BUDGET + CALL_GAS;
    val pending = testing.createTraceIterationCursor(f.owner, createMessage({
        bounce: true, dest: f.v.address, value: payment, body: last,
    }));
    pending.executeTill<BuyPricedParts>({ to: f.v.address });
    var simultaneous = order(f, 1001, OPENING_PRICE, 0);
    simultaneous.buyer = f.second;
    expect(send(f.second, f.v.address, simultaneous, payment))
        .toHaveFailedTx<BuyPricedParts>({ exitCode: Errors.LimitExceeded });
    expect(f.v.getReleaseStatus().soldCount).toEqual(999);
    pending.executeAllRemaining();
    pending.close();
    expect(f.v.getReleaseStatus().secondaryUnlocked).toEqual(true);
    expect(f.v.getCredit(f.t)).toEqual(ton("3315.50"));
    expect(f.v.getCredit(f.fee)).toEqual(ton("174.50"));
    expect(f.v.getLedger().primaryGross).toEqual(ton("3490"));
    expect(
        send(f.owner, f.v.address, order(f, 1001, OPENING_PRICE, 0), payment),
    ).toHaveFailedTx<BuyPricedParts>({ exitCode: Errors.LimitExceeded });
    expect(
        send(f.t, f.v.address, edit(PRICE, 0)),
    ).toHaveFailedTx<SetPrimaryPrice>({ exitCode: Errors.WrongPhase });
}

get fun `test owner pricing preserves the eleven NFT proposal threshold and one vote per owned NFT`() {
    val f = fixture();
    ready(f);
    val ten = order(f, 10, OPENING_PRICE, 0, 10);
    send(f.owner, f.v.address, ten, 10 * (OPENING_PRICE + MINT_BUDGET) + CALL_GAS);
    expect(f.v.getGiftGovernance().canRequestRound).toBeFalse();
    val first = f.v.getNftAddressByIndex(0);
    send(
        f.owner,
        f.v.address,
        order(f, 11, OPENING_PRICE, 0),
        OPENING_PRICE + MINT_BUDGET + CALL_GAS,
    );
    testing.setNow(NOW + 1);
    var ids = beginCell();
    var i = 0;
    repeat (11) {
        ids.storeUint(i, 16);
        i += 1;
    }
    val proposal = StartPartProposal {
        round: 1,
        parts: ids.endCell(),
    };
    expect(send(f.owner, first, proposal, ton("0.16"))).toHaveSuccessfulTx<HolderRoundAck>({ to: f
            .v
            .address });
    testing.setNow(NOW + 2);
    val vote = CastGiftVote {
        round: 1,
        choice: 0,
    };
    expect(send(f.owner, first, vote, VOTE_VALUE)).toHaveSuccessfulTx<GiftVoteAck>({ to: f
            .v
            .address });
    expect(f.v.getGiftGovernance().keepVotes).toEqual(1);
    expect(send(f.owner, first, vote, VOTE_VALUE)).toHaveSuccessfulTx<GiftVoteAck>({ to: f
            .v
            .address });
    expect(
        send(
            f.owner,
            first,
            CastGiftVote {
                round: 1,
                choice: 1,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<GiftVoteAck>({ exitCode: Errors.AlreadyVoted });
    expect(f.v.getGiftGovernance().keepVotes).toEqual(1);
}
