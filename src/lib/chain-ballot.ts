/**
 * CHAIN_SELECTION multi-option ballot (ballot v4, 2026-12-24).
 *
 * A CHAIN_SELECTION proposal with an ordered `options` array in its metadata
 * is a multi-option election, not a FOR/AGAINST/ABSTAIN one:
 *
 *   - the voter picks exactly ONE option (choice = the option's stable `value`)
 *   - the votes table stores that value in `choice` (TEXT — the CHECK
 *     constraint only covers the three legacy values on rows that use them, so
 *     new chain-option values are admitted by the extended table definition)
 *   - the tally counts quadratic voting power per option
 *   - the winner is the option with the most power; the result carries the
 *     quorum / fallback line the ballot copy promised
 *
 * This module is the single source of truth for the option shape, the legacy
 * FOR/AGAINST/ABSTAIN adapter, the tally math, and the copy/labels. Both the
 * server routes and the client components import it — never duplicate the
 * option list.
 */
import type { Proposal } from "@/types";

/** Stable choice value stored in the votes table for one chain option. */
export type ChainOptionValue = string;

export interface ChainOption {
  /** Stable, URL/SQL-safe value stored in votes.choice (e.g. "dogeos"). */
  value: ChainOptionValue;
  /** 1-based ballot order (ballot v4: DogeOS 1 … Base 4). */
  order: number;
  /** Exact option label printed on the ballot (Moxie copy §1, verbatim). */
  label: string;
  /**
   * Short display-only label for tally rows / mobile (Moxie review
   * 2026-12-24: the §4 X-thread short forms). Never used on the ballot card —
   * the card keeps the full §1 label.
   */
  shortLabel: string;
  /**
   * Whether the option is deployable today. DogeOS is NOT LIVE YET: a vote
   * for it means holding the relaunch until DogeOS mainnet launches.
   */
  live: boolean;
  /** Full neutral blurb (Moxie copy §2, verbatim) — what it is, good, risk. */
  blurb: string;
  /** Chain ID when the option is a real chain (reference data, not copy). */
  chainId?: number;
}

/**
 * Ballot v4 option roster (operator ruling 2026-12-24, `t_44bbe7b4`):
 * DogeOS #1 (not live yet — vote to wait for DogeOS mainnet), Ethereum mainnet
 * #2, Robinhood Chain #3, Base #4. Solana is cut. "No relaunch" (option 5) was
 * removed by the operator copy pass 2027-01-01 before the ballot went live.
 *
 * Labels are the exact strings from the ballot copy §1. Do not reorder, do
 * not add Solana, do not add a mapping conditional.
 */
export const BALLOT_V4_OPTIONS: ChainOption[] = [
  {
    value: "dogeos",
    order: 1,
    label: "DogeOS, launching imminently: vote to relaunch on DogeOS",
    shortLabel: "DogeOS, launching soon",
    live: false,
    chainId: 1122005,
    blurb:
      "NOT LIVE TODAY, BUT IMMINENT. DogeOS mainnet has not launched yet, and it could launch any day now or within the coming weeks. Until then only the Chikyu testnet is running (chain ID 6281971), with no mainnet RPC and no explorer.\n\n" +
      "Choosing this means the relaunch waits for DogeOS mainnet, then deploys there. It is the natural home: DOGE-native gas, DOGE heritage, and standard Ethereum address format so every ever-held wallet maps 1:1 with no new wallet.\n\n" +
      "It is also the upside play: getting in on a fresh new chain while the hype is still building, with a token whose price is directly correlated to $DOGE, and the natural next step from Dogechain now on zkEVM tech.\n\n" +
      "Risk to know: the wait depends on a launch that has not happened yet, nothing is deployed until then, and the testnet could change before mainnet.",
  },
  {
    value: "ethereum",
    order: 2,
    label: "Ethereum mainnet",
    shortLabel: "Ethereum mainnet",
    live: true,
    chainId: 1,
    blurb:
      "Live now. The most battle-tested chain on the list, and the safest place for the claim contract itself. Every ever-held wallet is an Ethereum-style address, so addresses map 1:1.\n\n" +
      "There is a real Dogecoin tie here. Vitalik Buterin, the founder of Ethereum, is the largest $OMNOM holder: the wallet holds 689T, 68.9% of the entire supply. He has said Dogecoin should be the second cryptocurrency after Bitcoin, and Dogechain, where $OMNOM launched, was an EVM-compatible side-chain.\n\n" +
      "Risk to know: mainnet is not where memecoin trading happens, so the launch market would be thin, and gas is the highest of the live options if the network gets busy: about $0.03 per claim and $0.05 per swap today at 0.19 gwei, and it rises if the base fee rises.",
  },
  {
    value: "robinhood",
    order: 3,
    label: "Robinhood Chain",
    shortLabel: "Robinhood Chain",
    live: true,
    chainId: 4663,
    blurb:
      "Live now (chain ID 4663, Arbitrum Orbit, gas paid in ETH, about $0.003 per claim). Addresses map 1:1. It has real memecoin volume (PONS/WETH about $3.05M in 24h) and a Uniswap v3 factory.\n\n" +
      "There is a strong Dogecoin tie here too. Robinhood is the largest known exchange holder of Dogecoin, holding about 20% of the entire supply.\n\n" +
      "Risk to know: no $DOGE spot market exists there (only dust and rugged pools), so the seed would be 1000 DOGE swapped to WETH. It is a young chain, tokenized stocks lead it, and withdrawals back to L1 take about 7 days.",
  },
  {
    value: "base",
    order: 4,
    label: "Base",
    shortLabel: "Base",
    live: true,
    chainId: 8453,
    blurb:
      "Live now (chain ID 8453). Deepest retail memecoin flow of the live options, EVM 1:1, cheap: about $0.001 per claim. Aerodrome, Uniswap and bridges are all there.\n\n" +
      "Risk to know: crowded, and no DOGE tie. Lookalike $OMNOM pools already exist on Base and are not ours.",
  },
];

/** The ballots this module accepts as multi-option choices (legacy values excluded). */
const LEGACY_CHOICES = new Set(["FOR", "AGAINST", "ABSTAIN"]);

/**
 * Ballot v4 description — the single source of truth.
 *
 * Operator copy pass 2026-12-26 (`t_ae2c4c7d`): the "Not on this ballot (later
 * topics, voted separately)" block is gone. What replaces it is pertinent to
 * THIS vote: why only EVM chains are eligible, and where the quorum/fallback
 * rule comes from.
 *
 * FACT CHECK (2026-12-26): the Wave 1 referendum (Nov 2026) ratified the 5%
 * global default quorum (Q1, EXECUTED as consensus-fallback: 11,050,399 power,
 * 1.90% of 5%, 19 unique wallets) and the pass threshold (Q2). The 51%
 * winner-share and 25-unique-wallet numbers are NOT Wave 1's — they are the
 * ballot-v4 chain-election guardrails (CHAIN_ELECTION_WIN_SHARE_FLOOR /
 * CHAIN_ELECTION_UNIQUE_VOTER_FLOOR below), adopted as the disclosed
 * consensus-fallback rule for this election (2026-12-21 D3). State them
 * separately so the ballot never claims the referendum voted on a number it
 * never saw. Wave 1 had 19 voters, so "25 unique wallets" cannot be its record.
 */
export const BALLOT_V4_DESCRIPTION = `## The question

**Which chain should $OMNOM relaunch on?** One question, four options, one ballot per ever-held wallet.

## Why these four chains

Only EVM-compatible chains are eligible. The snapshot records Ethereum-format addresses (every ever-held $OMNOM wallet), and those addresses map 1:1 onto every option here with no new wallet and no bridge. A non-EVM chain would need a different address format, so it is not on this ballot.

## Quorum and fallback

Both numbers below were fixed before voting opens, and they are not new for this ballot.

The 5% quorum was ratified in the Wave 1 referendum (Nov 2026) as the global default quorum.

The consensus fallback is this election's rule, disclosed in advance: if quorum is not reached, the most-voted option is adopted as the community's working consensus only when it holds at least 51% of the voting power cast and at least 25 unique wallets voted. The adopting address declares intent for 24 hours, then the outcome is recorded as consensus-fallback. This is core-community ratification, not a mass mandate.

- Quorum: 5% of participating quadratic power. If quorum is met, the option with the most voting power wins.
- Below those floors: no mandate, and the question carries to the next ballot.

## Instrument

\`CHAIN_SELECTION\`, 14-day window, quorum 5%, quadratic power from the pinned ever-held snapshot (25,686 wallets, floor(sqrt(balance))).

## Fake-token warning

Every $OMNOM token trading today is fake. The old chain is dead (Dogechain network stopped 2026-08-08). The only new OMNOM comes from a contract verifiably announced by us. Never share a seed phrase.`;

/**
 * Read the option roster from a proposal's metadata.
 *
 * Order of precedence:
 *   1. `metadata.options` — the explicit list saved on this proposal when it
 *      was created/edited (array of {value,label,...} — only `value` and
 *      `label` are required; the rest is filled from BALLOT_V4_OPTIONS when
 *      the value matches, or sensible defaults otherwise).
 *   2. `metadata.candidateChains` — the legacy ChainSelectionMeta shape
 *      (chainId/chainName/rationale), mapped to options so an older
 *      CHAIN_SELECTION proposal never renders as an empty ballot.
 *   3. `null` — no multi-option roster: the proposal is a plain
 *      FOR/AGAINST/ABSTAIN ballot.
 */
export function getChainOptions(proposal: Pick<Proposal, "type" | "metadata">): ChainOption[] | null {
  if (proposal.type !== "CHAIN_SELECTION") return null;
  const meta = (proposal.metadata ?? {}) as unknown as Record<string, unknown>;

  const rawOptions = meta.options;
  if (Array.isArray(rawOptions) && rawOptions.length > 0) {
    const out: ChainOption[] = [];
    rawOptions.forEach((raw, index) => {
      if (!raw || typeof raw !== "object") return;
      const r = raw as Record<string, unknown>;
      const value = typeof r.value === "string" ? r.value.trim() : "";
      const label = typeof r.label === "string" ? r.label.trim() : "";
      if (!value || !label) return;
      const canonical = BALLOT_V4_OPTIONS.find((o) => o.value === value);
      out.push({
        value,
        order: typeof r.order === "number" ? r.order : index + 1,
        label,
        shortLabel:
          typeof r.shortLabel === "string" && r.shortLabel.trim()
            ? r.shortLabel.trim()
            : canonical?.shortLabel ?? label,
        live: typeof r.live === "boolean" ? r.live : canonical?.live ?? true,
        blurb: typeof r.blurb === "string" ? r.blurb : canonical?.blurb ?? "",
        chainId: typeof r.chainId === "number" ? r.chainId : canonical?.chainId,
      });
    });
    if (out.length > 0) {
      return out.sort((a, b) => a.order - b.order);
    }
  }

  const candidateChains = meta.candidateChains;
  if (Array.isArray(candidateChains) && candidateChains.length > 0) {
    const out: ChainOption[] = [];
    candidateChains.forEach((raw, index) => {
      if (!raw || typeof raw !== "object") return;
      const r = raw as Record<string, unknown>;
      const chainName = typeof r.chainName === "string" ? r.chainName.trim() : "";
      if (!chainName) return;
      const value = chainName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      out.push({
        value,
        order: index + 1,
        label: chainName,
        shortLabel: chainName,
        live: true,
        blurb: typeof r.rationale === "string" ? r.rationale : "",
        chainId: typeof r.chainId === "number" ? r.chainId : undefined,
      });
    });
    if (out.length > 0) return out;
  }

  return null;
}

/** True when this proposal is a multi-option chain election. */
export function isChainBallot(proposal: Pick<Proposal, "type" | "metadata">): boolean {
  return getChainOptions(proposal) !== null;
}

/**
 * Validate a cast choice against the proposal's ballot.
 *
 * Legacy ballots accept FOR/AGAINST/ABSTAIN. Multi-option chain ballots accept
 * ONLY a value present in the proposal's own option roster — an unknown value
 * is rejected (never silently stored).
 */
export function isValidChoiceForProposal(
  proposal: Pick<Proposal, "type" | "metadata">,
  choice: string,
): boolean {
  const options = getChainOptions(proposal);
  if (options) return options.some((o) => o.value === choice);
  return LEGACY_CHOICES.has(choice);
}

/** Per-option tally row used by the results component and the finalizer. */
export interface ChainOptionTally {
  value: ChainOptionValue;
  order: number;
  /** Full ballot label (ballot card). */
  label: string;
  /** Short display label for tally rows / mobile (Moxie review 2026-12-24). */
  shortLabel: string;
  live: boolean;
  /** Quadratic voting power for this option. */
  power: number;
  /** Share of all power voted, 0-100. */
  share: number;
  /** Unique wallets that picked this option. */
  voters: number;
  /** True for the option with the most power (null when nothing was voted). */
  leading: boolean;
  /** True when two or more options share the top power (show "Tied", not "Leading"). */
  tied: boolean;
}

export interface ChainBallotResult {
  options: ChainOptionTally[];
  /** Winning option (most power); null when no ballots were cast. */
  winner: ChainOptionTally | null;
  /** Total quadratic power voted across every option. */
  totalPower: number;
  /** Unique wallets that cast a ballot. */
  uniqueVoters: number;
  /** Share of the pinned snapshot power that participated (0-100). */
  turnoutPercent: number;
  /** Quorum bar as a percent (e.g. 5). */
  quorumRequired: number;
  /** Did participation reach the quorum bar? */
  quorumMet: boolean;
  /**
   * Consensus-fallback verdict: the winner is the working consensus when the
   * ballot MET quorum OR the disclosed fallback applies (unique-voter floor
   * and — when quorum was missed — a published fallback is in force).
   * Always paired with `fallbackLine` in the UI copy.
   */
  fallback: {
    applies: boolean;
    /** Unique voters at count time. */
    uniqueVoters: number;
    /** Required unique-voter floor for an election (ballot v4: 25). */
    uniqueVoterFloor: number;
    /** Winner's share of ALL votes cast, 0-100. */
    winShare: number;
    /** Winner's share of votes cast for a decided option, 0-100. */
    winShareOfDecided: number;
  };
  /** One-line verdict string shown under the tally ("Quorum met — …"). */
  verdictLine: string;
}

/** Unique-voter floor for a chain election (ballot v4, operator ruling). */
export const CHAIN_ELECTION_UNIQUE_VOTER_FLOOR = 25;

/**
 * Winner-share guardrail for a chain election's consensus fallback.
 *
 * The ballot copy (Moxie, 2026-12-24, corrected 2026-12-25; 51% floor per
 * operator copy pass 2027-01-01) states "at least 51%
 * of the voting power cast" — the FOR + AGAINST phrasing was Wave 1 vocabulary
 * and does not exist on a multi-option ballot.
 * On a multi-option election there is no FOR/AGAINST split: the equivalent
 * quantity is the winning option's share of ALL voting power cast, which is
 * what the `/adopt-consensus` route must enforce for a CHAIN_SELECTION so the
 * display line and the enforcement agree. Wave 1 (FOR/AGAINST) uses its own
 * verified tally path and is NOT changed by this.
 */
export const CHAIN_ELECTION_WIN_SHARE_FLOOR = 0.51;

/**
 * Evaluate the ballot v4 consensus-fallback guardrails for a chain election.
 * `winShare` is 0-1 (winner power / all power cast on the roster options).
 * Returns the per-guardrail verdicts the route records in `fallbackGuardrails`.
 */
export function chainFallbackGuardrails(input: {
  winShare: number;
  uniqueVoters: number;
}): {
  meetsWinShare: boolean;
  meetsUniqueVoters: boolean;
  ok: boolean;
  requiredWinShare: number;
  requiredUniqueVoters: number;
} {
  const meetsWinShare = input.winShare >= CHAIN_ELECTION_WIN_SHARE_FLOOR;
  const meetsUniqueVoters = input.uniqueVoters >= CHAIN_ELECTION_UNIQUE_VOTER_FLOOR;
  return {
    meetsWinShare,
    meetsUniqueVoters,
    ok: meetsWinShare && meetsUniqueVoters,
    requiredWinShare: CHAIN_ELECTION_WIN_SHARE_FLOOR,
    requiredUniqueVoters: CHAIN_ELECTION_UNIQUE_VOTER_FLOOR,
  };
}

/**
 * Tally a chain ballot from raw per-choice rows.
 *
 * `rows` come from `SELECT choice, SUM(voting_power) AS total, COUNT(*) AS voters
 * FROM votes WHERE proposal_id = ? GROUP BY choice` — the votes route and the
 * finalizer both pass that shape.
 */
export function tallyChainBallot(
  options: ChainOption[],
  rows: Array<{ choice: string; total: number; voters: number }>,
  totalPower: number,
  quorumRequired: number,
): ChainBallotResult {
  const byValue = new Map<string, { power: number; voters: number }>();
  let totalVotedPower = 0;
  let uniqueVoters = 0;
  for (const r of rows) {
    if (LEGACY_CHOICES.has(r.choice)) continue;
    if (!options.some((o) => o.value === r.choice)) continue;
    const prev = byValue.get(r.choice) ?? { power: 0, voters: 0 };
    prev.power += Number(r.total ?? 0);
    prev.voters += Number(r.voters ?? 0);
    byValue.set(r.choice, prev);
    totalVotedPower += Number(r.total ?? 0);
    uniqueVoters += Number(r.voters ?? 0);
  }

  const counted: ChainOptionTally[] = options.map((o) => {
    const entry = byValue.get(o.value) ?? { power: 0, voters: 0 };
    return {
      value: o.value,
      order: o.order,
      label: o.label,
      shortLabel: o.shortLabel,
      live: o.live,
      power: entry.power,
      share: totalVotedPower > 0 ? (entry.power / totalVotedPower) * 100 : 0,
      voters: entry.voters,
      leading: false,
      tied: false,
    };
  });
  counted.sort((a, b) => a.order - b.order);

  let winner: ChainOptionTally | null = null;
  for (const row of counted) {
    if (row.power > 0 && (winner === null || row.power > winner.power)) winner = row;
  }
  if (winner) winner.leading = true;
  // A tie at the top is NOT a lead: no "Leading" badge, show "Tied" instead
  // (Moxie review 2026-12-24: "Leading" only on the winner; "Tied" on a tie).
  const tied =
    winner !== null && counted.filter((r) => r.power === winner.power).length > 1;
  if (tied) {
    for (const row of counted) {
      if (row.power === winner!.power) row.tied = true;
    }
  }
  // On a tie nobody leads — the badge is "Tied", and the winner is the
  // earliest ballot option only for deterministic record-keeping.
  if (tied && winner) winner.leading = false;

  const turnoutPercent = totalPower > 0 ? (totalVotedPower / totalPower) * 100 : 0;
  const quorumMet = quorumRequired > 0 ? turnoutPercent >= quorumRequired : turnoutPercent > 0;

  const winShare = winner && totalVotedPower > 0 ? (winner.power / totalVotedPower) * 100 : 0;
  // Ballot v4 fallback guardrails (2026-12-21 D3): the winner must hold at
  // least 51% of the power cast AND at least 25 unique wallets must have
  // voted. Same function the /adopt-consensus route enforces.
  const guard = chainFallbackGuardrails({
    winShare: winShare / 100,
    uniqueVoters,
  });
  const fallbackApplies = winner !== null && guard.ok;

  let verdictLine: string;
  if (!winner) {
    verdictLine = "No ballots cast yet.";
  } else if (quorumMet) {
    verdictLine = `Quorum met: ${turnoutPercent.toFixed(2)}% of ${quorumRequired}% required — ${winner.shortLabel} leads with ${winShare.toFixed(1)}% of voting power.`;
  } else {
    verdictLine = `Quorum not met: ${turnoutPercent.toFixed(2)}% of ${quorumRequired}% required — ${winner.shortLabel} leads with ${winShare.toFixed(1)}% of voting power.`;
  }

  return {
    options: counted,
    winner,
    totalPower: totalVotedPower,
    uniqueVoters,
    turnoutPercent,
    quorumRequired,
    quorumMet,
    fallback: {
      applies: fallbackApplies,
      uniqueVoters,
      uniqueVoterFloor: CHAIN_ELECTION_UNIQUE_VOTER_FLOOR,
      winShare,
      winShareOfDecided: winShare,
    },
    verdictLine,
  };
}

/**
 * Publishable "quorum / fallback line" — the sentence the ballot promised
 * (ballot v4 §5): Wave 1's ratified 5% headline quorum with the disclosed
 * consensus fallback. Rendered under the tally and in the results card.
 */
export function quorumFallbackLine(
  result: Pick<ChainBallotResult, "quorumRequired" | "quorumMet" | "uniqueVoters">,
): string {
  // Moxie's exact wording (copy review 2026-12-24, matches decision notes
  // 2026-12-21 D3): the 51% winner-share guardrail and the 24h intent +
  // cooling-off are part of the published rule and must be on the ballot.
  // Do NOT reword, shorten, or add a "later ratification vote" clause.
  const head = `Quorum: ${result.quorumRequired}% of participating quadratic power.`;
  if (result.quorumMet) {
    return `${head} If quorum is met, the option with the most voting power wins.`;
  }
  return (
    `${head} If quorum is not reached, the most-voted option is adopted as the community's ` +
    `working consensus only if it holds at least ${CHAIN_ELECTION_WIN_SHARE_FLOOR * 100}% of the voting power cast and at least ` +
    `${CHAIN_ELECTION_UNIQUE_VOTER_FLOOR} unique wallets voted. The adopting address declares ` +
    `intent for 24 hours, then the outcome is recorded as consensus-fallback. This is ` +
    `core-community ratification, not a mass mandate.`
  );
}

/** Plain-language verdict for a finalized chain ballot (results rows). */
export function finalizedChainOutcomeLine(
  result: ChainBallotResult,
  status: string,
): string {
  if (!result.winner) return "No ballots were cast.";
  if (status === "PASSED" || status === "EXECUTED") {
    return `${result.winner.label} won with ${result.fallback.winShare.toFixed(1)}% of voting power (${result.uniqueVoters} unique voters, ${result.turnoutPercent.toFixed(2)}% turnout).`;
  }
  if (status === "EXPIRED") {
    return `Quorum not met (${result.turnoutPercent.toFixed(2)}% of ${result.quorumRequired}%). ${result.winner.label} led with ${result.fallback.winShare.toFixed(1)}% and stands as the working consensus under the published fallback rule.`;
  }
  return `Most-voted: ${result.winner.label} (${result.fallback.winShare.toFixed(1)}%).`;
}

/** Slug-safe choice value for a label (used by the create wizard). */
export function choiceValueFromLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}
