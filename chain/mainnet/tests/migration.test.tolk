import "../../v4/tests/gift.test"
import "@acton/emulation/testing"
import "@acton/emulation/network"
import "@acton/testing/expect"
import "@wrappers/NftCollection.gen"
import "@wrappers/NftItem.gen"
import "@network/settings"
import "@v3/messages"
import "@v3/fees-management"
import "@v3/types"

get fun `test live V4 code assigns disjoint serials and reports a real deposit of an original before sellout`() {
    val unit=ton("4.20");
    val f=fixture(250,unit,500);
    ready(f);
    val custodianOfInventory=testing.treasury("inventory fixture").address;
    val lock=testing.treasury("deposit recipient fixture").address;
    val value=unit+MINT_BUDGET+CALL_GAS;
    val first=BuyParts {orderId:41,buyer:f.owner,networkId:RELEASE_NETWORK_ID,validUntil:NOW+180,
        quantity:1,unitPrice:unit,maxTotal:unit};
    val second=BuyParts {orderId:42,buyer:custodianOfInventory,networkId:RELEASE_NETWORK_ID,
        validUntil:NOW+180,quantity:1,unitPrice:unit,maxTotal:unit};
    expect(send(f.owner,f.v.address,first,value)).toHaveSuccessfulTx<MintAck>({to:f.v.address});
    expect(send(custodianOfInventory,f.v.address,second,value)).toHaveSuccessfulTx<MintAck>({to:f.v.address});
    val part1=f.v.getNftAddressByIndex(0);
    val part2=f.v.getNftAddressByIndex(1);
    expect(NftItem.fromAddress(part1).getNftData().ownerAddress!).toEqual(f.owner);
    expect(NftItem.fromAddress(part2).getNftData().ownerAddress!).toEqual(custodianOfInventory);
    val deposit=AskToChangeOwnership {queryId:31,newOwnerAddress:lock,sendExcessesTo:custodianOfInventory,
        customPayload:null,forwardTonAmount:ton("0.04"),forwardPayload:beginCell().storeBool(false).storeUint(1,16).toSlice()};
    expect(send(custodianOfInventory,part2,deposit,ton("0.12")))
        .toHaveSuccessfulTx<NotificationForNewOwner>({from:part2,to:lock});
    expect(NftItem.fromAddress(part2).getNftData().ownerAddress!).toEqual(lock);
    expect(NftItem.fromAddress(part1).getNftData().ownerAddress!).toEqual(f.owner);
    // The distribution route transfers this same item onwards. The item confirms delivery to the sender.
    val paidOrder=AskToChangeOwnership {queryId:32,newOwnerAddress:f.second,sendExcessesTo:lock,
        customPayload:null,forwardTonAmount:ton("0.04"),forwardPayload:beginCell().storeBool(false).toSlice()};
    val delivery=send(lock,part2,paidOrder,ton("0.12"));
    expect(delivery).toHaveSuccessfulTx<ReturnExcessesBack>({from:part2,to:lock});
    expect(delivery).toHaveSuccessfulTx<NotificationForNewOwner>({from:part2,to:f.second});
    expect(NftItem.fromAddress(part2).getNftData().ownerAddress!).toEqual(f.second);
    expect(f.v.getReleaseStatus().nextIndex).toEqual(2);
    expect(f.v.getReleaseStatus().secondaryUnlocked).toBeFalse();
}
