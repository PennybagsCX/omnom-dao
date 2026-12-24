import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * finalizeProposal — multi-option CHAIN_SELECTION ballot (ballot v4).
 *
 * Pins: the winner is the option with the most quadratic power; quorum is the
 * same 5% share of the pinned denominator; quorum missed → EXPIRED (the
 * /adopt-consensus fallback flow decides what stands); quorum met → PASSED.
 */
const hoisted = vi.hoisted(() => ({
  execute: vi.fn(),
  getProposalById: vi.fn(),
  notifyVoteResult: vi.fn(),
  totalQuadraticPower: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { execute: hoisted.execute } }));
vi.mock("@/lib/proposal-service", () => ({ getProposalById: hoisted.getProposalById }));
vi.mock("@/lib/notifications", () => ({ notifyVoteResult: hoisted.notifyVoteResult }));
vi.mock("@/lib/voting-power", () => ({
  totalQuadraticPower: hoisted.totalQuadraticPower,
}));

const OPTIONS = [
  { value: "dogeos", order: 1, label: "DogeOS, not live yet: vote to wait for DogeOS mainnet", live: false, blurb: "NOT LIVE TODAY" },
  { value: "ethereum", order: 2, label: "Ethereum mainnet", live: true, blurb: "Live now." },
  { value: "robinhood", order: 3, label: "Robinhood Chain", live: true, blurb: "Live now." },
  { value: "base", order: 4, label: "Base", live: true, blurb: "Live now." },
  { value: "no-relaunch", order: 5, label: "No relaunch", live: true, blurb: "Status quo." },
];

function chainProposal(overrides: Record<string, unknown> = {}) {
  return {
    id: "prop-chain-f1",
    title: "Which chain should $OMNOM relaunch on?",
    type: "CHAIN_SELECTION",
    status: "ACTIVE",
    authorAddress: "0xabc",
    createdAt: "2026-06-01T00:00:00.000Z",
    votingStartsAt: "2026-06-01T00:00:00.000Z",
    votingEndsAt: new Date(Date.now() - 60_000).toISOString(),
    quorumRequired: 5,
    quorumAchieved: null,
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    totalQuadraticPower: 100_000,
    metadata: { type: "CHAIN_SELECTION", options: OPTIONS, links: [], tags: [] },
    ...overrides,
  };
}

function stubVotes(rows: Array<{ choice: string; total: number; voters: number }>) {
  hoisted.execute.mockImplementation(async (stmt: { sql: string }) => {
    if (stmt.sql.includes("FROM votes WHERE proposal_id")) {
      return { rows, columns: [], rowsAffected: 0, lastInsertRowid: undefined };
    }
    if (stmt.sql.startsWith("UPDATE proposals")) {
      return { rows: [], columns: [], rowsAffected: 1, lastInsertRowid: 1n };
    }
    return { rows: [], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.getProposalById.mockResolvedValue(chainProposal());
  hoisted.notifyVoteResult.mockResolvedValue(undefined);
  hoisted.totalQuadraticPower.mockResolvedValue(100_000);
});

describe("finalizeProposal — CHAIN_SELECTION multi-option ballot", () => {
  it("passes the most-voted option when quorum is met", async () => {
    stubVotes([
      { choice: "dogeos", total: 4000, voters: 30 },
      { choice: "ethereum", total: 2000, voters: 10 },
      { choice: "base", total: 500, voters: 5 },
    ]);
    const { finalizeProposal } = await import("@/lib/proposal-finalize");
    const res = await finalizeProposal("prop-chain-f1");
    expect(res?.newStatus).toBe("PASSED");
    expect(res?.passed).toBe(true);
    expect(res?.chainResult?.winner?.value).toBe("dogeos");
    expect(res?.quorumAchieved).toBeCloseTo(6.5, 5); // 6500/100000

    const update = hoisted.execute.mock.calls.find(
      (c: unknown[]) => typeof (c[0] as { sql?: string }).sql === "string" && (c[0] as { sql: string }).sql.startsWith("UPDATE proposals"),
    )!;
    expect((update[0] as { args: unknown[] }).args[0]).toBe("PASSED");
  });

  it("expires (quorum missed) when turnout is below the bar — the fallback flow decides what stands", async () => {
    stubVotes([
      { choice: "ethereum", total: 1000, voters: 30 },
      { choice: "dogeos", total: 500, voters: 5 },
    ]);
    const { finalizeProposal } = await import("@/lib/proposal-finalize");
    const res = await finalizeProposal("prop-chain-f1");
    expect(res?.newStatus).toBe("EXPIRED");
    expect(res?.passed).toBe(false);
    expect(res?.chainResult?.winner?.value).toBe("ethereum");
    expect(res?.reason).toContain("Quorum not met");
    expect(res?.reason).toContain("Ethereum mainnet");
  });

  it("expires when no ballots were cast at all (no mandate, no winner)", async () => {
    stubVotes([]);
    const { finalizeProposal } = await import("@/lib/proposal-finalize");
    const res = await finalizeProposal("prop-chain-f1");
    expect(res?.newStatus).toBe("EXPIRED");
    expect(res?.chainResult?.winner).toBeNull();
    expect(res?.reason).toContain("No ballots cast");
  });

  it("uses the PINNED denominator, not the live artifact", async () => {
    stubVotes([{ choice: "base", total: 5000, voters: 26 }]);
    hoisted.totalQuadraticPower.mockResolvedValue(9_999_999); // must NOT be used
    const { finalizeProposal } = await import("@/lib/proposal-finalize");
    const res = await finalizeProposal("prop-chain-f1");
    expect(res?.quorumAchieved).toBeCloseTo(5, 5); // 5000/100000 pinned
    expect(res?.newStatus).toBe("PASSED");
  });

  it("does not finalize a chain ballot whose window is still open", async () => {
    hoisted.getProposalById.mockResolvedValue(
      chainProposal({ votingEndsAt: new Date(Date.now() + 86_400_000).toISOString() }),
    );
    const { finalizeProposal } = await import("@/lib/proposal-finalize");
    const res = await finalizeProposal("prop-chain-f1");
    expect(res).toBeNull();
  });
});
