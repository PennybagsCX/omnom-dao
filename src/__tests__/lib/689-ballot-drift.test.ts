import { describe, expect, it } from "vitest";

import {
  BALLOT_A_CHOICES,
  BALLOT_A_CLOSES_AT,
  BALLOT_A_DENOMINATOR_NOTE,
  BALLOT_A_DESCRIPTION,
  BALLOT_A_FAKE_TOKEN_WARNING,
  BALLOT_A_INSTRUMENT_LINE,
  BALLOT_A_OPENS_AT,
  BALLOT_A_QUORUM_FALLBACK_LINE,
  BALLOT_A_QUORUM_REQUIRED,
  BALLOT_A_TITLE,
  BALLOT_A_TYPE,
  BALLOT_A_WALLET,
  BALLOT_A_WINDOW_HOURS,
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
    // only applies when the seeded type is one of these three.
    expect(["CHAIN_SELECTION", "TOKENOMICS_CHANGE", "TECHNICAL"]).toContain(BALLOT_A_TYPE);
  });
});

describe("Ballot A — the copy pins", () => {
  it("title and question name the 689T wallet and the claim", () => {
    expect(BALLOT_A_TITLE).toBe("Should the 689T wallet be included in the $OMNOM claim?");
    expect(BALLOT_A_DESCRIPTION).toContain("689T");
    expect(BALLOT_A_DESCRIPTION).toContain("$OMNOM claim");
    expect(BALLOT_A_DESCRIPTION).toContain("0xab5801a7…9aec9b");
  });

  it("prints the full wallet address in the constant and the short form in copy", () => {
    expect(BALLOT_A_WALLET).toBe("0xab5801a7d398351b8be11c439e05c5b3259aec9b");
    expect(BALLOT_A_WALLET.startsWith("0xab5801")).toBe(true);
    expect(BALLOT_A_WALLET.endsWith("9aec9b")).toBe(true);
  });

  it("states the advisory limit: a vote cannot move the wallet's tokens", () => {
    expect(BALLOT_A_DESCRIPTION).toMatch(/cannot move the wallet's tokens/);
    expect(BALLOT_A_DESCRIPTION).toMatch(/signal and an instruction/);
  });

  it("carries the same fake-token warning as the v4 chain ballot, word for word", () => {
    const v4Warning = BALLOT_V4_DESCRIPTION.slice(
      BALLOT_V4_DESCRIPTION.indexOf("Every $OMNOM token trading today is fake"),
    );
    expect(v4Warning).toBe(BALLOT_A_FAKE_TOKEN_WARNING);
    expect(BALLOT_A_DESCRIPTION).toContain(BALLOT_A_FAKE_TOKEN_WARNING);
  });

  it("does NOT print the chain-election consensus fallback (60% winner-share + 25 unique wallets)", () => {
    // That guardrail belongs to ballot v4's CHAIN_SELECTION; a FOR/AGAINST
    // ballot has no "most-voted option" and no unique-voter floor.
    expect(BALLOT_A_QUORUM_FALLBACK_LINE).not.toMatch(/25 unique wallets/);
    expect(BALLOT_A_QUORUM_FALLBACK_LINE).not.toMatch(/most-voted option/);
    expect(BALLOT_A_QUORUM_FALLBACK_LINE).toContain("5% of participating quadratic power");
    expect(BALLOT_A_QUORUM_FALLBACK_LINE).toContain("60%");
    expect(BALLOT_A_QUORUM_FALLBACK_LINE).toContain("ABSTAIN counts toward quorum");
  });

  it("describes the instrument honestly: type, 7-day window, 5% quorum, pinned snapshot", () => {
    expect(BALLOT_A_INSTRUMENT_LINE).toContain(BALLOT_A_TYPE);
    expect(BALLOT_A_INSTRUMENT_LINE).toContain("7-day window");
    expect(BALLOT_A_INSTRUMENT_LINE).toContain("quorum 5%");
    expect(BALLOT_A_INSTRUMENT_LINE).toContain("25,686 wallets");
    expect(BALLOT_A_INSTRUMENT_LINE).toContain("floor(sqrt(balance))");
  });

  it("the description carries every section the v4 ballot shaped", () => {
    for (const section of [
      "## The question",
      "## What the vote does and does not do",
      "## Quorum and fallback",
      "## Instrument",
      "## Fake-token warning",
    ]) {
      expect(BALLOT_A_DESCRIPTION).toContain(section);
    }
  });

  it("the denominator note states the wallet's power factually and is NOT in the description yet", () => {
    // OPEN with the operator (t_ad6b2bb3 Q1): the note is a constant so the
    // copy lane can switch it on with one edit, but nothing prints it until
    // the operator answers. If he excludes the wallet from its own ballot,
    // this note must not be printed at all.
    expect(BALLOT_A_DENOMINATOR_NOTE).toContain("4.51%");
    expect(BALLOT_A_DENOMINATOR_NOTE).toContain("90.2%");
    expect(BALLOT_A_DESCRIPTION).not.toContain("90.2%");
  });
});

describe("Ballot A — the seeded shape (mirrors scripts/seed-chain-ballot.ts)", () => {
  it("pins the window and quorum to the SEQUENCE DEFAULT (operator confirmation pending)", () => {
    expect(BALLOT_A_OPENS_AT).toBe("2027-01-10T17:00:00.000Z");
    expect(BALLOT_A_CLOSES_AT).toBe("2027-01-17T17:00:00.000Z");
    expect(BALLOT_A_WINDOW_HOURS).toBe(168);
    expect(BALLOT_A_QUORUM_REQUIRED).toBe(5);
    // 7 days, opening strictly after the chain ballot closes (2027-01-09T17:00Z)
    const open = Date.parse(BALLOT_A_OPENS_AT);
    const close = Date.parse(BALLOT_A_CLOSES_AT);
    expect(close - open).toBe(BALLOT_A_WINDOW_HOURS * 3600 * 1000);
    expect(open).toBeGreaterThan(Date.parse("2027-01-09T17:00:00.000Z"));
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
    // the title the script would INSERT is the constant — no retyped string
    expect(mod.buildBallotAMetadata()).not.toHaveProperty("title");
  });
});
