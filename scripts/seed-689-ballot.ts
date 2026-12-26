/**
 * OMNOM DAO — seed Ballot A of the 689T share vote into prod.
 *
 * Ballot A is the FOR / AGAINST / ABSTAIN question: "Should the 689T wallet
 * be included in the $OMNOM claim?" It is a plain legacy proposal — no
 * `options` roster, no CHAIN_SELECTION engine, no migration.
 *
 * This mirrors scripts/seed-chain-ballot.ts exactly:
 *   - the strings come from src/lib/689-ballot.ts (the single source of
 *     truth, never retyped here)
 *   - the author is the first NEXT_PUBLIC_ADMIN_ADDRESSES wallet
 *   - status is PENDING_REVIEW, quorum_required is 5, the window is the
 *     sequence default (opens 2027-01-10T17:00Z, closes 2027-01-17T17:00Z)
 *   - dry run by default, `--write` INSERTs
 *   - idempotent: refuses to insert when the same title already exists
 *
 * SAFETY — this is a WRITE to prod:
 *   1. It refuses to write unless `--write` is passed (dry run by default).
 *   2. It is idempotent: if a proposal with this exact title exists it stops.
 *   3. It does NOT run itself. The operator runs it after the chain ballot
 *      closes (2027-01-09T17:00Z) and after he answers the open questions
 *      (denominator, burn wording, window — t_ad6b2bb3).
 *
 * RUN (dry):
 *   node --env-file=.env.local ./node_modules/.bin/tsx scripts/seed-689-ballot.ts
 * RUN (INSERT — operator step):
 *   node --env-file=.env.local ./node_modules/.bin/tsx scripts/seed-689-ballot.ts --write
 *
 * NOTE: the window below is the SEQUENCE DEFAULT, not the operator's
 * confirmed word. The three open decisions (t_ad6b2bb3) are parameterised in
 * src/lib/689-ballot.ts; when the operator answers, update the constants there
 * and re-run this script dry.
 */
import { createClient, type InStatement } from "@libsql/client";

import {
  BALLOT_A_CLOSES_AT,
  BALLOT_A_DENOMINATOR_EXCLUDE,
  BALLOT_A_DENOMINATOR_LEAVE_IN,
  BALLOT_A_DENOMINATOR_SLOT,
  BALLOT_A_OPENS_AT,
  BALLOT_A_QUORUM_REQUIRED,
  BALLOT_A_TAGS,
  BALLOT_A_TITLE,
  BALLOT_A_TYPE,
  buildBallotADescription,
} from "../src/lib/689-ballot";

export const BALLOT_A_OPENS_AT_EXPORT = BALLOT_A_OPENS_AT;
export const BALLOT_A_CLOSES_AT_EXPORT = BALLOT_A_CLOSES_AT;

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
 * metadata for the prod row.
 *
 * Deliberately does NOT carry an `options` array: a FOR/AGAINST ballot is the
 * legacy path and `getChainOptions()` must keep returning null for it.
 */
export function buildBallotAMetadata() {
  return {
    type: BALLOT_A_TYPE,
    links: [],
    tags: [...BALLOT_A_TAGS],
  };
}

function main() {
  const write = process.argv.includes("--write");
  // Operator decision Q1 (t_ad6b2bb3) — absent means UNRESOLVED. The slot
  // marker stays in the description and the dry run says so loudly; `--write`
  // refuses while it is unresolved (never seed a ballot that prints a
  // placeholder to voters).
  const denominatorArg = process.argv.find((a) => a.startsWith("--denominator="));
  const denominatorChoice = denominatorArg?.split("=")[1];
  const denominatorSection =
    denominatorChoice === "leave-in"
      ? BALLOT_A_DENOMINATOR_LEAVE_IN
      : denominatorChoice === "exclude"
        ? BALLOT_A_DENOMINATOR_EXCLUDE
        : undefined;
  const description = buildBallotADescription(denominatorSection);
  const denominatorReady = denominatorSection !== undefined;

  const adminAddress = firstAdminAddress();
  if (!adminAddress) {
    console.error(
      "\n❌ Missing NEXT_PUBLIC_ADMIN_ADDRESSES (the first entry authors the row)\n",
    );
    process.exit(1);
  }

  const metadata = buildBallotAMetadata();
  const args = {
    title: BALLOT_A_TITLE,
    description,
    type: BALLOT_A_TYPE,
    author: adminAddress,
    quorum: BALLOT_A_QUORUM_REQUIRED,
    metadata,
    opens: BALLOT_A_OPENS_AT,
    closes: BALLOT_A_CLOSES_AT,
    denominator: denominatorChoice ?? "UNRESOLVED (pass --denominator=leave-in|exclude)",
  };

  if (!write) {
    console.log("DRY RUN — nothing written. Pass --write to INSERT.\n");
    if (!denominatorReady) {
      console.log(
        "⚠️  denominator UNRESOLVED (t_ad6b2bb3 Q1): the description prints the slot marker\n" +
          `   ${BALLOT_A_DENOMINATOR_SLOT}\n` +
          "   — pass --denominator=leave-in or --denominator=exclude once the operator answers.\n",
      );
    }
    console.log(JSON.stringify(args, null, 2));
    return;
  }

  if (!denominatorReady) {
    console.error(
      "\n❌ Refusing to write: the denominator is unresolved (t_ad6b2bb3 Q1).\n" +
        `   The description would print ${BALLOT_A_DENOMINATOR_SLOT} on a live ballot.\n` +
        "   Pass --denominator=leave-in or --denominator=exclude.\n",
    );
    process.exit(1);
  }

  const db = createClient({
    url: requireEnv("TURSO_DATABASE_URL"),
    authToken: requireEnv("TURSO_AUTH_TOKEN"),
  });

  const seen = db.execute({
    sql: "SELECT 1 FROM proposals WHERE title = ? LIMIT 1",
    args: [BALLOT_A_TITLE],
  });

  seen
    .then(async (res) => {
      if (res.rows.length > 0) {
        console.log(`✅ Already exists — not inserting again: ${BALLOT_A_TITLE}`);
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
            "VALUES (?, ?, 'TOKENOMICS_CHANGE', 'PENDING_REVIEW', ?, ?, ?, ?, ?)",
          args: [
            BALLOT_A_TITLE,
            description,
            adminAddress,
            BALLOT_A_QUORUM_REQUIRED,
            JSON.stringify(metadata),
            BALLOT_A_OPENS_AT,
            BALLOT_A_CLOSES_AT,
          ],
        },
      ];

      await db.batch(stmts, "write");

      console.log(`✅ Inserted Ballot A: ${BALLOT_A_TITLE}`);
      console.log(`   status  PENDING_REVIEW (approve it at /admin to go ACTIVE)`);
      console.log(`   window  ${BALLOT_A_OPENS_AT} -> ${BALLOT_A_CLOSES_AT}`);
      console.log(`   type    ${BALLOT_A_TYPE} (60% supermajority, 5% quorum)`);
    })
    .catch((err) => {
      console.error("\n💥 Seed failed:", err);
      process.exit(1);
    });
}

// `npm run db:seed:689-ballot` invokes this file directly (tsx sets
// process.argv[1] to the script path). Guarded so tests can import the
// constants without triggering a query.
const isMain = process.argv[1]?.endsWith("seed-689-ballot.ts");
if (isMain) main();
