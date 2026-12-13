import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const ACCOUNT_ROLES = Object.freeze(["administrator", "facilitator", "member", "reader"]);
export const POLL_VISIBILITIES = Object.freeze(["members", "public_after_close"]);
export const POLL_STATUSES = Object.freeze(["open", "closed", "cancelled"]);

export function openAuthorityDatabase(location) {
  if (location !== ":memory:") fs.mkdirSync(path.dirname(location), { recursive: true });
  const db = new DatabaseSync(location, { enableForeignKeyConstraints: true });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  migrateAuthorityDatabase(db);
  return db;
}

export function migrateAuthorityDatabase(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('administrator','facilitator','member','reader')),
      member_id TEXT,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
      created_at TEXT NOT NULL,
      UNIQUE (organization_id, email)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;

    -- Short-lived, one-use transport tickets. They are never long-lived session tokens.
    CREATE TABLE IF NOT EXISTS sync_tickets (
      ticket_hash TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_sync_tickets_session ON sync_tickets(session_id);
    CREATE INDEX IF NOT EXISTS idx_sync_tickets_expiry ON sync_tickets(expires_at);

    CREATE TABLE IF NOT EXISTS password_resets (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
      email TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('administrator','facilitator','member','reader')),
      member_id TEXT,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS polls (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
      title TEXT NOT NULL,
      question TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','cancelled')),
      results_visibility TEXT NOT NULL CHECK (results_visibility IN ('members','public_after_close')),
      deadline_at TEXT,
      first_response_at TEXT,
      created_at TEXT NOT NULL,
      closed_at TEXT,
      cancelled_at TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS poll_options (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      position INTEGER NOT NULL,
      UNIQUE (poll_id, position)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS poll_responses (
      poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      option_id TEXT NOT NULL REFERENCES poll_options(id) ON DELETE RESTRICT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (poll_id, account_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id TEXT NOT NULL,
      account_id TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_invitations_token_hash ON invitations(token_hash);
    CREATE INDEX IF NOT EXISTS idx_polls_organization_status ON polls(organization_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_responses_poll ON poll_responses(poll_id);
  `);
  // Additive migration: preserve existing pilot accounts and documents.
  const columns = db.prepare("PRAGMA table_info(organizations)").all().map(row => row.name);
  for (const [name, type] of [
    ["domain", "TEXT"], ["domain_verified_at", "TEXT"],
    ["description", "TEXT"], ["theme_color", "TEXT"], ["modules_json", "TEXT"], ["join_code", "TEXT"], ["logo_data_url", "TEXT"], ["registry_identifier", "TEXT"], ["registry_name", "TEXT"], ["registry_siren", "TEXT"], ["registry_verified_at", "TEXT"], ["registry_rna", "TEXT"], ["registry_link_domain", "TEXT"], ["registry_linked_at", "TEXT"], ["registry_mode", "TEXT"]
  ]) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE organizations ADD COLUMN ${name} ${type}`);
  }
  const accountColumns = db.prepare("PRAGMA table_info(accounts)").all().map(row => row.name);
  if (!accountColumns.includes("display_name")) db.exec("ALTER TABLE accounts ADD COLUMN display_name TEXT NOT NULL DEFAULT ''");
  if (!accountColumns.includes("deleted_at")) db.exec("ALTER TABLE accounts ADD COLUMN deleted_at TEXT");
  if (!accountColumns.includes("messaging_allowed")) db.exec("ALTER TABLE accounts ADD COLUMN messaging_allowed INTEGER NOT NULL DEFAULT 1 CHECK (messaging_allowed IN (0,1))");
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_join_code ON organizations(join_code);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_domain_unique ON organizations(domain);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_registry_link_siren ON organizations(registry_siren) WHERE registry_linked_at IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_registry_link_rna ON organizations(registry_rna) WHERE registry_linked_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS identity_reviews (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      declared_name TEXT NOT NULL,
      domain TEXT NOT NULL,
      identifier TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft','pending','approved','rejected','expired','cancelled')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      decided_at TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pending_identity_review ON identity_reviews(organization_id) WHERE status IN ('draft','pending');
    CREATE TABLE IF NOT EXISTS registry_domain_verifications (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      domain TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      used_at TEXT,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS domain_verifications (
      id TEXT PRIMARY KEY,
      domain TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      used_at TEXT,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_verifications_domain ON domain_verifications(domain, expires_at);
    CREATE TABLE IF NOT EXISTS messaging_groups (
      organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
      creation_device TEXT NOT NULL,
      group_link TEXT,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS access_requests (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('administrator','facilitator','member')),
      message TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      created_at TEXT NOT NULL,
      resolved_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_access_requests_org_status ON access_requests(organization_id, status, created_at);
  `);
  const messagingColumns = db.prepare("PRAGMA table_info(messaging_groups)").all().map(row=>row.name);
  if (!messagingColumns.includes("sync_stage")) db.exec("ALTER TABLE messaging_groups ADD COLUMN sync_stage TEXT");
  if (!messagingColumns.includes("sync_at")) db.exec("ALTER TABLE messaging_groups ADD COLUMN sync_at TEXT");
  // SQLite cannot alter an existing CHECK constraint. Preserve every pending and historical request.
  const accessTable = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'access_requests'").get();
  if (!accessTable.sql.includes("'administrator'")) {
    transaction(db, () => {
      db.exec(`
        CREATE TABLE access_requests_v2 (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          email TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('administrator','facilitator','member')),
          message TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
          created_at TEXT NOT NULL,
          resolved_at TEXT
        ) STRICT;
        INSERT INTO access_requests_v2 (id, organization_id, email, role, message, status, created_at, resolved_at)
          SELECT id, organization_id, email, role, message, status, created_at, resolved_at FROM access_requests;
        DROP TABLE access_requests;
        ALTER TABLE access_requests_v2 RENAME TO access_requests;
        CREATE INDEX idx_access_requests_org_status ON access_requests(organization_id, status, created_at);
      `);
    });
  }
  transaction(db, () => {
    for (const { id } of db.prepare("SELECT id FROM organizations WHERE join_code IS NULL").all()) {
      assignOrganizationCode(db, id);
    }
  });
}

export function assignOrganizationCode(db, organizationId) {
  const update = db.prepare("UPDATE OR IGNORE organizations SET join_code = ? WHERE id = ? AND join_code IS NULL");
  const current = db.prepare("SELECT join_code FROM organizations WHERE id = ?");
  while (!current.get(organizationId).join_code) {
    update.run(randomBytes(6).toString("hex").toUpperCase(), organizationId);
  }
}

export function transaction(db, callback) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = callback();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  }
}

