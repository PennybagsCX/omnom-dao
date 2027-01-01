/**
 * Ballot B of the 689T share vote — the five-option allocation roster.
 *
 * "If the 689T wallet's share is included, how should the DAO allocate it?"
 *
 * SHAPE (operator-blessed default, t_7637940e "shape 1"): reuse the
 * CHAIN_SELECTION multi-option engine exactly as it is. `getChainOptions()`
 * gates on `proposal.type === "CHAIN_SELECTION"` (chain-ballot.ts:179), so the
 * seeded row IS a CHAIN_SELECTION carrying a five-option roster in
 * `metadata.options`. That buys the whole tested election path with zero new
 * tally code: the votes route (`parseChoiceForProposal`), the finalizer
 * (`finalizeChainBallot`), `/adopt-consensus` (`chainElectionNumbers`) and the
 * /vote + /results components all read the roster from `getChainOptions`.
 *
 * The only cost is the label: the proposal type prints CHAIN_SELECTION on a
 * non-chain question. Widening `getChainOptions()` to admit a roster on
 * TOKENOMICS_CHANGE/GENERAL is a separate card (the operator has NOT asked for
 * it — do not do it here).
 *
 * COPY: the strings below are the plan's DRAFT wording (plan §4, operator's
 * bucket list: development / marketing / market making / listings /
 * liquidity-or-treasury reserve). Moxie owns the wording — when her final
 * strings land, replace the constants here verbatim and nothing else changes
 * (the seed script imports them, never retypes them).
 *
 * NOT A PERCENTAGE SPLIT (operator ruling: winner-take-all this round). One
 * choice per wallet: `votes.choice` stores the option's stable `value`, which
 * the `votes.choice` CHECK admits (`[a-z0-9-]{1,48}`, scripts/migrations.ts:
 * 103-115). No migration, no new column.
 */
import type { Proposal } from "@/types";
import type { ChainOption } from "@/lib/chain-ballot";

/** The proposal type Ballot B is seeded as — the multi-option engine. */
export const BALLOT_B_TYPE = "CHAIN_SELECTION" as const;

/** Title — plan §4 draft (copy lane owns the final wording). */
export const BALLOT_B_TITLE = "If the 689T carries, how should it be allocated?";

/** Question / first section — plan §4. */
export const BALLOT_B_QUESTION =
  "One wallet holds 689T $OMNOM, 68.9% of the entire supply: 0xab5801a7d398351b8be11c439e05c5b3259aec9b. If the DAO includes that share in the claim, how should it be allocated?";

/**
 * The five-option allocation roster (plan §4 draft, operator's bucket list).
 *
 * Order, labels and blurbs are the plan's draft copy; Moxie rewrites them
 * (same shape as the chain ballot: label + shortLabel + neutral blurb).
 * `value` values are stable — they are what lands in `votes.choice`.
 * `live: true` on every option: an allocation bucket is a policy choice, not a
 * deployable chain, so nothing here is "not live yet".
 */
export const BALLOT_B_OPTIONS: ChainOption[] = [
  {
    value: "development",
    order: 1,
    label: "Development / engineering",
    shortLabel: "Development",
    live: true,
    blurb:
      "Ships the new contract, the claim, the site.\n\n" +
      "What it means: the 689T share funds the engineering that builds and ships the relaunch.\n\n" +
      "Risk to know: no delivery date attaches to this option by itself; the DAO still has to decide when to spend it.",
  },
  {
    value: "marketing",
    order: 2,
    label: "Marketing and community",
    shortLabel: "Marketing",
    live: true,
    blurb:
      "Promotion, X and Telegram, campaigns.\n\n" +
      "What it means: the 689T share funds promotion and community work around the relaunch.\n\n" +
      "Risk to know: campaign spend has no on-chain receipt, so the DAO relies on the same off-chain reporting every other advisory outcome uses.",
  },
  {
    value: "market-making",
    order: 3,
    label: "Market making and liquidity",
    shortLabel: "Market making",
    live: true,
    blurb:
      "DEX depth, the LP seed.\n\n" +
      "What it means: the 689T share seeds DEX depth and market making for the new token.\n\n" +
      "Risk to know: liquidity provision can lose to price moves (impermanent loss), and a single seed wallet is a pivot a market maker can trade against.",
  },
  {
    value: "listings",
    order: 4,
    label: "Listings",
    shortLabel: "Listings",
    live: true,
    blurb:
      "Exchange listings and marketmakers.\n\n" +
      "What it means: the 689T share pays exchange listings and their marketmaker arrangements.\n\n" +
      "Risk to know: listing terms are private and vary by venue; a listing fee is spent whether or not the venue ever shows real volume.",
  },
  {
    value: "liquidity-treasury",
    order: 5,
    label: "Liquidity / treasury reserve",
    shortLabel: "Treasury reserve",
    live: true,
    blurb:
      "Held by the DAO, released by vote.\n\n" +
      "What it means: the 689T share stays in a treasury reserve and each later spend needs another vote.\n\n" +
      "Risk to know: a reserve allocates nothing today; it is the status-quo option for the share, with the same off-chain custody as everything else in v1.",
  },
];

/** Sections of the seeded description — plan §4 draft, one constant per `##`. */
export const BALLOT_B_SECTION_QUESTION = BALLOT_B_QUESTION;

export const BALLOT_B_SECTION_WHY =
  "## Why these five\n\n" +
  "The five buckets are the operator's list: development, marketing, market making, listings, and a liquidity-or-treasury reserve. One question, five options, one ballot per ever-held wallet. The winning option takes the whole 689T share: this is a winner-take-all allocation, not a percentage split.";

export const BALLOT_B_SECTION_QUORUM_FALLBACK =
  "## Quorum and fallback\n\n" +
  "The 5% quorum was ratified in the Wave 1 referendum (Nov 2026) as the global default quorum. The consensus fallback is the chain election's disclosed rule, reused here: if quorum is not reached, the most-voted option is adopted as the community's working consensus only when it holds at least 51% of the voting power cast and at least 25 unique wallets voted. The adopting address declares intent for 24 hours, then the outcome is recorded as consensus-fallback. This is core-community ratification, not a mass mandate.\n\n" +
  "- Quorum: 5% of participating quadratic power. If quorum is met, the option with the most voting power wins.\n" +
  "- Below those floors: no mandate, and the question carries to the next ballot.";

export const BALLOT_B_SECTION_INSTRUMENT =
  "## Instrument\n\n" +
  "`CHAIN_SELECTION`, 14-day window, quorum 5%, quadratic power from the pinned ever-held snapshot (25,686 wallets, floor(sqrt(balance))).";

export const BALLOT_B_SECTION_FAKE_TOKEN =
  "## Fake-token warning\n\n" +
  "Every $OMNOM token trading today is fake. The old chain is dead (Dogechain network stopped 2026-08-08). The only new OMNOM comes from a contract verifiably announced by us. Never share a seed phrase.";

/** Identical wording to v4's fake-token warning (copy pin for the drift test). */
export const BALLOT_B_FAKE_TOKEN_WARNING =
  "Every $OMNOM token trading today is fake. The old chain is dead (Dogechain network stopped 2026-08-08). The only new OMNOM comes from a contract verifiably announced by us. Never share a seed phrase.";

/** Assemble the seeded description (plan §4 order: question, why, quorum, instrument, warning). */
export function buildBallotBDescription(): string {
  return [
    "## The question",
    BALLOT_B_SECTION_QUESTION,
    BALLOT_B_SECTION_WHY,
    BALLOT_B_SECTION_QUORUM_FALLBACK,
    BALLOT_B_SECTION_INSTRUMENT,
    BALLOT_B_SECTION_FAKE_TOKEN,
  ].join("\n\n");
}

export const BALLOT_B_DESCRIPTION = buildBallotBDescription();

/** 14 days — plan §7 ("B: 14 days"), the same default as the chain ballot. */
export const BALLOT_B_WINDOW_HOURS = 14 * 24;

/**
 * Window: opens strictly after Ballot A closes (Ballot A closes
 * 2027-01-17T17:00Z — src/lib/689-ballot.ts BALLOT_A_CLOSES_AT). The earliest
 * open is therefore 2027-01-17T17:00Z; closes 14 days later, 2027-01-31.
 *
 * SEQUENCE DEFAULT, not the operator's confirmed word: Ballot B is conditional
 * on Ballot A passing, so if A slips, B's open shifts with it. Both the open
 * and the close are parameters on the seed script for that reason.
 */
export const BALLOT_B_OPENS_AT = "2027-01-17T17:00:00.000Z";
export const BALLOT_B_CLOSES_AT = "2027-01-31T17:00:00.000Z";

/** Quorum override stored on the row — the same 5% the chain ballot and Ballot A carry. */
export const BALLOT_B_QUORUM_REQUIRED = 5;

/** Metadata tags for the row. */
export const BALLOT_B_TAGS = ["689-ballot", "allocation", "ballot-b"] as const;

/**
 * True when the proposal is a Ballot-B-shaped allocation roster: a
 * CHAIN_SELECTION whose option values are the allocation buckets, not chains.
 * Tiny on purpose — the engine handles the path; this is for guards/tests.
 */
export function isBallotBProposal(proposal: Pick<Proposal, "type" | "metadata">): boolean {
  if (proposal.type !== BALLOT_B_TYPE) return false;
  const meta = (proposal.metadata ?? {}) as unknown as Record<string, unknown>;
  const raw = meta.options;
  if (!Array.isArray(raw) || raw.length === 0) return false;
  const values = raw
    .map((o) => (o && typeof o === "object" ? (o as Record<string, unknown>).value : undefined))
    .filter((v): v is string => typeof v === "string");
  return values.length === BALLOT_B_OPTIONS.length && BALLOT_B_OPTIONS.every((o) => values.includes(o.value));
}
