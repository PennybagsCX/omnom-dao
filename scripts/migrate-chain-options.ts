/**
 * OMNOM DAO — One-off migration: multi-option votes.choice.
 *
 * CHAIN_SELECTION ballots (ballot v4, 2026-12-24) let a voter pick one of five
 * chain options instead of FOR/AGAINST/ABSTAIN. The option value is stored in
 * `votes.choice`, but the original CHECK constraint only admits
 * ('FOR', 'AGAINST', 'ABSTAIN') — SQLite cannot ALTER a CHECK constraint, so
 * this uses the classic copy-through-rebuild: create votes_new with the
 * widened CHECK, copy all rows, drop the old table, rename, recreate indexes.
 *
 * New CHECK: the three legacy values OR any option value the ballot defines.
 * SQLite CHECK expressions cannot reference another table, so the constraint
 * admits the known ballot-v4 values plus a bounded shape
 * (lowercase slug, 1-48 chars: `value GLOB '[a-z0-9]*'` and length check) so a
 * future chain option does not need another migration. The route layer
 * validates the value against the proposal's own option roster — the DB
 * constraint is a defence-in-depth shape check, not the authority.
 *
 * Idempotent: exits 0 as a no-op when the votes table already admits option
 * values (fresh installs get it from scripts/migrations.ts directly).
 *
 * Run once: `npm run db:migrate:chain-options`
 */
import { createClient, type Client } from "@libsql/client";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`\n❌ Missing required env var: ${name}`);
    process.exit(1);
  }
  return value;
}

/**
 * The widened votes table. Keep in sync with scripts/migrations.ts.
 *
 * choice CHECK:
 *   - legacy 'FOR' | 'AGAINST' | 'ABSTAIN', or
 *   - an option value: 1-48 chars of [a-z0-9-], starting alphanumeric.
 */
const VOTES_TABLE_DDL = `CREATE TABLE votes_new (
  id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  proposal_id     TEXT NOT NULL,
  voter_address   TEXT NOT NULL,
  choice          TEXT NOT NULL CHECK (
                    choice IN ('FOR', 'AGAINST', 'ABSTAIN')
                    OR (
                      length(choice) BETWEEN 1 AND 48
                      AND choice GLOB '[a-z0-9]*'
                      AND choice NOT GLOB '*[^a-z0-9-]*'
                    )
                  ),
  voting_power    REAL NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  tx_hash         TEXT,
  CONSTRAINT uq_votes_proposal_voter UNIQUE (proposal_id, voter_address),
  FOREIGN KEY (proposal_id) REFERENCES proposals (id) ON DELETE CASCADE,
  FOREIGN KEY (voter_address) REFERENCES users (wallet_address)
)`;

const VOTE_COLUMNS =
  "id, proposal_id, voter_address, choice, voting_power, created_at, tx_hash";

// Exact recreate of the votes indexes from scripts/migrations.ts.
const INDEX_DDL = [
  `CREATE INDEX idx_votes_proposal ON votes (proposal_id)`,
  `CREATE INDEX idx_votes_voter ON votes (voter_address)`,
  `CREATE INDEX idx_votes_proposal_choice ON votes (proposal_id, choice)`,
];

async function rowCount(db: Client, table: string): Promise<number> {
  const res = await db.execute(`SELECT COUNT(*) AS cnt FROM ${table}`);
  return Number((res.rows[0]?.cnt as number | string) ?? 0);
}

async function main() {
  const url = requireEnv("TURSO_DATABASE_URL");
  const authToken = requireEnv("TURSO_AUTH_TOKEN");

  const db = createClient({ url, authToken });

  // Guard: skip when the live schema already admits option values (no CHECK on
  // choice, or an option-shaped CHECK already présent).
  const schema = await db.execute({
    sql: "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'votes'",
    args: [],
  });
  const tableSql = (schema.rows[0]?.sql as string | null) ?? "";
  if (!tableSql) {
    console.error("❌ votes table not found — run `npm run db:migrate` first.");
    process.exit(1);
  }
  if (tableSql.includes("GLOB '[a-z0-9]*'")) {
    console.log("✅ votes table already accepts chain-option values — nothing to do.");
    return;
  }

  // Pre-flight: every existing row must satisfy the widened CHECK.
  const badRes = await db.execute(
    "SELECT COUNT(*) AS cnt FROM votes WHERE choice NOT IN ('FOR', 'AGAINST', 'ABSTAIN')",
  );
  const bad = Number((badRes.rows[0]?.cnt as number | string) ?? 0);
  if (bad > 0) {
    console.error(
      `\n❌ Found ${bad} vote row(s) with a choice outside FOR/AGAINST/ABSTAIN that ` +
        "do not match the option slug shape. Inspect before rebuilding.\n",
    );
    process.exit(1);
  }

  // FK enforcement is per-connection; the DROP TABLE below must never fire the
  // ON DELETE CASCADE child FKs — pin it OFF here, OUTSIDE the transaction.
  await db.execute("PRAGMA foreign_keys=OFF");

  const before = await rowCount(db, "votes");
  console.log("🚀 Rebuilding votes table with multi-option choice support...");

  await db.batch(
    [
      { sql: "DROP TABLE IF EXISTS votes_new", args: [] },
      { sql: VOTES_TABLE_DDL, args: [] },
      {
        sql: `INSERT INTO votes_new (${VOTE_COLUMNS}) SELECT ${VOTE_COLUMNS} FROM votes`,
        args: [],
      },
      { sql: "DROP TABLE votes", args: [] },
      { sql: "ALTER TABLE votes_new RENAME TO votes", args: [] },
      ...INDEX_DDL.map((sql) => ({ sql, args: [] })),
    ],
    "write",
  );

  const after = await rowCount(db, "votes");
  if (after !== before) {
    console.error(
      `\n💥 ROW COUNT CHANGED after rebuild (votes: ${before} → ${after}) — investigate now!\n`,
    );
    process.exit(1);
  }

  console.log(
    `✅ Copied ${before} vote row(s); votes.choice now admits chain-option values.`,
  );
}

main().catch((err) => {
  console.error("\n💥 Migration failed:", err);
  process.exit(1);
});
