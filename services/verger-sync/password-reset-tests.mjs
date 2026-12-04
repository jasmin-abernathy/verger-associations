import assert from "node:assert/strict";
import { test } from "node:test";
import { openAuthorityDatabase } from "./authority-db.js";
import { authenticateAccount, createAccount, createSession, accountFromSessionToken, createOrganization, createInvitation } from "./consultations-service.js";
import { requestPasswordReset, resetPassword } from "./password-reset.js";

test("Recovery requires an active account in the verified domain and consumes the code", () => {
  const db = openAuthorityDatabase(":memory:");
  try {
    const organizationId = createOrganization(db, { name: "Association" });
    db.prepare("UPDATE organizations SET domain = ?, domain_verified_at = ? WHERE id = ?")
      .run("association-test.fr", new Date().toISOString(), organizationId);
    const email = "presidence@association-test.fr";
    const password = "ancien-mot-de-passe";
    const account = createAccount(db, { organizationId, email, password, role: "administrator" });
    const session = createSession(db, account);
    const now = Date.now();
    assert.equal(requestPasswordReset(db, { domain: "autre-test.fr", email }, now), null);
    assert.equal(requestPasswordReset(db, { domain: "association-test.fr", email: "unknown@association-test.fr" }, now), null);
    const { code } = requestPasswordReset(db, { domain: "association-test.fr", email }, now);
    assert.notEqual(db.prepare("SELECT token_hash FROM password_resets").get().token_hash, code);
    assert.equal(requestPasswordReset(db, { domain: "association-test.fr", email }, now + 1), null);
    assert.throws(() => resetPassword(db, { code, password: "trop-court" }, now), /12/);
    assert.throws(() => resetPassword(db, { code, password: "nouveau-mot-de-passe" }, now + 30 * 60 * 1000), /expiré/);
    resetPassword(db, { code, password: "nouveau-mot-de-passe" }, now + 1);
    assert.throws(() => resetPassword(db, { code, password }, now + 2), /expiré/);
    assert.equal(accountFromSessionToken(db, session.token), null);
    assert.throws(() => authenticateAccount(db, { organizationId, email, password }), /invalides/);
    assert.equal(authenticateAccount(db, { organizationId, email, password: "nouveau-mot-de-passe" }).id, account.id);
  } finally {
    db.close();
  }
});


test("Self-service recovery activates an incomplete account and permits a fresh code after a minute", () => {
  const db = openAuthorityDatabase(":memory:");
  try {
    const organizationId = createOrganization(db, { name: "Association" });
    db.prepare("UPDATE organizations SET domain = ?, domain_verified_at = ? WHERE id = ?").run("association-test.fr",new Date().toISOString(),organizationId);
    const admin=createAccount(db,{organizationId,email:"presidence@example.org",role:"administrator",password:"mot-de-passe-admin"});
    const account=createAccount(db,{organizationId,email:"membre@example.org",role:"facilitator",invitationOnly:true,memberId:"local-42"});
    const invitation=createInvitation(db,admin,{email:account.email,role:"administrator"});
    const session=createSession(db,account);
    const now=Date.now();
    const details={domain:"association-test.fr",email:account.email};
    const first=requestPasswordReset(db,details,now);
    assert.ok(first?.code);
    assert.equal(requestPasswordReset(db,details,now+59999),null);
    const second=requestPasswordReset(db,details,now+60000);
    assert.ok(second?.code);
    assert.notEqual(first.code,second.code);
    assert.throws(()=>resetPassword(db,{code:first.code,password:"nouveau-mot-de-passe"},now+60001),/expiré/);
    resetPassword(db,{code:second.code,password:"nouveau-mot-de-passe"},now+60001);
    const recovered=authenticateAccount(db,{organizationId,email:account.email,password:"nouveau-mot-de-passe"});
    assert.equal(recovered.id,account.id);
    assert.equal(recovered.role,"facilitator");
    assert.equal(recovered.memberId,"local-42");
    assert.equal(recovered.needsPassword,false);
    assert.equal(accountFromSessionToken(db,session.token),null);
    assert.ok(db.prepare("SELECT used_at FROM invitations WHERE id=?").get(invitation.id).used_at);
    assert.equal(db.prepare("SELECT count(*) n FROM accounts").get().n,2);
    assert.throws(()=>resetPassword(db,{code:second.code,password:"nouveau-mot-de-passe"},now+60002),/expiré/);
    db.prepare("UPDATE accounts SET active=0 WHERE id=?").run(account.id);
    assert.equal(requestPasswordReset(db,details,now+120000),null);
  } finally { db.close(); }
});
