// Read-only chain-ballot stats for the daily campaign updates (card t_04ab5d82).
//
// Usage (no writes, SELECT only):
//   node scripts/chain-ballot-stats.mjs                 # latest ACTIVE CHAIN_SELECTION in the DB
//   node scripts/chain-ballot-stats.mjs --proposal <id>  # a specific proposal id
//
// Reads TURSO_DATABASE_URL / TURSO_AUTH_TOKEN from .env.local. If either is
// missing it falls back to the mock layer the dev server uses (mock://local)
// so the review build prints its seeded values — those are SEED data, not
// real votes, and the output says so.
//
// What each number means (quote only these):
//   wallets_voted   COUNT(DISTINCT voter_address) on this proposal's votes rows
//                   — "N wallets voted"
//   ballots_cast    COUNT(*) on votes rows (one ballot per wallet; identical to
//                   wallets_voted for a clean ballot)
//   power_voted     SUM(voting_power) — the quadratic power that has voted
//   turnout_pct     power_voted / quorum_denominator * 100
//   quorum_pct      the ballot's quorum threshold (5)
//   quorum_met      turnout_pct >= quorum_pct
//   per option      choice, wallets, power, share_pct (share of power cast)
//   leading         the option with the most power (null on a tie: "tie")
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const wantId = args.includes("--proposal") ? args[args.indexOf("--proposal") + 1] : null;

const envText = fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8");
const env = {};
for (const line of envText.split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}

const url = env.TURSO_DATABASE_URL;
const token = env.TURSO_AUTH_TOKEN;
const isMock = !url || !token || url.startsWith("mock://");

// The mock layer is only importable from TypeScript sources; for the review
// build we just say so rather than pretend the seeded rows are real votes.
if (isMock) {
  console.error(
    "No TURSO_DATABASE_URL / TURSO_AUTH_TOKEN in .env.local — mock/dev mode.\n" +
      "There are no real ballots to count until the operator approves the ballot in prod.\n" +
      "Do NOT quote any number from the mock review build.",
  );
  process.exit(2);
}

const { createClient } = await import("@libsql/client");
const db = createClient({ url, authToken: token });

const propRes = await db.execute(
  wantId
    ? { sql: "SELECT id, title, status, type, voting_starts_at, voting_ends_at, quorum_required, total_quadratic_power FROM proposals WHERE id = ?", args: [wantId] }
    : { sql: "SELECT id, title, status, type, voting_starts_at, voting_ends_at, quorum_required, total_quadratic_power FROM proposals WHERE type = 'CHAIN_SELECTION' AND status = 'ACTIVE' ORDER BY voting_starts_at DESC LIMIT 1", args: [] },
);
if (propRes.rows.length === 0) {
  console.error("No ACTIVE CHAIN_SELECTION proposal found" + (wantId ? ` for id ${wantId}` : "") + ".");
  process.exit(3);
}
const p = propRes.rows[0];
const quorumRequired = Number(p.quorum_required ?? 5);

// Quorum denominator: the value PINNED at vote open (proposals.total_quadratic_power),
// falling back to the snapshot artifact total — the same rule the /vote page uses.
let denominator = Number(p.total_quadratic_power ?? 0);
if (!(denominator > 0)) {
  const holders = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data/holders.json"), "utf8"));
  const map = holders.holders || {};
  const WEI = 10n ** 18n;
  let total = 0n;
  for (const v of Object.values(map)) {
    const bal = typeof v === "object" ? BigInt(v.balanceRaw ?? v.balance ?? 0) : BigInt(v);
    total += BigInt(Math.floor(Math.sqrt(Number(bal / WEI))));
  }
  denominator = Number(total);
}

const rows = await db.execute({
  sql: "SELECT choice, COUNT(*) AS voters, SUM(voting_power) AS power FROM votes WHERE proposal_id = ? GROUP BY choice",
  args: [p.id],
});

const LEGACY = new Set(["FOR", "AGAINST", "ABSTAIN"]);
const options = [];
let powerVoted = 0;
let walletsVoted = 0;
let ballotsCast = 0;
for (const r of rows.rows) {
  const choice = String(r.choice);
  const power = Number(r.power ?? 0);
  const voters = Number(r.voters ?? 0);
  ballotsCast += voters;
  walletsVoted += voters;
  if (!LEGACY.has(choice)) {
    powerVoted += power;
    options.push({ choice, wallets: voters, power });
  }
}
options.sort((a, b) => b.power - a.power);
for (const o of options) o.share_pct = powerVoted > 0 ? +((o.power / powerVoted) * 100).toFixed(2) : 0;
let leading = options.length ? options[0].choice : null;
let tie = false;
if (options.length > 1 && options[0].power === options[1].power && options[0].power > 0) {
  tie = true;
  leading = null;
}

const turnout = denominator > 0 ? +((powerVoted / denominator) * 100).toFixed(4) : 0;

const out = {
  _generated_at: new Date().toISOString(),
  _note: "Read-only. Quote only these fields; do not invent extra stats.",
  proposal_id: p.id,
  title: p.title,
  status: p.status,
  opens_at: p.voting_starts_at,
  closes_at: p.voting_ends_at,
  quorum_required_pct: quorumRequired,
  quorum_denominator: denominator,
  wallets_voted: walletsVoted,
  ballots_cast: ballotsCast,
  power_voted: Number(powerVoted.toFixed(2)),
  turnout_pct: turnout,
  quorum_met: turnout >= quorumRequired,
  options,
  leading,
  tie,
};
console.log(JSON.stringify(out, null, 2));
