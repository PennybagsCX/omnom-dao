// @vitest-environment jsdom
import React from "react";
import "@/__tests__/setup";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { ClassBreakdownCard, ProposalClassRow } from "@/components/shared/class-breakdown";
import type { ProposalClassTally } from "@/lib/proposal-service";
import { BALLOT_V4_OPTIONS } from "@/lib/chain-ballot";
import { HolderClass } from "@/types";

/**
 * The "Who has voted" card must be shape-aware:
 *   - a chain ballot (ballot v4) renders one bucket per chain option, in the
 *     roster's order and with the short display labels — NOT For/Against/Abstain
 *   - a legacy FOR/AGAINST/ABSTAIN ballot keeps the exact three-box layout.
 */

function legacyRow(overrides: Partial<ProposalClassTally> = {}): ProposalClassTally {
  return {
    holderClass: HolderClass.WHALE,
    label: "Whale",
    emoji: "🐋",
    count: 3,
    eligibleCount: 3,
    turnoutPercentage: 100,
    byChoice: [
      { choice: "FOR", label: "For", count: 2, percentage: 66.666 },
      { choice: "AGAINST", label: "Against", count: 1, percentage: 33.333 },
      { choice: "ABSTAIN", label: "Abstain", count: 0, percentage: 0 },
    ],
    ...overrides,
  };
}

function chainRow(overrides: Partial<ProposalClassTally> = {}): ProposalClassTally {
  // 3 whale ballots: all dogeos — mirrors the mock-mode seed that exposed the
  // bug ("3 of 3 wallets voted · 100.0% TURNOUT" with 0/0/0 For/Against/Abstain).
  return {
    holderClass: HolderClass.WHALE,
    label: "Whale",
    emoji: "🐋",
    count: 3,
    eligibleCount: 3,
    turnoutPercentage: 100,
    chainOptions: true,
    byChoice: BALLOT_V4_OPTIONS.map((o) => ({
      choice: o.value,
      label: o.shortLabel,
      count: o.value === "dogeos" ? 3 : 0,
      percentage: o.value === "dogeos" ? 100 : 0,
      optionValue: o.value,
    })),
    ...overrides,
  };
}

describe("<ClassBreakdownCard /> — chain ballot vs legacy ballot", () => {
  it("chain ballot: renders the chain option labels, not the legacy three boxes", () => {
    render(<ClassBreakdownCard tallies={[chainRow()]} />);

    // One bucket per chain option, labelled with the short label.
    for (const o of BALLOT_V4_OPTIONS) {
      expect(screen.getByText(o.shortLabel)).toBeInTheDocument();
    }
    // Legacy labels must NOT appear on a chain ballot.
    expect(screen.queryByText("For")).not.toBeInTheDocument();
    expect(screen.queryByText("Against")).not.toBeInTheDocument();
    expect(screen.queryByText("Abstain")).not.toBeInTheDocument();

    // Turnout line from the bug report still reads correctly.
    expect(screen.getByText(/3 of 3 wallets voted/)).toBeInTheDocument();
    expect(screen.getByText("100.0%")).toBeInTheDocument();

    // The dogeos bucket carries count 3 (not 0).
    const dogeosLabel = screen.getByText("DogeOS, wait for mainnet");
    const dogeosBucket = dogeosLabel.parentElement!;
    expect(dogeosBucket.textContent).toContain("3");
    // An unvoted option still shows 0 (buckets are complete, no missing rows).
    const ethereumLabel = screen.getByText("Ethereum mainnet");
    expect(ethereumLabel.parentElement!.textContent).toContain("0");
  });

  it("chain ballot: card hints that the breakdown is by chain option", () => {
    render(<ClassBreakdownCard tallies={[chainRow()]} />);
    expect(screen.getByText("By chain option")).toBeInTheDocument();
  });

  it("legacy ballot: renders the 3 legacy boxes and nothing chain-shaped", () => {
    render(<ClassBreakdownCard tallies={[legacyRow()]} />);

    expect(screen.getByText("For")).toBeInTheDocument();
    expect(screen.getByText("Against")).toBeInTheDocument();
    expect(screen.getByText("Abstain")).toBeInTheDocument();

    // No chain labels / hint leak into a legacy ballot.
    expect(screen.queryByText("DogeOS, wait for mainnet")).not.toBeInTheDocument();
    expect(screen.queryByText("By chain option")).not.toBeInTheDocument();

    // Counts are the legacy numbers (2 For / 1 Against / 0 Abstain).
    expect(screen.getByText("For").parentElement!.textContent).toContain("2");
    expect(screen.getByText("Against").parentElement!.textContent).toContain("1");
    expect(screen.getByText("Abstain").parentElement!.textContent).toContain("0");
  });

  it("empty chain ballot: shows the no-ballots empty state, no option boxes", () => {
    const zero = chainRow({ count: 0, turnoutPercentage: 0 });
    zero.byChoice = zero.byChoice.map((b) => ({ ...b, count: 0, percentage: 0 }));
    render(<ClassBreakdownCard tallies={[zero]} />);

    expect(screen.getByText("No ballots yet")).toBeInTheDocument();
    expect(screen.queryByText("DogeOS, wait for mainnet")).not.toBeInTheDocument();
  });

  it("ProposalClassRow: chain rows colour segments per option; legacy keeps the tri-colour bar", () => {
    const { container: chainContainer, unmount } = render(
      <ProposalClassRow row={chainRow()} />,
    );
    const chainSegments = chainContainer.querySelectorAll(".h-full.transition-all");
    // Only the dogeos bucket has count > 0 → exactly one segment, its hue.
    expect(chainSegments).toHaveLength(1);
    expect((chainSegments[0] as HTMLElement).className).toContain("bg-amber-400");
    unmount();

    const { container: legacyContainer } = render(<ProposalClassRow row={legacyRow()} />);
    const legacySegments = legacyContainer.querySelectorAll(".h-full.transition-all");
    // 2 FOR + 1 AGAINST → two segments in the design-system colours.
    expect(legacySegments).toHaveLength(2);
    expect((legacySegments[0] as HTMLElement).className).toContain("bg-emerald-500");
    expect((legacySegments[1] as HTMLElement).className).toContain("bg-rose-500");
  });
});
