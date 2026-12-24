import { type NextRequest } from "next/server";

import { apiError, apiSuccess } from "@/lib/api-response";
import { db } from "@/lib/db";
import { getProposalById } from "@/lib/proposal-service";
import { requireAuth, UnauthorizedError } from "@/lib/auth";
import { lookupHolder } from "@/lib/snapshot";
import { quadraticPower, totalQuadraticPower } from "@/lib/voting-power";
import { checkRateLimit, userActionBucket } from "@/lib/rate-limit";
import { finalizeProposal } from "@/lib/proposal-finalize";
import { getOutgoingDelegation, effectiveStatus } from "@/lib/delegation";
import {
  ErrorCode,
  ProposalStatus,
  VoteChoice,
  type Delegation,
  type Vote,
} from "@/types";
import { parseChoiceForProposal } from "@/lib/vote-choice";
import type { ChainOption } from "@/lib/chain-ballot";

// P1-1: Per-user vote-cast rate limit (defense-in-depth against API abuse).
// Allows up to 10 vote attempts per 5 minutes per user.
const VOTE_RATE_LIMIT = { limit: 10, windowSeconds: 5 * 60 };

/**
 * Votes for a single proposal.
 *
 * POST /api/v1/proposals/[id]/votes   — cast a vote.
 * PUT  /api/v1/proposals/[id]/votes   — change an existing vote (while voting is open).
 *
 * Server-side invariants enforced:
 *  - proposal is ACTIVE and within [voting_start, voting_end]
 *  - one vote per (proposal, voter) — DB UNIQUE constraint is the hard guarantee
 *  - voting power recorded from the immutable snapshot at cast time
 *  - vote changes permitted at any time while the proposal is ACTIVE
 *
 * DELEGATION (v1): Delegation is informational / trackable. A voter with an
 * active outgoing delegation may still cast their OWN vote (an "override"),
 * and their vote is weighted by their OWN frozen snapshot balance — the
 * delegatee's power is NOT boosted. The delegation metadata is attached to
 * the response so the UI can surface "voted while delegating". See
 * GOVERNANCE_MECHANICS.md §11.
 */

interface VoteResponseData {
  vote: Vote;
  proposal: {
    votesFor: number;
    votesAgainst: number;
    votesAbstain: number;
  };
  /** The voter's outgoing delegation at cast time (informational). */
  delegation: {
    outgoing: Delegation | null;
    /** Whether the voter cast this vote despite an active delegation (override). */
    isOverride: boolean;
  };
}

async function loadContext(id: string, sessionAddress: string) {
  let proposal = await getProposalById(id);
  if (!proposal) {
    return { error: apiError(ErrorCode.PROPOSAL_NOT_FOUND, undefined, 404) } as const;
  }
  // P0-1: Lazy finalization — if the voting window has ended, finalize the
  // proposal before returning. This ensures that even without the cron job
  // running, users see the correct status (PASSED/FAILED/EXPIRED) immediately.
  if (proposal.status === ProposalStatus.ACTIVE && proposal.votingEndsAt) {
    const endMs = Date.parse(proposal.votingEndsAt);
    if (!Number.isNaN(endMs) && Date.now() > endMs) {
      await finalizeProposal(id);
      proposal = (await getProposalById(id)) ?? proposal;
    }
  }
  if (proposal.status !== ProposalStatus.ACTIVE) {
    return { error: apiError(ErrorCode.VOTING_CLOSED, undefined, 409) } as const;
  }
  // Admin pause: ballots are refused outright while the vote is paused.
  if (proposal.pausedAt) {
    return {
      error: apiError(ErrorCode.VOTING_PAUSED, "Voting is paused.", 409),
    } as const;
  }
  const now = Date.now();
  const startMs = proposal.votingStartsAt ? Date.parse(proposal.votingStartsAt) : null;
  const endMs = proposal.votingEndsAt ? Date.parse(proposal.votingEndsAt) : null;
  if (startMs && now < startMs) {
    return { error: apiError(ErrorCode.VOTING_CLOSED, "Voting has not started.", 409) } as const;
  }
  if (endMs && now > endMs) {
    return { error: apiError(ErrorCode.VOTING_CLOSED, "Voting has ended.", 409) } as const;
  }

  const holder = await lookupHolder(sessionAddress);
  if (!holder) {
    return { error: apiError(ErrorCode.NOT_IN_SNAPSHOT, undefined, 403) } as const;
  }
  return { proposal, endMs } as const;
}

function recalcCounts(rows: { choice: unknown; total: unknown }[]) {
  let votesFor = 0;
  let votesAgainst = 0;
  let votesAbstain = 0;
  for (const r of rows) {
    const total = Number(r.total ?? 0);
    if (r.choice === VoteChoice.FOR) votesFor = total;
    else if (r.choice === VoteChoice.AGAINST) votesAgainst = total;
    else if (r.choice === VoteChoice.ABSTAIN) votesAbstain = total;
  }
  return { votesFor, votesAgainst, votesAbstain };
}

/**
 * Chain-ballot (multi-option) tally writer.
 *
 * The proposals row keeps its three denormalized columns; for a multi-option
 * ballot there is no FOR/AGAINST/ABSTAIN split, so every ballot's power is
 * summed into `votes_abstain`-style total (powerVoted) and the per-option
 * breakdown lives on the votes rows (the detail route groups them live). We
 * store the total participating power in votes_for so turnout math
 * (votesFor + votesAgainst + votesAbstain) is unchanged everywhere, and
 * quorum_achieved is the share of the pinned denominator.
 */
async function recomputeChainTally(
  id: string,
  options: ChainOption[],
): Promise<{ votesFor: number; votesAgainst: number; votesAbstain: number; quorumAchieved: number }> {
  const tally = await db.execute({
    sql: "SELECT choice, SUM(voting_power) AS total FROM votes WHERE proposal_id = ? GROUP BY choice",
    args: [id],
  });
  let power = 0;
  const optionValues = new Set(options.map((o) => o.value));
  for (const r of tally.rows) {
    if (!optionValues.has(String(r.choice))) continue;
    power += Number(r.total ?? 0);
  }
  const quorumAchieved = await computeQuorumAchieved(power, 0, 0);
  await db.execute({
    sql: "UPDATE proposals SET votes_for = ?, votes_against = 0, votes_abstain = 0, quorum_achieved = ? WHERE id = ?",
    args: [power, quorumAchieved, id],
  });
  return { votesFor: power, votesAgainst: 0, votesAbstain: 0, quorumAchieved };
}

/**
 * Compute the quorum achievement percentage (C3.3): total voted power relative
 * to the total quadratic power of the snapshot. Reads power best-effort; falls
 * back to 0.
 */
async function computeQuorumAchieved(
  votesFor: number,
  votesAgainst: number,
  votesAbstain: number,
): Promise<number> {
  const totalVotesPower = votesFor + votesAgainst + votesAbstain;
  // Quadratic voting (v2): the denominator is total quadratic power, not raw
  // token supply — quorum is the share of sqrt-compressed power that voted.
  let totalPower = 0;
  try {
    totalPower = await totalQuadraticPower();
  } catch {
    totalPower = 0;
  }
  return totalPower > 0 ? (totalVotesPower / totalPower) * 100 : 0;
}

/** POST /api/v1/proposals/[id]/votes — cast a new vote. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let session;
  try {
    session = await requireAuth();
  } catch (err) {
    if (err instanceof UnauthorizedError) return apiError(err.code, undefined, err.statusCode);
    throw err;
  }
  const { id } = await params;
  const voterAddress = session.sub.toLowerCase();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(ErrorCode.MISSING_FIELDS, "Invalid JSON body.", 400);
  }
  const rawChoice = (body as Record<string, unknown> | null)?.choice;

  // P1-1: Per-user vote-cast rate limit (fail-closed in production).
  const voteRl = await checkRateLimit(
    userActionBucket("vote", voterAddress),
    VOTE_RATE_LIMIT.limit,
    VOTE_RATE_LIMIT.windowSeconds,
    true, // failClosed: protect governance integrity
  );
  if (!voteRl.allowed) {
    return apiError(
      ErrorCode.RATE_LIMITED,
      "Too many vote attempts. Please slow down.",
      429,
    );
  }

  const ctx = await loadContext(id, voterAddress);
  if ("error" in ctx) return ctx.error;

  // Validate the choice against THIS proposal's ballot: legacy ballots take
  // FOR/AGAINST/ABSTAIN; a multi-option chain ballot (ballot v4) takes only
  // one of its own option values.
  const parsed = parseChoiceForProposal(ctx.proposal, rawChoice);
  if (!parsed.ok) {
    return apiError(ErrorCode.INVALID_CHOICE, parsed.message, 400);
  }
  const choice = parsed.data.choice;

  // CRITICAL: Recompute voting power from the immutable snapshot at cast time.
  // Do NOT use session.votingPower (stale from JWT) — must reflect current snapshot.
  const holder = await lookupHolder(voterAddress);
  if (!holder) {
    return apiError(ErrorCode.NOT_IN_SNAPSHOT, "Voter not found in snapshot", 403);
  }
  const votingPower = quadraticPower(holder.balanceRaw);

  // Check for an existing vote first (the DB UNIQUE constraint is the backstop).
  const existing = await db.execute({
    sql: "SELECT id FROM votes WHERE proposal_id = ? AND voter_address = ?",
    args: [id, voterAddress],
  });
  if (existing.rows.length > 0) {
    return apiError(ErrorCode.ALREADY_VOTED, undefined, 409);
  }

  let voteId: string;
  try {
    const insert = await db.execute({
      sql:
        "INSERT INTO votes (proposal_id, voter_address, choice, voting_power) VALUES (?, ?, ?, ?) " +
        "RETURNING id, created_at",
      args: [id, voterAddress, choice, votingPower],
    });
    voteId = insert.rows[0]!.id as string;
  } catch {
    // UNIQUE constraint caught a race — treat as already voted.
    return apiError(ErrorCode.ALREADY_VOTED, undefined, 409);
  }

  // Recompute denormalized tallies + quorum achievement on the proposal (C3.3).
  // A multi-option chain ballot has no FOR/AGAINST/ABSTAIN split: total
  // participating power is denormalized and the per-option breakdown is read
  // live from the votes rows.
  let counts: { votesFor: number; votesAgainst: number; votesAbstain: number };
  if (parsed.data.chainOptions) {
    counts = await recomputeChainTally(id, parsed.data.chainOptions);
  } else {
    const tally = await db.execute({
      sql: "SELECT choice, SUM(voting_power) AS total FROM votes WHERE proposal_id = ? GROUP BY choice",
      args: [id],
    });
    counts = recalcCounts(tally.rows as unknown as { choice: unknown; total: unknown }[]);
    const quorumAchieved = await computeQuorumAchieved(
      counts.votesFor,
      counts.votesAgainst,
      counts.votesAbstain,
    );
    await db.execute({
      sql: "UPDATE proposals SET votes_for = ?, votes_against = ?, votes_abstain = ?, quorum_achieved = ? WHERE id = ?",
      args: [counts.votesFor, counts.votesAgainst, counts.votesAbstain, quorumAchieved, id],
    });
  }

  const vote: Vote = {
    id: voteId,
    proposalId: id,
    voterAddress,
    choice: choice as VoteChoice,
    votingPower,
    createdAt: new Date().toISOString(),
    txHash: null,
  };

  const outgoing = await getOutgoingDelegation(voterAddress);
  const isOverride = outgoing !== null && effectiveStatus(outgoing) === "active";

  const data: VoteResponseData = {
    vote,
    proposal: counts,
    delegation: { outgoing, isOverride },
  };
  return apiSuccess<VoteResponseData>(data, undefined, 201);
}

/** PUT /api/v1/proposals/[id]/votes — change an existing vote (while voting is open). */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let session;
  try {
    session = await requireAuth();
  } catch (err) {
    if (err instanceof UnauthorizedError) return apiError(err.code, undefined, err.statusCode);
    throw err;
  }
  const { id } = await params;
  const voterAddress = session.sub.toLowerCase();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(ErrorCode.MISSING_FIELDS, "Invalid JSON body.", 400);
  }
  const rawChoice = (body as Record<string, unknown> | null)?.choice;

  const ctx = await loadContext(id, voterAddress);
  if ("error" in ctx) return ctx.error;

  const parsed = parseChoiceForProposal(ctx.proposal, rawChoice);
  if (!parsed.ok) {
    return apiError(ErrorCode.INVALID_CHOICE, parsed.message, 400);
  }
  const choice = parsed.data.choice;

  // H-01: Rate limit vote changes to prevent abuse
  const voteRl = await checkRateLimit(
    userActionBucket("vote-change", voterAddress),
    VOTE_RATE_LIMIT.limit,
    VOTE_RATE_LIMIT.windowSeconds,
    true, // failClosed: protect governance integrity
  );
  if (!voteRl.allowed) {
    return apiError(
      ErrorCode.RATE_LIMITED,
      "Too many vote changes. Please slow down.",
      429,
    );
  }

  const existing = await db.execute({
    sql: "SELECT id, created_at FROM votes WHERE proposal_id = ? AND voter_address = ?",
    args: [id, voterAddress],
  });
  if (existing.rows.length === 0) {
    return apiError(ErrorCode.ALREADY_VOTED, "No existing vote to change.", 409);
  }
  const voteId = existing.rows[0]!.id as string;

  // CRITICAL: Recompute voting power from snapshot at vote-change time.
  // Do NOT use session.votingPower (stale from JWT).
  const holder = await lookupHolder(voterAddress);
  if (!holder) {
    return apiError(ErrorCode.NOT_IN_SNAPSHOT, "Voter not found in snapshot", 403);
  }
  const votingPower = quadraticPower(holder.balanceRaw);

  await db.execute({
    sql: "UPDATE votes SET choice = ?, voting_power = ? WHERE id = ?",
    args: [choice, votingPower, voteId],
  });

  let counts: { votesFor: number; votesAgainst: number; votesAbstain: number };
  if (parsed.data.chainOptions) {
    counts = await recomputeChainTally(id, parsed.data.chainOptions);
  } else {
    const tally = await db.execute({
      sql: "SELECT choice, SUM(voting_power) AS total FROM votes WHERE proposal_id = ? GROUP BY choice",
      args: [id],
    });
    counts = recalcCounts(tally.rows as unknown as { choice: unknown; total: unknown }[]);
    const quorumAchieved = await computeQuorumAchieved(
      counts.votesFor,
      counts.votesAgainst,
      counts.votesAbstain,
    );
    await db.execute({
      sql: "UPDATE proposals SET votes_for = ?, votes_against = ?, votes_abstain = ?, quorum_achieved = ? WHERE id = ?",
      args: [counts.votesFor, counts.votesAgainst, counts.votesAbstain, quorumAchieved, id],
    });
  }

  const vote: Vote = {
    id: voteId,
    proposalId: id,
    voterAddress,
    choice: choice as VoteChoice,
    votingPower,
    createdAt: existing.rows[0]!.created_at as string,
    txHash: null,
  };

  const outgoing = await getOutgoingDelegation(voterAddress);
  const isOverride = outgoing !== null && effectiveStatus(outgoing) === "active";

  const data: VoteResponseData = {
    vote,
    proposal: counts,
    delegation: { outgoing, isOverride },
  };
  return apiSuccess<VoteResponseData>(data);
}
