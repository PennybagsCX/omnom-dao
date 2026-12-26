"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConnectCta } from "@/components/wallet/connect-cta";
import { QuorumProgress } from "@/components/shared/quorum-progress";
import { Markdown } from "@/components/shared/markdown";
import {
  queryKeys,
  useCurrentUser,
  useProposalDetail,
  useCastVote,
  useChangeVote,
} from "@/lib/api";
import {
  getChainOptions,
  quorumFallbackLine,
  tallyChainBallot,
  type ChainBallotResult,
  type ChainOption,
  type ChainOptionTally,
} from "@/lib/chain-ballot";
import { cn, formatDateTime } from "@/lib/utils";
import { ProposalStatus, type Proposal } from "@/types";
import { useQueryClient } from "@tanstack/react-query";

/**
 * Multi-option chain ballot UI (ballot v4, 2026-12-24).
 *
 * One card per option — ordered by the ballot (DogeOS #1 → No relaunch #5) —
 * with the exact label and neutral blurb from the DAO copy doc, the live share
 * of voting power, and click-to-vote. Reuses the same detail query + vote
 * mutations as the FOR/AGAINST ballots, so a cast from /vote or the proposal
 * page updates both surfaces.
 *
 * Rendered ONLY when the proposal's metadata carries an `options` roster (or
 * legacy `candidateChains`); FOR/AGAINST proposals never see this component.
 */
export interface ChainBallotProps {
  proposalId: string;
  /** Server-rendered proposal (for the option roster + window state). */
  proposal: Proposal;
  /** Server-rendered fallback result (before the live query resolves). */
  chainResult: ChainBallotResult | null;
  className?: string;
}

function optionShare(row: ChainOptionTally, result: ChainBallotResult | null): number {
  if (result && result.totalPower > 0) return row.share;
  return 0;
}

export function ChainBallotCards({ proposalId, proposal, chainResult: fallback, className }: ChainBallotProps) {
  const qc = useQueryClient();
  // One confirmation step: the first click ("Vote") stages the choice on that
  // card and the button becomes "Confirm vote"; the second click casts it.
  // No second modal (Moxie review 2026-12-24: the button must read Vote /
  // Confirm vote, not Select — this is a binding ballot, not a filter).
  const [pendingChoice, setPendingChoice] = useState<string | null>(null);
  const { data: me } = useCurrentUser({ retry: false });
  const { data: detail } = useProposalDetail(proposalId);
  const castVote = useCastVote(proposalId);
  const changeVote = useChangeVote(proposalId);

  const options = useMemo(() => getChainOptions(proposal) ?? [], [proposal]);
  const live = detail?.proposal ?? proposal;
  const result = detail?.chainResult ?? fallback;
  const isActive = live.status === ProposalStatus.ACTIVE;
  const paused = Boolean(live.pausedAt);
  const myChoice = detail?.myVote?.choice ?? null;
  const isMutating = castVote.isPending || changeVote.isPending;

  const startMs = proposal.votingStartsAt ? Date.parse(proposal.votingStartsAt) : null;
  // Wall-clock read is intentionally render-scoped: the server-rendered window
  // flag is the authority until the detail query resolves (same pattern as
  // ProposalBallotCards). eslint-disable-next-line react-hooks/purity
  // eslint-disable-next-line react-hooks/purity
  const notStarted = isActive && startMs !== null && Date.now() < startMs;

  const canVote =
    isActive && !notStarted && !paused && Boolean(me) && detail !== undefined && !isMutating;

  const rows: ChainOptionTally[] =
    result?.options ??
    options.map((o) => ({
      value: o.value,
      order: o.order,
      label: o.label,
      shortLabel: o.shortLabel,
      live: o.live,
      power: 0,
      share: 0,
      voters: 0,
      leading: false,
      tied: false,
    }));

  const castChoice = (choice: ChainOption["value"]) => {
    if (!canVote || choice === myChoice) return;
    // Teeny bit of feedback parity with the FOR/AGAINST flow: the mutation
    // hooks already toast on success/failure and invalidate the detail key.
    void (myChoice ? changeVote : castVote).mutateAsync(choice, {
      onSuccess: () => {
        setPendingChoice(null);
        qc.invalidateQueries({ queryKey: queryKeys.proposalDetailPrefix(proposalId) });
      },
    });
  };

  // First click stages the option (button reads "Confirm vote"); the second
  // click on the same card casts it.
  const handleChoice = (choice: ChainOption["value"]) => {
    if (!canVote || choice === myChoice) return;
    if (pendingChoice !== choice) {
      setPendingChoice(choice);
      return;
    }
    castChoice(choice);
  };

  const buttonLabel = (optionValue: string, selected: boolean): string => {
    if (selected) return "Vote submitted";
    if (pendingChoice === optionValue) return "Confirm vote";
    return "Vote";
  };

  if (options.length === 0) return null;

  return (
    <div className={cn("space-y-4", className)} data-testid="chain-ballot">
      {!isActive ? (
        <div className="rounded-xl border border-border bg-bg-elevated/40 p-6 text-center">
          <p className="text-sm font-medium text-muted-foreground">
            Voting has ended — results are final below.
          </p>
        </div>
      ) : null}

      {isActive && paused ? (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-6 text-center">
          <p className="text-sm font-medium text-foreground">Voting paused</p>
          <p className="text-sm text-muted-foreground">
            An administrator paused this vote — ballots are accepted again once it resumes.
          </p>
        </div>
      ) : null}

      {notStarted && proposal.votingStartsAt ? (
        <div className="rounded-xl border border-border bg-bg-elevated/40 p-6 text-center">
          <p className="text-sm font-medium text-foreground">Voting has not started yet</p>
          <p className="text-sm text-muted-foreground">
            Voting opens {formatDateTime(proposal.votingStartsAt)} — the ballot unlocks automatically.
          </p>
        </div>
      ) : null}

      {!me && isActive && !notStarted && (
        <div className="rounded-xl border border-border bg-bg-elevated/40 p-6 text-center">
          <p className="mb-1 text-sm font-medium text-foreground">Connect to vote</p>
          <p className="mb-4 text-sm text-muted-foreground">
            One ballot per ever-held snapshot wallet, weighted by √(balance).
          </p>
          <ConnectCta>Connect Wallet</ConnectCta>
        </div>
      )}

      {/* Ballot options — ballot v4 order, exact labels from the copy doc. */}
      <ol className="space-y-3">
        {options.map((option) => {
          const row = rows.find((r) => r.value === option.value);
          const selected = myChoice === option.value;
          const share = row ? optionShare(row, result) : 0;
          return (
            <li key={option.value}>
              <Card
                data-testid={`chain-option-${option.value}`}
                className={cn(
                  "transition-all",
                  canVote && "cursor-pointer",
                  selected && "border-gold/40 bg-gold/5",
                  canVote && !selected && "hover:border-border/50",
                )}
                onClick={() => handleChoice(option.value)}
              >
                <CardContent className="p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gold font-mono text-sm font-extrabold leading-none text-white"
                          style={{ WebkitTextStroke: "0.9px #000000", paintOrder: "stroke fill" }}
                        >
                          {option.order}
                        </span>
                        <h3
                          className={cn(
                            "text-base font-semibold leading-snug",
                            selected ? "text-gold" : "text-foreground",
                          )}
                        >
                          {option.label}
                        </h3>
                        {selected && (
                          <span className="flex items-center gap-1 rounded-full bg-gold/15 px-2 py-0.5 text-xs text-gold">
                            <CheckCircle2 className="h-3 w-3" aria-hidden /> Your vote
                          </span>
                        )}
                        {!option.live && (
                          <span className="rounded-full border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-400">
                            Not live yet
                          </span>
                        )}
                      </div>
                      {/* Neutral blurb (Moxie copy §2 verbatim) */}
                      {option.blurb ? (
                        <div className="mt-2 text-sm text-muted-foreground">
                          <Markdown>{option.blurb}</Markdown>
                        </div>
                      ) : null}
                      {row && (
                        <p className="mt-2 text-xs text-text-dim">
                          {row.voters} {row.voters === 1 ? "wallet" : "wallets"} ·{" "}
                          {row.power.toLocaleString("en-US")} voting power
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-col items-center gap-2 sm:items-end">
                      <div className="text-center">
                        <div className="font-mono text-lg font-bold text-gold">
                          {share.toFixed(1)}%
                        </div>
                        <div className="text-xs text-text-dim">Current results</div>
                      </div>
                      {canVote && (
                        <Button
                          size="sm"
                          variant={selected ? "default" : "outline"}
                          className={cn(
                            "shrink-0",
                            selected && "bg-gold text-gold-foreground hover:bg-gold/90",
                          )}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleChoice(option.value);
                          }}
                          disabled={selected || isMutating}
                        >
                          {buttonLabel(option.value, selected)}
                        </Button>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ol>

      {isMutating && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 text-sm text-muted-foreground"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Casting vote…
        </div>
      )}

      {isActive && me && (
        <p className="text-center text-xs text-text-dim">
          One wallet, one vote · quadratic power = √(ever-held snapshot balance) · changeable until close.
        </p>
      )}
    </div>
  );
}

/** Live tally bars + quorum/fallback line for a multi-option chain ballot. */
export function ChainBallotResults({
  proposalId,
  proposal,
  chainResult: fallback,
  totalPower,
  className,
}: {
  proposalId: string;
  proposal: Proposal;
  chainResult: ChainBallotResult | null;
  totalPower: number;
  className?: string;
}) {
  const { data: detail } = useProposalDetail(proposalId);
  const live = detail?.proposal ?? proposal;
  const result = detail?.chainResult ?? fallback;
  const options = useMemo(() => getChainOptions(proposal) ?? [], [proposal]);

  // Live recompute from the detail payload when the server result is absent
  // (e.g. a just-cast vote before the detail refetch lands).
  const computed = useMemo(() => {
    if (result) return result;
    return tallyChainBallot(options, [], totalPower, live.quorumRequired);
  }, [result, options, totalPower, live.quorumRequired]);

  const rows = computed.options;
  const winner = computed.winner;

  return (
    <div className={cn("space-y-3", className)} data-testid="chain-ballot-results">
      {rows.map((row) => (
        <div key={row.value} className="space-y-2">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className={cn("font-medium", row.leading ? "text-gold" : "text-foreground")}>
              {/* Short display label (Moxie review 2026-12-24: §4 X-thread
                  forms) — the full §1 label stays on the ballot cards. */}
              {row.order}. {row.shortLabel}
              {row.leading && !row.tied && (
                <span className="ml-2 rounded-full bg-gold/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gold">
                  Leading
                </span>
              )}
              {row.tied && (
                <span className="ml-2 rounded-full bg-bg-elevated px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Tied
                </span>
              )}
            </span>
            <span className="shrink-0 font-mono font-bold text-gold">
              {row.share.toFixed(1)}%
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full border border-border bg-bg-elevated">
            <div
              className={cn(
                "h-full transition-all duration-500",
                row.leading ? "bg-gold" : "bg-slate-500",
              )}
              style={{ width: `${Math.max(row.share, 0)}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-xs text-text-dim">
            <span>
              {row.power.toLocaleString("en-US")} voting power · {row.voters}{" "}
              {row.voters === 1 ? "voter" : "voters"}
            </span>
          </div>
        </div>
      ))}

      <QuorumProgress
        className="pt-2"
        achieved={computed.turnoutPercent}
        required={computed.quorumRequired}
      />

      {/* Quorum / fallback line — the disclosed rule, printed plainly. */}
      <p className="text-xs text-text-dim" data-testid="chain-quorum-fallback-line">
        {quorumFallbackLine(computed)}
      </p>

      {winner && (
        <p className="text-center text-sm" data-testid="chain-ballot-verdict">
          <span className="font-semibold text-gold">{winner.shortLabel}</span>{" "}
          <span className="text-muted-foreground">
            {computed.options.some((o) => o.tied)
              ? "tied at"
              : "leads with"}{" "}
            {computed.fallback.winShare.toFixed(1)}% of voting power ·{" "}
            {computed.uniqueVoters}/{computed.fallback.uniqueVoterFloor} unique voters
          </span>
        </p>
      )}
    </div>
  );
}
