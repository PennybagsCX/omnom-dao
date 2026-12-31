import { type NextRequest } from "next/server";

import { apiError, apiInternalError, apiSuccess } from "@/lib/api-response";
import { db } from "@/lib/db";
import { getProposalById } from "@/lib/proposal-service";
import { getSessionAddress, requireAuth, UnauthorizedError } from "@/lib/auth";
import { sanitizeContent } from "@/lib/sanitize";
import { lookupHolderClasses } from "@/lib/snapshot";
import { finalizeProposal } from "@/lib/proposal-finalize";
import { tallyProposalByHolderClass } from "@/lib/proposal-service";
import { totalQuadraticPower, pinnedOrLiveDenominator } from "@/lib/voting-power";
import type { ProposalClassTally } from "@/lib/proposal-service";
import {
  getChainOptions,
  tallyChainBallot,
  type ChainBallotResult,
} from "@/lib/chain-ballot";
import { z } from "zod";
import {
  emptyEmojiCounts,
  EMOJI_KEYS,
  type EmojiKey,
  type EmojiReactionCounts,
} from "@/lib/emoji-reactions";
import {
  ErrorCode,
  ProposalStatus,
  VoteChoice,
  type Proposal,
  type ProposalComment,
} from "@/types";

/**
 * GET    /api/v1/proposals/[id]          — proposal detail + tallies + comments.
 * PATCH  /api/v1/proposals/[id]          — edit (draft/pending_review only, author only).
 */

interface VoteResultData {
  totalFor: number;
  totalAgainst: number;
  totalAbstain: number;
}

interface MyVoteData {
  choice: VoteChoice;
  votingPower: number;
  votedAt: string;
}

interface ProposalDetailData {
  proposal: Proposal;
  votes: VoteResultData;
  voterCount: number;
  comments: ProposalComment[];
  myVote: MyVoteData | null;
  /** Per-holder-class turnout (7 rows, zeroed when no ballots). Empty for
   * proposals that never opened a voting window. */
  classTallies: ProposalClassTally[];
  /** Total quadratic power (Σ√balance) — the quorum denominator the client
   * needs to render turnout percentages. */
  totalPower: number;
  /** Multi-option chain ballot tallies + winner (ballot v4). Null for a
   * FOR/AGAINST/ABSTAIN ballot. */
  chainResult: ChainBallotResult | null;
}

/** GET /api/v1/proposals/[id] — public. */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  try {
    let proposal = await getProposalById(id);
    if (!proposal) {
      return apiError(ErrorCode.PROPOSAL_NOT_FOUND, undefined, 404);
    }

    // P0-1: Lazy finalization — if voting window has ended, finalize before serving.
    if (proposal.status === ProposalStatus.ACTIVE && proposal.votingEndsAt) {
      const endMs = Date.parse(proposal.votingEndsAt);
      if (!Number.isNaN(endMs) && Date.now() > endMs) {
        await finalizeProposal(id);
        proposal = (await getProposalById(id)) ?? proposal;
      }
    }

    const voteRes = await db.execute({
      sql: "SELECT choice, SUM(voting_power) AS total FROM votes WHERE proposal_id = ? GROUP BY choice",
      args: [id],
    });
    // Per-option voters (one extra COUNT query; mock-db supports COUNT(*) GROUP BY).
    const votersByChoice = new Map<string, number>();
    let totalFor = 0;
    let totalAgainst = 0;
    let totalAbstain = 0;
    let voterCount = 0;
    for (const row of voteRes.rows) {
      const total = Number(row.total ?? 0);
      votersByChoice.set(String(row.choice), 0);
      voterCount += 1; // each choice group represents >=1 vote; refined below
      if (row.choice === VoteChoice.FOR) totalFor = total;
      else if (row.choice === VoteChoice.AGAINST) totalAgainst = total;
      else if (row.choice === VoteChoice.ABSTAIN) totalAbstain = total;
    }

    // Multi-option chain ballot (ballot v4): tally options from the votes rows.
    const chainOptions = getChainOptions(proposal);
    let chainResult: ChainBallotResult | null = null;
    if (chainOptions) {
      const perChoice = await db.execute({
        sql: "SELECT choice, COUNT(*) AS voters FROM votes WHERE proposal_id = ? GROUP BY choice",
        args: [id],
      });
      for (const row of perChoice.rows) {
        votersByChoice.set(String(row.choice), Number(row.voters ?? 0));
      }
      let totalPowerForQuorum = 0;
      try {
        totalPowerForQuorum = pinnedOrLiveDenominator(proposal, await totalQuadraticPower());
      } catch {
        totalPowerForQuorum = 0;
      }
      chainResult = tallyChainBallot(
        chainOptions,
        voteRes.rows.map((r) => ({
          choice: String(r.choice),
          total: Number(r.total ?? 0),
          voters: votersByChoice.get(String(r.choice)) ?? 0,
        })),
        totalPowerForQuorum,
        proposal.quorumRequired,
      );
    }

    const countRes = await db.execute({
      sql: "SELECT COUNT(*) AS cnt FROM votes WHERE proposal_id = ?",
      args: [id],
    });
    voterCount = Number(countRes.rows[0]?.cnt ?? 0);

    // Live quorum for ACTIVE proposals: the denormalized quorum_achieved stays
    // NULL until the first ballot, which the detail page renders as "0.00% / N%".
    // Compute from the tallies + snapshot denominator (mirrors the /vote page);
    // on any failure keep the stored value. Closed proposals keep the stored value.
    //
    // A chain ballot has no FOR/AGAINST/ABSTAIN rows (votes.choice holds the
    // option value), so the legacy sum is always 0 — the live quorum must come
    // from the chain tally's own turnout instead.
    if (proposal.status === ProposalStatus.ACTIVE) {
      try {
        if (chainResult) {
          proposal.quorumAchieved = chainResult.turnoutPercent;
        } else {
          const totalPower = await totalQuadraticPower();
          if (totalPower > 0) {
            const votedPower = totalFor + totalAgainst + totalAbstain;
            proposal.quorumAchieved = (votedPower / totalPower) * 100;
          }
        }
      } catch (err) {
        console.error("[api/proposals/[id]] live quorum compute failed:", err);
      }
    }

    const commentsRes = await db.execute({
      sql:
        "SELECT id, author_address, content, created_at, parent_id, deleted_at " +
        "FROM comments WHERE proposal_id = ? ORDER BY created_at ASC",
      args: [id],
    });
    // Batch-resolve commenters' holder classes for inline badges.
    const commentClasses = await lookupHolderClasses(
      commentsRes.rows.map((r) => r.author_address as string),
    );

    // Batch-fetch reaction counts (upvotes / downvotes) for every comment on this
    // proposal. The pattern mirrors `/comments` so reaction toggles can update
    // counts in O(1) extra queries regardless of how many comments exist.
    const commentIds = commentsRes.rows.map((r) => r.id as string);
    const reactionMap = new Map<string, { up: number; down: number }>();
    if (commentIds.length > 0) {
      const placeholders = commentIds.map(() => "?").join(",");
      const upRes = await db.execute({
        sql: `SELECT comment_id, COUNT(*) as cnt FROM comment_reactions WHERE comment_id IN (${placeholders}) AND type = 'up' GROUP BY comment_id`,
        args: commentIds,
      });
      const downRes = await db.execute({
        sql: `SELECT comment_id, COUNT(*) as cnt FROM comment_reactions WHERE comment_id IN (${placeholders}) AND type = 'down' GROUP BY comment_id`,
        args: commentIds,
      });
      for (const r of upRes.rows) {
        reactionMap.set(r.comment_id as string, {
          up: Number(r.cnt),
          down: reactionMap.get(r.comment_id as string)?.down ?? 0,
        });
      }
      for (const r of downRes.rows) {
        const prev = reactionMap.get(r.comment_id as string);
        reactionMap.set(r.comment_id as string, {
          up: prev?.up ?? 0,
          down: Number(r.cnt),
        });
      }
    }

    // Hydrate the current user's reaction so the UI can render the active
    // arrow state without a follow-up request. Auth is optional here; on miss
    // the map stays empty and every comment reports `myReaction: null`.
    const myReactions = new Map<string, string>();
    const sessionAddrForReactions = await getSessionAddress();
    if (sessionAddrForReactions && commentIds.length > 0) {
      const placeholders = commentIds.map(() => "?").join(",");
      const myRes = await db.execute({
        sql: `SELECT comment_id, type FROM comment_reactions WHERE comment_id IN (${placeholders}) AND user_address = ?`,
        args: [...commentIds, sessionAddrForReactions.toLowerCase()],
      });
      for (const r of myRes.rows) {
        myReactions.set(r.comment_id as string, r.type as string);
      }
    }

    // Emoji reaction hydration (proposal-level + per-comment). Same pattern as
    // arrows above: batch-fetch counts grouped by emoji, then the current
    // user's single reaction per comment / proposal.
    const emojiMap = new Map<string, EmojiReactionCounts>();
    const proposalEmojiCounts: EmojiReactionCounts = emptyEmojiCounts();
    if (commentIds.length > 0) {
      const placeholders = commentIds.map(() => "?").join(",");
      const emojiRes = await db.execute({
        sql: `SELECT comment_id, emoji, COUNT(*) AS cnt FROM comment_emoji_reactions WHERE comment_id IN (${placeholders}) GROUP BY comment_id, emoji`,
        args: commentIds,
      });
      for (const r of emojiRes.rows) {
        const cid = r.comment_id as string;
        const counts = emojiMap.get(cid) ?? emptyEmojiCounts();
        const key = r.emoji as EmojiKey;
        if (EMOJI_KEYS.includes(key)) {
          counts[key] = Number(r.cnt);
          emojiMap.set(cid, counts);
        }
      }
    }
    const proposalEmojiRes = await db.execute({
      sql: "SELECT emoji, COUNT(*) AS cnt FROM proposal_emoji_reactions WHERE proposal_id = ? GROUP BY emoji",
      args: [id],
    });
    for (const r of proposalEmojiRes.rows) {
      const key = r.emoji as EmojiKey;
      if (EMOJI_KEYS.includes(key)) proposalEmojiCounts[key] = Number(r.cnt);
    }

    const myCommentEmoji = new Map<string, EmojiKey>();
    let myProposalEmoji: EmojiKey | null = null;

    // Per-holder-class turnout for the "Who has voted" breakdown (mirrors the
    // /vote page). Computed for anything with a voting window — active or
    // closed — and skipped for drafts/pending to save the query. 1 indexed
    // SELECT; class lookup is in-memory over the cached snapshot.
    const wantsClassTallies = proposal.votingStartsAt !== null || voterCount > 0;
    const classTallies: ProposalClassTally[] = wantsClassTallies
      ? await tallyProposalByHolderClass(id, getChainOptions(proposal))
      : [];
    let totalPower = 0;
    if (wantsClassTallies) {
      try {
        totalPower = await totalQuadraticPower();
      } catch (err) {
        console.error("[api/proposals/[id]] totalQuadraticPower failed:", err);
      }
    }
    if (sessionAddrForReactions) {
      const me = sessionAddrForReactions.toLowerCase();
      if (commentIds.length > 0) {
        const placeholders = commentIds.map(() => "?").join(",");
        const myEmojiRes = await db.execute({
          sql: `SELECT comment_id, emoji FROM comment_emoji_reactions WHERE comment_id IN (${placeholders}) AND user_address = ?`,
          args: [...commentIds, me],
        });
        for (const r of myEmojiRes.rows) {
          myCommentEmoji.set(r.comment_id as string, r.emoji as EmojiKey);
        }
      }
      const myPropEmojiRes = await db.execute({
        sql: "SELECT emoji FROM proposal_emoji_reactions WHERE proposal_id = ? AND user_address = ?",
        args: [id, me],
      });
      if (myPropEmojiRes.rows.length > 0) {
        myProposalEmoji = myPropEmojiRes.rows[0]!.emoji as EmojiKey;
      }
    }

    const comments: ProposalComment[] = commentsRes.rows.map((r) => {
      const cid = r.id as string;
      const reactions = reactionMap.get(cid) ?? { up: 0, down: 0 };
      return {
        id: cid,
        proposalId: id,
        authorAddress: r.author_address as string,
        authorHolderClass:
          commentClasses.get((r.author_address as string).toLowerCase()) ?? null,
        content: (r.deleted_at ? "[deleted]" : (r.content as string)) ?? "",
        createdAt: r.created_at as string,
        parentId: (r.parent_id as string | null) ?? null,
        deletedAt: (r.deleted_at as string | null) ?? null,
        upvotes: reactions.up,
        downvotes: reactions.down,
        myReaction: myReactions.get(cid) ?? null,
        emojiReactionCounts: emojiMap.get(cid) ?? emptyEmojiCounts(),
        myEmojiReaction: myCommentEmoji.get(cid) ?? null,
      };
    });

    // Attach emoji fields to the proposal itself.
    proposal.emojiReactionCounts = proposalEmojiCounts;
    proposal.myEmojiReaction = myProposalEmoji;

    // Resolve the current user's ballot so returning voters see their choice
    // immediately on page load (C2.1). May be null for unauthenticated users.
    let myVote: MyVoteData | null = null;
    const sessionAddress = await getSessionAddress();
    if (sessionAddress) {
      const mineRes = await db.execute({
        sql: "SELECT choice, voting_power, created_at AS voted_at FROM votes WHERE proposal_id = ? AND voter_address = ? LIMIT 1",
        args: [id, sessionAddress],
      });
      const mine = mineRes.rows[0];
      if (mine) {
        myVote = {
          choice: mine.choice as VoteChoice,
          votingPower: Number(mine.voting_power ?? 0),
          votedAt: mine.voted_at as string,
        };
      }
    }

    const data: ProposalDetailData = {
      proposal,
      votes: { totalFor, totalAgainst, totalAbstain },
      voterCount,
      comments,
      myVote,
      classTallies,
      totalPower,
      chainResult,
    };
    return apiSuccess<ProposalDetailData>(data);
  } catch (error) {
    // BUG-2: return a clean error envelope when the DB is unavailable instead
    // of throwing an unhandled error that hangs the detail page.
    console.error("[api/proposals/[id]] GET error:", error);
    return apiInternalError("Unable to fetch proposal details.");
  }
}

const editProposalSchema = z.object({
  title: z.string().min(10).max(200).optional(),
  description: z.string().min(50).max(10_000).optional(),
  type: z.enum(["CHAIN_SELECTION", "TOKENOMICS_CHANGE", "TREASURY", "GUIDELINE", "TECHNICAL", "GENERAL"]).optional(),
  quorumRequired: z.number().min(0).max(100).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/** PATCH /api/v1/proposals/[id] — author only, draft/pending_review only. */
export async function PATCH(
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

  const proposal = await getProposalById(id);
  if (!proposal) return apiError(ErrorCode.PROPOSAL_NOT_FOUND, undefined, 404);
  if (proposal.authorAddress.toLowerCase() !== session.sub.toLowerCase()) {
    return apiError(ErrorCode.NOT_VERIFIED, "Only the author may edit this proposal.", 403);
  }
  if (
    proposal.status !== ProposalStatus.DRAFT &&
    proposal.status !== ProposalStatus.PENDING_REVIEW
  ) {
    return apiError(
      ErrorCode.VOTING_CLOSED,
      "Proposal can only be edited while in Draft or Pending Review.",
      409,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(ErrorCode.MISSING_FIELDS, "Invalid JSON body.", 400);
  }
  const parsed = editProposalSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(ErrorCode.MISSING_FIELDS, parsed.error.issues[0]?.message, 400);
  }
  const input = parsed.data;

  const sets: string[] = [];
  const args: (string | number)[] = [];
  if (input.title !== undefined) {
    sets.push("title = ?");
    args.push(input.title);
  }
  if (input.description !== undefined) {
    sets.push("description = ?");
    args.push(sanitizeContent(input.description));
  }
  if (input.type !== undefined) {
    sets.push("type = ?");
    args.push(input.type);
  }
  if (input.quorumRequired !== undefined) {
    sets.push("quorum_required = ?");
    args.push(input.quorumRequired);
  }
  if (input.metadata !== undefined) {
    sets.push("metadata = ?");
    args.push(JSON.stringify(input.metadata));
  }

  if (sets.length === 0) {
    return apiSuccess<{ proposal: Proposal }>({ proposal });
  }
  sets.push("updated_at = datetime('now')");
  args.push(id);

  await db.execute({
    sql: `UPDATE proposals SET ${sets.join(", ")} WHERE id = ?`,
    args,
  });

  const updated = await getProposalById(id);
  return apiSuccess<{ proposal: Proposal }>({ proposal: updated ?? proposal });
}
