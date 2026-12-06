// Authentication foundation ONLY. Not wired to any public route or Automerge transport.
import { transaction } from "./authority-db.js";
import { hashSecret, randomSecret } from "./authority-security.js";
import { AuthorityError } from "./consultations-service.js";

export const SYNC_TICKET_TTL_MS = 45_000;
const MAX_PENDING_PER_SESSION = 4;
const secretPattern = /^[A-Za-z0-9_-]{43}$/;
const actorQuery = `SELECT s.id AS sessionId, a.id AS accountId,
    a.organization_id AS organizationId, a.role AS role, a.display_name AS displayName
  FROM sessions s JOIN accounts a ON a.id = s.account_id
  WHERE a.active = 1 AND a.deleted_at IS NULL
    AND a.password_hash != 'invitation-only' AND s.expires_at > ?`;

function actorById(db, sessionId, now) {
  return db.prepare(actorQuery + " AND s.id = ?").get(new Date(now).toISOString(), sessionId) || null;
}

// Scope is always derived from the validated session, never from client-provided IDs.
// Keep this scope server-side. Revalidate it before each authorized operation and on
// heartbeat; a ticket authenticates a socket, not arbitrary CRDT writes.
export function currentSyncActor(db, scope, now = Date.now()) {
  if (!scope?.sessionId || !scope?.accountId || !scope?.organizationId) return null;
  const actor = actorById(db, scope.sessionId, now);
  if (!actor || actor.accountId !== scope.accountId || actor.organizationId !== scope.organizationId) return null;
  return actor;
}

export function issueSyncTicket(db, sessionToken, now = Date.now()) {
  if (typeof sessionToken !== "string" || !secretPattern.test(sessionToken)) {
    throw new AuthorityError(401, "authentication_required", "Authentification requise");
  }
  return transaction(db, () => {
    const actor = db.prepare(actorQuery + " AND s.token_hash = ?")
      .get(new Date(now).toISOString(), hashSecret(sessionToken));
    if (!actor) throw new AuthorityError(401, "authentication_required", "Authentification requise");
    db.prepare("DELETE FROM sync_tickets WHERE expires_at <= ?").run(now);
    const pending = db.prepare("SELECT COUNT(*) AS n FROM sync_tickets WHERE session_id = ?").get(actor.sessionId).n;
    if (pending >= MAX_PENDING_PER_SESSION) {
      throw new AuthorityError(429, "too_many_sync_tickets", "Réessayez dans quelques instants.");
    }
    const ticket = randomSecret(32);
    const expiresAt = now + SYNC_TICKET_TTL_MS;
    db.prepare(`INSERT INTO sync_tickets (ticket_hash, session_id, account_id, organization_id, expires_at)
      VALUES (?, ?, ?, ?, ?)`).run(hashSecret(ticket), actor.sessionId, actor.accountId, actor.organizationId, expiresAt);
    return { ticket, expiresAt: new Date(expiresAt).toISOString() };
  });
}

// Atomic consume: replay cannot authenticate a second socket. Expiry and revocation
// are checked against the live session/account, not a cached role or bearer token.
// Do not put the ticket in a URL/query string or application/access logs.
export function consumeSyncTicket(db, ticket, now = Date.now()) {
  if (typeof ticket !== "string" || !secretPattern.test(ticket)) return null;
  return transaction(db, () => {
    const row = db.prepare(`DELETE FROM sync_tickets WHERE ticket_hash = ?
      RETURNING session_id AS sessionId, account_id AS accountId,
        organization_id AS organizationId, expires_at AS expiresAt`).get(hashSecret(ticket));
    if (!row || row.expiresAt <= now) return null;
    return currentSyncActor(db, row, now);
  });
}
