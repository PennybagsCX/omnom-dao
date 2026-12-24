/**
 * Chain-ballot aware choice parsing for the votes route.
 *
 * The legacy castVoteSchema only admits FOR/AGAINST/ABSTAIN. A CHAIN_SELECTION
 * multi-option ballot (ballot v4) stores the option value ("dogeos",
 * "ethereum", …) in votes.choice instead. This module resolves the request's
 * `choice` against the proposal's own option roster so:
 *
 *   - legacy ballots keep the strict FOR/AGAINST/ABSTAIN validation, and
 *   - chain ballots accept ONLY a value their roster defines.
 *
 * The caller already fetched the proposal; pass it in.
 */
import type { Proposal } from "@/types";
import {
  getChainOptions,
  isValidChoiceForProposal,
  type ChainOption,
} from "@/lib/chain-ballot";

export interface ChoiceParseResult {
  /** Normalized choice string to store in votes.choice. */
  choice: string;
  /** The roster when this is a multi-option chain ballot (else null). */
  chainOptions: ChainOption[] | null;
  /** True when the choice is a multi-option chain value (not FOR/AGAINST/ABSTAIN). */
  isChainChoice: boolean;
}

export function parseChoiceForProposal(
  proposal: Pick<Proposal, "type" | "metadata">,
  raw: unknown,
): { ok: true; data: ChoiceParseResult } | { ok: false; message: string } {
  const choice = typeof raw === "string" ? raw.trim() : "";
  if (choice.length === 0) {
    return { ok: false, message: "A choice is required." };
  }

  const chainOptions = getChainOptions(proposal);
  if (chainOptions) {
    if (!isValidChoiceForProposal(proposal, choice)) {
      const allowed = chainOptions.map((o) => o.value).join(", ");
      return {
        ok: false,
        message: `Invalid option "${choice}". Valid options: ${allowed}.`,
      };
    }
    return {
      ok: true,
      data: { choice, chainOptions, isChainChoice: true },
    };
  }

  // Legacy ballot: FOR / AGAINST / ABSTAIN only.
  if (!isValidChoiceForProposal(proposal, choice)) {
    return {
      ok: false,
      message: "Choice must be one of FOR, AGAINST, ABSTAIN.",
    };
  }
  return {
    ok: true,
    data: { choice, chainOptions: null, isChainChoice: false },
  };
}
