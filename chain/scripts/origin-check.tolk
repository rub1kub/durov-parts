import "@acton/emulation/network"
import "@contracts/types"

/// Read-only preflight for the registrar at one pinned block. The official collection is a trusted input.
fun matchesOfficialCollection(binding: OriginBinding): bool {
    val registered = net.runGetMethod<address>(
        binding.officialCollection,
        "get_nft_address_by_index",
        [binding.originalIndex],
    );
    if (registered != binding.original) {
        return false;
    }
    val item = net.runGetMethod<NftDataReply>(binding.original, "get_nft_data");
    return item.isInitialized && item.itemIndex == binding.originalIndex &&
    item.collectionAddress == binding.officialCollection;
}
