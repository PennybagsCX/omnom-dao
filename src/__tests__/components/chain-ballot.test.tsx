// @vitest-environment jsdom
import React from "react";
import "@/__tests__/setup";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ChainBallotCards, ChainBallotResults } from "@/components/proposals/chain-ballot";
import { BALLOT_V4_OPTIONS, tallyChainBallot } from "@/lib/chain-ballot";
import { ProposalStatus, ProposalType, type Proposal } from "@/types";

const useProposalDetailMock = vi.fn();
const useCurrentUserMock = vi.fn();
const useCastVoteMock = vi.fn();
const useChangeVoteMock = vi.fn();

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    useProposalDetail: (...a: unknown[]) => useProposalDetailMock(...a),
    useCurrentUser: (...a: unknown[]) => useCurrentUserMock(...a),
    useCastVote: (...a: unknown[]) => useCastVoteMock(...a),
    useChangeVote: (...a: unknown[]) => useChangeVoteMock(...a),
  };
});

// ConnectCta pulls wagmi dialog context — stub the button.
vi.mock("@/components/wallet/connect-cta", () => ({
  ConnectCta: (props: React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {props.children ?? "Connect Wallet"}
    </button>
  ),
}));

function chainProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: "prop-chain-v4",
    title: "Which chain should $OMNOM relaunch on?",
    description: "body",
    type: ProposalType.CHAIN_SELECTION,
    status: ProposalStatus.ACTIVE,
    authorAddress: "0xabc",
    createdAt: "2026-12-24T00:00:00.000Z",
    votingStartsAt: "2026-12-24T00:00:00.000Z",
    votingEndsAt: "2027-01-06T00:00:00.000Z",
    quorumRequired: 5,
    quorumAchieved: null,
    snapshotHash: null,
    totalQuadraticPower: null,
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    pausedAt: null,
    metadata: {
      type: "CHAIN_SELECTION",
      options: BALLOT_V4_OPTIONS,
      links: [],
      tags: [],
    },
    ...overrides,
  } as Proposal;
}

const RESULT = tallyChainBallot(
  BALLOT_V4_OPTIONS,
  [
    { choice: "dogeos", total: 9_902_905, voters: 3 },
    { choice: "ethereum", total: 5_786_179, voters: 2 },
  ],
  581_973_790,
  5,
);

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("ChainBallotCards — five-option ballot v4", () => {
  it("renders all five options in ballot order with the exact copy-doc labels", () => {
    useCurrentUserMock.mockReturnValue({ data: null });
    useProposalDetailMock.mockReturnValue({ data: { proposal: chainProposal(), chainResult: RESULT } });
    useCastVoteMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
    useChangeVoteMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });

    renderWithQuery(<ChainBallotCards proposalId="prop-chain-v4" proposal={chainProposal()} chainResult={RESULT} />);

    const cards = screen.getAllByTestId(/^chain-option-/);
    expect(cards).toHaveLength(5);
    expect(cards.map((c) => c.getAttribute("data-testid"))).toEqual([
      "chain-option-dogeos",
      "chain-option-ethereum",
      "chain-option-robinhood",
      "chain-option-base",
      "chain-option-no-relaunch",
    ]);
    expect(screen.getByText("DogeOS, not live yet: vote to wait for DogeOS mainnet")).toBeInTheDocument();
    expect(screen.getByText("Ethereum mainnet")).toBeInTheDocument();
    expect(screen.getByText("Robinhood Chain")).toBeInTheDocument();
    expect(screen.getByText("Base")).toBeInTheDocument();
    expect(screen.getByText("No relaunch")).toBeInTheDocument();
    // No Solana anywhere on the ballot.
    expect(document.body.textContent?.toLowerCase()).not.toContain("solana");
  });

  it("shows the Not live yet marker and the NOT LIVE TODAY blurb on option 1", () => {
    useCurrentUserMock.mockReturnValue({ data: null });
    useProposalDetailMock.mockReturnValue({ data: { proposal: chainProposal(), chainResult: RESULT } });
    useCastVoteMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
    useChangeVoteMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });

    renderWithQuery(<ChainBallotCards proposalId="prop-chain-v4" proposal={chainProposal()} chainResult={RESULT} />);

    expect(screen.getByText("Not live yet")).toBeInTheDocument();
    expect(screen.getByText(/NOT LIVE TODAY/)).toBeInTheDocument();
  });

  it("casts a chain option when an authenticated wallet clicks a card", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({});
    useCurrentUserMock.mockReturnValue({ data: { address: "0xabc", votingPower: 10 } });
    useProposalDetailMock.mockReturnValue({
      data: { proposal: chainProposal(), chainResult: RESULT, myVote: null },
    });
    useCastVoteMock.mockReturnValue({ isPending: false, mutateAsync });
    useChangeVoteMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });

    renderWithQuery(<ChainBallotCards proposalId="prop-chain-v4" proposal={chainProposal()} chainResult={RESULT} />);
    await userEvent.click(screen.getByTestId("chain-option-ethereum"));

    expect(mutateAsync).toHaveBeenCalledWith("ethereum", expect.anything());
  });

  it("does not offer Select buttons to an unauthenticated visitor", () => {
    useCurrentUserMock.mockReturnValue({ data: null });
    useProposalDetailMock.mockReturnValue({ data: { proposal: chainProposal(), chainResult: RESULT } });
    useCastVoteMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });
    useChangeVoteMock.mockReturnValue({ isPending: false, mutateAsync: vi.fn() });

    renderWithQuery(<ChainBallotCards proposalId="prop-chain-v4" proposal={chainProposal()} chainResult={RESULT} />);
    expect(screen.queryByRole("button", { name: "Select" })).toBeNull();
    // The connect prompt is shown instead.
    expect(screen.getByText(/Connect to vote/)).toBeInTheDocument();
  });
});

describe("ChainBallotResults — tally, leading badge, quorum/fallback line", () => {
  it("renders per-option shares, the LEADING badge, and the fallback line", () => {
    useProposalDetailMock.mockReturnValue({ data: { proposal: chainProposal(), chainResult: RESULT } });

    renderWithQuery(
      <ChainBallotResults
        proposalId="prop-chain-v4"
        proposal={chainProposal()}
        chainResult={RESULT}
        totalPower={581_973_790}
      />,
    );

    expect(screen.getAllByText("Leading")).toHaveLength(1);
    expect(screen.getAllByText(/63\.1%/).length).toBeGreaterThan(0);
    expect(screen.getByTestId("chain-quorum-fallback-line")).toHaveTextContent(
      /consensus-fallback/,
    );
    expect(screen.getByTestId("chain-quorum-fallback-line")).toHaveTextContent(/25 unique wallets/);
    expect(screen.getByTestId("chain-ballot-verdict")).toHaveTextContent(/DogeOS/);
  });
});
