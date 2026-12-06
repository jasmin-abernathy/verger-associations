import assert from "node:assert/strict";
import { test } from "node:test";
import { openAuthorityDatabase } from "./authority-db.js";
import { createOrganization, createAccount, createSession, revokeSession } from "./consultations-service.js";
import { hashSecret } from "./authority-security.js";
import { issueSyncTicket, consumeSyncTicket, currentSyncActor, SYNC_TICKET_TTL_MS } from "./sync-session.js";

function fixture(t) {
  const db = openAuthorityDatabase(":memory:");
  t.after(() => db.close());
  const a = createOrganization(db, {name:"Association A"});
  const b = createOrganization(db, {name:"Association B"});
  function account(org, role, invitationOnly = false) {
    const created = createAccount(db, {organizationId:org, email:role+"@example.test",
      password:"mot-de-passe-de-test", role, invitationOnly});
    return {account:created, token:createSession(db, created).token};
  }
  return {db,a,b,account};
}

test("single-use hashed ticket derives organization and role from session", t => {
  const {db,a,b,account}=fixture(t);
  const admin=account(a,"administrator");
  const reader=account(b,"reader");
  const grant=issueSyncTicket(db, admin.token);
  const row=db.prepare("SELECT * FROM sync_tickets").get();
  assert.equal(row.ticket_hash, hashSecret(grant.ticket));
  assert.notEqual(row.ticket_hash, grant.ticket);
  assert.equal(row.organization_id,a);
  assert.equal(Object.keys(grant).sort().join(","),"expiresAt,ticket");
  const scope=consumeSyncTicket(db,grant.ticket);
  assert.equal(scope.accountId,admin.account.id);
  assert.equal(scope.organizationId,a);
  assert.equal(scope.role,"administrator");
  assert.equal(consumeSyncTicket(db,grant.ticket),null);
  const other=consumeSyncTicket(db,issueSyncTicket(db,reader.token).ticket);
  assert.equal(other.organizationId,b);
  assert.equal(other.role,"reader");
  assert.equal(currentSyncActor(db,{...scope,organizationId:b}),null);
  assert.equal(currentSyncActor(db,{...scope,accountId:reader.account.id}),null);
});

test("reject unauthenticated, disabled, deleted and invitation-only accounts", t => {
  const {db,a,account}=fixture(t);
  const member=account(a,"member");
  const inactive=account(a,"reader");
  const invited=account(a,"facilitator",true);
  assert.throws(()=>issueSyncTicket(db,""),e=>e.status===401);
  assert.throws(()=>issueSyncTicket(db,invited.token),e=>e.status===401);
  const pending=issueSyncTicket(db,member.token).ticket;
  db.prepare("UPDATE accounts SET active=0 WHERE id=?").run(member.account.id);
  assert.equal(consumeSyncTicket(db,pending),null);
  assert.throws(()=>issueSyncTicket(db,member.token),e=>e.status===401);
  const scope=consumeSyncTicket(db,issueSyncTicket(db,inactive.token).ticket);
  db.prepare("UPDATE accounts SET deleted_at=? WHERE id=?").run(new Date().toISOString(),inactive.account.id);
  assert.equal(currentSyncActor(db,scope),null);
  assert.throws(()=>issueSyncTicket(db,inactive.token),e=>e.status===401);
});

test("revoked and expired sessions cannot keep an authenticated socket", t => {
  const {db,a,account}=fixture(t);
  const member=account(a,"member");
  const scope=consumeSyncTicket(db,issueSyncTicket(db,member.token).ticket);
  db.prepare("UPDATE accounts SET role='reader' WHERE id=?").run(member.account.id);
  assert.equal(currentSyncActor(db,scope).role,"reader");
  const pending=issueSyncTicket(db,member.token).ticket;
  revokeSession(db,member.token);
  assert.equal(currentSyncActor(db,scope),null);
  assert.equal(consumeSyncTicket(db,pending),null);
  const reader=account(a,"facilitator");
  const second=consumeSyncTicket(db,issueSyncTicket(db,reader.token).ticket);
  db.prepare("UPDATE sessions SET expires_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z",second.sessionId);
  assert.equal(currentSyncActor(db,second),null);
});

test("ticket expires, is consumed even when expired, and has bounded outstanding count", t => {
  const {db,a,account}=fixture(t);
  const member=account(a,"member");
  const now=Date.now();
  const expired=issueSyncTicket(db,member.token,now).ticket;
  assert.equal(consumeSyncTicket(db,expired,now+SYNC_TICKET_TTL_MS),null);
  assert.equal(consumeSyncTicket(db,expired,now),null);
  for(let i=0;i<4;i++) issueSyncTicket(db,member.token,now);
  assert.throws(()=>issueSyncTicket(db,member.token,now),e=>e.status===429);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_tickets").get().n,4);
  const next=issueSyncTicket(db,member.token,now+SYNC_TICKET_TTL_MS);
  assert.ok(consumeSyncTicket(db,next.ticket,now+SYNC_TICKET_TTL_MS));
});

test("organization reassignment invalidates an existing scope and pending ticket", t => {
  const {db,a,b,account}=fixture(t);
  const member=account(a,"member");
  const scope=consumeSyncTicket(db,issueSyncTicket(db,member.token).ticket);
  const pending=issueSyncTicket(db,member.token).ticket;
  db.prepare("UPDATE accounts SET organization_id=? WHERE id=?").run(b,member.account.id);
  assert.equal(currentSyncActor(db,scope),null);
  assert.equal(consumeSyncTicket(db,pending),null);
});
