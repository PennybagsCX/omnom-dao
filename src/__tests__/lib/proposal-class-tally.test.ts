import { describe, expect, it, vi } from "vitest";

import {
  bucketProposalVotesByClass,
} from "@/lib/proposal-service";
import { HolderClass, VoteChoice } from "@/types";

const CLASSES = new Map<string, HolderClass | null>([
  ["0xwhale", HolderClass.WHALE],
  ["0xdolphin", HolderClass.DOLPHIN],
  ["0xunknown", null],
  ["0xfish", HolderClass.FISH], // legacy alias — must collapse to SEAHORSE
]);

const VOTES = [
  { voterAddress: "0xWHALE", choice: VoteChoice.FOR },
  { voterAddress: "0xdolphin", choice: VoteChoice.AGAINST },
  { voterAddress: "0xunknown", choice: VoteChoice.FOR },
  { voterAddress: "0xfish", choice: VoteChoice.ABSTAIN },
];

describe("bucketProposalVotesByClass", () => {
  it("buckets votes per class and collapses FISH/unknown into SEAHORSE", () => {
    const buckets = bucketProposalVotesByClass(VOTES, CLASSES);

    // WHALE: 1 FOR ballot.
    expect(buckets.get(HolderClass.WHALE)!.get(VoteChoice.FOR)).toBe(1);
    // DOLPHIN: 1 AGAINST ballot.
    expect(buckets.get(HolderClass.DOLPHIN)!.get(VoteChoice.AGAINST)).toBe(1);
    // Unknown + legacy FISH addresses land in SEAHORSE, not dropped.
    const seahorse = buckets.get(HolderClass.SEAHORSE)!;
    expect(seahorse.get(VoteChoice.FOR)).toBe(1);
    expect(seahorse.get(VoteChoice.ABSTAIN)).toBe(1);
    // Every class has a full zeroed byChoice map (no missing rows).
    for (const [, perChoice] of buckets) {
      expect([...perChoice.keys()].sort()).toEqual(
        [VoteChoice.FOR, VoteChoice.AGAINST, VoteChoice.ABSTAIN].sort(),
      );
    }
  });

  it("sums every bucket back to the total vote count (no lost votes)", () => {
    const buckets = bucketProposalVotesByClass(VOTES, CLASSES);
    const total = [...buckets.values()].reduce(
      (sum, perChoice) => sum + [...perChoice.values()].reduce((s, n) => s + n, 0),
      0,
    );
    expect(total).toBe(VOTES.length);
  });

  it("handles an empty vote set without throwing", () => {
    const buckets = bucketProposalVotesByClass([], CLASSES);
    const total = [...buckets.values()].reduce(
      (sum, perChoice) => sum + [...perChoice.values()].reduce((s, n) => s + n, 0),
      0,
    );
    expect(total).toBe(0);
  });
});

/* ── tallyProposalByHolderClass — eligibility + turnout mapping ────────
   The DB (votes SELECT) and the snapshot lookup are mocked; the real
   SNAPSHOT.expectedDistribution constants drive eligibleCount, so this
   pins the turnout math end-to-end without a live database. */

const tallyHoisted = vi.hoisted(() => ({
  execute: vi.fn(),
  lookupHolderClasses: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { execute: tallyHoisted.execute } }));
vi.mock("@/lib/snapshot", () => ({
  lookupHolderClasses: tallyHoisted.lookupHolderClasses,
}));

describe("tallyProposalByHolderClass", () => {
  it("returns 7 classes with real eligibleCounts, turnout math, and per-choice shares", async () => {
    const { tallyProposalByHolderClass } = await import("@/lib/proposal-service");
    const { SNAPSHOT } = await import("@/lib/constants");

    tallyHoisted.execute.mockResolvedValue({
      rows: [
        { voter_address: "0xwhale", choice: "FOR" },
        { voter_address: "0xdolphin", choice: "FOR" },
        { voter_address: "0xdolphin", choice: "FOR" }, // vote rows per ballot change; dedup is the caller's concern — this asserts raw row bucketing
      ],
      columns: [],
      rowsAffected: 0,
      lastInsertRowid: 0n,
    });
    tallyHoisted.lookupHolderClasses.mockResolvedValue(
      new Map([
        ["0xwhale", HolderClass.WHALE],
        ["0xdolphin", HolderClass.DOLPHIN],
      ]),
    );

    const tallies = await tallyProposalByHolderClass("prop-1");

    // All 7 holder classes are always present, in canonical order.
    expect(tallies).toHaveLength(7);
    expect(tallies.map((t) => t.holderClass)).toEqual([
      HolderClass.KRAKEN,
      HolderClass.WHALE,
      HolderClass.DOLPHIN,
      HolderClass.SHARK,
      HolderClass.OCTOPUS,
      HolderClass.CRAB,
      HolderClass.SEAHORSE,
    ]);

    // eligibleCount comes straight from the snapshot distribution.
    for (const t of tallies) {
      const key = ({ KRAKEN: "krakens", WHALE: "whales", DOLPHIN: "dolphins", SHARK: "sharks", OCTOPUS: "octopuses", CRAB: "crabs", SEAHORSE: "seahorses" } as Record<string, string>)[t.holderClass] as keyof typeof SNAPSHOT.expectedDistribution;
      expect(t.eligibleCount).toBe(SNAPSHOT.expectedDistribution[key]);
    }

    // WHALE: 1 of 3 whales voted, all FOR → turnout 33.3%, FOR share 100%.
    const whale = tallies.find((t) => t.holderClass === HolderClass.WHALE)!;
    expect(whale.count).toBe(1);
    expect(whale.turnoutPercentage).toBeCloseTo((1 / whale.eligibleCount) * 100, 6);
    expect(whale.byChoice.find((b) => b.choice === VoteChoice.FOR)!.percentage).toBe(100);

    // DOLPHIN: 2 raw rows for 1 wallet — the count reflects the rows the
    // function receives (the votes table's UNIQUE constraint is what keeps
    // this at 1 ballot per wallet in production).
    const dolphin = tallies.find((t) => t.holderClass === HolderClass.DOLPHIN)!;
    expect(dolphin.count).toBe(2);
    expect(dolphin.byChoice.find((b) => b.choice === VoteChoice.FOR)!.count).toBe(2);
  });

  it("zeroes every class when the proposal has no votes", async () => {
    const { tallyProposalByHolderClass } = await import("@/lib/proposal-service");
    tallyHoisted.execute.mockResolvedValue({ rows: [], columns: [], rowsAffected: 0, lastInsertRowid: 0n });
    tallyHoisted.lookupHolderClasses.mockResolvedValue(new Map());

    const tallies = await tallyProposalByHolderClass("prop-empty");
    expect(tallies).toHaveLength(7);
    for (const t of tallies) {
      expect(t.count).toBe(0);
      expect(t.turnoutPercentage).toBe(0);
      expect(t.byChoice.every((b) => b.count === 0)).toBe(true);
    }
  });

  /* ── chain ballot (ballot v4): byChoice is the option roster ───────── */

  it("legacy ballot: byChoice is the FOR/AGAINST/ABSTAIN triple in ballot order", async () => {
    const { tallyProposalByHolderClass } = await import("@/lib/proposal-service");
    tallyHoisted.execute.mockResolvedValue({
      rows: [{ voter_address: "0xwhale", choice: "FOR" }],
      columns: [],
      rowsAffected: 0,
      lastInsertRowid: 0n,
    });
    tallyHoisted.lookupHolderClasses.mockResolvedValue(
      new Map([["0xwhale", HolderClass.WHALE]]),
    );

    // No roster → legacy layout. Passing null is the non-chain call shape.
    const tallies = await tallyProposalByHolderClass("prop-legacy", null);
    const whale = tallies.find((t) => t.holderClass === HolderClass.WHALE)!;
    expect(whale.chainOptions).toBeUndefined();
    expect(whale.byChoice.map((b) => b.choice)).toEqual([
      VoteChoice.FOR,
      VoteChoice.AGAINST,
      VoteChoice.ABSTAIN,
    ]);
    expect(whale.byChoice.map((b) => b.label)).toEqual(["For", "Against", "Abstain"]);
    expect(whale.byChoice.find((b) => b.choice === VoteChoice.FOR)!.count).toBe(1);
    // No chain-only fields leak into a legacy tally.
    expect(whale.byChoice.every((b) => b.optionValue === undefined)).toBe(true);
  });

  it("chain ballot: byChoice is the option roster in ballot order with shortLabel labels", async () => {
    const { tallyProposalByHolderClass } = await import("@/lib/proposal-service");
    const { BALLOT_V4_OPTIONS } = await import("@/lib/chain-ballot");

    // 8 seeded chain votes: 3 dogeos, 2 ethereum, 1 robinhood, 1 base,
    // 1 no-relaunch — exactly the mock-mode shape from the bug report.
    tallyHoisted.execute.mockResolvedValue({
      rows: [
        { voter_address: "0xwhale", choice: "dogeos" },
        { voter_address: "0xwhale2", choice: "dogeos" },
        { voter_address: "0xwhale3", choice: "dogeos" },
        { voter_address: "0xdolphin", choice: "ethereum" },
        { voter_address: "0xdolphin2", choice: "ethereum" },
        { voter_address: "0xfish", choice: "robinhood" },
        { voter_address: "0xfish2", choice: "base" },
        { voter_address: "0xfish3", choice: "no-relaunch" },
      ],
      columns: [],
      rowsAffected: 0,
      lastInsertRowid: 0n,
    });
    tallyHoisted.lookupHolderClasses.mockResolvedValue(
      new Map([
        ["0xwhale", HolderClass.WHALE],
        ["0xwhale2", HolderClass.WHALE],
        ["0xwhale3", HolderClass.WHALE],
        ["0xdolphin", HolderClass.DOLPHIN],
        ["0xdolphin2", HolderClass.DOLPHIN],
        ["0xfish", HolderClass.FISH],
        ["0xfish2", HolderClass.FISH],
        ["0xfish3", HolderClass.FISH],
      ]),
    );

    const tallies = await tallyProposalByHolderClass("prop-chain", BALLOT_V4_OPTIONS);

    // Every class row carries one bucket per option, in the roster's order
    // (DogeOS #1 → No relaunch #5), labelled with the short display label.
    expect(tallies).toHaveLength(7);
    for (const t of tallies) {
      expect(t.chainOptions).toBe(true);
      expect(t.byChoice.map((b) => b.choice)).toEqual(
        BALLOT_V4_OPTIONS.map((o) => o.value),
      );
      expect(t.byChoice.map((b) => b.label)).toEqual(
        BALLOT_V4_OPTIONS.map((o) => o.shortLabel),
      );
      expect(t.byChoice.map((b) => b.optionValue)).toEqual(
        BALLOT_V4_OPTIONS.map((o) => o.value),
      );
    }

    // WHALE: 3 × dogeos, 100% of its ballots.
    const whale = tallies.find((t) => t.holderClass === HolderClass.WHALE)!;
    expect(whale.count).toBe(3);
    expect(whale.byChoice.find((b) => b.choice === "dogeos")!.count).toBe(3);
    expect(whale.byChoice.find((b) => b.choice === "dogeos")!.percentage).toBe(100);
    expect(whale.byChoice.find((b) => b.choice === "ethereum")!.count).toBe(0);

    // DOLPHIN: 2 × ethereum.
    const dolphin = tallies.find((t) => t.holderClass === HolderClass.DOLPHIN)!;
    expect(dolphin.count).toBe(2);
    expect(dolphin.byChoice.find((b) => b.choice === "ethereum")!.count).toBe(2);

    // SEAHORSE: FISH collapses in → robinhood 1, base 1, no-relaunch 1.
    const seahorse = tallies.find((t) => t.holderClass === HolderClass.SEAHORSE)!;
    expect(seahorse.count).toBe(3);
    expect(seahorse.byChoice.find((b) => b.choice === "robinhood")!.count).toBe(1);
    expect(seahorse.byChoice.find((b) => b.choice === "base")!.count).toBe(1);
    expect(seahorse.byChoice.find((b) => b.choice === "no-relaunch")!.count).toBe(1);

    // Sum of the per-option counts equals the class's ballot count (no lost
    // ballots, none double-counted).
    for (const t of tallies) {
      expect(t.byChoice.reduce((s, b) => s + b.count, 0)).toBe(t.count);
    }
  });

  it("chain ballot: an off-roster choice is still counted (never silently dropped)", async () => {
    const { tallyProposalByHolderClass } = await import("@/lib/proposal-service");
    const { BALLOT_V4_OPTIONS } = await import("@/lib/chain-ballot");
    tallyHoisted.execute.mockResolvedValue({
      rows: [
        { voter_address: "0xwhale", choice: "dogeos" },
        { voter_address: "0xwhale2", choice: "solana" }, // Solana was cut from v4
      ],
      columns: [],
      rowsAffected: 0,
      lastInsertRowid: 0n,
    });
    tallyHoisted.lookupHolderClasses.mockResolvedValue(
      new Map([
        ["0xwhale", HolderClass.WHALE],
        ["0xwhale2", HolderClass.WHALE],
      ]),
    );

    const tallies = await tallyProposalByHolderClass("prop-chain-offroster", BALLOT_V4_OPTIONS);
    const whale = tallies.find((t) => t.holderClass === HolderClass.WHALE)!;
    expect(whale.count).toBe(2);
    expect(whale.byChoice.find((b) => b.choice === "dogeos")!.count).toBe(1);
    // Off-roster bucket appears after the 5 roster entries, labelled by value.
    expect(whale.byChoice).toHaveLength(BALLOT_V4_OPTIONS.length + 1);
    expect(whale.byChoice.at(-1)!.choice).toBe("solana");
    expect(whale.byChoice.at(-1)!.count).toBe(1);
  });
});
