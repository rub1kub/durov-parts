import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/errors"
import "@contracts/fees-management"
import "@contracts/messages"
import "@contracts/types"
import "@tests/fixtures"
import "@wrappers/NftCollection.gen"
import "@wrappers/NftItem.gen"
import "@wrappers/utils"

get fun `test ten parts cast ten votes and 500 sale votes retain the original through a fresh round`() {
    val f = makeFixture();
    activate(f);
    val holder = testing.treasury("governance holder").address;
    mintUnits(f.vault, holder, 999, 1);
    expect(f.vault.getGovernance().canOpen).toBeFalse();
    expect(
        sendBody(holder, f.vault.address, OpenVote { round: 1 }),
    ).toHaveFailedTx<OpenVote>({ exitCode: Errors.VoteUnavailable });
    testing.setNow(CLOSE_AT);
    expect(
        sendBody(holder, f.vault.address, OpenVote { round: 1 }, CALL_GAS),
    ).toHaveSuccessfulTx<OpenVote>({ to: f.vault.address });
    val status = f.vault.getGovernance();
    expect(status.version).toEqual(3);
    expect(status.threshold).toEqual(501);
    expect(status.total).toEqual(1000);
    expect(status.endsAt - status.openedAt).toEqual(604800);
    val part = NftItem.fromAddress(f.vault.getNftAddressByIndex(0));
    expect(
        sendBody(
            holder,
            part.address,
            CastVote {
                round: 1,
                sell: true,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<VoteAck>({ exitCode: Errors.VoteUnavailable });
    testing.setNow(CLOSE_AT + 1);
    buy(f.vault, holder, 900, 1);
    expect(f.vault.getReleaseStatus().soldCount).toEqual(1000);
    expect(
        sendBody(
            f.treasury,
            part.address,
            CastVote {
                round: 1,
                sell: true,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<CastVote>({ exitCode: Errors.NotFromOwner });
    expect(
        sendBody(
            holder,
            part.address,
            CastVote {
                round: 1,
                sell: true,
            },
            VOTE_VALUE - 1,
        ),
    ).toHaveFailedTx<CastVote>({ exitCode: Errors.TooSmallRestAmount });
    expect(
        sendBody(
            f.treasury,
            f.vault.address,
            VoteAck {
                round: 1,
                index: 0,
                sell: true,
                voter: f.treasury,
                castAt: testing.getNow(),
            },
        ),
    ).toHaveFailedTx<VoteAck>({ exitCode: Errors.WrongSender });
    expect(f.vault.getPartVote(1, 0)).toEqual(-1);
    voteUnits(
        f.vault,
        holder,
        1,
        true,
        0,
        10,
    );
    expect(f.vault.getGovernance().sellVotes).toEqual(10);
    expect(f.vault.getPartVote(1, 0)).toEqual(1);
    part.sendTransferPayloadInline(
        holder,
        77,
        f.treasury,
        holder,
        null,
        0,
        createEmptySlice(),
        { value: ton("0.06") },
    );
    expect(
        sendBody(
            holder,
            part.address,
            CastVote {
                round: 1,
                sell: false,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<CastVote>({ exitCode: Errors.NotFromOwner });
    expect(
        sendBody(
            f.treasury,
            part.address,
            CastVote {
                round: 1,
                sell: false,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<VoteAck>({ exitCode: Errors.AlreadyVoted });
    voteUnits(
        f.vault,
        f.treasury,
        1,
        true,
        0,
        1,
    );
    expect(f.vault.getGovernance().sellVotes).toEqual(10);
    voteUnits(
        f.vault,
        holder,
        1,
        true,
        10,
        490,
    );
    voteUnits(
        f.vault,
        holder,
        1,
        false,
        500,
        500,
    );
    expect(f.vault.getGovernance().sellVotes).toEqual(500);
    expect(f.vault.getGovernance().keepVotes).toEqual(500);
    expect(f.vault.getPartVote(1, 500)).toEqual(0);
    expect(
        sendBody(holder, f.vault.address, FinishVote { round: 1 }),
    ).toHaveFailedTx<FinishVote>({ exitCode: Errors.TooEarly });
    testing.setNow(status.endsAt);
    expect(
        sendBody(
            holder,
            part.address,
            CastVote {
                round: 1,
                sell: false,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<CastVote>({ exitCode: Errors.NotFromOwner });
    expect(
        sendBody(
            f.treasury,
            part.address,
            CastVote {
                round: 1,
                sell: true,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<VoteAck>({ exitCode: Errors.VoteUnavailable });
    sendBody(holder, f.vault.address, FinishVote { round: 1 }, CALL_GAS);
    expect(f.vault.getGovernance().state).toEqual(VoteState.Keep as int);
    expect(f.vault.getGovernance().canStartAuction).toBeFalse();
    expect(
        sendBody(holder, f.vault.address, StartAuction {}),
    ).toHaveFailedTx<StartAuction>({ exitCode: Errors.SaleNotApproved });
    expect(f.original.getNftData().ownerAddress!).toEqual(f.vault.address);
    expect(
        sendBody(holder, f.vault.address, OpenVote { round: 1 }),
    ).toHaveFailedTx<OpenVote>({ exitCode: Errors.WrongRound });
    sendBody(holder, f.vault.address, OpenVote { round: 2 });
    testing.setNow(status.endsAt + 1);
    expect(f.vault.getPartVote(2, 0)).toEqual(-1);
    expect(
        sendBody(
            f.treasury,
            part.address,
            CastVote {
                round: 1,
                sell: true,
            },
            VOTE_VALUE,
        ),
    ).toHaveFailedTx<VoteAck>({ exitCode: Errors.WrongRound });
    voteUnits(
        f.vault,
        f.treasury,
        2,
        false,
        0,
        1,
    );
    expect(f.vault.getGovernance().keepVotes).toEqual(1);
    expect(f.vault.getGovernance().sellVotes).toEqual(0);
}
