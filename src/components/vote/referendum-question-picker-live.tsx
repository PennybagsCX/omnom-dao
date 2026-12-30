"use client";

import { useQueries } from "@tanstack/react-query";

import {
  apiGet,
  queryKeys,
  useCurrentUser,
  type ProposalDetailData,
} from "@/lib/api";
import {
  ReferendumQuestionPicker,
  type ReferendumQuestionPickerItem,
} from "@/components/vote/referendum-question-picker";

/**
 * Live-wired question picker for the referendum hub.
 *
 * The picker itself is presentational (see referendum-question-picker.tsx).
 * This wrapper supplies the one piece of state the hub cannot compute on the
 * server: whether the connected wallet already has a ballot on each question.
 * It reads the same per-proposal detail queries the ballot cards use, so the
 * chip flips to "Voted" the moment a ballot is cast or changed.
 */
export function ReferendumQuestionPickerLive({
  questions,
  className,
}: {
  questions: Array<{ id: string; title: string }>;
  className?: string;
}) {
  const { data: me } = useCurrentUser({ retry: false });
  const viewer = me?.address ?? null;

  const detailQueries = useQueries({
    queries: questions.map((q) => ({
      queryKey: queryKeys.proposalDetail(q.id, viewer),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiGet<ProposalDetailData>(`/api/v1/proposals/${q.id}`, undefined, signal),
      retry: false,
    })),
  });

  const items: ReferendumQuestionPickerItem[] = questions.map((q, i) => ({
    id: q.id,
    label: `Q${i + 1}`,
    title: q.title,
    voted: detailQueries[i]?.data?.myVote != null,
  }));

  return <ReferendumQuestionPicker items={items} className={className} />;
}
