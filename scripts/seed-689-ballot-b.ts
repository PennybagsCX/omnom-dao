/**
 * OMNOM DAO — seed Ballot B of the 689T share vote into prod.
 *
 * Ballot B is the five-option allocation roster: "If the 689T carries, how
 * should it be allocated?". It reuses the CHAIN_SELECTION multi-option engine
 * exactly as it is (shape 1, t_7637940e): the row is a CHAIN_SELECTION with a
 * five-option `metadata.options` roster, so `getChainOptions()` finds it and
 * the tested tally / fallback / adopt-consensus path applies with zero new
 * code.
 *
 * This mirrors scripts/seed-chain-ballot.ts and scripts/seed-689-ballot.ts:
 *   - the strings and the roster come from src/lib/689-ballot-b.ts (single
 *     source of truth, never retyped here — the prod row cannot drift)
 *   - the author is the first NEXT_PUBLIC_ADMIN_ADDRESSES wallet
 *   - status is PENDING_REVIEW, quorum_required is 5, the window is 14 days
 *     opening strictly after Ballot A closes (2027-01-17T17:00Z)
 *   - dry run by default, `--write` INSERTs
 *   - idempotent: refuses to insert when the same title already exists
 *
 * SAFETY — this is a WRITE to prod:
 *   1. It refuses to write unless `--write` is passed (dry run by default).
 *   2. It is idempotent: if a proposal with this exact title exists it stops.
 *   3. It does NOT run itself, and Ballot B is CONDITIONAL on Ballot A
 *      passing (t_16711efa): the operator runs it only after Ballot A closes
 *      and carried.
 *
 * RUN (dry):
 *   node --env-file=.env.local ./node_modules/.bin/tsx scripts/seed-689-ballot-b.ts
 * RUN (INSERT — operator step):
 *   node --env-file=.env.local ./node_modules/.bin/tsx scripts/seed-689-ballot-b.ts --write
 *
 * The window defaults are the sequence default from the plan; pass
 * --opens=<iso> / --closes=<iso> to shift them when Ballot A's dates move.
 */
import { createClient, type InStatement } from "@libsql/client";

import {
  BALLOT_B_CLOSES_AT,
  BALLOT_B_DESCRIPTION,
  BALLOT_B_OPENS_AT,
  BALLOT_B_OPTIONS,
  BALLOT_B_QUORUM_REQUIRED,
  BALLOT_B_TAGS,
  BALLOT_B_TITLE,
  BALLOT_B_TYPE,
} from "../src/lib/689-ballot-b";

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
 * metadata.options for the prod row — built from BALLOT_B_OPTIONS, the SAME
 * array the page renders. Same field set seed-chain-ballot.ts writes
 * (value/order/label/shortLabel/live/blurb; no chainId — these are allocation
 * buckets, not chains).
 */
export function buildBallotBOptions() {
  return BALLOT_B_OPTIONS.map((opt) => ({
    value: opt.value,
    order: opt.order,
    label: opt.label,
    shortLabel: opt.shortLabel,
    live: opt.live,
    blurb: opt.blurb,
  }));
}

/** metadata for the prod row — the shape getChainOptions() reads. */
export function buildBallotBMetadata() {
  return {
    type: BALLOT_B_TYPE,
    links: [],
    tags: [...BALLOT_B_TAGS],
    options: buildBallotBOptions(),
  };
}

/** A window argument (--opens=/--closes=) or the constant default. */
function windowArg(flag: string, fallback: string): string {
  const found = process.argv.find((a) => a.startsWith(`--${flag}=`));
  const value = found?.split("=")[1];
  if (!value) return fallback;
  if (Number.isNaN(Date.parse(value))) {
    console.error(`\n❌ --${flag}= value is not a date: ${value}\n`);
    process.exit(1);
  }
  return new Date(value).toISOString();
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

  const opensAt = windowArg("opens", BALLOT_B_OPENS_AT);
  const closesAt = windowArg("closes", BALLOT_B_CLOSES_AT);
  if (Date.parse(closesAt) <= Date.parse(opensAt)) {
    console.error(`\n❌ closes (${closesAt}) must be after opens (${opensAt})\n`);
    process.exit(1);
  }

  const metadata = buildBallotBMetadata();
  const args = {
    title: BALLOT_B_TITLE,
    description: BALLOT_B_DESCRIPTION,
    author: adminAddress,
    quorum: BALLOT_B_QUORUM_REQUIRED,
    metadata,
    opens: opensAt,
    closes: closesAt,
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
    args: [BALLOT_B_TITLE],
  });

  seen
    .then(async (res) => {
      if (res.rows.length > 0) {
        console.log(`✅ Already exists — not inserting again: ${BALLOT_B_TITLE}`);
        return;
      }

      // The author needs a users row to satisfy the proposals FK; the row is
      // authored as the admin wallet (the seed-chain-ballot.ts pattern).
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
            BALLOT_B_TITLE,
            BALLOT_B_DESCRIPTION,
            adminAddress,
            BALLOT_B_QUORUM_REQUIRED,
            JSON.stringify(metadata),
            opensAt,
            closesAt,
          ],
        },
      ];

      await db.batch(stmts, "write");

      console.log(`✅ Inserted Ballot B: ${BALLOT_B_TITLE}`);
      console.log(`   status  PENDING_REVIEW (approve it at /admin to go ACTIVE)`);
      console.log(`   window  ${opensAt} -> ${closesAt}`);
      console.log(`   type    ${BALLOT_B_TYPE} (multi-option roster, 5% quorum, 60% winner share + 25 unique wallets)`);
    })
    .catch((err) => {
      console.error("\n💥 Seed failed:", err);
      process.exit(1);
    });
}

// `npm run db:seed:689-ballot-b` invokes this file directly (tsx sets
// process.argv[1] to the script path). Guarded so tests can import the
// builders without triggering a query.
const isMain = process.argv[1]?.endsWith("seed-689-ballot-b.ts");
if (isMain) main();
