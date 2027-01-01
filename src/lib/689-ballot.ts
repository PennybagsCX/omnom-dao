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
 * COPY: the strings below are Moxie's final copy (t_d3fbf185, handoff
 * ~/.hermes/kanban/workspaces/t_d3fbf185/handoff/ballot-a-copy.json, 2026-12-26),
 * verbatim. Do not reword here — the ballot copy lane owns the wording.
 *
 * OPEN WITH THE OPERATOR (t_ad6b2bb3, posted #general 20:06 UTC msg
 * 1586475235589226601) — do NOT settle either of these here:
 *
 *   - Denominator (Q1): the 689T wallet holds 4.51% of the pinned quadratic
 *     power and 90.2% of the 5% quorum bar. If the operator leaves it in, the
 *     ballot prints `BALLOT_A_DENOMINATOR_LEAVE_IN`. If he excludes it, the
 *     description gains `BALLOT_A_DENOMINATOR_EXCLUDE` AND the seed must pin
 *     `total_quadratic_power` to 555,724,981 and block the wallet at the vote
 *     route (a code change — this card grows). Until the answer lands the
 *     description carries the slot marker and NEITHER sentence.
 *   - "Burn" wording (Q2): the docs say "Vitalik's burn" (GOVERNANCE_MECHANICS
 *     :72). The draft copy ATTRIBUTES the word to the docs and never asserts
 *     the wallet is burned. A docs pass is a separate card (t_31ef59c9) and is
 *     NOT touched here.
 *
 * The window (7 days, opens 2027-01-10T17:00Z) is the SEQUENCE DEFAULT from the
 * plan — the operator has not confirmed his window answer (Q5). Keep it a
 * parameter.
 */
import type { Proposal } from "@/types";

/** Stable choice values this ballot accepts (the legacy three). */
export type BallotAChoice = "FOR" | "AGAINST" | "ABSTAIN";

/** Proposal type this ballot is seeded as — a plain FOR/AGAINST proposal. */
export const BALLOT_A_TYPE = "TOKENOMICS_CHANGE" as const;

/** The wallet the vote is about (the one the docs call "Vitalik's burn"). */
export const BALLOT_A_WALLET = "0xab5801a7d398351b8be11c439e05c5b3259aec9b";

/** Title — Moxie copy verbatim. */
export const BALLOT_A_TITLE = "Should the 689T wallet be included in the $OMNOM claim?";

/** Question / first section — Moxie copy verbatim. */
export const BALLOT_A_QUESTION =
  "One wallet holds 689T $OMNOM, 68.9% of the entire supply: 0xab5801a7d398351b8be11c439e05c5b3259aec9b. Today it is excluded from the claim pool, so the claim covers the 25,685 other ever-held wallets. Should this wallet be included?";

/**
 * The three choice labels and their blurbs — Moxie copy verbatim.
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
      "Include the wallet 0xab5801a7d398351b8be11c439e05c5b3259aec9b in the claim pool like any other ever-held wallet. Its claim follows the same rule as everyone else's.\n\n" +
      "What it means: the new claim contract's roster credits this address, and the 689.00T counts in the claim base instead of being excluded by an earlier ruling.\n\n" +
      "Risk to know: this is the largest wallet in the snapshot, so it would take the largest single share of the claim. Nothing is transferred from it: a claim is a Merkle proof and a signature, so this vote changes the roster, not the wallet's balance.",
  },
  {
    value: "AGAINST",
    label: "AGAINST",
    blurb:
      "Leave the wallet 0xab5801a7d398351b8be11c439e05c5b3259aec9b out of the claim pool, as it is today. Only the 25,685 other ever-held wallets share the claim.\n\n" +
      "What it means: the claim stays as currently described. The 689.00T stays outside the roster.\n\n" +
      "Risk to know: the exclusion matches the docs' burn wording. If the operator later authorises a docs pass, this ballot still keeps the wallet excluded unless a later vote changes it.",
  },
  {
    value: "ABSTAIN",
    label: "ABSTAIN",
    blurb: "Counts toward quorum only. Abstain does not help FOR or AGAINST.",
  },
];

/**
 * The sections of the seeded description — Moxie copy verbatim, one constant
 * per `##` block so the operator's denominator answer can be slotted in.
 *
 * The description is assembled by `buildBallotADescription()` below. Do not
 * hardcode a denominator sentence in `BALLOT_A_DESCRIPTION`: the operator has
 * not answered (t_ad6b2bb3 Q1), so the description carries the slot marker
 * `__DENOMINATOR_SECTION__` and NEITHER sentence until his word lands.
 */
export const BALLOT_A_SECTION_QUESTION = BALLOT_A_QUESTION;

export const BALLOT_A_SECTION_WHAT_IT_DOES =
  "## What this vote does and does not do\n\n" +
  "This vote does two things. It settles whether that address goes back on the claim roster: \"include\" means the new claim contract credits 0xab5801a7d398351b8be11c439e05c5b3259aec9b like any other ever-held wallet, under the same rule as everyone else. And it is an instruction the operator follows when the claim is built. It does not move the wallet's tokens and needs no signature from it: governance here is advisory, with no smart contracts, and the claim is a Merkle root plus a signature proof, not a swap or a burn. The old balance stays where it is. Only the new claim's roster changes.";

export const BALLOT_A_SECTION_WALLET_TODAY =
  "## The wallet today\n\n" +
  "It holds 689.00T of the 1,000T supply, so the 25,685 other ever-held wallets hold the remaining 311.00T between them. The DAO docs call it Vitalik's burn (DOCS/GOVERNANCE_MECHANICS.md line 72). The claim pool excludes it today.";

/** The denominator slot marker — neither answer is printed until the operator speaks. */
export const BALLOT_A_DENOMINATOR_SLOT = "__DENOMINATOR_SECTION__";

/** Leave-it-in sentence (Moxie copy verbatim) — only if t_ad6b2bb3 records "leave in". */
export const BALLOT_A_DENOMINATOR_LEAVE_IN =
  "## Who can vote on this question\n\n" +
  "One wallet holds 4.51% of the quadratic voting power, the largest single voter in the snapshot, and 90.2% of the 5% quorum bar (26,248,809 of 29,098,690 power). It stays in the denominator for this ballot, so it can vote on its own question. It needs 2,849,880.5 more power from other wallets to pass quorum alone, and a 60% supermajority still needs most of the power cast from other voters.";

/** Exclude-it sentence (Moxie copy verbatim) — only if t_ad6b2bb3 records "exclude". */
export const BALLOT_A_DENOMINATOR_EXCLUDE =
  "## Who can vote on this question\n\n" +
  "This ballot excludes the wallet from its own question: the 689T wallet's voting power (4.51% of the total) is removed from both the numerator and the denominator. Quorum is 5% of the remaining 555,724,981 quadratic power: about 27.79M. The wallet cannot vote on this ballot.";

export const BALLOT_A_SECTION_QUORUM_FALLBACK =
  "## Quorum and fallback\n\n" +
  "The 5% quorum was ratified in the Wave 1 referendum (Nov 2026) as the global default quorum. This ballot passes when FOR holds at least 60% of the power cast (FOR plus AGAINST; abstentions excluded).\n\n" +
  "- Quorum: 5% of participating quadratic power (~29.1M of the 581,973,790 total).\n" +
  "- If quorum is met, FOR must reach 60% of the power cast to pass; below 60%, AGAINST wins.\n" +
  "- Below quorum: no mandate, and the question carries to the next ballot.\n" +
  "- If quorum is missed, a consensus fallback exists at /adopt-consensus: the most-voted side may be adopted only when it holds at least 60% of FOR plus AGAINST and at least 100 unique wallets voted, after a 24 hour intent notice.";

export const BALLOT_A_SECTION_INSTRUMENT =
  "## Instrument\n\n" +
  "`TOKENOMICS_CHANGE`, 7-day window, quorum 5%, 60% supermajority, quadratic power from the pinned ever-held snapshot (25,686 wallets, floor(sqrt(balance))).";

export const BALLOT_A_SECTION_FAKE_TOKEN =
  "## Fake-token warning\n\n" +
  "Every $OMNOM token trading today is fake. The old chain is dead (Dogechain network stopped 2026-08-08). The only new OMNOM comes from a contract verifiably announced by us. Never share a seed phrase.";

/** Kept as a constant for the drift test / copy type: identical to v4's wording. */
export const BALLOT_A_FAKE_TOKEN_WARNING =
  "Every $OMNOM token trading today is fake. The old chain is dead (Dogechain network stopped 2026-08-08). The only new OMNOM comes from a contract verifiably announced by us. Never share a seed phrase.";

/**
 * Assemble the seeded description.
 *
 * @param denominatorSection optional — pass `BALLOT_A_DENOMINATOR_LEAVE_IN`
 *   or `BALLOT_A_DENOMINATOR_EXCLUDE` once the operator answers Q1. With no
 *   argument the slot marker stays in the text (unresolved, visible to the
 *   copy lane — never a silent default).
 */
export function buildBallotADescription(denominatorSection?: string): string {
  return [
    "## The question",
    BALLOT_A_SECTION_QUESTION,
    BALLOT_A_SECTION_WHAT_IT_DOES,
    BALLOT_A_SECTION_WALLET_TODAY,
    denominatorSection ?? BALLOT_A_DENOMINATOR_SLOT,
    BALLOT_A_SECTION_QUORUM_FALLBACK,
    BALLOT_A_SECTION_INSTRUMENT,
    BALLOT_A_SECTION_FAKE_TOKEN,
  ].join("\n\n");
}

/** The default description (denominator slot unresolved — operator Q1 is open). */
export const BALLOT_A_DESCRIPTION = buildBallotADescription();

/** How long the ballot runs — SEQUENCE DEFAULT, operator confirmation pending. */
export const BALLOT_A_WINDOW_HOURS = 7 * 24;

/** Interval from the chain ballot close to this ballot's open (plan §6). */
export const BALLOT_A_OPENS_AT = "2027-01-10T17:00:00.000Z";
export const BALLOT_A_CLOSES_AT = "2027-01-17T17:00:00.000Z";

/** Quorum override stored on the row (the Wave-1 5% headline). */
export const BALLOT_A_QUORUM_REQUIRED = 5;

/** Metadata stored on the proposal row (no `options` — this is not a chain election). */
export const BALLOT_A_TAGS = ["689-ballot", "claim", "ballot-a"] as const;

/**
 * True when the proposal is a Ballot-A-shaped legacy proposal: TOKENOMICS_CHANGE
 * with no chain option roster. Kept tiny on purpose — the engine already
 * handles the path; this is only for the drift test and future guards.
 */
export function isBallotAProposal(proposal: Pick<Proposal, "type" | "metadata">): boolean {
  if (proposal.type !== BALLOT_A_TYPE) return false;
  const meta = (proposal.metadata ?? {}) as unknown as Record<string, unknown>;
  return meta.options === undefined;
}
