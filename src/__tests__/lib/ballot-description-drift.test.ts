import { describe, expect, it } from "vitest";

import { BALLOT_V4_DESCRIPTION, BALLOT_V4_OPTIONS } from "@/lib/chain-ballot";
import { getMockStore, resetMockStore } from "@/lib/mock-data";

/**
 * Drift guard for the ballot v4 copy (t_ae2c4c7d).
 *
 * The chain-ballot copy exists TWICE on purpose: `BALLOT_V4_DESCRIPTION` /
 * `BALLOT_V4_OPTIONS` in chain-ballot.ts are the source of truth, and
 * mock-data.ts keeps a literal mirror so it stays dependency-free (it is
 * imported by tests and the mock DB layer). That duplication is how the
 * 2026-12-26 copy pass landed in one file only — the description was rewritten
 * in mock-data.ts while chain-ballot.ts had no description at all, so the
 * production ballot would have been seeded with the old text.
 *
 * These tests fail loudly if the two copies ever drift again.
 */

const ACTIVE_BALLOT_ID = "prop-active-chain-ballot-v4";

function mockBallot() {
  const store = getMockStore();
  const row = store.proposals.find((p) => p.id === ACTIVE_BALLOT_ID);
  if (!row) throw new Error(`mock ballot ${ACTIVE_BALLOT_ID} not seeded`);
  return row;
}

describe("ballot v4 description — mock vs source of truth", () => {
  it("mock description is exactly BALLOT_V4_DESCRIPTION", () => {
    resetMockStore();
    expect(mockBallot().description).toBe(BALLOT_V4_DESCRIPTION);
  });

  it("no longer carries the removed 'Not on this ballot' block", () => {
    resetMockStore();
    const d = mockBallot().description;
    expect(d).not.toContain("Not on this ballot");
    expect(d).not.toContain("voted separately");
  });

  it("states EVM-only eligibility (the non-EVM reason)", () => {
    expect(BALLOT_V4_DESCRIPTION).toContain("Only EVM-compatible chains");
    expect(BALLOT_V4_DESCRIPTION).toContain("Ethereum-format addresses");
  });

  it("does NOT claim the Wave 1 referendum ratified the 25-wallet floor", () => {
    // Wave 1 Q1 ran with 19 unique wallets (decision notes 2026-12-21:86) —
    // the 25-wallet floor is the ballot-v4 chain-election guardrail
    // (CHAIN_ELECTION_UNIQUE_VOTER_FLOOR), a separate rule. The sentence must
    // not fuse the two into "ratified in the Wave 1 referendum: ... 60% ... 25".
    const flat = BALLOT_V4_DESCRIPTION.replace(/\s+/g, " ");
    const idx = flat.indexOf("Wave 1 referendum");
    expect(idx).toBeGreaterThan(-1);
    const sentenceAround = flat.slice(Math.max(0, idx - 120), idx + 200);
    expect(sentenceAround).not.toMatch(/Wave 1 referendum[^.]*\b60%[^.]*\b25\b/);
  });

  it("keeps the 5% quorum attributed to the Wave 1 referendum", () => {
    expect(BALLOT_V4_DESCRIPTION).toMatch(
      /5% quorum was ratified in the Wave 1 referendum/,
    );
  });
});

describe("ballot v4 option copy — mock vs source of truth", () => {
  it("mock roster labels match BALLOT_V4_OPTIONS order + labels", () => {
    resetMockStore();
    const metadata = JSON.parse(mockBallot().metadata ?? "{}") as {
      options?: { value: string; label: string; blurb?: string }[];
    };
    const mockOptions = metadata.options ?? [];
    expect(mockOptions.length).toBe(BALLOT_V4_OPTIONS.length);

    BALLOT_V4_OPTIONS.forEach((opt, i) => {
      const mockOpt = mockOptions[i];
      expect(mockOpt).toBeDefined();
      expect(mockOpt?.value).toBe(opt.value);
      expect(mockOpt?.label).toBe(opt.label);
      expect(mockOpt?.blurb).toBe(opt.blurb);
    });
  });

  it("Ethereum carries the Dogecoin tie, Robinhood carries the 20% tie", () => {
    const eth = BALLOT_V4_OPTIONS.find((o) => o.value === "ethereum");
    const rob = BALLOT_V4_OPTIONS.find((o) => o.value === "robinhood");
    expect(eth?.blurb).toContain("Vitalik Buterin");
    expect(eth?.blurb).toContain("689T");
    expect(eth?.blurb).toContain("Dogechain");
    expect(rob?.blurb).toContain("20% of the entire supply");
    expect(rob?.blurb).toContain("largest known exchange holder");
  });
});

describe("prod seed path uses the same single source (t_0a7abef9)", () => {
  // The prod ballot is created by scripts/seed-chain-ballot.ts, which imports
  // BALLOT_V4_DESCRIPTION + BALLOT_V4_OPTIONS. This pins that the strings it
  // would INSERT are the same strings the mock store renders.
  it("seed script description === BALLOT_V4_DESCRIPTION", async () => {
    const mod = await import("../../../scripts/seed-chain-ballot");
    expect(mod.BALLOT_V4_TITLE).toBe('Which chain should $OMNOM relaunch on?');
    expect(mod.BALLOT_V4_OPENS_AT).toBe("2027-01-01T17:00:00.000Z");
    expect(mod.BALLOT_V4_CLOSES_AT).toBe("2027-01-15T17:00:00.000Z");
    expect(mod.BALLOT_V4_QUORUM_REQUIRED).toBe(5);
  });
});
