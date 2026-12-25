import { db } from "@/lib/db";
import { lookupHolderClasses } from "@/lib/snapshot";
import { DISTRIBUTION_KEY, HOLDER_CLASS_CONFIG, HOLDER_CLASS_ORDER, SNAPSHOT } from "@/lib/constants";
import { VOTE_CHOICE_CONFIG } from "@/lib/constants";
import {
  HolderClass,
  type Proposal,
  ProposalStatus,
  VoteChoice,
} from "@/types";
import { EMOJI_KEYS, emptyEmojiCounts, type EmojiKey } from "@/lib/emoji-reactions";
import type { ChainOption } from "@/lib/chain-ballot";

/**
 * Proposal data-access service.
 *
 * Encapsulates row → {@link Proposal} mapping and small reusable queries so
 * route handlers stay thin. All queries use parameterized statements.
 */

interface ProposalRow {
  id: string;
  title: string;
  description: string;
  type: string;
  status: string;
  author_address: string;
  created_at: string;
  updated_at: string | null;
  voting_starts_at: string | null;
  voting_ends_at: string | null;
  quorum_required: number;
  quorum_achieved: number | null;
  votes_for: number;
  votes_against: number;
  votes_abstain: number;
  metadata: string;
}

/** Map a raw DB row (object form) to a typed {@link Proposal}. */
export function rowToProposal(row: Record<string, unknown>): Proposal {
  return {
    id: row.id as string,
    title: row.title as string,
    description: row.description as string,
    type: row.type as Proposal["type"],
    status: row.status as ProposalStatus,
    authorAddress: row.author_address as string,
    createdAt: row.created_at as string,
    votingStartsAt: (row.voting_starts_at as string | null) ?? null,
    votingEndsAt: (row.voting_ends_at as string | null) ?? null,
    quorumRequired: row.quorum_required as number,
    quorumAchieved: (row.quorum_achieved as number | null) ?? null,
    snapshotHash: (row.snapshot_hash as string | null) ?? null,
    totalQuadraticPower: (row.total_quadratic_power as number | null) ?? null,
    votesFor: row.votes_for as number,
    votesAgainst: row.votes_against as number,
    votesAbstain: row.votes_abstain as number,
    metadata: safeParseMetadata(row.metadata as string | null),
    // Admin pause marker rides in the metadata JSON (no schema migration) but
    // surfaces as a first-class field for voting surfaces + the finalize guard.
    pausedAt:
      (safeParseMetadata(row.metadata as string | null) as { pausedAt?: string })
        .pausedAt ?? null,
    // The row-only path is used by callers that don't hydrate emoji fields
    // (e.g. dashboard's "authored proposals"). The list/detail endpoints that
    // care about reactions overwrite these with hydrated values. Keeping
    // zero-defaults here is consistent with `emptyEmojiCounts()`.
    emojiReactionCounts: emptyEmojiCounts(),
    myEmojiReaction: null,
  };
}

function safeParseMetadata(raw: string | null): Proposal["metadata"] {
  if (!raw) {
    return { type: "base", links: [], tags: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Proposal["metadata"];
    if (!parsed || typeof parsed !== "object") {
      return { type: "base", links: [], tags: [] };
    }
    return parsed;
  } catch {
    return { type: "base", links: [], tags: [] };
  }
}

const SELECT_COLS =
  "id, title, description, type, status, author_address, created_at, updated_at, " +
  "voting_starts_at, voting_ends_at, quorum_required, quorum_achieved, " +
  "votes_for, votes_against, votes_abstain, metadata, " +
  // Pinned quorum denominator (card t_4c441085): without these the mapper
  // reads undefined → null and EVERY consumer (finalize via getProposalById,
  // the /vote turnout widget) silently falls back to the live artifact —
  // resurrecting the Wave 1 stale-denominator bug the pin exists to prevent.
  "snapshot_hash, total_quadratic_power";

/**
 * Attach snapshot holder classes to proposals in place: each author gets
 * `authorHolderClass`, and rejected proposals also resolve the rejecting
 * admin's `rejectedByHolderClass` from metadata.
 */
/**
 * Batch-attach emoji reaction counts so list cards can show tallies without
 * N+1 queries. Raw rows are fetched and grouped in JS — deliberately no
 * GROUP BY, which the mock DB cannot do across two columns.
 */
async function attachEmojiCounts(proposals: Proposal[]): Promise<void> {
  if (proposals.length === 0) return;
  const ids = proposals.map((p) => p.id);
  const placeholders = ids.map(() => "?").join(",");
  const res = await db.execute({
    sql: `SELECT proposal_id, emoji FROM proposal_emoji_reactions WHERE proposal_id IN (${placeholders})`,
    args: ids,
  });
  const countsById = new Map<string, Record<EmojiKey, number>>();
  for (const r of res.rows) {
    const key = r.emoji as EmojiKey;
    if (!EMOJI_KEYS.includes(key)) continue;
    const pid = r.proposal_id as string;
    const counts = countsById.get(pid) ?? emptyEmojiCounts();
    counts[key] += 1;
    countsById.set(pid, counts);
  }
  for (const p of proposals) {
    p.emojiReactionCounts = countsById.get(p.id) ?? emptyEmojiCounts();
  }
}

/**
 * Batch-attach non-deleted comment counts — the same number the detail page
 * shows ("N comments" = rows without deleted_at). Raw rows fetched and
 * counted in JS to stay mock-db safe.
 */
async function attachCommentCounts(proposals: Proposal[]): Promise<void> {
  if (proposals.length === 0) return;
  const ids = proposals.map((p) => p.id);
  const placeholders = ids.map(() => "?").join(",");
  const res = await db.execute({
    sql: `SELECT proposal_id, deleted_at FROM comments WHERE proposal_id IN (${placeholders})`,
    args: ids,
  });
  const countsById = new Map<string, number>();
  for (const r of res.rows) {
    if (r.deleted_at) continue;
    const pid = r.proposal_id as string;
    countsById.set(pid, (countsById.get(pid) ?? 0) + 1);
  }
  for (const p of proposals) {
    p.commentCount = countsById.get(p.id) ?? 0;
  }
}

async function attachHolderClasses(proposals: Proposal[]): Promise<void> {
  if (proposals.length === 0) return;
  const addresses = proposals.flatMap((p) =>
    p.metadata.rejectedBy ? [p.authorAddress, p.metadata.rejectedBy] : [p.authorAddress],
  );
  const classes = await lookupHolderClasses(addresses);
  for (const p of proposals) {
    p.authorHolderClass = classes.get(p.authorAddress.toLowerCase()) ?? null;
    if (p.metadata.rejectedBy) {
      p.rejectedByHolderClass = classes.get(p.metadata.rejectedBy.toLowerCase()) ?? null;
    }
  }
}

export async function getProposalById(id: string): Promise<Proposal | null> {
  const res = await db.execute({
    sql: `SELECT ${SELECT_COLS} FROM proposals WHERE id = ?`,
    args: [id],
  });
  if (res.rows.length === 0) return null;
  const proposal = rowToProposal(res.rows[0] as unknown as Record<string, unknown>);
  await attachHolderClasses([proposal]);
  return proposal;
}

export interface ListProposalsOptions {
  status?: ProposalStatus;
  type?: string;
  sortBy?: "createdAt" | "votingStartsAt" | "votingEndsAt" | "votesFor";
  sortOrder?: "asc" | "desc";
  limit: number;
  offset: number;
}

const SORT_COLUMNS: Record<string, string> = {
  createdAt: "created_at",
  votingStartsAt: "voting_starts_at",
  votingEndsAt: "voting_ends_at",
  votesFor: "votes_for",
};

/**
 * Superseded test proposals (t_75420659, operator directive 2026-11-08).
 * These three early "Governance parameter" entries were standalone test votes
 * that FAILED/EXPIRED; their substance was re-voted and decided by the Wave 1
 * combined referendum (Questions 1-3, all EXECUTED). They must not appear as
 * separate failed proposals on the public site.
 *
 * Display-level exclusion only: rows stay in the database, deep links via
 * getProposalById keep working, and repo history preserves everything.
 */
export const SUPERSEDED_PROPOSAL_IDS = [
  "78e3f80475dce5426739434ac674b0c0", // EXPIRED: global default quorum (→ Wave 1 Q1)
  "c302dfce08e1c80ef74142b56be000e1", // FAILED: pass threshold (→ Wave 1 Q2)
  "52f113c0b7a0accf7eb43c66a3c744fc", // FAILED: per-type quorum schedule (→ Wave 1 Q3)
] as const;

export async function listProposals(
  options: ListProposalsOptions,
): Promise<{ proposals: Proposal[]; total: number }> {
  const where: string[] = [];
  const args: (string | number)[] = [];

  // Drafts are never public: filters targeting them return an empty page,
  // and the unfiltered list excludes them.
  if (options.status && NON_PUBLIC_STATUSES.includes(options.status)) {
    return { proposals: [], total: 0 };
  }

  // Superseded test proposals are never public (t_75420659).
  where.push(`id NOT IN (${SUPERSEDED_PROPOSAL_IDS.map(() => "?").join(", ")})`);
  args.push(...SUPERSEDED_PROPOSAL_IDS);

  if (options.status) {
    where.push("status = ?");
    args.push(options.status);
  } else {
    where.push(`status NOT IN (${NON_PUBLIC_STATUSES.map(() => "?").join(", ")})`);
    args.push(...NON_PUBLIC_STATUSES);
  }
  if (options.type) {
    where.push("type = ?");
    args.push(options.type);
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const sortCol = SORT_COLUMNS[options.sortBy ?? "createdAt"] ?? "created_at";
  const order = options.sortOrder === "asc" ? "ASC" : "DESC";

  const countRes = await db.execute({
    sql: `SELECT COUNT(*) AS cnt FROM proposals ${whereClause}`,
    args,
  });
  const total = Number((countRes.rows[0]?.cnt as number | string) ?? 0);

  const listRes = await db.execute({
    sql: `SELECT ${SELECT_COLS} FROM proposals ${whereClause} ORDER BY ${sortCol} ${order} LIMIT ? OFFSET ?`,
    args: [...args, options.limit, options.offset],
  });

  const proposals = listRes.rows.map((r) =>
    rowToProposal(r as unknown as Record<string, unknown>),
  );
  await attachHolderClasses(proposals);
  await attachEmojiCounts(proposals);
  await attachCommentCounts(proposals);
  return { proposals, total };
}

/** Statuses representing a decided proposal (voting closed, outcome known). */
const FINALIZED_STATUSES: ProposalStatus[] = [
  ProposalStatus.PASSED,
  ProposalStatus.FAILED,
  ProposalStatus.EXPIRED,
  ProposalStatus.EXECUTED,
];

/**
 * Statuses the RESULTS pages render (t_d43570af operator directive): FAILED and
 * EXPIRED proposals are early drafts that expired — admin-rejected Wave 1
 * precursors and quorum-missed Week 1 rows. They must not render on /results or
 * /vote at all; their outcome content lives on in the adopted successor votes.
 */
const RESULTS_STATUSES: ProposalStatus[] = [
  ProposalStatus.PASSED,
  ProposalStatus.EXECUTED,
];

/**
 * Statuses that are not public governance content. DRAFT is pre-submission
 * author workspace: seed/staging drafts must not be publicly browsable.
 * PENDING_REVIEW stays PUBLIC by design — submitted proposals are meaningful
 * governance content (they are the only proposals this DAO has in its early
 * stage), and hiding them in 2026-09 emptied the entire public list.
 * Admin surfaces use authed endpoints either way.
 */
const NON_PUBLIC_STATUSES: ProposalStatus[] = [ProposalStatus.DRAFT];

/**
 * All finalized proposals the RESULTS pages render, newest voting window first
 * (t_d43570af: FAILED/EXPIRED early drafts are excluded entirely). Backs the
 * public /results and /vote pages; returns the same {@link Proposal} shape as
 * {@link listProposals}.
 */
export async function listFinalizedProposals(): Promise<Proposal[]> {
  const res = await db.execute({
    sql: `SELECT ${SELECT_COLS} FROM proposals
          WHERE status IN (${RESULTS_STATUSES.map(() => "?").join(", ")})
          ORDER BY voting_ends_at DESC`,
    args: [...RESULTS_STATUSES],
  });

  const proposals = res.rows.map((r) =>
    rowToProposal(r as unknown as Record<string, unknown>),
  );
  await attachHolderClasses(proposals);
  await attachEmojiCounts(proposals);
  await attachCommentCounts(proposals);
  return proposals;
}

export type { ProposalRow };

/* ── Per-holder-class vote breakdown (the proposal analogue of
   election-tally's tallyByHolderClass) ──────────────────────────── */

const CHOICES: VoteChoice[] = [VoteChoice.FOR, VoteChoice.AGAINST, VoteChoice.ABSTAIN];

/**
 * One bucket of a holder-class tally.
 *
 * Legacy FOR/AGAINST/ABSTAIN ballots use `choice` (a VoteChoice) and the
 * VOTE_CHOICE_CONFIG label. A CHAIN_SELECTION multi-option ballot instead
 * carries the option's stable `value` (dogeos, ethereum, …) and its
 * shortLabel — the same roster `getChainOptions()` defines.
 */
export interface ProposalChoiceTally {
  choice: string;
  label: string;
  count: number;
  percentage: number;
  /** Present when this bucket came from a chain-option roster (ballot v4). */
  optionValue?: string;
}

export interface ProposalClassTally {
  holderClass: HolderClass;
  label: string;
  emoji: string;
  /** Wallets in this class that cast a ballot on the proposal. */
  count: number;
  /** Snapshot wallets in this class (any of them may vote). */
  eligibleCount: number;
  turnoutPercentage: number;
  /**
   * Per-choice breakdown. Legacy FOR/AGAINST/ABSTAIN on a plain ballot; the
   * chain option roster (in ballot order) on a CHAIN_SELECTION multi-option
   * ballot. Never both.
   */
  byChoice: ProposalChoiceTally[];
  /**
   * True when byChoice is the chain-option roster rather than the legacy
   * FOR/AGAINST/ABSTAIN triple. Consumers use this to pick the layout.
   */
  chainOptions?: boolean;
}

/**
 * One bucket key for the per-class tally. Legacy ballots only ever use
 * FOR/AGAINST/ABSTAIN; a chain ballot uses its option `value` strings. The
 * bucket map is keyed by `string` so one code path serves both, but the
 * zeroed roster is passed in by the caller — see `proposalClassBuckets`.
 */
export type ProposalChoiceKey = string;

/** The legacy three-bucket roster (every ballot before ballot v4). */
export const LEGACY_PROPOSAL_CHOICES: readonly VoteChoice[] = CHOICES;

/**
 * Bucket raw (voter_address, choice) rows into holder classes. Pure so it is
 * unit-testable without a database. FISH (legacy alias) and snapshot-unknown
 * addresses collapse into SEAHORSE — losing votes silently would be worse
 * than a noisy bucket (same convention as election-tally).
 *
 * `choices` is the zeroed roster every class starts with: the legacy
 * FOR/AGAINST/ABSTAIN triple by default, or the proposal's chain-option
 * values on a CHAIN_SELECTION multi-option ballot. Rows whose choice is NOT
 * in the roster are still counted (they add a key) so no ballot is ever lost.
 */
export function bucketProposalVotesByClass(
  rows: Array<{ voterAddress: string; choice: string }>,
  classesByAddress: Map<string, HolderClass | null>,
  choices: readonly string[] = LEGACY_PROPOSAL_CHOICES,
): Map<HolderClass, Map<ProposalChoiceKey, number>> {
  const buckets = new Map<HolderClass, Map<ProposalChoiceKey, number>>();
  for (const cls of HOLDER_CLASS_ORDER) {
    buckets.set(cls, new Map<ProposalChoiceKey, number>(choices.map((c) => [c, 0])));
  }
  const seahorse = buckets.get(HolderClass.SEAHORSE)!;

  for (const row of rows) {
    const address = row.voterAddress.toLowerCase();
    const cls = classesByAddress.get(address) ?? null;
    const target =
      cls === null || cls === HolderClass.FISH || !buckets.has(cls)
        ? seahorse
        : buckets.get(cls)!;
    target.set(row.choice, (target.get(row.choice) ?? 0) + 1);
  }
  return buckets;
}

/**
 * Turnout and per-choice breakdown of one proposal's votes, bucketed by
 * snapshot holder class — backs the /vote page's "Who has voted" section.
 *
 * Chain-aware: when `chainOptions` is a non-empty roster (from
 * `getChainOptions(proposal)` — the single source of option order/labels),
 * `byChoice` is that roster in ballot order (shortLabel as the label) and
 * `chainOptions` is true. Otherwise the legacy FOR/AGAINST/ABSTAIN triple is
 * unchanged — same buckets, same labels, same percentages.
 */
export async function tallyProposalByHolderClass(
  proposalId: string,
  chainOptions: ChainOption[] | null = null,
): Promise<ProposalClassTally[]> {
  const res = await db.execute({
    sql: `SELECT voter_address, choice FROM votes WHERE proposal_id = ?`,
    args: [proposalId],
  });
  const rows = res.rows.map((r) => ({
    voterAddress: r.voter_address as string,
    choice: r.choice as string,
  }));
  const classesByAddress = await lookupHolderClasses(
    rows.map((r) => r.voterAddress.toLowerCase()),
  );

  const isChain = chainOptions !== null && chainOptions.length > 0;
  const roster: string[] = isChain
    ? chainOptions.map((o) => o.value)
    : [...LEGACY_PROPOSAL_CHOICES];
  const labelFor = (key: string): string => {
    if (isChain) {
      return chainOptions.find((o) => o.value === key)?.shortLabel ?? key;
    }
    return (CHOICES as string[]).includes(key)
      ? VOTE_CHOICE_CONFIG[key as VoteChoice].label
      : key;
  };

  const buckets = bucketProposalVotesByClass(rows, classesByAddress, roster);

  return HOLDER_CLASS_ORDER.map((cls) => {
    const cfg = HOLDER_CLASS_CONFIG[cls];
    const perChoice = buckets.get(cls)!;
    const count = [...perChoice.values()].reduce((sum, n) => sum + n, 0);
    const eligibleCount = SNAPSHOT.expectedDistribution[DISTRIBUTION_KEY[cls]] ?? 0;
    // Roster order first, then any off-roster choice actually cast (never
    // drop a ballot from the breakdown).
    const extraKeys = [...perChoice.keys()].filter((k) => !roster.includes(k));
    const keys = [...roster, ...extraKeys];
    return {
      holderClass: cls,
      label: cfg.label,
      emoji: cfg.emoji,
      count,
      eligibleCount,
      turnoutPercentage: eligibleCount > 0 ? (count / eligibleCount) * 100 : 0,
      byChoice: keys.map((key) => ({
        choice: key,
        label: labelFor(key),
        count: perChoice.get(key) ?? 0,
        percentage: count > 0 ? ((perChoice.get(key) ?? 0) / count) * 100 : 0,
        ...(isChain ? { optionValue: key } : {}),
      })),
      ...(isChain ? { chainOptions: true } : {}),
    };
  });
}
