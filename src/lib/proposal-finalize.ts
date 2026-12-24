import { db } from "@/lib/db";
import { getProposalById } from "@/lib/proposal-service";
import { totalQuadraticPower } from "@/lib/voting-power";
import { notifyVoteResult } from "@/lib/notifications";
import {
  getChainOptions,
  tallyChainBallot,
  type ChainBallotResult,
  type ChainOption,
} from "@/lib/chain-ballot";
import {
  ProposalStatus,
  type Proposal,
} from "@/types";

/**
 * Proposal finalization service.
 *
 * Handles the transition of proposals from ACTIVE → terminal states
 * (PASSED / FAILED / EXPIRED) when their voting window closes.
 *
 * Enforces:
 *   - Quorum: (totalFor + totalAgainst + totalAbstain) / total quadratic power (Σ√balance) × 100 ≥ quorumRequired
 *   - Simple majority (Treasury, Guideline, General): totalFor > totalAgainst
 *   - Supermajority (Chain Selection, Tokenomics Change, Technical):
 *     totalFor / (totalFor + totalAgainst) ≥ 0.60
 *
 * If quorum is not met → EXPIRED.
 * If quorum is met but threshold is not met → FAILED.
 * If quorum and threshold are met → PASSED.
 *
 * This service is called from:
 *   1. The cron endpoint (POST /api/v1/cron/finalize) — batch sweeps expired proposals.
 *   2. Lazily from GET /api/v1/proposals/[id] — when a single proposal is viewed
 *      after its voting window has ended but hasn't been finalized yet.
 */

/** Proposal types that require a 60% supermajority to pass. */
const SUPERMAJORITY_TYPES = new Set([
  "CHAIN_SELECTION",
  "TOKENOMICS_CHANGE",
  "TECHNICAL",
]);

/** Supermajority threshold: FOR must be ≥ this fraction of (FOR + AGAINST). */
const SUPERMAJORITY_FRACTION = 0.60;

export interface FinalizeResult {
  proposalId: string;
  previousStatus: ProposalStatus;
  newStatus: ProposalStatus;
  reason: string;
  quorumAchieved: number;
  quorumRequired: number;
  passed: boolean;
  /** Present for a multi-option chain ballot: the option tallies + winner. */
  chainResult?: ChainBallotResult;
}

/**
 * Finalize a multi-option CHAIN_SELECTION ballot (ballot v4, 2026-12-24).
 *
 * Quorum is the share of the pinned snapshot quadratic power that voted
 * (exactly like a FOR/AGAINST ballot). The outcome is the option with the most
 * quadratic power:
 *   - quorum met + a winner  → PASSED (the winning option is the result)
 *   - quorum met, no ballots → FAILED (nothing to adopt)
 *   - quorum missed          → EXPIRED (the /adopt-consensus fallback flow,
 *                              with its 24h cooling-off + unique-voter floor,
 *                              decides whether the most-voted option stands)
 *
 * Stats written alongside: quorum_achieved (turnout %) and the denormalized
 * total participating power in votes_for (votes_against/votes_abstain = 0).
 * The per-option breakdown is NOT denormalized — it is read live from the
 * votes rows by the detail route and the UI.
 */
async function finalizeChainBallot(
  proposal: Proposal,
  options: ChainOption[],
): Promise<FinalizeResult | null> {
  const proposalId = proposal.id;
  const rowRes = await db.execute({
    sql: "SELECT choice, SUM(voting_power) AS total, COUNT(*) AS voters FROM votes WHERE proposal_id = ? GROUP BY choice",
    args: [proposalId],
  });
  const rows = rowRes.rows.map((r) => ({
    choice: String(r.choice),
    total: Number(r.total ?? 0),
    voters: Number(r.voters ?? 0),
  }));

  // Quorum denominator: the value PINNED at vote open, live artifact fallback
  // for unpinned legacy rows (same rule as a FOR/AGAINST ballot).
  let totalPower = 0;
  const pinnedTotalPower =
    typeof proposal.totalQuadraticPower === "number" && proposal.totalQuadraticPower > 0
      ? proposal.totalQuadraticPower
      : null;
  if (pinnedTotalPower !== null) {
    totalPower = pinnedTotalPower;
  } else {
    try {
      totalPower = await totalQuadraticPower();
    } catch {
      totalPower = 0;
    }
  }

  const chainResult = tallyChainBallot(options, rows, totalPower, proposal.quorumRequired);
  const quorumAchieved = chainResult.turnoutPercent;
  const quorumMet = chainResult.quorumMet;

  let newStatus: ProposalStatus;
  let reason: string;
  if (!quorumMet) {
    newStatus = ProposalStatus.EXPIRED;
    reason = chainResult.winner
      ? `Quorum not met: ${quorumAchieved.toFixed(2)}% of ${proposal.quorumRequired}% required. Most-voted option: ${chainResult.winner.label} (${chainResult.fallback.winShare.toFixed(1)}%).`
      : `Quorum not met: ${quorumAchieved.toFixed(2)}% of ${proposal.quorumRequired}% required. No ballots cast.`;
  } else if (chainResult.winner) {
    newStatus = ProposalStatus.PASSED;
    reason = `Passed: ${chainResult.winner.label} won with ${chainResult.fallback.winShare.toFixed(1)}% of voting power (${chainResult.uniqueVoters} unique voters, ${quorumAchieved.toFixed(2)}% turnout).`;
  } else {
    newStatus = ProposalStatus.FAILED;
    reason = "Quorum met but no ballots were cast — no option to adopt.";
  }

  await db.execute({
    sql: "UPDATE proposals SET status = ?, quorum_achieved = ?, votes_for = ?, votes_against = 0, votes_abstain = 0, updated_at = datetime('now') WHERE id = ?",
    args: [newStatus, quorumAchieved, chainResult.totalPower, proposalId],
  });

  const result: FinalizeResult = {
    proposalId,
    previousStatus: ProposalStatus.ACTIVE,
    newStatus,
    reason,
    quorumAchieved,
    quorumRequired: proposal.quorumRequired,
    passed: newStatus === ProposalStatus.PASSED,
    chainResult,
  };

  void notifyVoteResult(proposalId).catch((err) =>
    console.error("[finalize] notifyVoteResult error:", err),
  );

  return result;
}

/**
 * Finalize a single proposal if its voting window has elapsed.
 *
 * Returns the result of finalization, or null if the proposal is not
 * in a finalizable state (not ACTIVE, or voting window still open).
 */
export async function finalizeProposal(
  proposalId: string,
): Promise<FinalizeResult | null> {
  const proposal = await getProposalById(proposalId);
  if (!proposal) return null;
  if (proposal.status !== ProposalStatus.ACTIVE) return null;
  // Admin pause: a paused proposal never finalizes — not from the cron sweep,
  // not from lazy finalize — until an admin resumes it (which shifts the
  // voting end forward by the pause duration).
  if (proposal.pausedAt) return null;

  // Check if voting window has ended.
  if (!proposal.votingEndsAt) return null;
  const endMs = Date.parse(proposal.votingEndsAt);
  if (Number.isNaN(endMs)) return null;
  if (Date.now() < endMs) return null; // still active

  // ── Multi-option chain ballot (ballot v4, 2026-12-24) ────────────────
  // A CHAIN_SELECTION proposal with an `options` roster is an election, not a
  // FOR/AGAINST question: the winner is the option with the most quadratic
  // power. Quorum is the same 5% headline share of the pinned denominator; the
  // published consensus fallback (unique-voter floor 25) decides what stands
  // when quorum is missed. Status: PASSED when quorum is met (a winner exists),
  // EXPIRED when quorum is missed — the fallback adoption then runs through
  // /adopt-consensus exactly like Wave 1, never auto-adopted by the finalizer.
  const chainOptions = getChainOptions(proposal);
  if (chainOptions) {
    return finalizeChainBallot(proposal, chainOptions);
  }

  // Compute tallies from the votes table.
  const tally = await db.execute({
    sql: "SELECT choice, SUM(voting_power) AS total FROM votes WHERE proposal_id = ? GROUP BY choice",
    args: [proposalId],
  });

  let votesFor = 0;
  let votesAgainst = 0;
  let votesAbstain = 0;
  for (const row of tally.rows) {
    const total = Number(row.total ?? 0);
    if (row.choice === "FOR") votesFor = total;
    else if (row.choice === "AGAINST") votesAgainst = total;
    else if (row.choice === "ABSTAIN") votesAbstain = total;
  }

  // Compute quorum achieved.
  const totalVotedPower = votesFor + votesAgainst + votesAbstain;
  // Quadratic voting (v2): quorum is the share of total quadratic power that
  // voted, not of raw token supply.
  //
  // DENOMINATOR PINNING (card t_fcd1f74f): the denominator is whatever the
  // artifact was AT VOTE OPEN, stored on the row by the approve route. An
  // artifact regeneration mid-window must never retroactively move this
  // vote's quorum bar (the Wave 1 incident: ~215M at open, 582M at finalize
  // turned a 5.14% pass into a 1.90% miss). Only unpinned legacy rows fall
  // back to the live artifact.
  let totalPower = 0;
  const pinnedTotalPower =
    typeof proposal.totalQuadraticPower === "number" &&
    proposal.totalQuadraticPower > 0
      ? proposal.totalQuadraticPower
      : null;
  if (pinnedTotalPower !== null) {
    totalPower = pinnedTotalPower;
  } else {
    try {
      totalPower = await totalQuadraticPower();
    } catch {
      totalPower = 0;
    }
  }
  const quorumAchieved = totalPower > 0
    ? (totalVotedPower / totalPower) * 100
    : 0;

  const quorumMet = quorumAchieved >= proposal.quorumRequired;

  // Determine pass/fail based on type.
  let thresholdMet = false;
  let reason: string;

  if (!quorumMet) {
    // Quorum not met → EXPIRED.
    await db.execute({
      sql: "UPDATE proposals SET status = ?, quorum_achieved = ?, votes_for = ?, votes_against = ?, votes_abstain = ?, updated_at = datetime('now') WHERE id = ?",
      args: [ProposalStatus.EXPIRED, quorumAchieved, votesFor, votesAgainst, votesAbstain, proposalId],
    });
    reason = `Quorum not met: ${quorumAchieved.toFixed(2)}% of ${proposal.quorumRequired}% required.`;
    const result: FinalizeResult = {
      proposalId,
      previousStatus: ProposalStatus.ACTIVE,
      newStatus: ProposalStatus.EXPIRED,
      reason,
      quorumAchieved,
      quorumRequired: proposal.quorumRequired,
      passed: false,
    };
    void notifyVoteResult(proposalId).catch((err) =>
      console.error("[finalize] notifyVoteResult error:", err),
    );
    return result;
  }

  if (SUPERMAJORITY_TYPES.has(proposal.type)) {
    // Supermajority: FOR / (FOR + AGAINST) ≥ 0.60
    const decisivePower = votesFor + votesAgainst;
    thresholdMet = decisivePower > 0 && (votesFor / decisivePower) >= SUPERMAJORITY_FRACTION;
    reason = thresholdMet
      ? `Passed: ${((votesFor / decisivePower) * 100).toFixed(1)}% FOR (supermajority ≥60% required).`
      : `Failed: ${((votesFor / decisivePower) * 100).toFixed(1)}% FOR (supermajority ≥60% required).`;
  } else {
    // Simple majority: FOR > AGAINST.
    thresholdMet = votesFor > votesAgainst;
    reason = thresholdMet
      ? `Passed: simple majority (${votesFor} FOR vs ${votesAgainst} AGAINST).`
      : `Failed: simple majority not reached (${votesFor} FOR vs ${votesAgainst} AGAINST).`;
  }

  const newStatus = thresholdMet ? ProposalStatus.PASSED : ProposalStatus.FAILED;

  await db.execute({
    sql: "UPDATE proposals SET status = ?, quorum_achieved = ?, votes_for = ?, votes_against = ?, votes_abstain = ?, updated_at = datetime('now') WHERE id = ?",
    args: [newStatus, quorumAchieved, votesFor, votesAgainst, votesAbstain, proposalId],
  });

  const result: FinalizeResult = {
    proposalId,
    previousStatus: ProposalStatus.ACTIVE,
    newStatus,
    reason,
    quorumAchieved,
    quorumRequired: proposal.quorumRequired,
    passed: thresholdMet,
  };

  void notifyVoteResult(proposalId).catch((err) =>
    console.error("[finalize] notifyVoteResult error:", err),
  );

  return result;
}

/**
 * Sweep all ACTIVE proposals whose voting window has ended and finalize them.
 * Called by the cron endpoint.
 *
 * Returns the list of finalized proposals.
 */
export async function finalizeExpiredProposals(): Promise<FinalizeResult[]> {
  // Find all ACTIVE proposals past their voting end time.
  const res = await db.execute({
    sql: "SELECT id FROM proposals WHERE status = 'ACTIVE' AND voting_ends_at IS NOT NULL AND voting_ends_at < datetime('now')",
    args: [],
  });

  const results: FinalizeResult[] = [];
  for (const row of res.rows) {
    const id = row.id as string;
    try {
      const result = await finalizeProposal(id);
      if (result) results.push(result);
    } catch (err) {
      console.error(`[finalize] Error finalizing proposal ${id}:`, err);
    }
  }

  if (results.length > 0) {
    console.log(`[finalize] Finalized ${results.length} proposal(s):`,
      results.map((r) => `${r.proposalId} → ${r.newStatus}`),
    );
  }

  return results;
}
