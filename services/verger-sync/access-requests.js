import { randomUUID } from "node:crypto";
import { normalizeDomain } from "./organization-registration.js";
import { AuthorityError, createInvitation } from "./consultations-service.js";
import { transaction } from "./authority-db.js";

const fail = (status, code, message) => { throw new AuthorityError(status, code, message); };
const validRoles = new Set(["administrator", "facilitator", "member"]);
function administrator(actor) {
  if (!actor || actor.role !== "administrator" || actor.needsPassword) fail(403, "forbidden", "Accès réservé à la présidence habilitée");
}
export function publicOrganization(db, rawDomain) {
  const domain = normalizeDomain(rawDomain);
  const row = db.prepare("SELECT id, name, domain FROM organizations WHERE domain = ? AND domain_verified_at IS NOT NULL").get(domain);
  if (!row) fail(404, "organization_not_found", "Association introuvable ou non vérifiée");
  return row;
}
export function requestAccess(db, { domain, joinCode, email, role, message = "" }) {
  const requestedRole = String(role || "");
  if (!validRoles.has(requestedRole)) fail(400, "invalid_role", "Sélectionnez Bénévoles, Bureau ou Présidence");
  const cleanedEmail = String(email || "").trim().toLowerCase();
  if (cleanedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanedEmail)) {
    fail(400, "invalid_email", "Adresse e-mail invalide");
  }
  const cleanMessage = String(message || "").trim();
  if (cleanMessage.length > 1000) fail(400, "invalid_message", "Message trop long (1 000 caractères maximum)");
  let org;
  if (String(joinCode || "").trim()) {
    const code = String(joinCode).trim().toUpperCase().replace(/[\s-]/g, "");
    if (!/^[0-9A-F]{12}$/.test(code)) fail(400, "invalid_join_code", "Saisissez les 12 caractères du code de l’association.");
    org = db.prepare("SELECT id, name FROM organizations WHERE join_code = ? AND domain_verified_at IS NOT NULL").get(code);
    if (!org) fail(404, "invalid_join_code", "Code d’association introuvable. Vérifiez-le auprès des responsables.");
    if (domain && publicOrganization(db, domain).id !== org.id) fail(400, "different_organization", "Le code et le domaine ne correspondent pas à la même association.");
  } else {
    try { org = publicOrganization(db, domain); }
    catch (err) { if (err?.code === "organization_not_found") return { accepted: true }; throw err; }
  }
  // A duplicate pending request must not send another notification.
  return transaction(db, () => {
    const existing = db.prepare(`SELECT 1 FROM access_requests
      WHERE organization_id = ? AND email = ? AND status = 'pending'`).get(org.id, cleanedEmail);
    if (existing) return { accepted: true };
    const recent = db.prepare("SELECT 1 FROM access_requests WHERE organization_id = ? AND email = ? AND resolved_at > ? AND status = 'rejected'").get(org.id, cleanedEmail, new Date(Date.now() - 3600000).toISOString());
    if (recent) return { accepted: true };
    db.prepare("INSERT INTO access_requests (id, organization_id, email, role, message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), org.id, cleanedEmail, requestedRole, cleanMessage, new Date().toISOString());
    const administrators = db.prepare(`SELECT email FROM accounts
      WHERE organization_id = ? AND role = 'administrator' AND active = 1`).all(org.id);
    return { accepted: true, administrators };
  });
}

export function listAccessRequests(db, actor) {
  administrator(actor);
  return db.prepare(`SELECT r.id, r.email, r.role, r.message, r.created_at, a.role AS existing_role,
      CASE WHEN a.id IS NULL THEN 'new' WHEN a.active = 0 THEN 'disabled'
           WHEN a.password_hash = 'invitation-only' THEN 'activation' ELSE 'active' END AS account_state
    FROM access_requests r LEFT JOIN accounts a ON a.organization_id = r.organization_id AND a.email = r.email
    WHERE r.organization_id = ? AND r.status = 'pending' ORDER BY r.created_at DESC LIMIT 100`)
    .all(actor.organizationId).map(x=>({id:x.id,email:x.email,role:x.role,message:x.message,createdAt:x.created_at,existingRole:x.existing_role,accountState:x.account_state}));
}
export function decideAccessRequest(db, actor, requestId, approved) {
  administrator(actor);
  return transaction(db, () => {
    const row = db.prepare("SELECT * FROM access_requests WHERE id = ? AND organization_id = ? AND status = 'pending'").get(String(requestId), actor.organizationId);
    if (!row) fail(404, "request_not_found", "Demande introuvable");
    const role = row.role;
    if (!validRoles.has(role)) fail(400, "invalid_role", "Rôle non autorisé");
    const account = db.prepare("SELECT role, active, password_hash FROM accounts WHERE organization_id = ? AND email = ?").get(actor.organizationId, row.email);
    if (approved && account && !account.active) fail(409, "account_disabled", "Ce compte est désactivé. Ne le réactivez pas par une demande d’accès.");
    const alreadyActive = approved && account && account.password_hash !== "invitation-only";
    const result = approved && !alreadyActive ? createInvitation(db, actor, {email:row.email,role}) : null;
    db.prepare("UPDATE access_requests SET status = ?, resolved_at = ? WHERE id = ?").run(approved?"approved":"rejected",new Date().toISOString(),row.id);
    return approved ? { invitation:result, email:row.email, role:account?.role || role, kind:alreadyActive?"active":"invitation" } : {rejected:true};
  });
}
