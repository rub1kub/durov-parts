import "@stdlib/strings"
import "@v3/errors"
import "@v3/fees-management"
import "@v3/messages"
import "@v3/types"

import "@contracts/gift-messages"
import "proposal"

contract NftItem {
    version: "4.0.0"
    description: "Durov Parts transferable NFT"
    storage: NftItemStorage
    storageAtDeployment: NftItemStorageNotInitialized
    incomingMessages: AllowedMessageToNftItem
}

type AllowedMessageToNftItem =
    | MintPart
    | AskToChangeOwnership
    | RequestStaticData
    | DeliverPart
    | SyncPart
    | MarketEnabled
    | StartPartProposal
    | CheckPartProposal
    | CastGiftVote

type CustodyIntent = ListPart | RedeemPart

fun itemReceipt<T>(collection: address, value: coins, body: T) {
    val receipt = createMessage({ bounce: BounceMode.Only256BitsOfBody, dest: collection, value, body });
    receipt.send(
        SEND_MODE_PAY_FEES_SEPARATELY | SEND_MODE_BOUNCE_ON_ACTION_FAIL,
    );
}

fun acknowledgeMint(s: NftItemStorage, orderId: uint64) {
    val receipt = createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: s.collectionAddress,
        value: 0,
        body: MintAck {
            orderId,
            index: s.itemIndex,
        },
    });
    // SAFETY: The prior NFT balance and its storage floor were reserved before this receipt.
    receipt.send(SEND_MODE_CARRY_ALL_BALANCE | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
}

fun sendCustody(s: NftItemStorage, h: ItemHistory) {
    val custody = h.custody!.load();
    itemReceipt(
        s.collectionAddress,
        CUSTODY_NOTICE_VALUE,
        PartInCustody {
            index: s.itemIndex,
            sequence: h.sequence,
            seller: custody.previousOwner,
            intent: custody.intent,
            price: custody.price,
        },
    );
}

fun contentFor(index: int): string {
    var suffix = StringBuilder.create();
    return suffix.append("item-").appendInt(index).append(".json").build();
}

fun parseCustody(owner: address, payload: slice, marketEnabled: bool): Custody {
    if (payload.isEmpty()) {
        return {
            previousOwner: owner,
            intent: 0,
            price: 0,
        };
    }
    val intent = lazy CustodyIntent.fromSlice(payload);
    match (intent) {
        ListPart => {
            val listing = ListPart.fromSlice(payload);
            assert (listing.price > 0) throw Errors.InvalidIntent;
            return {
                previousOwner: owner,
                intent: marketEnabled ? LIST_INTENT : 0,
                price: listing.price,
            };
        }
        RedeemPart => {
            val (bits, refs) = payload.remainingBitsAndRefsCount();
            assert (bits == 32 && refs == 0) throw Errors.InvalidIntent;
            return {
                previousOwner: owner,
                intent: REDEEM_INTENT,
                price: 0,
            };
        }
        else => {
            throw Errors.InvalidIntent;
        }
    }
}

fun forwardHolderProof<T>(s: NftItemStorage, sender: address, value: coins, proof: T) {
    assert (sender == s.ownerAddress && sender != s.collectionAddress) throw Errors.NotFromOwner;
    assert (value >= VOTE_VALUE) throw Errors.TooSmallRestAmount;
    val receipt = createMessage({ bounce: BounceMode.Only256BitsOfBody, dest: s.collectionAddress, value: 0, body: proof });
    // SAFETY: the item data and pre-existing balance have already been reserved.
    receipt.send(SEND_MODE_CARRY_ALL_BALANCE | SEND_MODE_BOUNCE_ON_ACTION_FAIL);
}

fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) {
        return;
    }
    val data = contract.getData();
    val oldBalance = contract.getOriginalBalance() - in.valueCoins;
    reserveToncoinsOnBalance(
        max(ITEM_STORAGE, oldBalance),
        RESERVE_MODE_EXACT_AMOUNT | RESERVE_MODE_BOUNCE_ON_ACTION_FAIL,
    );

    if (data.beginParse().remainingRefsCount() == 0) {
        val initial = NftItemStorageNotInitialized.fromCell(data);
        assert (in.senderAddress == initial.collectionAddress) throw Errors.NotFromCollection;
        val mint = MintPart.fromSlice(in.body);
        val s = NftItemStorage {
            itemIndex: initial.itemIndex,
            collectionAddress: initial.collectionAddress,
            ownerAddress: mint.buyer,
            content: contentFor(initial.itemIndex),
            history: historyWithTime(ItemHistory {
                mintOrder: mint.orderId,
                initialBuyer: mint.buyer,
            }, blockchain.now()),
        };
        s.save();
        acknowledgeMint(s, mint.orderId);
        return;
    }

    var s = NftItemStorage.fromCell(data);
    val current = ProposalHistory.fromCell(s.history as cell);
    var h = current.history;
    val msg = lazy AllowedMessageToNftItem.fromSlice(in.body);
    match (msg) {
        MintPart => {
            assert (in.senderAddress == s.collectionAddress) throw Errors.NotFromCollection;
            assert (
                h.mintOrder == msg.orderId && h.initialBuyer == msg.buyer
            ) throw Errors.WrongReceipt;
            acknowledgeMint(s, h.mintOrder);
        }
        AskToChangeOwnership => {
            assert (in.senderAddress == s.ownerAddress) throw Errors.NotFromOwner;
            assert (msg.newOwnerAddress.getWorkchain() == BASECHAIN) throw Errors.InvalidWorkchain;
            if (msg.sendExcessesTo != null) {
                assert (
                    msg.sendExcessesTo.getWorkchain() == BASECHAIN
                ) throw Errors.InvalidWorkchain;
            }
            var payload = msg.forwardPayload;
            assert (!payload.isEndOfBits()) throw Errors.IncorrectForwardPayload;
            if (payload.loadBool()) {
                assert (
                    payload.isEndOfBits() && payload.remainingRefsCount() == 1
                ) throw Errors.IncorrectForwardPayload;
                payload = payload.loadRef().beginParse();
            }
            val intoVault = msg.newOwnerAddress == s.collectionAddress;
            val budget = msg.forwardTonAmount + (intoVault ? CUSTODY_NOTICE_VALUE : ton("0")) +
            ton("0.01");
            assert (in.valueCoins >= budget) throw Errors.TooSmallRestAmount;
            if (intoVault) {
                h.sequence += 1;
                h.custody = parseCustody(s.ownerAddress, payload, h.marketEnabled).toCell();
                sendCustody(s, h);
            }
            if (msg.forwardTonAmount > 0) {
                val notification = createMessage({
                    bounce: BounceMode.NoBounce,
                    dest: msg.newOwnerAddress,
                    value: msg.forwardTonAmount,
                    body: NotificationForNewOwner {
                        queryId: msg.queryId,
                        oldOwnerAddress: s.ownerAddress,
                        payload: msg.forwardPayload,
                    },
                });
                notification.send(SEND_MODE_PAY_FEES_SEPARATELY);
            }
            if (msg.sendExcessesTo != null) {
                val excess = createMessage({
                    bounce: BounceMode.NoBounce,
                    dest: msg.sendExcessesTo!,
                    value: 0,
                    body: ReturnExcessesBack { queryId: msg.queryId },
                });
                // SAFETY: Only the unreserved remainder of this transfer goes to the owner-selected destination.
                excess.send(SEND_MODE_CARRY_ALL_BALANCE);
            }
            s.history = historyWithTime(h, msg.newOwnerAddress == s.ownerAddress ? current.ownedSince : blockchain.now());
            s.ownerAddress = msg.newOwnerAddress;
            s.save();
        }
        DeliverPart => {
            assert (in.senderAddress == s.collectionAddress) throw Errors.NotFromCollection;
            if (msg.sequence != h.lastDelivered || h.lastDelivered == 0) {
                assert (
                    h.custody != null && msg.sequence == h.sequence &&
                    s.ownerAddress == s.collectionAddress
                ) throw Errors.StaleLot;
                val notification = createMessage({
                    bounce: BounceMode.NoBounce,
                    dest: msg.receiver,
                    value: ton("0.005"),
                    body: NotificationForNewOwner {
                        queryId: msg.sequence,
                        oldOwnerAddress: s.ownerAddress,
                        payload: beginCell().storeBool(false).toSlice(),
                    },
                });
                notification.send(SEND_MODE_PAY_FEES_SEPARATELY);
                s.ownerAddress = msg.receiver;
                h.lastDelivered = msg.sequence;
                h.custody = null;
                s.history = historyWithTime(h, blockchain.now());
                s.save();
            }
            itemReceipt(
                s.collectionAddress,
                RECEIPT_VALUE,
                PartDelivered {
                    index: s.itemIndex,
                    sequence: msg.sequence,
                },
            );
        }
        MarketEnabled => {
            assert (in.senderAddress == s.collectionAddress) throw Errors.NotFromCollection;
            if (!h.marketEnabled) {
                h.marketEnabled = true;
                s.history = historyWithTime(h, current.ownedSince);
                s.save();
            }
            val change = createMessage({ bounce: BounceMode.NoBounce, dest: msg.changeTo, value: 0 });
            // SAFETY: the pre-existing balance and the NFT storage floor have already been reserved.
            change.send(SEND_MODE_CARRY_ALL_BALANCE | SEND_MODE_IGNORE_ERRORS);
        }
        SyncPart => {
            val budget = CALL_GAS + (h.lastDelivered > 0 ? RECEIPT_VALUE : ton("0")) +
            (h.custody != null ? CUSTODY_NOTICE_VALUE : ton("0"));
            assert (in.valueCoins >= budget) throw Errors.TooSmallRestAmount;
            if (h.lastDelivered > 0) {
                itemReceipt(
                    s.collectionAddress,
                    RECEIPT_VALUE,
                    PartDelivered {
                        index: s.itemIndex,
                        sequence: h.lastDelivered,
                    },
                );
            }
            if (h.custody != null) {
                sendCustody(s, h);
            }
            val change = createMessage({ bounce: BounceMode.NoBounce, dest: in.senderAddress, value: 0 });
            // SAFETY: Only unspent, caller-funded synchronization gas is available after the reserve.
            change.send(
                SEND_MODE_CARRY_ALL_BALANCE | SEND_MODE_IGNORE_ERRORS,
            );
        }
        StartPartProposal => { processProposal(s, current, in.senderAddress, in.valueCoins, in.body); }
        CheckPartProposal => { processProposal(s, current, in.senderAddress, in.valueCoins, in.body); }
        CastGiftVote => {
            assert (msg.choice <= 2) throw Errors.InvalidIntent;
            forwardHolderProof(
                s,
                in.senderAddress,
                in.valueCoins,
                GiftVoteAck {
                    round: msg.round,
                    index: s.itemIndex,
                    choice: msg.choice,
                    holder: s.ownerAddress,
                    issuedAt: blockchain.now(),
                },
            );
        }
        RequestStaticData => {
            val response = createMessage({
                bounce: BounceMode.NoBounce,
                dest: in.senderAddress,
                value: 0,
                body: UnsafeBodyNoRef {
                    forceInline: ResponseStaticData {
                        queryId: msg.queryId,
                        itemIndex: s.itemIndex as uint256,
                        collectionAddress: s.collectionAddress,
                    },
                },
            });
            // SAFETY: RAWRESERVE has set aside the storage floor, including any rent top-up.
            response.send(SEND_MODE_CARRY_ALL_BALANCE);
        }
        else => {
            throw 0xFFFF;
        }
    }
}

// The release or the current holder can replay receipts from persisted item history.
fun onBouncedMessage(in: InMessageBounced) { refundProposalBounce(in.bouncedBody); }

get fun get_nft_data(): NftDataReply {
    val data = contract.getData();
    if (data.beginParse().remainingRefsCount() == 0) {
        val initial = NftItemStorageNotInitialized.fromCell(data);
        return {
            isInitialized: false,
            itemIndex: initial.itemIndex,
            collectionAddress: initial.collectionAddress,
        };
    }
    val s = NftItemStorage.fromCell(data);
    return {
        isInitialized: true,
        itemIndex: s.itemIndex,
        collectionAddress: s.collectionAddress,
        ownerAddress: s.ownerAddress,
        content: s.content,
    };
}

get fun get_item_history(): ItemHistory {
    val history = NftItemStorage.fromCell(contract.getData()).history;
    return ProposalHistory.fromCell(history as cell).history;
}
