// @vitest-environment node
import { describe, expect, it } from "vitest";

import { pickVotePageBallot } from "@/lib/vote-page";
import { BALLOT_V4_OPTIONS } from "@/lib/chain-ballot";
import { ProposalStatus, ProposalType, type Proposal } from "@/types";

/**
 * Regression context (operator report 2026-12-25): the /vote hub picks ONE
 * live vote above the fold from the `votingStartsAt DESC` list. Two proposals
 * sharing a start timestamp (the mock seed's quorum-default and the ballot-v4
 * chain election both open at 12:00 ET on Dec 25 2026) meant SQL ordering
 * alone could show the generic quorum vote instead of the operator's
 * relaunch ballot — and the page rendered the empty state while the ballot
 * existed.
 */
function proposal(over: Partial<Proposal> & { id: string }): Proposal {
  return {
    title: over.id,
    description: "",
    type: ProposalType.GENERAL,
    status: ProposalStatus.ACTIVE,
    authorAddress: "0x0000000000000000000000000000000000000001",
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: null,
    votingStartsAt: null,
    votingEndsAt: null,
    quorumRequired: 5,
    quorumAchieved: null,
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    totalQuadraticPower: null,
    pausedAt: null,
    metadata: { type: "base", links: [], tags: [] },
    ...over,
  } as Proposal;
}

const chainBallot = (start: string, id = "prop-chain") =>
  proposal({
    id,
    type: ProposalType.CHAIN_SELECTION,
    votingStartsAt: start,
    metadata: {
      type: "CHAIN_SELECTION",
      links: [],
      tags: ["chain-vote"],
      options: BALLOT_V4_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
    } as unknown as Proposal["metadata"],
  });

describe("pickVotePageBallot", () => {
  it("returns null when nothing is live (empty state, never an error)", () => {
    expect(pickVotePageBallot([])).toBeNull();
  });

  it("keeps the head when there is no tie", () => {
    const head = proposal({ id: "a", votingStartsAt: "2026-12-25T17:00:00.000Z" });
    const later = proposal({ id: "b", votingStartsAt: "2026-12-24T17:00:00.000Z" });
    expect(pickVotePageBallot([head, later])?.id).toBe("a");
  });

  it("prefers a live CHAIN_SELECTION ballot over a same-start generic vote", () => {
    const quorum = proposal({
      id: "prop-active-quorum-default",
      type: ProposalType.GENERAL,
      votingStartsAt: "2026-12-25T17:00:00.000Z",
    });
    const ballot = chainBallot("2026-12-25T17:00:00.000Z");
    // SQL order puts the generic vote first; the picker must choose the ballot.
    expect(pickVotePageBallot([quorum, ballot])?.id).toBe(ballot.id);
  });

  it("does not let an older chain ballot beat a newer live vote", () => {
    const newer = proposal({ id: "newer", votingStartsAt: "2026-12-26T17:00:00.000Z" });
    const olderBallot = chainBallot("2026-12-25T17:00:00.000Z");
    expect(pickVotePageBallot([newer, olderBallot])?.id).toBe("newer");
  });

  it("ignores a same-start CHAIN_SELECTION without an options roster", () => {
    const quorum = proposal({ id: "q", votingStartsAt: "2026-12-25T17:00:00.000Z" });
    const legacyChain = proposal({
      id: "legacy",
      type: ProposalType.CHAIN_SELECTION,
      votingStartsAt: "2026-12-25T17:00:00.000Z",
      metadata: { type: "CHAIN_SELECTION", links: [], tags: [] },
    });
    expect(pickVotePageBallot([quorum, legacyChain])?.id).toBe("q");
  });
});
