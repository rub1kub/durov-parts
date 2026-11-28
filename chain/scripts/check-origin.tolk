import "@acton/io"
import "@contracts/errors"
import "@contracts/types"
import "origin-check"

fun main(original: address, officialCollection: address, originalIndex: uint256) {
    assert (
        matchesOfficialCollection(OriginBinding { original, officialCollection, originalIndex })
    ) throw Errors.WrongOriginal;
    println("Both NFT getters match the supplied original binding.");
}
