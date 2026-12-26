/**
 * Ballot A of the 689T share vote — the FOR / AGAINST / ABSTAIN question.
 *
 * "Should the 689T wallet be included in the $OMNOM claim?"
 *
 * This is a plain legacy ballot: no `options` roster, no CHAIN_SELECTION
 * engine. `getChainOptions()` returns null for it (it only looks at
 * CHAIN_SELECTION), so the votes route, the finalizer, the /vote page and the
 * results page all take their existing FOR/AGAINST/ABSTAIN path. There is NO
 * new engine and NO migration — `votes.choice` already admits FOR / AGAINST /
 * ABSTAIN (scripts/migrations.ts:103-115).
 *
 * Design decisions, and what is still OPEN with the operator:
 *
 *   - Type: TOKENOMICS_CHANGE is the honest label (this is a change to the
 *     claim's tokenomics: who is in the claim pool). It is also the type that
 *     already carries the 60% supermajority the ballot copy promises
 *     (SUPERMAJORITY_TYPES in src/lib/proposal-finalize.ts:39-46). The type is
 *     a parameter below so the operator's copy lane can change it without
 *     touching the seed script.
 *   - Denominator (OPEN — t_ad6b2bb3 Q1): the 689T wallet holds 4.51% of the
 *     pinned quadratic power and 90.2% of the 5% quorum bar. Whether it is
 *     excluded from its own ballot is the operator's call, and a code change
 *     if he says yes. NOTHING in this file removes it; the note below is the
 *     wording that has to be true if it stays in.
 *   - "Burn" wording (OPEN — t_ad6b2bb3 Q2): the docs call this wallet
 *     "burned by Vitalik" (DOCS/GOVERNANCE_MECHANICS.md:72, FAQ). The copy
 *     here must say what the ballot documents say and must not silently
 *     contradict them. A docs pass is a separate card (t_31ef59c9).
 *   - Window (OPEN — t_ad6b2bb3 Q5): the window in this file is the SEQUENCE
 *     default (opens 2027-01-10T17:00Z, 7 days after the chain ballot closes
 *     2027-01-09T17:00Z) and is a parameter, not a confirmed ruling.
 *
 * Single source of truth: the seed script and the tests import from here and
 * never retype a string. Same pattern as src/lib/chain-ballot.ts.
 */

/** Stable choice values this ballot accepts (the legacy three). */
export type BallotAChoice = "FOR" | "AGAINST" | "ABSTAIN";

/** Proposal type this ballot is seeded as — a plain FOR/AGAINST proposal. */
export const BALLOT_A_TYPE = "TOKENOMICS_CHANGE" as const;

/** The wallet the vote is about (the one the docs call "Vitalik's burn"). */
export const BALLOT_A_WALLET = "0xab5801a7d398351b8be11c439e05c5b3259aec9b";

/** Short form printed in copy — first 8 … last 6 as the ballot copy uses it. */
export const BALLOT_A_WALLET_SHORT = "0xab5801a7…9aec9b";

/** Title — the exact string the operator's copy lane (Moxie, t_d3fbf185) owns. */
export const BALLOT_A_TITLE = "Should the 689T wallet be included in the $OMNOM claim?";

/**
 * The question, verbatim from the plan §4 draft. Moxie's final copy replaces
 * this string; the seed script and drift test read it from here either way.
 */
export const BALLOT_A_QUESTION =
  "The wallet 0xab5801a7…9aec9b holds 689T $OMNOM, 68.9% of the total supply. It was excluded from the claim pool by the DAO's earlier ruling. Should it be included?";

/**
 * The three choice labels and their blurbs.
 *
 * FOR / AGAINST / ABSTAIN are the only values the votes route admits for a
 * non-CHAIN_SELECTION proposal (vote-choice.ts:54-58) — do not invent a new
 * value here.
 */
export const BALLOT_A_CHOICES: ReadonlyArray<{
  value: BallotAChoice;
  label: string;
  blurb: string;
}> = [
  {
    value: "FOR",
    label: "FOR",
    blurb:
      "The 689T wallet is included in the claim pool like every other ever-held wallet. It receives its share under the same rule as everyone else.",
  },
  {
    value: "AGAINST",
    label: "AGAINST",
    blurb:
      "The 689T wallet stays excluded from the claim pool. The 25,685 other ever-held wallets share the claim.",
  },
  {
    value: "ABSTAIN",
    label: "ABSTAIN",
    blurb: "Counts toward quorum only — the choice is recorded, but it is not counted for or against.",
  },
];

/**
 * The quorum / fallback rule this ballot promises.
 *
 * This is a FOR/AGAINST ballot, not a multi-option election, so the
 * consensus-fallback guardrails of ballot v4 (60% winner-share + 25 unique
 * wallets) do NOT apply to it and must not be printed on it. What does apply:
 *   - 5% quorum of participating quadratic power (the same 5% headline the
 *     chain ballot uses, on the same pinned denominator)
 *   - a 60% supermajority of FOR / (FOR + AGAINST) because the type is
 *     TOKENOMICS_CHANGE (SUPERMAJORITY_TYPES, proposal-finalize.ts:39-46)
 *   - ABSTAIN counts toward quorum, not toward the threshold.
 */
export const BALLOT_A_QUORUM_FALLBACK_LINE =
  "Quorum: 5% of participating quadratic power. If quorum is met, the question passes when at least 60% of the voting power cast for or against is FOR (supermajority for a Tokenomics Change). ABSTAIN counts toward quorum but not toward the threshold. If quorum is not met, the vote expires without a result.";

/** How long the ballot runs — SEQUENCE DEFAULT, operator confirmation pending. */
export const BALLOT_A_WINDOW_HOURS = 7 * 24;

/** Interval from the chain ballot close to this ballot's open (plan §6). */
export const BALLOT_A_OPENS_AT = "2027-01-10T17:00:00.000Z";
export const BALLOT_A_CLOSES_AT = "2027-01-17T17:00:00.000Z";

/** Quorum override stored on the row (the Wave-1 5% headline). */
export const BALLOT_A_QUORUM_REQUIRED = 5;

/** The instrument line: what is being counted and from which snapshot. */
export const BALLOT_A_INSTRUMENT_LINE =
  "`TOKENOMICS_CHANGE`, 7-day window, quorum 5%, quadratic power from the pinned ever-held snapshot (25,686 wallets, floor(sqrt(balance))).";

/** Fake-token warning — identical to the v4 chain ballot (chain-ballot.ts:161-163). */
export const BALLOT_A_FAKE_TOKEN_WARNING =
  "Every $OMNOM token trading today is fake. The old chain is dead (Dogechain network stopped 2026-08-08). The only new OMNOM comes from a contract announced after this vote. Never share a seed phrase.";

/**
 * The full description seeded into `proposals.description`.
 *
 * Same section shape as BALLOT_V4_DESCRIPTION in chain-ballot.ts: question,
 * why, quorum and fallback, instrument, fake-token warning. The content is
 * the plan §4 draft; Moxie owns the final wording — when her copy lands, edit
 * ONLY this constant (the drift test pins it).
 */
export const BALLOT_A_DESCRIPTION = `## The question

**Should the 689T wallet be included in the $OMNOM claim?**

${BALLOT_A_QUESTION}

## What the vote does and does not do

This is a signal and an instruction. Governance in v1 is advisory: there is no smart contract that executes a ballot. A vote cannot move the wallet's tokens — a transfer would need a signature from that wallet, which the DAO does not hold.

Including the wallet means the new claim contract's roster credits the address like any other ever-held wallet: the claim is off-chain-data-driven (Merkle root and signature proof), so the vote changes who is in the roster, not who holds the old tokens.

## Quorum and fallback

${BALLOT_A_QUORUM_FALLBACK_LINE}

## Instrument

${BALLOT_A_INSTRUMENT_LINE}

## Fake-token warning

${BALLOT_A_FAKE_TOKEN_WARNING}`;

/**
 * The denominator note — open with the operator (t_ad6b2bb3 Q1).
 *
 * The factual sentence the ballot must carry if the 689T wallet stays in its
 * own ballot: it is the largest single voter, so a voter reading the ballot
 * should see that plainly. The operator's answer decides whether the ballot
 * prints this as-is or the wallet is excluded from the pinned denominator
 * (a code change).
 */
export const BALLOT_A_DENOMINATOR_NOTE =
  "The 689T wallet is in this ballot's electorate: it holds 4.51% of the pinned quadratic power and 90.2% of the 5% quorum bar. A single 4.51% holder cannot pass a 60% supermajority alone.";

/** Metadata stored on the proposal row (no `options` — this is not a chain election). */
export const BALLOT_A_TAGS = ["689-ballot", "claim", "ballot-a"] as const;
