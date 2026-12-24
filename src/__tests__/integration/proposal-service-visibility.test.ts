import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProposalStatus } from "@/types";

/**
 * Visibility rules for the public proposals list (proposal-service.ts):
 * DRAFT proposals are never served publicly — filters targeting them return
 * an empty page and the unfiltered list excludes them. PENDING_REVIEW is
 * public by design (submitted proposals are governance content; hiding them
 * in 2026-09 emptied the live list). Admin surfaces use authed endpoints.
 */

const hoisted = vi.hoisted(() => ({
  execute: vi.fn(),
}));

/**
 * The three superseded test proposals (t_75420659) — pinned as literals so this
 * test fails loudly if the exclusion set ever drifts.
 */
const SUPERSEDED_IDS = [
  "78e3f80475dce5426739434ac674b0c0",
  "c302dfce08e1c80ef74142b56be000e1",
  "52f113c0b7a0accf7eb43c66a3c744fc",
];

vi.mock("@/lib/db", () => ({ db: { execute: hoisted.execute } }));

function proposalRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "p1",
    title: "A public proposal",
    description: "Description",
    type: "GENERAL",
    status: "ACTIVE",
    author_address: "0xaaa0000000000000000000000000000000000001",
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: null,
    voting_starts_at: "2026-06-01T00:00:00.000Z",
    voting_ends_at: "2026-06-08T00:00:00.000Z",
    quorum_required: 10,
    quorum_achieved: null,
    votes_for: 0,
    votes_against: 0,
    votes_abstain: 0,
    metadata: JSON.stringify({ type: "base", links: [], tags: [] }),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.execute.mockImplementation(async (stmt: { sql: string }) => {
    if (stmt.sql.startsWith("SELECT COUNT")) {
      return { rows: [{ cnt: 1 }], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
    }
    if (stmt.sql.includes("FROM proposals")) {
      return {
        rows: [proposalRow()],
        columns: [],
        rowsAffected: 0,
        lastInsertRowid: undefined,
      };
    }
    // attachHolderClasses and any aux query — no matches.
    return { rows: [], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
  });
});

describe("listProposals — non-public statuses", () => {
  it("returns an empty page for status=DRAFT without touching the database", async () => {
    const { listProposals } = await import("@/lib/proposal-service");
    const result = await listProposals({ status: ProposalStatus.DRAFT, limit: 20, offset: 0 });
    expect(result).toEqual({ proposals: [], total: 0 });
    expect(hoisted.execute).not.toHaveBeenCalled();
  });

  it("serves PENDING_REVIEW as a normal public filter (submitted proposals are content)", async () => {
    const { listProposals } = await import("@/lib/proposal-service");
    const result = await listProposals({ status: ProposalStatus.PENDING_REVIEW, limit: 20, offset: 0 });
    expect(result.proposals).toHaveLength(1);
    const queries = hoisted.execute.mock.calls.map((c) => (c[0] as { sql: string }).sql);
    // t_75420659 adds an id NOT IN for superseded test proposals — the drafts
    // "status NOT IN" clause is what must be absent on explicit filters.
    expect(queries.every((sql) => !sql.includes("status NOT IN"))).toBe(true);
  });

  it("excludes drafts from the unfiltered list", async () => {
    const { listProposals } = await import("@/lib/proposal-service");
    const result = await listProposals({ limit: 20, offset: 0 });
    expect(result.proposals).toHaveLength(1);
    // The NOT IN clauses protect both COUNT and SELECT queries: drafts
    // (status NOT IN) + superseded test proposals (id NOT IN, t_75420659).
    const queries = hoisted.execute.mock.calls.map((c) => (c[0] as { sql: string }).sql);
    expect(queries.filter((sql) => sql.includes("status NOT IN"))).toHaveLength(2);
    expect(queries.filter((sql) => sql.includes("id NOT IN"))).toHaveLength(2);
    // COUNT carries the exclusion args; the SELECT appends limit/offset.
    const countStmt = hoisted.execute.mock.calls.find(
      (c) => (c[0] as { sql: string }).sql.startsWith("SELECT COUNT"),
    )![0] as { args: unknown[] };
    expect(countStmt.args).toEqual([...SUPERSEDED_IDS, "DRAFT"]);
    const listStmt = hoisted.execute.mock.calls.find(
      (c) => (c[0] as { sql: string }).sql.includes("LIMIT"),
    )![0] as { args: unknown[] };
    expect(listStmt.args).toEqual([...SUPERSEDED_IDS, "DRAFT", 20, 0]);
  });

  it("keeps explicit public status filters working (no drafts NOT IN clause)", async () => {
    const { listProposals } = await import("@/lib/proposal-service");
    await listProposals({ status: ProposalStatus.ACTIVE, limit: 20, offset: 0 });
    const queries = hoisted.execute.mock.calls.map((c) => (c[0] as { sql: string }).sql);
    // t_75420659: id NOT IN (superseded) is always present; the drafts
    // "status NOT IN" clause must be absent on explicit status filters.
    expect(queries.every((sql) => !sql.includes("status NOT IN"))).toBe(true);
    const listStmt = hoisted.execute.mock.calls.find(
      (c) => (c[0] as { sql: string }).sql.includes("LIMIT"),
    )![0] as { args: unknown[] };
    expect(listStmt.args).toContain(ProposalStatus.ACTIVE);
  });

  it("serves only PASSED/EXECUTED on /results — FAILED/EXPIRED drafts excluded entirely (t_d43570af)", async () => {
    const { listFinalizedProposals } = await import("@/lib/proposal-service");
    hoisted.execute.mockImplementation(async (stmt: { sql: string }) => {
      if (stmt.sql.includes("FROM proposals")) {
        return {
          rows: [
            proposalRow({ id: "p1", status: "PASSED" }),
            proposalRow({ id: "p2", status: "EXECUTED" }),
            proposalRow({ id: "p3", status: "FAILED" }),
            proposalRow({ id: "p4", status: "EXPIRED" }),
          ],
          columns: [],
          rowsAffected: 0,
          lastInsertRowid: undefined,
        };
      }
      return { rows: [], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
    });
    const finalized = await listFinalizedProposals();
    const stmt = hoisted.execute.mock.calls.find(
      (c) => (c[0] as { sql: string }).sql.includes("FROM proposals"),
    )![0] as { sql: string; args: unknown[] };
    // The mock passes rows straight through (it does not apply the WHERE
    // clause), so the CONTRACT lives in the query: only PASSED + EXECUTED are
    // bound — FAILED/EXPIRED never reach the results pages (t_d43570af).
    expect(stmt.args).toEqual([
      ProposalStatus.PASSED,
      ProposalStatus.EXECUTED,
    ]);
    expect(stmt.sql).toContain("status IN");
    expect(stmt.sql).not.toContain("FAILED");
    expect(stmt.sql).not.toContain("EXPIRED");
  });

  it("attaches emoji reaction tallies to list results", async () => {
    const { listProposals } = await import("@/lib/proposal-service");
    hoisted.execute.mockImplementation(async (stmt: { sql: string }) => {
      if (stmt.sql.startsWith("SELECT COUNT")) {
        return { rows: [{ cnt: 1 }], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
      }
      if (stmt.sql.includes("FROM proposals")) {
        return {
          rows: [proposalRow({ id: "p1", status: "ACTIVE" })],
          columns: [],
          rowsAffected: 0,
          lastInsertRowid: undefined,
        };
      }
      if (stmt.sql.includes("FROM proposal_emoji_reactions")) {
        return {
          rows: [
            { proposal_id: "p1", emoji: "thumbs_up" },
            { proposal_id: "p1", emoji: "thumbs_up" },
            { proposal_id: "p1", emoji: "heart" },
            { proposal_id: "p1", emoji: "not_a_real_emoji" },
          ],
          columns: [],
          rowsAffected: 0,
          lastInsertRowid: undefined,
        };
      }
      return { rows: [], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
    });

    const result = await listProposals({ limit: 20, offset: 0 });
    expect(result.proposals[0]!.emojiReactionCounts).toMatchObject({
      thumbs_up: 2,
      heart: 1,
      cry: 0,
    });
    // One batched lookup with the page's proposal ids — no N+1.
    const emojiStmt = hoisted.execute.mock.calls.find(
      (c) => (c[0] as { sql: string }).sql.includes("FROM proposal_emoji_reactions"),
    )![0] as { sql: string; args: unknown[] };
    expect(emojiStmt.sql).toContain("IN (?)");
    expect(emojiStmt.args).toEqual(["p1"]);
  });

  it("attaches non-deleted comment counts to list results", async () => {
    const { listProposals } = await import("@/lib/proposal-service");
    hoisted.execute.mockImplementation(async (stmt: { sql: string }) => {
      if (stmt.sql.startsWith("SELECT COUNT")) {
        return { rows: [{ cnt: 1 }], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
      }
      if (stmt.sql.includes("FROM proposals")) {
        return {
          rows: [proposalRow({ id: "p1", status: "ACTIVE" })],
          columns: [],
          rowsAffected: 0,
          lastInsertRowid: undefined,
        };
      }
      if (stmt.sql.includes("FROM proposal_emoji_reactions")) {
        return { rows: [], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
      }
      if (stmt.sql.includes("FROM comments")) {
        return {
          rows: [
            { proposal_id: "p1", deleted_at: null },
            { proposal_id: "p1", deleted_at: null },
            { proposal_id: "p1", deleted_at: "2026-06-02T00:00:00.000Z" },
          ],
          columns: [],
          rowsAffected: 0,
          lastInsertRowid: undefined,
        };
      }
      return { rows: [], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
    });

    const result = await listProposals({ limit: 20, offset: 0 });
    // Soft-deleted comments don't count — same as the detail page.
    expect(result.proposals[0]!.commentCount).toBe(2);
    const commentStmt = hoisted.execute.mock.calls.find(
      (c) => (c[0] as { sql: string }).sql.includes("FROM comments"),
    )![0] as { sql: string; args: unknown[] };
    expect(commentStmt.sql).toContain("IN (?)");
    expect(commentStmt.args).toEqual(["p1"]);
  });
});
