import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * t_75420659 — superseded test proposals must never appear in public listings.
 * Pins the SQL contract: listProposals always adds `id NOT IN (?, ?, ?)` with
 * the three superseded IDs, regardless of status filter.
 *
 * (Same mock strategy as proposal-service-visibility.test.ts.)
 */

const hoisted = vi.hoisted(() => ({
  execute: vi.fn(),
  calls: [] as { sql: string; args: unknown[] }[],
}));

vi.mock("@/lib/db", () => ({ db: { execute: hoisted.execute } }));

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.calls = [];
  hoisted.execute.mockImplementation(async (stmt: { sql: string; args?: unknown[] }) => {
    hoisted.calls.push({ sql: stmt.sql, args: stmt.args ?? [] });
    if (stmt.sql.startsWith("SELECT COUNT")) {
      return { rows: [{ cnt: 0 }], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
    }
    return { rows: [], columns: [], rowsAffected: 0, lastInsertRowid: undefined };
  });
});

import { listProposals, SUPERSEDED_PROPOSAL_IDS } from "@/lib/proposal-service";

describe("superseded proposal exclusion (t_75420659)", () => {
  it("exposes exactly the three superseded IDs", () => {
    expect(SUPERSEDED_PROPOSAL_IDS).toHaveLength(3);
    expect(SUPERSEDED_PROPOSAL_IDS).toContain("78e3f80475dce5426739434ac674b0c0");
    expect(SUPERSEDED_PROPOSAL_IDS).toContain("c302dfce08e1c80ef74142b56be000e1");
    expect(SUPERSEDED_PROPOSAL_IDS).toContain("52f113c0b7a0accf7eb43c66a3c744fc");
  });

  it("unfiltered list excludes them via id NOT IN (count + list)", async () => {
    await listProposals({ limit: 50, offset: 0 });
    const stmts = hoisted.calls.filter((s) => /FROM proposals/i.test(s.sql));
    expect(stmts.length).toBeGreaterThanOrEqual(2); // COUNT + LIST
    for (const s of stmts) {
      expect(s.sql).toContain("id NOT IN");
      for (const id of SUPERSEDED_PROPOSAL_IDS) expect(s.args).toContain(id);
    }
  });

  it("status-filtered lists exclude them too (FAILED filter)", async () => {
    await listProposals({ status: "FAILED" as never, limit: 50, offset: 0 });
    const stmts = hoisted.calls.filter((s) => /FROM proposals/i.test(s.sql));
    expect(stmts.length).toBeGreaterThanOrEqual(2);
    for (const s of stmts) {
      expect(s.sql).toContain("status = ?");
      expect(s.sql).toContain("id NOT IN");
      for (const id of SUPERSEDED_PROPOSAL_IDS) expect(s.args).toContain(id);
    }
  });

  it("count and list queries agree on the exclusion args", async () => {
    await listProposals({ limit: 50, offset: 0 });
    const count = hoisted.calls.find((s) => /COUNT\(\*\)/i.test(s.sql));
    const list = hoisted.calls.find(
      (s) => /FROM proposals/i.test(s.sql) && !/COUNT/i.test(s.sql),
    );
    expect(count).toBeDefined();
    expect(list).toBeDefined();
    for (const id of SUPERSEDED_PROPOSAL_IDS) {
      expect(count!.args).toContain(id);
      expect(list!.args).toContain(id);
    }
  });
});
