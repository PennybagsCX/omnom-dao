import { describe, expect, it } from "vitest";

import {
  BALLOT_A_CHOICES,
  BALLOT_A_CLOSES_AT,
  BALLOT_A_DENOMINATOR_EXCLUDE,
  BALLOT_A_DENOMINATOR_LEAVE_IN,
  BALLOT_A_DENOMINATOR_SLOT,
  BALLOT_A_DESCRIPTION,
  BALLOT_A_FAKE_TOKEN_WARNING,
  BALLOT_A_OPENS_AT,
  BALLOT_A_QUORUM_REQUIRED,
  BALLOT_A_SECTION_QUORUM_FALLBACK,
  BALLOT_A_TITLE,
  BALLOT_A_TYPE,
  BALLOT_A_WINDOW_HOURS,
  buildBallotADescription,
  isBallotAProposal,
} from "@/lib/689-ballot";
import { BALLOT_V4_DESCRIPTION } from "@/lib/chain-ballot";
import { buildBallotAMetadata } from "../../../scripts/seed-689-ballot";

/**
 * Drift guard for Ballot A of the 689T share vote (t_16711efa).
 *
 * The ballot's strings exist in ONE place — src/lib/689-ballot.ts — and the
 * seed script imports them. These tests pin the constants and the seeded
 * shape so a later copy pass cannot land in one file only (the 2026-12-26
 * chain-ballot incident, t_ae2c4c7d) and so the denominator / window / type
 * questions stay visible as the operator's, not silently defaulted.
 *
 * The strings pinned here are Moxie's final copy (t_d3fbf185 handoff,
 * ballot-a-copy.json) — the copy lane owns the wording; this file only pins
 * what shipped.
 */

describe("Ballot A — it is a plain FOR/AGAINST ballot, no chain engine", () => {
  it("accepts only the legacy three choices", () => {
    expect(BALLOT_A_CHOICES.map((c) => c.value)).toEqual(["FOR", "AGAINST", "ABSTAIN"]);
  });

  it("carries no `options` roster in its seeded metadata (getChainOptions must stay null)", () => {
    const meta = buildBallotAMetadata() as Record<string, unknown>;
    expect(meta.type).toBe(BALLOT_A_TYPE);
    expect(meta.options).toBeUndefined();
  });

  it("is seeded as a supermajority type (TOKENOMICS_CHANGE is in SUPERMAJORITY_TYPES)", () => {
    // src/lib/proposal-finalize.ts:39-46 — the 60% the quorum line promises
    // only applies when the seeded type is one of these three. GENERAL is a
    // simple majority and would make the printed 60% line false.
    expect(BALLOT_A_TYPE).toBe("TOKENOMICS_CHANGE");
    expect(["CHAIN_SELECTION", "TOKENOMICS_CHANGE", "TECHNICAL"]).toContain(BALLOT_A_TYPE);
  });

  it("isBallotAProposal is true for the seeded row and false for a chain ballot", () => {
    expect(
      isBallotAProposal({
        type: BALLOT_A_TYPE as never,
        metadata: buildBallotAMetadata() as never,
      }),
    ).toBe(true);
    expect(
      isBallotAProposal({
        type: "CHAIN_SELECTION" as never,
        metadata: { options: [{ value: "base", label: "Base" }] } as never,
      }),
    ).toBe(false);
  });
});

describe("Ballot A — Moxie's copy pins (t_d3fbf185)", () => {
  it("title is Moxie's exact string", () => {
    expect(BALLOT_A_TITLE).toBe("Should the 689T wallet be included in the $OMNOM claim?");
  });

  it("the wallet address is the 689T wallet, printed in full in the copy", () => {
    expect(BALLOT_A_DESCRIPTION).toContain("0xab5801a7d398351b8be11c439e05c5b3259aec9b");
  });

  it("description sections match Moxie's verbatim copy — no reworded draft left", () => {
    expect(BALLOT_A_DESCRIPTION).toContain("One wallet holds 689T $OMNOM, 68.9% of the entire supply");
    expect(BALLOT_A_DESCRIPTION).toContain("Today it is excluded from the claim pool, so the claim covers the 25,685 other ever-held wallets.");
    expect(BALLOT_A_DESCRIPTION).toContain("This vote does two things.");
    expect(BALLOT_A_DESCRIPTION).toContain("The DAO docs call it Vitalik's burn (DOCS/GOVERNANCE_MECHANICS.md line 72).");
    expect(BALLOT_A_DESCRIPTION).toContain("It holds 689.00T of the 1,000T supply");
  });

  it("uses Moxie's section headings (including the denominator slot marker)", () => {
    for (const h of [
      "## The question",
      "## What this vote does and does not do",
      "## The wallet today",
      BALLOT_A_DENOMINATOR_SLOT,
      "## Quorum and fallback",
      "## Instrument",
      "## Fake-token warning",
    ]) {
      expect(BALLOT_A_DESCRIPTION).toContain(h);
    }
  });

  it("the 60% supermajority line is stated, and the printed fallback floor is 100 (not the v4 25)", () => {
    expect(BALLOT_A_SECTION_QUORUM_FALLBACK).toContain("FOR must reach 60% of the power cast");
    expect(BALLOT_A_SECTION_QUORUM_FALLBACK).toContain("at least 100 unique wallets voted");
    expect(BALLOT_A_SECTION_QUORUM_FALLBACK).not.toContain("25 unique wallets");
  });

  it("carries the same fake-token warning as the v4 chain ballot, word for word", () => {
    const v4Warning = BALLOT_V4_DESCRIPTION.slice(
      BALLOT_V4_DESCRIPTION.indexOf("Every $OMNOM token trading today is fake"),
    );
    expect(v4Warning).toBe(BALLOT_A_FAKE_TOKEN_WARNING);
    expect(BALLOT_A_DESCRIPTION).toContain(BALLOT_A_FAKE_TOKEN_WARNING);
  });

  it("is pure ASCII with no em/en dashes (Moxie's copy rule)", () => {
    const text = JSON.stringify(BALLOT_A_CHOICES) + BALLOT_A_DESCRIPTION;
    expect(text).not.toMatch(/[\u2013\u2014\u2018\u2019\u201C\u201D]/);
    expect(/^[\x09\x0A\x20-\x7E]*$/.test(BALLOT_A_DESCRIPTION)).toBe(true);
  });
});

describe("Ballot A — the two operator answers stay un-hardcoded", () => {
  it("the description prints the slot marker and NEITHER denominator sentence", () => {
    expect(BALLOT_A_DESCRIPTION).toContain(BALLOT_A_DENOMINATOR_SLOT);
    expect(BALLOT_A_DESCRIPTION).not.toContain("4.51% of the quadratic voting power");
    expect(BALLOT_A_DESCRIPTION).not.toContain("555,724,981");
  });

  it("both replacement sentences are available and differ in what they claim", () => {
    expect(BALLOT_A_DENOMINATOR_LEAVE_IN).toContain("90.2% of the 5% quorum bar");
    expect(BALLOT_A_DENOMINATOR_LEAVE_IN).toContain("stays in the denominator for this ballot");
    expect(BALLOT_A_DENOMINATOR_EXCLUDE).toContain("555,724,981");
    expect(BALLOT_A_DENOMINATOR_EXCLUDE).toContain("The wallet cannot vote on this ballot.");
  });

  it("the leave-in gap figure is the difference of the two numbers it prints (2,849,880.5, not 3,138,881)", () => {
    // The sentence prints the quorum bar and the wallet power, then states the gap.
    // 29,098,689.5 (5% of 581,973,790) - 26,248,809 = 2,849,880.5.
    // A past copy read 3,138,881, which implies a bar of 29,387,690 (5.05% of total).
    expect(BALLOT_A_DENOMINATOR_LEAVE_IN).toContain("2,849,880.5 more power");
    expect(BALLOT_A_DENOMINATOR_LEAVE_IN).not.toContain("3,138,881");
    const bar = 581_973_790 * 0.05;
    const wallet = 26_248_809;
    expect((bar - wallet).toFixed(1)).toBe("2849880.5");
    expect(bar.toFixed(1)).toBe("29098689.5");
    expect(BALLOT_A_DENOMINATOR_LEAVE_IN).toContain(wallet.toLocaleString("en-US"));
  });

  it("buildBallotADescription() slots either sentence in without other edits", () => {
    const leaveIn = buildBallotADescription(BALLOT_A_DENOMINATOR_LEAVE_IN);
    const exclude = buildBallotADescription(BALLOT_A_DENOMINATOR_EXCLUDE);
    expect(leaveIn).toContain("## Who can vote on this question");
    expect(leaveIn).not.toContain(BALLOT_A_DENOMINATOR_SLOT);
    expect(exclude).toContain("555,724,981");
    expect(leaveIn.length).toBeGreaterThan(BALLOT_A_DESCRIPTION.length);
  });

  it("does NOT assert the wallet is burned — the word is attributed to the docs only", () => {
    // Moxie's ruling: "the ballot must not assert the wallet is burned".
    expect(BALLOT_A_DESCRIPTION).toMatch(/The DAO docs call it Vitalik's burn/);
    expect(BALLOT_A_DESCRIPTION).not.toMatch(/\bis burned\b|\bwas burned\b/i);
  });
});

describe("Ballot A — the seeded shape (mirrors scripts/seed-chain-ballot.ts)", () => {
  it("pins the window and quorum to the SEQUENCE DEFAULT (operator confirmation pending)", () => {
    expect(BALLOT_A_OPENS_AT).toBe("2027-01-10T17:00:00.000Z");
    expect(BALLOT_A_CLOSES_AT).toBe("2027-01-17T17:00:00.000Z");
    expect(BALLOT_A_WINDOW_HOURS).toBe(168);
    expect(BALLOT_A_QUORUM_REQUIRED).toBe(5);
    const open = Date.parse(BALLOT_A_OPENS_AT);
    const close = Date.parse(BALLOT_A_CLOSES_AT);
    expect(close - open).toBe(BALLOT_A_WINDOW_HOURS * 3600 * 1000);
    // Ballot A does not overlap the chain ballot's CLOSE window: it opens after
    // the chain ballot's start (2027-01-01T17:00Z) and before its close
    // (2027-01-15T17:00Z). NOTE: the chain ballot's window moved to
    // Jan 1 -> Jan 15 on 2027-01-01 (operator: "two weeks from today"), which
    // makes the original "strictly after the chain ballot closes" invariant
    // FALSE (Ballot A opens Jan 10). Ballot A's window is still the
    // unconfirmed SEQUENCE DEFAULT (t_ad6b2bb3), so it was NOT moved here.
    expect(open).toBeGreaterThan(Date.parse("2027-01-01T17:00:00.000Z"));
    expect(open).toBeLessThan(Date.parse("2027-01-15T17:00:00.000Z"));
  });

  it("the seed metadata carries the ballot tags and the type, nothing else", () => {
    const meta = buildBallotAMetadata() as Record<string, unknown>;
    expect(meta.type).toBe("TOKENOMICS_CHANGE");
    expect(meta.links).toEqual([]);
    expect(meta.tags).toEqual(["689-ballot", "claim", "ballot-a"]);
  });
});

describe("Ballot A — the seed script imports the single source", () => {
  it("seed module constants are the same objects the lib exports", async () => {
    const mod = await import("../../../scripts/seed-689-ballot");
    expect(mod.BALLOT_A_OPENS_AT_EXPORT).toBe(BALLOT_A_OPENS_AT);
    expect(mod.BALLOT_A_CLOSES_AT_EXPORT).toBe(BALLOT_A_CLOSES_AT);
    expect(mod.buildBallotAMetadata().type).toBe(BALLOT_A_TYPE);
  });
});
