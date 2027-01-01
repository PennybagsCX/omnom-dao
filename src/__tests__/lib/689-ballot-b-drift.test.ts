import { describe, expect, it } from "vitest";

import {
  BALLOT_B_CLOSES_AT,
  BALLOT_B_DESCRIPTION,
  BALLOT_B_FAKE_TOKEN_WARNING,
  BALLOT_B_OPENS_AT,
  BALLOT_B_OPTIONS,
  BALLOT_B_QUORUM_REQUIRED,
  BALLOT_B_TITLE,
  BALLOT_B_TYPE,
  BALLOT_B_WINDOW_HOURS,
  buildBallotBDescription,
  isBallotBProposal,
} from "@/lib/689-ballot-b";
import {
  getChainOptions,
  isValidChoiceForProposal,
  tallyChainBallot,
} from "@/lib/chain-ballot";
import { parseChoiceForProposal } from "@/lib/vote-choice";
import { BALLOT_V4_DESCRIPTION } from "@/lib/chain-ballot";
import { BALLOT_A_CLOSES_AT } from "@/lib/689-ballot";
import {
  buildBallotBMetadata,
  buildBallotBOptions,
} from "../../../scripts/seed-689-ballot-b";

/**
 * Drift guard + engine probes for Ballot B of the 689T share vote — the
 * five-option allocation roster on the CHAIN_SELECTION engine (t_7637940e,
 * shape 1).
 *
 * The ballot's strings and roster exist in ONE place — src/lib/689-ballot-b.ts
 * — and the seed script imports them. These tests pin the seeded shape so a
 * later copy pass cannot land in one file only, and prove the reused election
 * path actually accepts this roster (getChainOptions, choice parsing, tally,
 * fallback numbers) without a new engine.
 */

describe("Ballot B — the seeded row is a CHAIN_SELECTION roster the engine reads", () => {
  it("carries a five-option metadata.options roster", () => {
    const meta = buildBallotBMetadata() as Record<string, unknown>;
    expect(meta.type).toBe(BALLOT_B_TYPE);
    expect(Array.isArray(meta.options)).toBe(true);
    expect((meta.options as unknown[]).length).toBe(5);
  });

  it("getChainOptions() returns the roster for the seeded row (engine re-enterable)", () => {
    const options = getChainOptions({
      type: BALLOT_B_TYPE as never,
      metadata: buildBallotBMetadata() as never,
    });
    expect(options).not.toBeNull();
    expect(options!.map((o) => o.value)).toEqual([
      "development",
      "marketing",
      "market-making",
      "listings",
      "liquidity-treasury",
    ]);
    expect(options!.map((o) => o.order)).toEqual([1, 2, 3, 4, 5]);
  });

  it("every option has a label, shortLabel and a non-empty blurb", () => {
    for (const o of buildBallotBOptions()) {
      expect(o.label.trim().length).toBeGreaterThan(0);
      expect(o.shortLabel.trim().length).toBeGreaterThan(0);
      expect(o.blurb.trim().length).toBeGreaterThan(0);
      expect(o.live).toBe(true);
    }
  });

  it("THE GATE: getChainOptions() is null for a non-CHAIN_SELECTION type — shape 1 relies on this", () => {
    // This is the exact reason Ballot B is seeded as CHAIN_SELECTION (shape 1):
    // the gate at chain-ballot.ts:179 returns null unless type is CHAIN_SELECTION.
    const asTokenomics = getChainOptions({
      type: "TOKENOMICS_CHANGE" as never,
      metadata: buildBallotBMetadata() as never,
    });
    expect(asTokenomics).toBeNull();
  });

  it("isBallotBProposal is true for the seeded row and false for the chain ballot", () => {
    expect(
      isBallotBProposal({
        type: BALLOT_B_TYPE as never,
        metadata: buildBallotBMetadata() as never,
      }),
    ).toBe(true);
    expect(
      isBallotBProposal({
        type: "CHAIN_SELECTION" as never,
        metadata: {
          options: [
            { value: "ethereum", label: "Ethereum mainnet" },
            { value: "base", label: "Base" },
          ],
        } as never,
      }),
    ).toBe(false);
  });
});

describe("Ballot B — choice parsing accepts the five values and rejects unknown ones", () => {
  const seeded = {
    type: BALLOT_B_TYPE as never,
    metadata: buildBallotBMetadata() as never,
  };

  it("accepts each of the five option values as a multi-option choice", () => {
    for (const o of BALLOT_B_OPTIONS) {
      const parsed = parseChoiceForProposal(seeded, o.value);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.data.choice).toBe(o.value);
        expect(parsed.data.isChainChoice).toBe(true);
        expect(parsed.data.chainOptions).not.toBeNull();
      }
    }
  });

  it("rejects an unknown value and a legacy FOR/AGAINST on this ballot", () => {
    expect(parseChoiceForProposal(seeded, "nonsense").ok).toBe(false);
    expect(parseChoiceForProposal(seeded, "FOR").ok).toBe(false);
  });

  it("isValidChoiceForProposal agrees with the roster", () => {
    for (const o of BALLOT_B_OPTIONS) {
      expect(isValidChoiceForProposal(seeded, o.value)).toBe(true);
    }
    expect(isValidChoiceForProposal(seeded, "dogeos")).toBe(false);
  });
});

describe("Ballot B — tally reuses the chain-election numbers (51% winner-share + 25 wallets)", () => {
  const options = getChainOptions({
    type: BALLOT_B_TYPE as never,
    metadata: buildBallotBMetadata() as never,
  })!;

  it("picks the winner by quadratic power and reports 51% + 25-wallet fallback floors", () => {
    const rows = [
      { choice: "development", total: 40_000_000, voters: 30 },
      { choice: "marketing", total: 10_000_000, voters: 10 },
    ];
    const result = tallyChainBallot(options, rows, 581_973_790, 5);
    expect(result.winner?.value).toBe("development");
    expect(result.fallback.uniqueVoterFloor).toBe(25);
    expect(result.fallback.winShare).toBeCloseTo(80, 5);
    expect(result.fallback.applies).toBe(true);
    expect(result.quorumMet).toBe(true);
  });

  it("quorum-missed verdict still names a leader (fallback path is the same)", () => {
    const rows = [{ choice: "listings", total: 1_000_000, voters: 3 }];
    const result = tallyChainBallot(options, rows, 581_973_790, 5);
    expect(result.quorumMet).toBe(false);
    expect(result.winner?.value).toBe("listings");
    expect(result.verdictLine).toContain("Quorum not met");
  });
});

describe("Ballot B — copy and window pins (plan §4 draft; Moxie final wording TBD)", () => {
  it("title and question are the plan's draft strings", () => {
    expect(BALLOT_B_TITLE).toBe("If the 689T carries, how should it be allocated?");
    expect(BALLOT_B_DESCRIPTION).toContain(
      "If the DAO includes that share in the claim, how should it be allocated?",
    );
  });

  it("the five buckets are the operator's list, in order", () => {
    expect(BALLOT_B_OPTIONS.map((o) => o.label)).toEqual([
      "Development / engineering",
      "Marketing and community",
      "Market making and liquidity",
      "Listings",
      "Liquidity / treasury reserve",
    ]);
  });

  it("prints the reused fallback line: 51% of power cast + 25 unique wallets", () => {
    expect(BALLOT_B_DESCRIPTION).toContain("at least 51% of the voting power cast");
    expect(BALLOT_B_DESCRIPTION).toContain("at least 25 unique wallets voted");
  });

  it("the fake-token warning is word-for-word the v4 warning", () => {
    expect(BALLOT_B_FAKE_TOKEN_WARNING).toBe(
      "Every $OMNOM token trading today is fake. The old chain is dead (Dogechain network stopped 2026-08-08). The only new OMNOM comes from a contract verifiably announced by us. Never share a seed phrase.",
    );
    const v4Warning = BALLOT_V4_DESCRIPTION.slice(BALLOT_V4_DESCRIPTION.indexOf("## Fake-token warning"));
    expect(v4Warning).toContain(BALLOT_B_FAKE_TOKEN_WARNING);
  });

  it("no em dashes in the assembled description (ASCII copy rule)", () => {
    expect(BALLOT_B_DESCRIPTION.includes("\u2014")).toBe(false);
    expect(buildBallotBDescription()).toBe(BALLOT_B_DESCRIPTION);
  });

  it("window is 14 days and opens strictly after Ballot A closes", () => {
    expect(BALLOT_B_WINDOW_HOURS).toBe(14 * 24);
    const opens = Date.parse(BALLOT_B_OPENS_AT);
    const closes = Date.parse(BALLOT_B_CLOSES_AT);
    expect(closes - opens).toBe(BALLOT_B_WINDOW_HOURS * 60 * 60 * 1000);
    expect(opens).toBeGreaterThanOrEqual(Date.parse(BALLOT_A_CLOSES_AT));
    expect(BALLOT_B_OPENS_AT).toBe("2027-01-17T17:00:00.000Z");
    expect(BALLOT_B_CLOSES_AT).toBe("2027-01-31T17:00:00.000Z");
  });

  it("quorum is the pinned 5% the chain ballot carries", () => {
    expect(BALLOT_B_QUORUM_REQUIRED).toBe(5);
  });
});
