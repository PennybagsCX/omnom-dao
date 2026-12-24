import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextResponse } from "next/server";
import { ADDR_DOLPHIN, ADDR_WHALE, makeProposal } from "@/__tests__/helpers/mocks";
import { MIGRATION_STATEMENTS } from "../../../scripts/migrations";
import { BALLOT_V4_OPTIONS } from "@/lib/chain-ballot";
import { ProposalStatus, ProposalType } from "@/types";

/**
 * Integration tests for the CHAIN_SELECTION multi-option ballot (ballot v4).
 *
 * Backed by a REAL in-memory libsql client running the production migration
 * schema — this is the suite that proves the widened votes.choice CHECK admits
 * option values ("dogeos", …) and that the route stores + tallies them against
 * the real table definitions (not hand-mocked rows).
 */

const PROPOSAL_ID = "prop-chain-ballot-v4";
const VOTER = ADDR_DOLPHIN.toLowerCase();
const VOTER2 = ADDR_WHALE.toLowerCase();

const hoisted = vi.hoisted(() => {
  class UnauthorizedError extends Error {
    code = "UNAUTHORIZED" as const;
    statusCode = 401;
  }
  return {
    UnauthorizedError,
    requireAuth: vi.fn(),
    getProposalById: vi.fn(),
    lookupHolder: vi.fn(),
    getOutgoingDelegation: vi.fn(),
    totalQuadraticPower: vi.fn(),
  };
});

vi.mock("@/lib/auth", () => ({
  UnauthorizedError: hoisted.UnauthorizedError,
  requireAuth: hoisted.requireAuth,
  RATE_WINDOWS: {},
}));
vi.mock("@/lib/proposal-service", () => ({ getProposalById: hoisted.getProposalById }));
vi.mock("@/lib/snapshot", () => ({
  lookupHolder: hoisted.lookupHolder,
  loadArtifact: async () => ({ holders: {} }),
}));
vi.mock("@/lib/delegation", () => ({
  getOutgoingDelegation: hoisted.getOutgoingDelegation,
  effectiveStatus: () => "active",
}));
vi.mock("@/lib/voting-power", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voting-power")>();
  return { ...actual, totalQuadraticPower: hoisted.totalQuadraticPower };
});
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  userActionBucket: () => "bucket",
}));
vi.mock("@/lib/proposal-finalize", () => ({ finalizeProposal: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyVoteResult: vi.fn() }));
vi.mock("@/lib/db", async () => {
  const { createClient } = await import("@libsql/client");
  return { db: createClient({ url: ":memory:" }) };
});

function chainProposal(overrides: Record<string, unknown> = {}) {
  return makeProposal({
    id: PROPOSAL_ID,
    type: ProposalType.CHAIN_SELECTION,
    status: ProposalStatus.ACTIVE,
    votingStartsAt: new Date(Date.now() - 86_400_000).toISOString(),
    votingEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
    quorumRequired: 5,
    metadata: { type: "CHAIN_SELECTION", options: BALLOT_V4_OPTIONS, links: [], tags: [] },
    ...overrides,
  });
}

function buildReq(body: unknown) {
  return {
    method: "POST",
    url: `http://localhost/api/v1/proposals/${PROPOSAL_ID}/votes`,
    nextUrl: new URL(`http://localhost/api/v1/proposals/${PROPOSAL_ID}/votes`),
    headers: new Headers(),
    json: vi.fn(async () => body),
    text: vi.fn(),
    cookies: { get: vi.fn(), getAll: vi.fn(() => []) },
  } as unknown as Parameters<typeof import("@/app/api/v1/proposals/[id]/votes/route").POST>[0];
}

async function cast(body: unknown, handler: "POST" | "PUT" = "POST") {
  const mod = await import("@/app/api/v1/proposals/[id]/votes/route");
  const fn = (mod as unknown as Record<string, (r: unknown, c: unknown) => Promise<NextResponse>>)[handler]!;
  const res = await fn(buildReq(body), { params: Promise.resolve({ id: PROPOSAL_ID }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function seedUsers() {
  const { db } = await import("@/lib/db");
  await db.execute({
    sql: "INSERT OR IGNORE INTO users (wallet_address, display_name) VALUES (?, ?)",
    args: [VOTER, "dolphin"],
  });
  await db.execute({
    sql: "INSERT OR IGNORE INTO users (wallet_address, display_name) VALUES (?, ?)",
    args: [VOTER2, "whale"],
  });
}

async function seedProposalRow() {
  const { db } = await import("@/lib/db");
  await db.execute({
    sql:
      "INSERT INTO proposals (id, title, description, type, status, author_address, voting_starts_at, voting_ends_at, quorum_required, metadata, total_quadratic_power) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    args: [
      PROPOSAL_ID,
      "Which chain should $OMNOM relaunch on?",
      "The ballot v4 chain election.",
      "CHAIN_SELECTION",
      "ACTIVE",
      VOTER,
      new Date(Date.now() - 86_400_000).toISOString(),
      new Date(Date.now() + 86_400_000).toISOString(),
      5,
      JSON.stringify({ type: "CHAIN_SELECTION", options: BALLOT_V4_OPTIONS, links: [], tags: [] }),
      581_973_790,
    ],
  });
}

beforeAll(async () => {
  const { db } = await import("@/lib/db");
  for (const stmt of MIGRATION_STATEMENTS) {
    await db.execute(stmt.sql);
  }
});

beforeEach(async () => {
  vi.clearAllMocks();
  const { db } = await import("@/lib/db");
  await db.execute("DELETE FROM votes");
  await db.execute("DELETE FROM proposals");
  await db.execute("DELETE FROM users");
  await seedUsers();
  await seedProposalRow();

  hoisted.requireAuth.mockResolvedValue({ sub: VOTER, holderClass: "DOLPHIN", votingPower: 10, iat: 1, exp: 9 });
  hoisted.getProposalById.mockResolvedValue(chainProposal());
  hoisted.lookupHolder.mockResolvedValue({ address: VOTER, balanceRaw: "100000000000000000000", votingPower: 10 });
  hoisted.getOutgoingDelegation.mockResolvedValue(null);
  hoisted.totalQuadraticPower.mockResolvedValue(581_973_790);
});

describe("CHAIN_SELECTION ballot — cast a chain option", () => {
  it("accepts a roster option value and stores it in votes.choice", async () => {
    const { status, body } = await cast({ choice: "dogeos" });
    expect(status).toBe(201);
    expect((body.data as { vote: { choice: string } }).vote.choice).toBe("dogeos");

    const { db } = await import("@/lib/db");
    const row = await db.execute({ sql: "SELECT choice FROM votes WHERE proposal_id = ?", args: [PROPOSAL_ID] });
    expect(row.rows.map((r) => r.choice)).toEqual(["dogeos"]);
  });

  it("rejects an unknown value (e.g. a cut option) with 400 and stores nothing", async () => {
    const { status, body } = await cast({ choice: "solana" });
    expect(status).toBe(400);
    expect((body.error as { code: string }).code).toBe("INVALID_CHOICE");

    const { db } = await import("@/lib/db");
    const row = await db.execute({ sql: "SELECT COUNT(*) AS cnt FROM votes WHERE proposal_id = ?", args: [PROPOSAL_ID] });
    expect(Number(row.rows[0]!.cnt)).toBe(0);
  });

  it("rejects a legacy FOR vote on a chain ballot", async () => {
    const { status } = await cast({ choice: "FOR" });
    expect(status).toBe(400);
  });

  it("denormalizes total participating power into votes_for and computes quorum_achieved", async () => {
    await cast({ choice: "ethereum" });
    const { db } = await import("@/lib/db");
    const row = await db.execute({ sql: "SELECT votes_for, votes_against, votes_abstain, quorum_achieved FROM proposals WHERE id = ?", args: [PROPOSAL_ID] });
    const r = row.rows[0]!;
    expect(Number(r.votes_for)).toBe(10); // sqrt(100 tokens) = 10
    expect(Number(r.votes_against)).toBe(0);
    expect(Number(r.quorum_abstain ?? r.votes_abstain)).toBe(0);
    expect(Number(r.quorum_achieved)).toBeGreaterThan(0);
  });

  it("blocks a second vote from the same wallet (one wallet, one vote)", async () => {
    await cast({ choice: "dogeos" });
    const { status, body } = await cast({ choice: "base" });
    expect(status).toBe(409);
    expect((body.error as { code: string }).code).toBe("ALREADY_VOTED");
  });

  it("allows changing a chain choice via PUT while the window is open", async () => {
    await cast({ choice: "dogeos" });
    const { status, body } = await cast({ choice: "base" }, "PUT");
    expect(status).toBe(200);
    expect((body.data as { vote: { choice: string } }).vote.choice).toBe("base");

    const { db } = await import("@/lib/db");
    const row = await db.execute({ sql: "SELECT choice FROM votes WHERE proposal_id = ?", args: [PROPOSAL_ID] });
    expect(row.rows.map((r) => r.choice)).toEqual(["base"]);
  });

  it("rejects a PUT to an unknown option", async () => {
    await cast({ choice: "dogeos" });
    const { status } = await cast({ choice: "solana" }, "PUT");
    expect(status).toBe(400);
  });
});

describe("CHAIN_SELECTION ballot — the votes table CHECK admits only valid option shapes", () => {
  it("rejects a malformed choice value at the database level", async () => {
    const { db } = await import("@/lib/db");
    await expect(
      db.execute({
        sql: "INSERT INTO votes (proposal_id, voter_address, choice, voting_power) VALUES (?, ?, ?, ?)",
        args: [PROPOSAL_ID, VOTER, "DogeOS INVALID", 10],
      }),
    ).rejects.toThrow();
  });

  it("still admits the three legacy values", async () => {
    const { db } = await import("@/lib/db");
    const addrs: Array<[string, string]> = [
      ["FOR", "0x00000000000000000000000000000000000000f1"],
      ["AGAINST", "0x00000000000000000000000000000000000000f2"],
      ["ABSTAIN", "0x00000000000000000000000000000000000000f3"],
    ];
    for (const [c, addr] of addrs) {
      await db.execute({ sql: "INSERT OR IGNORE INTO users (wallet_address) VALUES (?)", args: [addr] });
      await db.execute({
        sql: "INSERT INTO votes (proposal_id, voter_address, choice, voting_power) VALUES (?, ?, ?, ?)",
        args: [PROPOSAL_ID, addr, c, 1],
      });
    }
    const row = await db.execute({ sql: "SELECT COUNT(*) AS cnt FROM votes WHERE proposal_id = ?", args: [PROPOSAL_ID] });
    expect(Number(row.rows[0]!.cnt)).toBe(3);
  });
});
