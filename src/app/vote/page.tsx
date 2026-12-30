import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  HelpCircle,
  History,
  Vote as VoteIcon,
} from "lucide-react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { ClassBreakdownCard } from "@/components/shared/class-breakdown";
import { FinalizedProposalRow } from "@/components/results/finalized-proposal-row";
import { ReferendumProgressToast } from "@/components/vote/referendum-progress-toast";
import { ReferendumQuestionPickerLive } from "@/components/vote/referendum-question-picker-live";
import { Markdown } from "@/components/shared/markdown";
import { ProposalStatusBadge } from "@/components/shared/proposal-status-badge";
import {
  ProposalBallotCards,
  ProposalVoteAdminControls,
  ProposalVoteDiscussion,
  ProposalVoteReactions,
  ProposalVoteResults,
} from "@/components/proposals/proposal-vote-actions";
import { YourBallotsCast } from "@/components/vote/your-ballots-cast";
import { ChainBallotCards, ChainBallotResults } from "@/components/proposals/chain-ballot";
import { getChainOptions, tallyChainBallot, type ChainBallotResult } from "@/lib/chain-ballot";
import { db } from "@/lib/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CountdownTimer } from "@/components/shared/countdown-timer";
import { EmptyState } from "@/components/shared/empty-state";
import { PROPOSAL_TYPE_CONFIG } from "@/lib/constants";
import { FGE_VOTING_ENDS_AT, FGE_VOTING_STARTS_AT } from "@/lib/election";
import { buildResults, loadElection, tally } from "@/lib/election-tally";
import { FAQ_SECTIONS } from "@/lib/faq-data";
import {
  listFinalizedProposals,
  tallyProposalByHolderClass,
} from "@/lib/proposal-service";
import { loadReferendum, referendumQuestionLabel, type Referendum } from "@/lib/referendum";
import { pickVotePageBallot as pickBallot } from "@/lib/vote-page";
import { ShareButtons } from "@/components/shared/share-buttons";
import { formatDateTime, versionFromDate } from "@/lib/utils";
import { pinnedOrLiveDenominator, totalQuadraticPower } from "@/lib/voting-power";
import { ProposalStatus, type Proposal } from "@/types";

/** Live voting data — rendered per request, never prerendered at build time. */
export const dynamic = "force-dynamic";

// Bottom-of-page FAQ tile: the most useful voting questions + a path to the
// full FAQ (data shared with /faq via src/lib/faq-data.ts).
const votingFaq =
  FAQ_SECTIONS.find((s) => s.id === "voting")?.items.slice(0, 4) ?? [];
const totalFaqQuestions = FAQ_SECTIONS.reduce(
  (n, section) => n + section.items.length,
  0
);

export const metadata: Metadata = {
  title: "Vote",
  description:
    "Live OMNOM DAO governance votes and the full archive of past decisions — every outcome, tally, and quorum, open to everyone.",
  alternates: { canonical: "/vote" },
  openGraph: {
    title: "Vote · OMNOM DAO",
    description:
      "Live governance votes and the full archive of past OMNOM DAO decisions.",
    url: "/vote",
  },
};

/** UTC keeps the public window dates identical regardless of server locale. */
function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Pick the ONE vote the /vote hub shows above the fold.
 *
 * `loadReferendum` already returns the live proposals ordered by
 * `votingStartsAt DESC`. Two proposals can share a start timestamp (the
 * mock seed's quorum-default and the ballot-v4 chain election both open at
 * noon ET on Dec 25 2026), so the SQL sort alone is not a tie-break. The
 * operator's relaunch ballot is the headline vote — when a live
 * CHAIN_SELECTION with a multi-option roster is live, it wins the tie.
 * Rule lives in `@/lib/vote-page` so it is unit-testable.
 */
function pickVotePageBallot(others: Proposal[]): Proposal | null {
  return pickBallot(others);
}

export default async function VotePage() {
  // Active votes come in two shapes: a tagged referendum (one campaign, N
  // question ballots — see src/lib/referendum.ts) or the classic single
  // live proposal. The referendum layout takes precedence; the legacy
  // single-proposal layout is untouched fallback for non-referendum votes.
  const { referendum, others, total } = await loadReferendum();
  const current = pickVotePageBallot(others);
  // The operator approves the ballot at noon ET, so `voting_starts_at` = approval
  // time. If the ballot is approved a little early it is ACTIVE with a start in
  // the future: the ballot card already says "Voting has not started yet", so
  // the header badge + countdown must not claim it is open either.
  const notStarted =
    current !== null &&
    current.votingStartsAt !== null &&
    Date.parse(current.votingStartsAt) > new Date().getTime();
  // Multi-option chain ballot (ballot v4): the live proposal renders the
  // 5-option card UI instead of FOR/AGAINST/ABSTAIN.
  const chainBallot = current !== null && getChainOptions(current) !== null;

  // Past votes = proposals that actually went to a vote; admin-rejected rows
  // (FAILED without a voting window) stay on /results and /proposals.
  const finalized = (await listFinalizedProposals()).filter((p) => p.votingEndsAt);
  // Order by close date, no fixed pin (t_d43570af): the FGE card yields to any
  // finalized vote whose window closed later (Wave 1 executed Nov 7 leads).
  const newestFinalizedEnds = finalized.reduce((max, p) => {
    const t = p.votingEndsAt ? new Date(p.votingEndsAt).getTime() : 0;
    return Number.isFinite(t) && t > max ? t : max;
  }, 0);
  // The newest-decided EXECUTED vote gets the hero/breakdown treatment above
  // the fold (t_d43570af design change) — same treatment the Foundational
  // Election hero had. Older finalized votes stay below as expandable history.
  const executedHero = finalized.filter(
    (p) =>
      p.status === "EXECUTED" &&
      p.votingEndsAt &&
      new Date(p.votingEndsAt).getTime() === newestFinalizedEnds,
  );
  const historyRows = finalized.filter((p) => !executedHero.includes(p));
  // Per-class turnout for every past vote card (1 indexed query per proposal;
  // class lookup is in-memory over the cached snapshot). Chain ballots pass
  // their option roster so byChoice is per-option, not FOR/AGAINST/ABSTAIN.
  const finalizedTallies = new Map(
    await Promise.all(
      finalized.map(
        async (p) => [p.id, await tallyProposalByHolderClass(p.id, getChainOptions(p))] as const,
      ),
    ),
  );

  // FGE — fall back to the pinned constants when the election row is missing
  // (same graceful degradation as /results; the row exists in prod and mock).
  const election = await loadElection();
  const fgeStartsAt = election?.voting_starts_at ?? FGE_VOTING_STARTS_AT;
  const fgeEndsAt = election?.voting_ends_at ?? FGE_VOTING_ENDS_AT;
  const counts = await tally();
  const totalBallots = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const results = buildResults(counts, totalBallots);
  const winner =
    results.reduce<(typeof results)[number] | null>(
      (best, r) => (r.count > 0 && (best === null || r.count > best.count) ? r : best),
      null,
    ) ?? null;
  const finalizedLead = newestFinalizedEnds > new Date(fgeEndsAt).getTime();
  const fgeCard = (
    <Link
      href="/governance-vote"
      data-testid="past-vote-fge"
      className="block rounded-lg border border-border bg-bg-elevated/30 p-4 transition-colors hover:border-gold/40"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
          Foundational Governance Election
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-gold">
          View election <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </span>
      </div>
      <div className="mt-1 text-xs text-text-dim">
        {formatDay(fgeStartsAt)} – {formatDay(fgeEndsAt)} (UTC)
      </div>
      <div className="mt-2 text-sm">
        {winner ? (
          <span className="text-muted-foreground">
            Outcome: <span className="font-medium text-gold">{winner.label}</span>{" "}
            elected · {winner.percentage.toFixed(1)}% of{" "}
            {totalBallots.toLocaleString()} ballots
          </span>
        ) : (
          <span className="text-muted-foreground">No ballots recorded</span>
        )}
      </div>
    </Link>
  );

  // Quorum denominator (cached per process) — powers the live turnout stat.
  // Degrade to 0 on artifact failure (same defense as the votes route and
  // finalize) so a snapshot problem can never 500 the hub.
  let totalPower = 0;
  try {
    totalPower = await totalQuadraticPower();
  } catch {
    // Stats read as zero turnout; the page still renders.
  }
  // Per-ballot quorum denominator: each proposal's PINNED value from vote
  // open (card t_bb3060e5); the live artifact total is only the legacy
  // fallback. An artifact regeneration mid-window must not change what a
  // ballot's turnout percentage means.
  const denominatorFor = (p: {
    totalQuadraticPower: number | null;
  }): number => pinnedOrLiveDenominator(p, totalPower);

  // Per-holder-class breakdown of the current vote (FGE "Who has voted"
  // analogue). Empty when nothing is live. Chain ballots pass their roster.
  const classTallies = current
    ? await tallyProposalByHolderClass(current.id, getChainOptions(current))
    : [];

  // Multi-option chain ballot (ballot v4): compute the per-option tally here
  // so the first paint (and SSR HTML) carries real numbers. The client
  // component re-reads the same shape from the detail query when it lands.
  let chainResult: ChainBallotResult | null = null;
  if (current) {
    const opts = getChainOptions(current);
    if (opts) {
      const rows = await db.execute({
        sql: "SELECT choice, SUM(voting_power) AS total, COUNT(*) AS voters FROM votes WHERE proposal_id = ? GROUP BY choice",
        args: [current.id],
      });
      chainResult = tallyChainBallot(
        opts,
        rows.rows.map((r) => ({
          choice: String(r.choice),
          total: Number(r.total ?? 0),
          voters: Number(r.voters ?? 0),
        })),
        denominatorFor(current),
        current.quorumRequired,
      );
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      {referendum ? (
        <ReferendumHub referendum={referendum} others={others} totalPower={totalPower} />
      ) : current ? (
        <>
          {/* Header — the live proposal, centered like the FGE page */}
          <div className="text-center">
            <div className="mb-2 flex flex-col items-center justify-center gap-2">
              <VoteIcon className="h-6 w-6 text-gold" aria-hidden />
              <div className="flex flex-wrap items-center justify-center gap-2">
                <ProposalStatusBadge status={ProposalStatus.ACTIVE} pulse={!notStarted} />
                <span className="text-xs font-medium uppercase tracking-widest text-text-dim">
                  {notStarted ? "Voting opens soon" : PROPOSAL_TYPE_CONFIG[current.type]?.label ?? current.type}
                </span>
              </div>
            </div>
            <h1 className="text-2xl font-bold leading-tight tracking-tight text-foreground sm:text-3xl">
              <Link
                href={`/proposals/${current.id}`}
                className="transition-colors hover:text-gold"
                title="View the full proposal page"
              >
                {current.title}
              </Link>
            </h1>
          </div>

          {/* Countdown — same column and panel as the FGE page. Explicit
              closed-state text: the component default reads as stale copy.
              If the ballot is ACTIVE but its start is still in the future,
              count down to the open instead of claiming it is live. */}
          {notStarted && current.votingStartsAt ? (
            <div className="mx-auto mt-6 max-w-xl">
              <CountdownTimer
                target={current.votingStartsAt}
                label="Voting opens in"
                closedText="Voting is now live"
                ariaLabel={`Voting opens in — ${current.title}`}
              />
            </div>
          ) : current.votingEndsAt ? (
            <div className="mx-auto mt-6 max-w-xl">
              <CountdownTimer
                target={current.votingEndsAt}
                label="Voting closes in"
                closedText="Voting closed — outcome pending"
                ariaLabel={`Voting closes in — ${current.title}`}
              />
            </div>
          ) : null}

          {/* Stats — same gold grid as the FGE page */}
          <div className="mt-6 grid gap-3 rounded-xl border border-border bg-bg-elevated/40 p-4 text-center sm:grid-cols-3">
            <div>
              <div className="font-mono text-lg font-bold text-gold">
                {(chainResult
                  ? chainResult.totalPower
                  : current.votesFor + current.votesAgainst + current.votesAbstain
                ).toLocaleString()}
              </div>
              <div className="text-xs text-text-dim">Voting power voted</div>
            </div>
            <div>
              <div className="font-mono text-lg font-bold text-gold">
                {chainResult
                  ? chainResult.turnoutPercent.toFixed(1)
                  : denominatorFor(current) > 0
                    ? (((current.votesFor + current.votesAgainst + current.votesAbstain) / denominatorFor(current)) * 100).toFixed(1)
                    : "0.0"}
                %
              </div>
              <div className="text-xs text-text-dim">Turnout</div>
            </div>
            <div>
              <div className="font-mono text-lg font-bold text-gold">
                {current.quorumRequired}%
              </div>
              <div className="text-xs text-text-dim">Quorum required</div>
            </div>
          </div>

          {/* Status message — gated on the window still being open at render
              time so it can't contradict a closed countdown. */}
          {current.votingEndsAt &&
            new Date().getTime() < new Date(current.votingEndsAt).getTime() && (
              <p className="mt-4 flex items-center justify-center gap-2 text-center text-sm text-muted-foreground">
                <CalendarClock className="h-4 w-4" aria-hidden />
                {notStarted && current.votingStartsAt ? (
                  <>
                    <span>voting opens</span> {formatDateTime(current.votingStartsAt)}
                    <span aria-hidden>·</span>
                    <span>closes</span> {formatDateTime(current.votingEndsAt)}
                  </>
                ) : (
                  <>
                    <span>voting closes</span> {formatDateTime(current.votingEndsAt)}
                  </>
                )}
              </p>
            )}

          {/* Share the live vote — organic reach is the only reach. */}
          <ShareButtons
            path="/vote"
            version={versionFromDate(current.votingEndsAt)}
            title={
              notStarted
                ? `Chain vote opens ${formatDateTime(current.votingStartsAt ?? "")} on $OMNOM DAO: ${current.title}`
                : `Voting is live on $OMNOM DAO: ${current.title}`
            }
            className="mt-5"
          />

          {/* Full proposal body — complete, never truncated; reference copy
              above the ballot. The proposal page remains one click away for
              timeline + reactions. */}
          <Card className="mt-8">
            <CardHeader className="text-center">
              <CardTitle className="inline-flex items-center justify-center gap-2 text-base">
                <VoteIcon className="h-4 w-4" aria-hidden /> Proposal
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Markdown>{current.description}</Markdown>

              {/* Emoji reactions — the same bar the detail page renders, on
                  the shared detail query, so reactions made here or there
                  count everywhere. */}
              <ProposalVoteReactions
                proposalId={current.id}
                className="mt-6 border-t border-border pt-4"
              />

              <div className="mt-6 border-t border-border pt-3 text-center">
                <Link
                  href={`/proposals/${current.id}`}
                  className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-gold"
                >
                  View the full proposal page{" "}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              </div>
            </CardContent>
          </Card>

          {/* Ballot — FGE choice cards, full template width */}
          <section aria-labelledby="cast-vote-heading" className="mt-8">
            <div className="mb-4 text-center">
              <h2 id="cast-vote-heading" className="text-xl font-bold text-foreground">
                Cast your ballot
              </h2>
              <p className="text-sm text-muted-foreground">
                {chainBallot
                  ? "Pick one option — one ballot per ever-held snapshot wallet, weighted by √(balance), changeable until close."
                  : "FOR / AGAINST / ABSTAIN — one ballot per snapshot wallet, changeable until close. Abstentions count toward turnout."}
              </p>
            </div>
            {chainBallot ? (
              <ChainBallotCards
                proposalId={current.id}
                proposal={current}
                chainResult={chainResult}
              />
            ) : (
              <ProposalBallotCards
                proposalId={current.id}
                isActive
                closedLabel="Voting closed — outcome pending"
                votingStartsAt={current.votingStartsAt}
                votesFor={current.votesFor}
                votesAgainst={current.votesAgainst}
                votesAbstain={current.votesAbstain}
              />
            )}
            {/* Admin-only: pause / resume / stop the live vote. */}
            <ProposalVoteAdminControls proposalId={current.id} className="mt-4" />
            {total > 1 && (
              <p className="mt-4 text-center text-sm text-muted-foreground">
                {total - 1} more {total - 1 === 1 ? "proposal is" : "proposals are"} voting
                now —{" "}
                <Link
                  href="/proposals?status=ACTIVE"
                  className="text-gold transition-colors hover:text-gold/80"
                >
                  browse all live proposals
                </Link>
              </p>
            )}
          </section>

          {/* Results — same centered section rhythm as the FGE page */}
          <section aria-labelledby="current-results-heading" className="mt-10">
            <div className="mb-4 text-center">
              <h2 id="current-results-heading" className="text-xl font-bold text-foreground">
                Current results
              </h2>
              <p className="text-sm text-muted-foreground">
                Live tally of voting power · results stay provisional until the window closes.
              </p>
            </div>
            {/* Full content width (owner mark m1) — same as the FGE page's
                results section. */}
            {chainBallot ? (
              <ChainBallotResults
                proposalId={current.id}
                proposal={current}
                chainResult={chainResult}
                totalPower={denominatorFor(current)}
              />
            ) : (
              <ProposalVoteResults
                proposalId={current.id}
                votesFor={current.votesFor}
                votesAgainst={current.votesAgainst}
                votesAbstain={current.votesAbstain}
                quorumRequired={current.quorumRequired}
                totalPower={totalPower}
              />
            )}
          </section>

          {/* Who has voted — FGE's holder-class turnout breakdown, adapted
              to the FOR/AGAINST/ABSTAIN ballot (shared component). */}
          <section aria-label="Who has voted" className="mt-10">
            <ClassBreakdownCard tallies={classTallies} />
          </section>

              {/* Discussion — same shared thread surface as the proposal detail
              page; one thread, two windows into it. */}
          <section aria-labelledby="discussion-heading" className="mt-10">
            <div className="mb-4 text-center">
              <h2 id="discussion-heading" className="text-xl font-bold text-foreground">
                Discussion
              </h2>
              <p className="text-sm text-muted-foreground">
                The same thread as the proposal page — question the body before
                you commit a ballot.
              </p>
            </div>
            <ProposalVoteDiscussion proposalId={current.id} />
          </section>
        </>
      ) : (
        <>
          <div className="text-center">
            <div className="mb-2 flex flex-col items-center justify-center gap-2">
              <VoteIcon className="h-6 w-6 text-gold" aria-hidden />
              <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                Vote
              </h1>
            </div>
            <p className="text-sm text-muted-foreground">
              When a proposal enters its voting window, it appears here.
            </p>
          </div>
          <EmptyState
            className="mt-8"
            icon={<VoteIcon className="h-12 w-12" />}
            title="No votes are live right now"
            description="Browse open proposals, or look back at every past decision below."
            action={
              <Link
                href="/proposals"
                className="inline-flex min-h-11 items-center rounded-md border border-border px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:border-gold/40 hover:text-gold sm:min-h-9"
              >
                Browse proposals
              </Link>
            }
          />
        </>
      )}

      {/* Hero — newest-decided vote gets the FGE treatment above the fold
          (t_d43570af design change): per-question outcome banners + quorum. */}
      {executedHero.length > 0 && executedHero[0] && (() => {
        const hero = executedHero[0];
        const campaign = hero.title.split("·")[0]?.trim() ?? hero.title;
        return (
        <section aria-labelledby="latest-results-heading" className="mt-10">
          <div className="flex flex-col items-center justify-center gap-2 text-center">
            <h2
              id="latest-results-heading"
              className="flex items-center justify-center gap-2 text-xl font-bold text-foreground"
            >
              <VoteIcon className="h-5 w-5 text-gold" aria-hidden />
              <span>
                {campaign} — results
              </span>
            </h2>
            <span className="text-xs text-text-dim">
              Voting closed {formatDay(hero.votingEndsAt ?? "")} (UTC) · executed{" "}
              {formatDay(hero.votingEndsAt ?? "")}
            </span>
          </div>
          <p className="mt-1 text-center text-sm text-muted-foreground">
            Voting closed — results are final. Outcomes adopted under the disclosed
            consensus fallback; re-confirmation vote planned as turnout grows.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-1 lg:grid-cols-3">
            {executedHero.map((p) => {
              const adopted = p.votesFor > p.votesAgainst ? "FOR" : "AGAINST";
              const power = (p.votesFor ?? 0) + (p.votesAgainst ?? 0) + (p.votesAbstain ?? 0);
              const q = p.quorumAchieved;
              return (
                <div
                  key={p.id}
                  className="rounded-xl border border-gold/40 bg-gold/5 p-4 text-center"
                >
                  <div className="text-xs uppercase tracking-widest text-text-dim">
                    {(p.title.split("·")[1] ?? p.title).trim()}
                  </div>
                  <div className="mt-2 text-lg font-bold text-gold">
                    {adopted} adopted
                  </div>
                  <div className="mt-1 font-mono text-sm text-foreground">
                    {(power).toLocaleString()} participating power
                  </div>
                  <div className="mt-1 text-xs text-text-dim">
                    quorum {q != null ? `${q.toFixed(2)}% of ${p.quorumRequired}%` : "n/a"} ·
                    {" "}consensus fallback
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        );
      })()}

      {/* Past votes — every decided vote, linked to its dedicated page */}
      <section aria-labelledby="past-votes-heading" className="mt-12">
        <div className="mb-4 text-center">
          <h2
            id="past-votes-heading"
            className="flex items-center justify-center gap-2 text-xl font-bold text-foreground"
          >
            <History className="h-5 w-5 text-gold" aria-hidden />
            Past votes
          </h2>
          <p className="text-sm text-muted-foreground">
            Every decided vote on its own page — outcome, tallies, and quorum.
          </p>
        </div>

        {/* Order by close date, no fixed pin (t_d43570af): the FGE card
            yields to any finalized vote whose window closed later —
            Wave 1 (executed Nov 7) leads; the FGE card drops below it. */}
        <div className={finalizedLead ? "flex flex-col gap-3" : "space-y-3"}>
        {!finalizedLead && fgeCard}
        {/* Finalized history — every decided vote EXCEPT the hero group
            (t_d43570af: the newest-decided vote's breakdown lives above). */}
        {historyRows.map((p) => (
          <FinalizedProposalRow
            key={p.id}
            proposal={p}
            tallies={finalizedTallies.get(p.id) ?? []}
          />
        ))}
        {finalizedLead && fgeCard}
        </div>

        <div className="mt-4 text-center">
          <Link
            href="/results"
            className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-gold sm:min-h-9"
          >
            Browse the full outcomes archive <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      </section>

      {/* FAQ — same accordion pattern as the FGE page (owner mark m2). */}
      <section aria-labelledby="faq-heading" className="mt-12">
        <div className="mb-4 text-center">
          <h2
            id="faq-heading"
            className="flex items-center justify-center gap-2 text-xl font-bold text-foreground"
          >
            <HelpCircle className="h-5 w-5 text-gold" aria-hidden />
            Frequently asked questions
          </h2>
        </div>

        <Accordion type="single" collapsible className="space-y-3">
          {(referendum ? [REFERENDUM_FAQ, ...PROPOSAL_VOTE_FAQ] : PROPOSAL_VOTE_FAQ).map(
            (faq, idx) => (
            <AccordionItem
              key={idx}
              value={`faq-${idx}`}
              className="overflow-hidden rounded-lg border border-border bg-bg-surface/40"
            >
              <AccordionTrigger className="px-5 py-4 text-left text-sm font-semibold text-foreground hover:no-underline hover:text-gold [&[data-state=open]]:text-gold">
                {faq.q}
              </AccordionTrigger>
              <AccordionContent className="whitespace-pre-line px-5 pb-4 pt-0 text-sm leading-relaxed text-muted-foreground">
                {faq.a}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </section>
    </div>
  );
}

/* ── Referendum hub — one campaign, N question ballots. Shared header,
   countdown, and turnout stats up top; one full section per question (body,
   ballot, results); "also voting" strip for any non-referendum live votes.
   Decision record: DOCS/REFERENDUM-WAVE1.md. ─────────────────────────── */

async function ReferendumHub({
  referendum,
  others,
  totalPower,
}: {
  referendum: Referendum;
  others: Proposal[];
  totalPower: number;
}) {
  const first = referendum.proposals[0];
  if (!first) return null;

  // Cross-ballot progress toasts — with 3 ballots on one page, voters can
  // finish one and never scroll to the rest.
  const progressToast = <ReferendumProgressToast proposalIds={referendum.proposals.map((p) => p.id)} />;

  // Per-question holder-class turnout — same breakdown the single-vote
  // layout and the detail pages show, one per referendum question.
  const talliesByQuestion = new Map(
    await Promise.all(
      referendum.proposals.map(
        async (p) => [p.id, await tallyProposalByHolderClass(p.id, getChainOptions(p))] as const,
      ),
    ),
  );

  const votes = referendum.proposals.reduce(
    (acc, p) => ({
      for: acc.for + p.votesFor,
      against: acc.against + p.votesAgainst,
      abstain: acc.abstain + p.votesAbstain,
    }),
    { for: 0, against: 0, abstain: 0 },
  );
  const powerVoted = votes.for + votes.against + votes.abstain;
  const windowLabel =
    referendum.startsAt && referendum.endsAt
      ? `${formatDay(referendum.startsAt)} – ${formatDay(referendum.endsAt)} (UTC)`
      : null;

  return (
    <>
      {progressToast}
      {/* Header — the referendum as one campaign, centered like the FGE page */}
      <div className="text-center">
        <div className="mb-2 flex flex-col items-center justify-center gap-2">
          <VoteIcon className="h-6 w-6 text-gold" aria-hidden />
          <div className="flex flex-wrap items-center justify-center gap-2">
            <ProposalStatusBadge status={ProposalStatus.ACTIVE} pulse />
            <span className="text-xs font-medium uppercase tracking-widest text-text-dim">
              Wave 1 · {referendum.proposals.length} rulebook questions · one window
            </span>
          </div>
        </div>
        <h1 className="text-2xl font-bold leading-tight tracking-tight text-foreground sm:text-3xl">
          Wave 1 Governance Referendum
        </h1>
        <p className="mx-auto mt-3 max-w-2xl text-sm text-muted-foreground">
          Three decisions that set how every future $OMNOM vote works. Each
          question is its own ballot below — vote on all three. Ballots are
          changeable until close.
        </p>
      </div>

      {/* Countdown — closes when the last question closes */}
      {referendum.endsAt && (
        <div className="mx-auto mt-6 max-w-xl">
          <CountdownTimer
            target={referendum.endsAt}
            label="Referendum closes in"
            closedText="Voting closed — outcome pending"
            ariaLabel="Wave 1 Referendum voting closes in"
          />
        </div>
      )}

      {/* Stats — referendum-wide turnout against the shared 5% bar */}
      <div className="mt-6 grid gap-3 rounded-xl border border-border bg-bg-elevated/40 p-4 text-center sm:grid-cols-3">
        <div>
          <div className="font-mono text-lg font-bold text-gold">
            {powerVoted.toLocaleString()}
          </div>
          <div className="text-xs text-text-dim">Voting power voted</div>
        </div>
        <div>
          <div className="font-mono text-lg font-bold text-gold">
            {pinnedOrLiveDenominator(first, totalPower) > 0 ? ((powerVoted / pinnedOrLiveDenominator(first, totalPower)) * 100).toFixed(1) : "0.0"}%
          </div>
          <div className="text-xs text-text-dim">Turnout · {first.quorumRequired}% quorum</div>
        </div>
        <YourBallotsCast proposalIds={referendum.proposals.map((p) => p.id)} />
      </div>

      {windowLabel && (
        <p className="mt-4 flex items-center justify-center gap-2 text-center text-sm text-muted-foreground">
          <CalendarClock className="h-4 w-4" aria-hidden />
          <span>voting window</span> {windowLabel}
        </p>
      )}

      {/* Share the referendum — the campaign's reach is the point. */}
      <ShareButtons
        path="/vote"
        version={referendum.shareVersion}
        title="🐕 Wave 1 Governance Referendum is LIVE — three rulebook decisions, one 30-day window. Vote with your $OMNOM snapshot wallet:"
        className="mt-5"
      />

      {/* Question picker — the scroll-snap strip (Open UI ref 1946922286).
          Three ballots live on one page and voters can finish one and never
          scroll to the rest; the strip names every question, shows which the
          wallet has already voted, and jumps to the anchored section. */}
      {referendum.proposals.length > 1 && (
        <ReferendumQuestionPickerLive
          className="mt-8"
          questions={referendum.proposals.map((p) => ({
            id: p.id,
            title: referendumQuestionLabel(p.title),
          }))}
        />
      )}

      {/* One section per question — same rhythm as the single-vote layout:
          body, ballot, results. Discussion + reactions live one click away on
          each question's full page. */}
      {referendum.proposals.map((p, i) => (
        <section key={p.id} aria-labelledby={`ref-q-${p.id}`} className="mt-12">
          <div className="mb-4 text-center">
            <div className="text-xs font-medium uppercase tracking-widest text-gold">
              Question {i + 1} of {referendum.proposals.length}
            </div>
            <h2
              id={`ref-q-${p.id}`}
              // Focus target for the question picker's scrollIntoView: the
              // heading is not in the tab order normally, so give it a
              // programmatic focus spot without adding a tab stop.
              tabIndex={-1}
              className="mt-1 scroll-mt-24 text-xl font-bold text-foreground focus-visible:outline-none"
            >
              <Link
                href={`/proposals/${p.id}`}
                className="transition-colors hover:text-gold"
                title="View the full proposal page"
              >
                {referendumQuestionLabel(p.title)}
              </Link>
            </h2>
          </div>

          <Card>
            <CardContent className="pt-6">
              <Markdown>{p.description}</Markdown>
              <ProposalVoteReactions
                proposalId={p.id}
                className="mt-6 border-t border-border pt-4"
              />
              <div className="mt-6 border-t border-border pt-3 text-center">
                <Link
                  href={`/proposals/${p.id}`}
                  className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-gold"
                >
                  Full proposal, timeline &amp; discussion{" "}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              </div>
            </CardContent>
          </Card>

          <div className="mt-6">
            <ProposalBallotCards
              proposalId={p.id}
              isActive
              closedLabel="Voting closed — outcome pending"
              votingStartsAt={p.votingStartsAt}
              votesFor={p.votesFor}
              votesAgainst={p.votesAgainst}
              votesAbstain={p.votesAbstain}
            />
            <ProposalVoteAdminControls proposalId={p.id} className="mt-4" />
          </div>

          <div className="mt-8">
            <Card className="p-5 sm:p-6">
              <h3 className="mb-4 text-center text-base font-bold text-foreground">
                Current results — Question {i + 1}
              </h3>
              <ProposalVoteResults
                proposalId={p.id}
                votesFor={p.votesFor}
                votesAgainst={p.votesAgainst}
                votesAbstain={p.votesAbstain}
                quorumRequired={p.quorumRequired}
                totalPower={pinnedOrLiveDenominator(p, totalPower)}
              />
            </Card>
            {/* Same per-question "Who has voted" breakdown everywhere. */}
            <ClassBreakdownCard
              tallies={talliesByQuestion.get(p.id) ?? []}
              className="mt-4"
            />

            {/* Discussion — this question's own thread, right under its
                breakdown. Same shared surface + data as the proposal's own
                page: the thread is keyed by proposal id, so "Discussion —
                Question N" here and the comments on /proposals/<id> are
                literally one thread. The heading names the question so the
                pairing is obvious. */}
            <div className="mt-8">
              <h3 className="mb-4 text-center text-base font-bold text-foreground">
                Discussion — Question {i + 1}: {referendumQuestionLabel(p.title)}
              </h3>
              <ProposalVoteDiscussion proposalId={p.id} />
            </div>
          </div>
        </section>
      ))}

      {/* Non-referendum live votes — rare, but never hidden. */}
      {others.length > 0 && (
        <p className="mt-10 text-center text-sm text-muted-foreground">
          {others.length} more {others.length === 1 ? "proposal is" : "proposals are"} voting
          now —{" "}
          <Link
            href="/proposals?status=ACTIVE"
            className="text-gold transition-colors hover:text-gold/80"
          >
            browse all live proposals
          </Link>
        </p>
      )}

      {/* FAQ — the voting questions people ask most, drawn from the FAQ page's
          "Voting & Proposals" section (full set lives on /faq). */}
      {votingFaq.length > 0 && (
        <Card className="mt-12 p-5 sm:p-6">
          <h3 className="mb-4 flex items-center justify-center gap-2 text-center text-base font-bold text-foreground">
            <HelpCircle className="h-4 w-4 text-gold" aria-hidden />
            Questions about voting?
          </h3>
          <Accordion type="single" collapsible className="space-y-3">
            {votingFaq.map((item, idx) => (
              <AccordionItem
                key={item.q}
                value={`voting-${idx}`}
                className="overflow-hidden rounded-lg border border-border bg-bg-surface/40"
              >
                <AccordionTrigger className="px-5 py-4 text-left text-sm font-semibold text-foreground hover:no-underline hover:text-gold [&[data-state=open]]:text-gold">
                  {item.q}
                </AccordionTrigger>
                <AccordionContent className="whitespace-pre-line px-5 pb-4 pt-0 text-sm leading-relaxed text-muted-foreground">
                  {item.a}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
          <div className="mt-3 text-center">
            <Link
              href="/faq"
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-gold"
            >
              All {totalFaqQuestions} questions answered{" "}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>
        </Card>
      )}
    </>
  );
}
const PROPOSAL_VOTE_FAQ: Array<{ q: string; a: string }> = [
  {
    q: "Can I change my vote?",
    a: "Yes — click a different card any time before the window closes. Your latest choice is the one that counts, and changing it never costs anything.",
  },
  {
    q: "How is my vote weighted?",
    a: "Quadratically, per the Foundational Governance Election result: your voting power is the square root of your snapshot balance, read from the frozen snapshot at the moment you cast — never from your current wallet.",
  },
  {
    q: "What does ABSTAIN actually do?",
    a: "It counts toward turnout (quorum) but not toward the outcome — useful when you want the vote to validate without picking a side.",
  },
  {
    q: "What quorum does this proposal need?",
    a: "The requirement is in the stats grid above. Turnout is measured against total quadratic power across the entire snapshot, and every ballot — abstentions included — counts toward it.",
  },
  {
    q: "What happens if quorum isn't met?",
    a: "For the Wave 1 Referendum, the rule published on day one applies: if the 5% bar isn't reached, the most-voted outcome is still adopted as the community's working consensus — recorded openly as a quorum-missed decision and re-confirmed in a later ratification vote as turnout grows. Outside the referendum, a proposal that misses quorum expires with no outcome and the current rules stay in force.",
  },
  {
    q: "Is the outcome binding?",
    a: "No — all outcomes are advisory. They are recorded publicly on the proposal (and in the audit log), and execution happens off-chain with the outcome noted.",
  },
  {
    q: "Does voting cost gas?",
    a: "No. Voting is off-chain: you sign a message with your wallet (gasless SIWE verification). There are no transactions and no fees.",
  },
];

/** Shown above the standard FAQ whenever a referendum is live. */
const REFERENDUM_FAQ: { q: string; a: string } = {
  q: "What is the Wave 1 Referendum?",
  a: "One ballot window (Oct 2 → Nov 1, 2026), three rulebook decisions that vote simultaneously: Question 1 sets the global default quorum, Question 2 the pass threshold, Question 3 the per-type quorum schedule. Each question is its own FOR/AGAINST/ABSTAIN ballot and stands on its own — vote on all three below. If the 5% quorum isn't reached, the most-voted outcome on each question is still adopted as the community's working consensus, recorded as quorum-missed and re-confirmed in a later ratification vote.",
};
