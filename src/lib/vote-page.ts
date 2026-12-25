/**
 * /vote hub ballot selection.
 *
 * The /vote page shows ONE live vote above the fold (the FGE-style hero:
 * countdown, stats grid, ballot cards, results, who-has-voted, discussion).
 * `loadReferendum` returns the live proposals ordered by `votingStartsAt DESC`,
 * but two proposals can share a start timestamp — the mock seed's
 * quorum-default and the ballot-v4 chain election both open at 12:00 ET on
 * Dec 25 2026. SQL ordering alone is not a tie-break, so the headline vote must
 * be pinned explicitly or the operator's chain ballot can be hidden behind a
 * generic proposal that opens at the same second.
 *
 * Rule: among the proposals sharing the latest start time, a live
 * CHAIN_SELECTION with a multi-option roster (ballot v4) wins the tie.
 */
import type { Proposal } from "@/types";
import { getChainOptions } from "@/lib/chain-ballot";

/**
 * Pick the ONE vote the /vote hub renders above the fold.
 * Returns null when nothing is live (the empty state — never an error).
 */
export function pickVotePageBallot(others: Proposal[]): Proposal | null {
  const head = others[0];
  if (!head) return null;
  const sameStart = others.filter(
    (p) =>
      p.votingStartsAt !== null &&
      head.votingStartsAt !== null &&
      p.votingStartsAt === head.votingStartsAt,
  );
  const chainBallot = sameStart.find(
    (p) => p.type === "CHAIN_SELECTION" && getChainOptions(p) !== null,
  );
  return chainBallot ?? head;
}
