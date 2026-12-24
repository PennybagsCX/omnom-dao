/**
 * OMNOM DAO — Migration statements (single source of truth).
 *
 * Pure data module: no side effects, safe to import from tests. The runnable
 * script lives in `scripts/migrate.ts`; integration tests apply these
 * statements to a real in-memory libsql client so route SQL is validated
 * against the actual schema (catches bugs like selecting nonexistent columns,
 * which the hand-mocked `db.execute` tests cannot see).
 */

export const MIGRATION_STATEMENTS: Array<{ sql: string }> = [
  // ── 1. Users ─────────────────────────────────────────────
  {
    sql: `CREATE TABLE IF NOT EXISTS users (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      wallet_address  TEXT NOT NULL UNIQUE,
      display_name    TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at   TEXT NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT uq_users_wallet UNIQUE (wallet_address)
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_users_wallet ON users (wallet_address)` },

  // ── 2. Proposals ─────────────────────────────────────────
  {
    sql: `CREATE TABLE IF NOT EXISTS proposals (
      id                TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      title             TEXT NOT NULL CHECK (length(title) <= 200),
      description       TEXT NOT NULL,
      type              TEXT NOT NULL DEFAULT 'GENERAL'
                        CHECK (type IN (
                          'CHAIN_SELECTION', 'TOKENOMICS_CHANGE', 'TREASURY',
                          'GUIDELINE', 'TECHNICAL', 'GENERAL'
                        )),
      status            TEXT NOT NULL DEFAULT 'DRAFT'
                        CHECK (status IN (
                          'DRAFT', 'PENDING_REVIEW', 'ACTIVE',
                          'PASSED', 'FAILED', 'EXPIRED', 'EXECUTED'
                        )),
      author_address    TEXT NOT NULL,
      created_at        TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
      voting_starts_at  TEXT,
      voting_ends_at    TEXT,
      quorum_required   REAL NOT NULL DEFAULT 10.0,
      quorum_achieved   REAL,
      votes_for         INTEGER NOT NULL DEFAULT 0,
      votes_against     INTEGER NOT NULL DEFAULT 0,
      votes_abstain     INTEGER NOT NULL DEFAULT 0,
      metadata          TEXT NOT NULL DEFAULT '{}',
      -- Pinned quorum denominator (card t_fcd1f74f): set by the approve route
      -- AT VOTE OPEN. finalizeProposal() and the /vote turnout widget read the
      -- pinned value; NULL (legacy rows) falls back to the live artifact.
      snapshot_hash     TEXT,
      total_quadratic_power REAL,
      FOREIGN KEY (author_address) REFERENCES users (wallet_address)
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_proposals_status ON proposals (status)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_proposals_author ON proposals (author_address)` },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_proposals_voting_period
          ON proposals (voting_starts_at, voting_ends_at)
          WHERE status = 'ACTIVE'`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_proposals_created ON proposals (created_at DESC)` },

  // ── 2b. Proposal drafts (Phase 10) ──────────────────────────
  //    Server-side drafts persist across devices/browsers/refreshes. Drafts
  //    auto-save as the author types (debounced 3s on the client) and sync
  //    the moment the author signs in to any device with the same wallet.
  //    Drafts are NOT visible to anyone but the author and do not enter
  //    the public proposals list — they are private workspaces until the
  //    author submits (which requires the FGE voting math to be locked).
  {
    sql: `CREATE TABLE IF NOT EXISTS proposal_drafts (
      id                  TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      wallet_address      TEXT NOT NULL,
      type                TEXT NOT NULL DEFAULT 'GENERAL'
                          CHECK (type IN (
                            'CHAIN_SELECTION', 'TOKENOMICS_CHANGE', 'TREASURY',
                            'GUIDELINE', 'TECHNICAL', 'GENERAL'
                          )),
      title               TEXT NOT NULL DEFAULT '',
      summary             TEXT NOT NULL DEFAULT '',
      body_markdown       TEXT NOT NULL DEFAULT '',
      tags                TEXT NOT NULL DEFAULT '[]', -- JSON array
      duration_hours      INTEGER NOT NULL DEFAULT 168,
      quorum_required     REAL NOT NULL DEFAULT 10.0,
      created_at          TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (wallet_address) REFERENCES users (wallet_address) ON DELETE CASCADE
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_proposal_drafts_wallet
          ON proposal_drafts (wallet_address, updated_at DESC)`,
  },

  // ── 3. Votes ─────────────────────────────────────────────
  {
    sql: `CREATE TABLE IF NOT EXISTS votes (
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
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_votes_proposal ON votes (proposal_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_votes_voter ON votes (voter_address)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_votes_proposal_choice ON votes (proposal_id, choice)` },

  // ── 4. Comments ──────────────────────────────────────────
  {
    sql: `CREATE TABLE IF NOT EXISTS comments (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      proposal_id     TEXT NOT NULL,
      author_address  TEXT NOT NULL,
      content         TEXT NOT NULL CHECK (length(content) <= 2000),
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
      parent_id       TEXT,
      deleted_at      TEXT,
      FOREIGN KEY (proposal_id) REFERENCES proposals (id) ON DELETE CASCADE,
      FOREIGN KEY (author_address) REFERENCES users (wallet_address),
      FOREIGN KEY (parent_id) REFERENCES comments (id) ON DELETE CASCADE
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_comments_proposal ON comments (proposal_id, created_at DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments (parent_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_comments_author ON comments (author_address)` },

  // ── 4b. Comment reactions (proposal surface) ─────────────
  //    One row per (comment, voter) pair. Toggling replaces / removes.
  //    Mirrors `election_comment_reactions` (§13) so both surfaces
  //    share the same semantics. Up/down toggle UI lives in
  //    <CommentItem>; this table backs `POST /api/v1/proposals/[id]/comments/[commentId]/reactions`.
  {
    sql: `CREATE TABLE IF NOT EXISTS comment_reactions (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      comment_id      TEXT NOT NULL,
      user_address    TEXT NOT NULL,
      type            TEXT NOT NULL CHECK (type IN ('up', 'down')),
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT uq_comment_reactions UNIQUE (comment_id, user_address),
      FOREIGN KEY (comment_id) REFERENCES comments (id) ON DELETE CASCADE,
      FOREIGN KEY (user_address) REFERENCES users (wallet_address)
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_comment_reactions_comment
          ON comment_reactions (comment_id)`,
  },

  // ── 5. Notifications ─────────────────────────────────────
  {
    sql: `CREATE TABLE IF NOT EXISTS notifications (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      user_id         TEXT NOT NULL,
      type            TEXT NOT NULL CHECK (type IN (
        'PROPOSAL_CREATED', 'VOTING_STARTED', 'VOTING_ENDING_SOON',
        'VOTING_ENDING_72H', 'PROPOSAL_RESULT', 'MENTION'
      )),
      title           TEXT NOT NULL CHECK (length(title) <= 100),
      body            TEXT NOT NULL CHECK (length(body) <= 500),
      read            INTEGER NOT NULL DEFAULT 0,
      proposal_id     TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
      FOREIGN KEY (proposal_id) REFERENCES proposals (id) ON DELETE SET NULL
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications (user_id, read, created_at DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications (user_id) WHERE read = 0` },

  // ── 6. Proposal Templates ────────────────────────────────
  {
    sql: `CREATE TABLE IF NOT EXISTS proposal_templates (
      id                      TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      type                    TEXT NOT NULL UNIQUE
                              CHECK (type IN (
                                'CHAIN_SELECTION', 'TOKENOMICS_CHANGE', 'TREASURY',
                                'GUIDELINE', 'TECHNICAL', 'GENERAL'
                              )),
      title                   TEXT NOT NULL,
      description_template    TEXT NOT NULL,
      default_quorum          REAL NOT NULL DEFAULT 10.0,
      default_duration_hours  INTEGER NOT NULL DEFAULT 168,
      required_fields         TEXT NOT NULL DEFAULT '[]',
      created_at              TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },

  // ── 7. Sessions (bookkeeping; nonce TTL also in Vercel KV) ─
  {
    sql: `CREATE TABLE IF NOT EXISTS sessions (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      user_id         TEXT NOT NULL,
      wallet_address  TEXT NOT NULL,
      jwt_expiry      TEXT NOT NULL,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_sessions_wallet ON sessions (wallet_address)` },

  // ── 8. Delegations (Phase 3) ──────────────────────────────
  {
    sql: `CREATE TABLE IF NOT EXISTS delegations (
      id                  TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      delegator_address   TEXT NOT NULL,
      delegatee_address   TEXT NOT NULL,
      status              TEXT NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('active', 'pending', 'revoked')),
      created_at          TEXT NOT NULL DEFAULT (datetime('now')),
      effective_at        TEXT NOT NULL,
      revoked_at          TEXT,
      CONSTRAINT uq_delegations_delegator UNIQUE (delegator_address),
      FOREIGN KEY (delegator_address) REFERENCES users (wallet_address),
      FOREIGN KEY (delegatee_address) REFERENCES users (wallet_address)
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_delegations_delegatee_active
          ON delegations (delegatee_address) WHERE status IN ('active', 'pending')`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_delegations_delegator ON delegations (delegator_address)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_delegations_status ON delegations (status)` },

  // ── 9. User settings (Phase 3) ────────────────────────────
  //    Persists notification preferences + Telegram / email delivery
  //    channels per GOVERNANCE_MECHANICS.md §14 + TECHNICAL_ARCHITECTURE.md §4.
  {
    sql: `CREATE TABLE IF NOT EXISTS user_settings (
      user_id                 TEXT PRIMARY KEY,
      notif_proposal_created  INTEGER NOT NULL DEFAULT 1,
      notif_voting_started    INTEGER NOT NULL DEFAULT 1,
      notif_voting_ending_soon INTEGER NOT NULL DEFAULT 1,
      notif_proposal_result   INTEGER NOT NULL DEFAULT 1,
      notif_mention           INTEGER NOT NULL DEFAULT 1,
      telegram_enabled        INTEGER NOT NULL DEFAULT 0,
      telegram_chat_id        TEXT,
      telegram_username       TEXT,
      email_enabled           INTEGER NOT NULL DEFAULT 0,
      email_address           TEXT,
      preferred_wallet        TEXT,
      display_format          TEXT NOT NULL DEFAULT 'abbreviated',
      updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_user_settings_telegram ON user_settings (telegram_enabled) WHERE telegram_enabled = 1` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_user_settings_email ON user_settings (email_enabled) WHERE email_enabled = 1` },

  // ── 10. Foundational election ballots ─────────────────────
  //    One immutable ballot per eligible ever-held wallet.
  {
    sql: `CREATE TABLE IF NOT EXISTS governance_election (
      id                    TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      election_key          TEXT NOT NULL UNIQUE,
      title                 TEXT NOT NULL,
      voting_starts_at      TEXT NOT NULL,
      voting_ends_at        TEXT NOT NULL,
      snapshot_commit       TEXT NOT NULL,
      snapshot_file         TEXT NOT NULL,
      snapshot_file_sha256  TEXT NOT NULL,
      eligible_wallet_count INTEGER NOT NULL,
      created_at            TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  {
    sql: `CREATE TABLE IF NOT EXISTS governance_election_ballots (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      election_key    TEXT NOT NULL,
      voter_address   TEXT NOT NULL,
      choice          TEXT NOT NULL
                      CHECK (choice IN ('QUADRATIC', 'ONE_WALLET_ONE_VOTE', 'TIERED', 'LINEAR')),
      cast_at         TEXT NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT uq_election_ballot UNIQUE (election_key, voter_address),
      FOREIGN KEY (election_key) REFERENCES governance_election (election_key) ON DELETE CASCADE
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_election_ballots_choice ON governance_election_ballots (election_key, choice)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_election_ballots_voter ON governance_election_ballots (voter_address)` },

  // ── 11. Election ballot-change audit trail ───────────────
  //    Every accepted ballot event (initial cast and each change) is retained.
  //    The active ballot remains the latest row in governance_election_ballots.
  {
    sql: `CREATE TABLE IF NOT EXISTS governance_election_ballot_events (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      election_key    TEXT NOT NULL,
      voter_address   TEXT NOT NULL,
      choice          TEXT NOT NULL
                      CHECK (choice IN ('QUADRATIC', 'ONE_WALLET_ONE_VOTE', 'TIERED', 'LINEAR')),
      event           TEXT NOT NULL CHECK (event IN ('CAST', 'CHANGE')),
      recorded_at     TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (election_key) REFERENCES governance_election (election_key) ON DELETE CASCADE
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_election_ballot_events_election
          ON governance_election_ballot_events (election_key, recorded_at)`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_election_ballot_events_voter
          ON governance_election_ballot_events (voter_address, recorded_at)`,
  },

  // ── 12. Election comments (Foundational Governance Election) ─
  //    Threaded discussion keyed by `election_key`. Self-ref `parent_id`
  //    powers replies; `deleted_at` is the soft-delete flag. Eligibility
  //    to comment (snapshot membership) is enforced at the API layer; the
  //    table itself is keyed only by `election_key` for audit simplicity.
  {
    sql: `CREATE TABLE IF NOT EXISTS election_comments (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      election_key    TEXT NOT NULL,
      author_address  TEXT NOT NULL,
      content         TEXT NOT NULL CHECK (length(content) <= 2000),
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
      parent_id       TEXT,
      deleted_at      TEXT,
      FOREIGN KEY (election_key) REFERENCES governance_election (election_key) ON DELETE CASCADE,
      FOREIGN KEY (author_address) REFERENCES users (wallet_address),
      FOREIGN KEY (parent_id) REFERENCES election_comments (id) ON DELETE CASCADE
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_election_comments_election_created
          ON election_comments (election_key, created_at DESC)`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_election_comments_parent
          ON election_comments (parent_id)`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_election_comments_author
          ON election_comments (author_address)`,
  },

  // ── 13. Election comment reactions ─────────────────────────
  //    Same shape as `comment_reactions` (proposal surface): one row per
  //    (comment, voter) pair; toggling replaces / removes.
  {
    sql: `CREATE TABLE IF NOT EXISTS election_comment_reactions (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      comment_id      TEXT NOT NULL,
      user_address    TEXT NOT NULL,
      type            TEXT NOT NULL CHECK (type IN ('up', 'down')),
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT uq_election_comment_reactions UNIQUE (comment_id, user_address),
      FOREIGN KEY (comment_id) REFERENCES election_comments (id) ON DELETE CASCADE,
      FOREIGN KEY (user_address) REFERENCES users (wallet_address)
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_election_comment_reactions_comment
          ON election_comment_reactions (comment_id)`,
  },

  // ── 14. Proposal emoji reactions ──────────────────────────
  //    Discord-style emoji reactions on proposals themselves (not their
  //    comments). One row per (proposal, voter, emoji) triple. A single
  //    user may hold many distinct emoji reactions on the same proposal;
  //    clicking the same emoji toggles it off via DELETE.
  {
    sql: `CREATE TABLE IF NOT EXISTS proposal_emoji_reactions (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      proposal_id     TEXT NOT NULL,
      user_address    TEXT NOT NULL,
      emoji           TEXT NOT NULL CHECK (emoji IN ('thumbs_up','heart','tada','smile','open_mouth','cry','thinking','thumbs_down')),
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT uq_proposal_emoji_reactions UNIQUE (proposal_id, user_address, emoji),
      FOREIGN KEY (proposal_id) REFERENCES proposals (id) ON DELETE CASCADE,
      FOREIGN KEY (user_address) REFERENCES users (wallet_address)
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_proposal_emoji_reactions_proposal
          ON proposal_emoji_reactions (proposal_id)`,
  },

  // ── 15. Comment emoji reactions (proposal surface) ───────
  //    Same shape as `proposal_emoji_reactions`, keyed on comment_id.
  //    Coexists with `comment_reactions` (up/down) — users can react to
  //    the same comment with both an arrow AND an emoji independently.
  {
    sql: `CREATE TABLE IF NOT EXISTS comment_emoji_reactions (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      comment_id      TEXT NOT NULL,
      user_address    TEXT NOT NULL,
      emoji           TEXT NOT NULL CHECK (emoji IN ('thumbs_up','heart','tada','smile','open_mouth','cry','thinking','thumbs_down')),
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT uq_comment_emoji_reactions UNIQUE (comment_id, user_address, emoji),
      FOREIGN KEY (comment_id) REFERENCES comments (id) ON DELETE CASCADE,
      FOREIGN KEY (user_address) REFERENCES users (wallet_address)
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_comment_emoji_reactions_comment
          ON comment_emoji_reactions (comment_id)`,
  },

  // ── 16. Election comment emoji reactions ──────────────────
  //    Same as above for election comments. Mirrors comment_emoji_reactions.
  {
    sql: `CREATE TABLE IF NOT EXISTS election_comment_emoji_reactions (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      comment_id      TEXT NOT NULL,
      user_address    TEXT NOT NULL,
      emoji           TEXT NOT NULL CHECK (emoji IN ('thumbs_up','heart','tada','smile','open_mouth','cry','thinking','thumbs_down')),
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT uq_election_comment_emoji_reactions UNIQUE (comment_id, user_address, emoji),
      FOREIGN KEY (comment_id) REFERENCES election_comments (id) ON DELETE CASCADE,
      FOREIGN KEY (user_address) REFERENCES users (wallet_address)
    )`,
  },
  {
    sql: `CREATE INDEX IF NOT EXISTS idx_election_comment_emoji_reactions_comment
          ON election_comment_emoji_reactions (comment_id)`,
  },

  // ── 17. Admin action audit log ────────────────────────────
  //    Public, append-only trail of governance gatekeeping decisions
  //    (approve/reject/record-outcome/status overrides/deletes + live-vote
  //    pause/resume/stop), read via GET /api/v1/audit-log and written by
  //    src/lib/audit-log.ts. No FK on target_id — it may reference any
  //    entity kind (and PROPOSAL_DELETED entries outlive the deleted
  //    proposal).
  {
    sql: `CREATE TABLE IF NOT EXISTS audit_log (
      id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      actor_address   TEXT NOT NULL,
      action          TEXT NOT NULL CHECK (action IN (
                        'PROPOSAL_APPROVED', 'PROPOSAL_REJECTED',
                        'PROPOSAL_OUTCOME_RECORDED', 'PROPOSAL_STATUS_OVERRIDE',
                        'PROPOSAL_DELETED',
                        'VOTE_PAUSED', 'VOTE_RESUMED', 'VOTE_STOPPED',
                        'VOTE_WINDOW_EXTENDED', 'FALLBACK_INTENT_DECLARED',
                        'PROPOSAL_ADOPTED_AS_CONSENSUS'
                      )),
      target_type     TEXT NOT NULL CHECK (target_type IN ('proposal', 'user', 'platform')),
      target_id       TEXT NOT NULL,
      details         TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log (created_at DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_audit_log_target ON audit_log (target_type, target_id)` },

  // ── 18. Traffic events (first-party analytics) ───────────
  //    Append-only beacon stream for the Wave 1 Referendum campaign:
  //    page views on /vote and /proposals/[id], outbound share clicks, and
  //    UTM attribution. Written by POST /api/v1/events (fire-and-forget);
  //    read via GET /api/v1/admin/events/summary. No wallet, no IP — the
  //    client supplies id + session_id (localStorage UUID); `type` is
  //    CHECK-constrained and every free-text field is length-capped at the
  //    API layer.
  {
    sql: `CREATE TABLE IF NOT EXISTS traffic_events (
      id              TEXT PRIMARY KEY,
      type            TEXT NOT NULL CHECK (type IN ('page_view', 'share_click')),
      path            TEXT,
      utm_source      TEXT,
      utm_campaign    TEXT,
      utm_medium      TEXT,
      channel         TEXT,
      referrer        TEXT,
      session_id      TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  },
  { sql: `CREATE INDEX IF NOT EXISTS idx_traffic_events_created ON traffic_events (created_at DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_traffic_events_type_path ON traffic_events (type, path)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_traffic_events_channel ON traffic_events (channel) WHERE channel IS NOT NULL` },
];
