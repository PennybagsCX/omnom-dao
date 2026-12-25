import { describe, expect, it } from "vitest";

import {
  BALLOT_V4_OPTIONS,
  CHAIN_ELECTION_UNIQUE_VOTER_FLOOR,
  choiceValueFromLabel,
  getChainOptions,
  isChainBallot,
  isValidChoiceForProposal,
  quorumFallbackLine,
  tallyChainBallot,
  type ChainBallotResult,
} from "@/lib/chain-ballot";
import type { Proposal, ProposalType } from "@/types";

/** Minimal Proposal shape for the option roster tests. */
function proposal(type: ProposalType, metadata: unknown): Pick<Proposal, "type" | "metadata"> {
  return { type, metadata } as Pick<Proposal, "type" | "metadata">;
}

describe("BALLOT_V4_OPTIONS — exact ballot v4 roster", () => {
  it("has the five options in the operator-ruled order (DogeOS -> No relaunch)", () => {
    expect(BALLOT_V4_OPTIONS.map((o) => o.order)).toEqual([1, 2, 3, 4, 5]);
    expect(BALLOT_V4_OPTIONS.map((o) => o.value)).toEqual([
      "dogeos",
      "ethereum",
      "robinhood",
      "base",
      "no-relaunch",
    ]);
  });

  it("uses the copy doc labels verbatim and no Solana anywhere", () => {
    expect(BALLOT_V4_OPTIONS.map((o) => o.label)).toEqual([
      "DogeOS, not live yet: vote to wait for DogeOS mainnet",
      "Ethereum mainnet",
      "Robinhood Chain",
      "Base",
      "No relaunch",
    ]);
    const all = JSON.stringify(BALLOT_V4_OPTIONS).toLowerCase();
    expect(all).not.toContain("solana");
  });

  it("marks DogeOS as not live and the others live", () => {
    const byValue = Object.fromEntries(BALLOT_V4_OPTIONS.map((o) => [o.value, o]));
    expect(byValue.dogeos!.live).toBe(false);
    expect(byValue.ethereum!.live).toBe(true);
    expect(byValue.robinhood!.live).toBe(true);
    expect(byValue.base!.live).toBe(true);
    expect(byValue["no-relaunch"]!.live).toBe(true);
  });

  it("carries the NOT LIVE TODAY blurb and the copy-doc Risk to know lines", () => {
    // Copy doc §2 verbatim: options 1-4 carry a "Risk to know:" paragraph;
    // option 5 (No relaunch) has none — it is the status quo.
    expect(BALLOT_V4_OPTIONS[0]!.blurb).toContain("NOT LIVE TODAY");
    for (const o of BALLOT_V4_OPTIONS.slice(0, 4)) {
      expect(o.blurb).toContain("Risk to know:");
    }
    expect(BALLOT_V4_OPTIONS[4]!.blurb).not.toContain("Risk to know:");
  });
});

describe("getChainOptions", () => {
  const roster = BALLOT_V4_OPTIONS.map((o) => ({ ...o }));

  it("returns null for a non-CHAIN_SELECTION proposal", () => {
    expect(getChainOptions(proposal("GENERAL" as ProposalType, { type: "base" }))).toBeNull();
  });

  it("returns null for a CHAIN_SELECTION with neither options nor candidateChains", () => {
    expect(getChainOptions(proposal("CHAIN_SELECTION" as ProposalType, {}))).toBeNull();
  });

  it("reads metadata.options and orders by ballot order", () => {
    const opts = getChainOptions(
      proposal("CHAIN_SELECTION" as ProposalType, {
        type: "CHAIN_SELECTION",
        options: [...roster].reverse(),
      }),
    );
    expect(opts?.map((o) => o.value)).toEqual([
      "dogeos",
      "ethereum",
      "robinhood",
      "base",
      "no-relaunch",
    ]);
  });

  it("fills blurb/live from the canonical roster when a saved option omits them", () => {
    const opts = getChainOptions(
      proposal("CHAIN_SELECTION" as ProposalType, {
        options: [{ value: "dogeos", label: "DogeOS, not live yet: vote to wait for DogeOS mainnet" }],
      }),
    );
    expect(opts).toHaveLength(1);
    expect(opts![0]!.live).toBe(false);
    expect(opts![0]!.blurb).toContain("NOT LIVE TODAY");
  });

  it("maps legacy candidateChains to options", () => {
    const opts = getChainOptions(
      proposal("CHAIN_SELECTION" as ProposalType, {
        candidateChains: [{ chainId: 8453, chainName: "Base", rationale: "deep liquidity" }],
      }),
    );
    expect(opts).toHaveLength(1);
    expect(opts![0]!.value).toBe("base");
    expect(opts![0]!.label).toBe("Base");
  });

  it("skips malformed option entries but keeps valid ones", () => {
    const opts = getChainOptions(
      proposal("CHAIN_SELECTION" as ProposalType, {
        options: [
          { value: "", label: "nope" },
          { value: "base", label: "Base" },
          "not-an-object",
        ],
      }),
    );
    expect(opts?.map((o) => o.value)).toEqual(["base"]);
  });
});

describe("isChainBallot / isValidChoiceForProposal", () => {
  const chain = proposal("CHAIN_SELECTION" as ProposalType, {
    options: BALLOT_V4_OPTIONS.map((o) => ({ ...o })),
  });
  const legacy = proposal("GENERAL" as ProposalType, { type: "base" });

  it("detects the multi-option ballot", () => {
    expect(isChainBallot(chain)).toBe(true);
    expect(isChainBallot(legacy)).toBe(false);
  });

  it("accepts a roster value and rejects an unknown value on a chain ballot", () => {
    expect(isValidChoiceForProposal(chain, "dogeos")).toBe(true);
    expect(isValidChoiceForProposal(chain, "solana")).toBe(false);
    expect(isValidChoiceForProposal(chain, "FOR")).toBe(false);
  });

  it("keeps FOR/AGAINST/ABSTAIN on a legacy ballot and rejects option values", () => {
    expect(isValidChoiceForProposal(legacy, "FOR")).toBe(true);
    expect(isValidChoiceForProposal(legacy, "ABSTAIN")).toBe(true);
    expect(isValidChoiceForProposal(legacy, "dogeos")).toBe(false);
  });
});

describe("tallyChainBallot", () => {
  const options = BALLOT_V4_OPTIONS;
  const TOTAL_POWER = 1_000_000;

  function rowsFrom(entries: Array<[string, number, number]>) {
    return entries.map(([choice, total, voters]) => ({ choice, total, voters }));
  }

  it("picks the option with the most quadratic power as the winner", () => {
    const r = tallyChainBallot(
      options,
      rowsFrom([
        ["dogeos", 300, 3],
        ["ethereum", 500, 2],
        ["base", 100, 1],
      ]),
      TOTAL_POWER,
      5,
    );
    expect(r.winner?.value).toBe("ethereum");
    expect(r.winner?.leading).toBe(true);
    expect(r.totalPower).toBe(900);
    expect(r.uniqueVoters).toBe(6);
    expect(r.options.filter((o) => o.leading)).toHaveLength(1);
  });

  it("computes share over all votes cast and turnout over the denominator", () => {
    const r = tallyChainBallot(
      options,
      rowsFrom([
        ["dogeos", 750, 5],
        ["base", 250, 2],
      ]),
      100_000,
      5,
    );
    const base = r.options.find((o) => o.value === "base")!;
    expect(base.share).toBeCloseTo(25, 5);
    expect(r.turnoutPercent).toBeCloseTo(1, 5);
    expect(r.quorumMet).toBe(false);
  });

  it("marks quorum met at the 5% bar", () => {
    const r = tallyChainBallot(options, rowsFrom([["dogeos", 5000, 30]]), 100_000, 5);
    expect(r.quorumMet).toBe(true);
    expect(r.turnoutPercent).toBeCloseTo(5, 5);
  });

  it("ignores legacy FOR/AGAINST/ABSTAIN rows and unknown values", () => {
    const r = tallyChainBallot(
      options,
      rowsFrom([
        ["FOR", 9999, 9],
        ["solana", 8888, 8],
        ["dogeos", 10, 1],
      ]),
      1000,
      5,
    );
    expect(r.totalPower).toBe(10);
    expect(r.uniqueVoters).toBe(1);
    expect(r.winner?.value).toBe("dogeos");
  });

  it("returns no winner when nothing was voted", () => {
    const r = tallyChainBallot(options, [], TOTAL_POWER, 5);
    expect(r.winner).toBeNull();
    expect(r.options).toHaveLength(5);
    expect(r.options.every((o) => o.power === 0 && o.share === 0)).toBe(true);
  });

  it("applies the consensus-fallback unique-voter floor (25)", () => {
    const below = tallyChainBallot(options, rowsFrom([["dogeos", 100, 24]]), 100_000, 5);
    expect(below.fallback.applies).toBe(false);
    const at = tallyChainBallot(options, rowsFrom([["dogeos", 100, 25]]), 100_000, 5);
    expect(at.fallback.applies).toBe(true);
    expect(at.fallback.uniqueVoterFloor).toBe(CHAIN_ELECTION_UNIQUE_VOTER_FLOOR);
    expect(CHAIN_ELECTION_UNIQUE_VOTER_FLOOR).toBe(25);
  });

  it("orders the tally rows by ballot order, not by votes", () => {
    const r = tallyChainBallot(
      options,
      rowsFrom([
        ["no-relaunch", 900, 1],
        ["dogeos", 100, 1],
      ]),
      TOTAL_POWER,
      5,
    );
    expect(r.options.map((o) => o.value)).toEqual([
      "dogeos",
      "ethereum",
      "robinhood",
      "base",
      "no-relaunch",
    ]);
    expect(r.winner?.value).toBe("no-relaunch");
  });

  it("produces a verdict line that names the winner and the quorum state", () => {
    const r: ChainBallotResult = tallyChainBallot(
      options,
      rowsFrom([["ethereum", 600, 30]]),
      1000,
      5,
    );
    expect(r.verdictLine).toContain("Quorum met");
    expect(r.verdictLine).toContain("Ethereum mainnet");
    expect(r.verdictLine).toContain("60.00%");
  });
});

describe("quorumFallbackLine", () => {
  it("states the 5% quorum and the winner rule when quorum is met", () => {
    const line = quorumFallbackLine({ quorumRequired: 5, quorumMet: true, uniqueVoters: 40 });
    expect(line).toContain("5%");
    expect(line).toContain("most voting power wins");
  });

  it("uses Moxie's exact consensus-fallback wording when quorum is missed", () => {
    const line = quorumFallbackLine({ quorumRequired: 5, quorumMet: false, uniqueVoters: 10 });
    expect(line).toBe(
      "Quorum: 5% of participating quadratic power. If quorum is not reached, the most-voted option is adopted as the community's working consensus only if it holds at least 60% of the voting power cast and at least 25 unique wallets voted. The adopting address declares intent for 24 hours, then the outcome is recorded as consensus-fallback. This is core-community ratification, not a mass mandate.",
    );
    // The old Kai-written clause is gone — it is not the published rule.
    expect(line).not.toContain("re-confirmed in a later ratification vote");
  });
});

describe("choiceValueFromLabel", () => {
  it("slugifies a label into a valid votes.choice value", () => {
    expect(choiceValueFromLabel("Ethereum mainnet")).toBe("ethereum-mainnet");
    expect(choiceValueFromLabel("No relaunch")).toBe("no-relaunch");
    // Slug is capped at 48 chars (votes.choice CHECK allows 1-48).
    expect(choiceValueFromLabel("DogeOS, not live yet: vote to wait for DogeOS mainnet")).toBe(
      "dogeos-not-live-yet-vote-to-wait-for-dogeos-main",
    );
  });
});
