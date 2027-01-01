/**
 * OMNOM DAO — Seed the ballot v4 CHAIN_SELECTION ballot into PROD.
 *
 * The production ballot does not exist yet (operator step, card `t_0a7abef9`).
 * This script is the prod seed path: it writes the SAME strings the site
 * renders — imported from `src/lib/chain-ballot.ts`, never retyped — so the
 * prod ballot and the mock ballot cannot say two different things.
 *
 * Why a script rather than the create wizard:
 *   - The admin wallet is OCTOPUS class and `POST /api/v1/proposals` gates
 *     CHAIN_SELECTION at SHARK+ with no admin bypass.
 *   - The create wizard never sends `metadata.options`, so a wizard-created
 *     draft renders as a FOR/AGAINST/ABSTAIN ballot.
 *   - This is the `seed-governance-decisions.ts` direct-INSERT pattern, which
 *     authors the row as the admin wallet and skips the tier gate.
 *
 * SAFETY — this is a WRITE to prod. Three rules:
 *   1. It refuses to write unless `--write` is passed (dry run by default).
 *   2. It is idempotent: if a proposal with this exact title exists it stops.
 *   3. The window is OWNED BY THIS SCRIPT (operator 2027-01-01): opens
 *      2027-01-01T17:00:00.000Z, closes 2027-01-15T17:00:00.000Z (14 days).
 *      "the vote is gonna start today at noon, and it will be for two weeks"
 *
 * Run:
 *   node --env-file=.env.local ./node_modules/.bin/tsx scripts/seed-chain-ballot.ts          # dry run
 *   node --env-file=.env.local ./node_modules/.bin/tsx scripts/seed-chain-ballot.ts --write  # INSERT
 */
import { createClient, type InStatement } from "@libsql/client";

import {
  BALLOT_V4_DESCRIPTION,
  BALLOT_V4_OPTIONS,
} from "../src/lib/chain-ballot";

export const BALLOT_V4_TITLE = "Which chain should $OMNOM relaunch on?";

/** Operator window (2027-01-01): 14 days, noon EST open/close. */
export const BALLOT_V4_OPENS_AT = "2027-01-01T17:00:00.000Z";
export const BALLOT_V4_CLOSES_AT = "2027-01-15T17:00:00.000Z";

/** Quorum override carried on the ballot row (D3: the 5% headline quorum). */
export const BALLOT_V4_QUORUM_REQUIRED = 5;

const TAGS = ["chain-vote", "relaunch", "ballot-v4"];

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`\n❌ Missing required env var: ${name}`);
    process.exit(1);
  }
  return value;
}

function firstAdminAddress(): string | null {
  const raw = process.env.NEXT_PUBLIC_ADMIN_ADDRESSES;
  const first = raw?.split(",")[0]?.trim();
  return first ? first : null;
}

/**
 * metadata.options for the prod row.
 *
 * Built from BALLOT_V4_OPTIONS — the SAME array the page renders. Every field
 * a renderer reads (value/order/label/shortLabel/live/blurb/chainId) travels
 * with the row so the ballot is self-describing: a later code deploy that
 * drops a label from the static roster still renders the ballot that was
 * actually voted on.
 */
function buildOptions() {
  return BALLOT_V4_OPTIONS.map((opt) => ({
    value: opt.value,
    order: opt.order,
    label: opt.label,
    shortLabel: opt.shortLabel,
    live: opt.live,
    ...(opt.blurb ? { blurb: opt.blurb } : {}),
    ...(opt.chainId !== undefined ? { chainId: opt.chainId } : {}),
  }));
}

function buildMetadata() {
  return {
    type: "CHAIN_SELECTION",
    links: [],
    tags: TAGS,
    options: buildOptions(),
  };
}

function main() {
  const write = process.argv.includes("--write");
  const adminAddress = firstAdminAddress();
  if (!adminAddress) {
    console.error(
      "\n❌ Missing NEXT_PUBLIC_ADMIN_ADDRESSES (the first entry authors the row)\n",
    );
    process.exit(1);
  }

  const metadata = buildMetadata();
  const args = {
    title: BALLOT_V4_TITLE,
    description: BALLOT_V4_DESCRIPTION,
    author: adminAddress,
    quorum: BALLOT_V4_QUORUM_REQUIRED,
    metadata,
    opens: BALLOT_V4_OPENS_AT,
    closes: BALLOT_V4_CLOSES_AT,
  };

  if (!write) {
    console.log("DRY RUN — nothing written. Pass --write to INSERT.\n");
    console.log(JSON.stringify(args, null, 2));
    return;
  }

  const db = createClient({
    url: requireEnv("TURSO_DATABASE_URL"),
    authToken: requireEnv("TURSO_AUTH_TOKEN"),
  });

  const seen = db.execute({
    sql: "SELECT 1 FROM proposals WHERE title = ? LIMIT 1",
    args: [BALLOT_V4_TITLE],
  });

  seen.then(async (res) => {
    if (res.rows.length > 0) {
      console.log(
        `✅ Already exists — not inserting again: ${BALLOT_V4_TITLE}`,
      );
      return;
    }

    // The author needs a users row to satisfy the proposals FK; the row is
    // authored as the admin wallet (the seed-governance-decisions.ts pattern).
    const stmts: InStatement[] = [
      {
        sql: "INSERT INTO users (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING",
        args: [adminAddress],
      },
      {
        sql:
          "INSERT INTO proposals " +
          "(title, description, type, status, author_address, quorum_required, metadata, voting_starts_at, voting_ends_at) " +
          "VALUES (?, ?, 'CHAIN_SELECTION', 'PENDING_REVIEW', ?, ?, ?, ?, ?)",
        args: [
          BALLOT_V4_TITLE,
          BALLOT_V4_DESCRIPTION,
          adminAddress,
          BALLOT_V4_QUORUM_REQUIRED,
          JSON.stringify(metadata),
          BALLOT_V4_OPENS_AT,
          BALLOT_V4_CLOSES_AT,
        ],
      },
    ];

    await db.batch(stmts, "write");

    console.log(`✅ Inserted CHAIN_SELECTION ballot: ${BALLOT_V4_TITLE}`);
    console.log(`   status  PENDING_REVIEW (approve it at /admin to go ACTIVE)`);
    console.log(`   window  ${BALLOT_V4_OPENS_AT} -> ${BALLOT_V4_CLOSES_AT}`);
    console.log(`   options ${BALLOT_V4_OPTIONS.length} (${BALLOT_V4_OPTIONS.map((o) => o.order + " " + o.shortLabel).join(" / ")})`);
  }).catch((err) => {
    console.error("\n💥 Seed failed:", err);
    process.exit(1);
  });
}

// `npm run db:seed:chain-ballot` invokes this file directly (tsx sets
// process.argv[1] to the script path). Guarded so tests can import the
// constants without triggering a query.
const isMain = process.argv[1]?.endsWith("seed-chain-ballot.ts");
if (isMain) main();
