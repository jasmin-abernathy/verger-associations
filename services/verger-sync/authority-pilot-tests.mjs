import assert from "node:assert/strict";
import { test } from "node:test";
import { openAuthorityDatabase } from "./authority-db.js";
import { createOrganization, createAccount, createSession } from "./consultations-service.js";
import { createAuthorityPilotApp } from "./authority-pilot.js";

test("Pilot only allows chosen domain, without opening sync or registering anyone", async () => {
  const db = openAuthorityDatabase(":memory:");
  const app = createAuthorityPilotApp({
    db,
    registrationDomains: ["asso-aldebaran.fr"],
    allowedOrigins: ["https://app.lepotager.org"],
    nativeOrigins: ["https://appassets.androidplatform.net"],
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const start = domain => fetch(base + "/api/v1/organizations/verification/start", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://appassets.androidplatform.net" },
    body: JSON.stringify({ domain }),
  });
  try {
    const health = await (await fetch(base + "/health")).json();
    assert.equal(health.ok, true);
    assert.equal(health.syncProvisioned, false);
    const forbidden = await start("autre-asso.fr");
    assert.equal(forbidden.status, 403);
    const denied = await fetch(base + "/api/v1/organizations/verification/start", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.invalid" },
      body: JSON.stringify({ domain: "asso-aldebaran.fr" }),
    });
    assert.equal(denied.status, 403);
    const started = await start("asso-aldebaran.fr");
    assert.equal(started.status, 201);
    const proof = await started.json();
    assert.equal(proof.domain, "asso-aldebaran.fr");
    assert.equal(proof.fileUrl, "https://asso-aldebaran.fr/verger-verification.txt");
    assert.match(proof.dnsValue, /^verger-domain-verification=/);
    assert.equal((await fetch(base + "/sync")).status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM organizations").get().count, 0);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test("Pilot refuses to run without explicit allowlist", () => {
  const db = openAuthorityDatabase(":memory:");
  try {
    assert.throws(() => createAuthorityPilotApp({ db, registrationDomains: [] }), /allowlist/);
  } finally {
    db.close();
  }
});

test("A profile change is limited to the signed-in administrator's organization", async () => {
  const db = openAuthorityDatabase(":memory:");
  const organizationId = createOrganization(db, { name: "Initial" });
  const otherId = createOrganization(db, { name: "Autre association" });
  const app = createAuthorityPilotApp({ db, registrationDomains: ["association-test.fr"] });
  const tokenFor = role => createSession(db, createAccount(db, {
    organizationId, email: role + "@association-test.fr", password: "mot-de-passe-initial", role,
  })).token;
  const member = tokenFor("member");
  const admin = tokenFor("administrator");
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + server.address().port + "/api/v1";
  const update = token => fetch(base + "/organization/profile", {
    method: "PATCH",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Origin: base.slice(0, -7) },
    body: JSON.stringify({ id: otherId, name: "Nouveau nom", description: "Nouvelle description" }),
  });
  try {
    assert.equal((await update(member)).status, 403);
    const response = await update(admin);
    assert.equal(response.status, 200);
    const { organization } = await response.json();
    assert.equal(organization.id, organizationId);
    assert.equal(organization.name, "Nouveau nom");
    assert.equal(organization.description, "Nouvelle description");
    assert.match(organization.joinCode, /^[A-F0-9]{12}$/);
    const session = await fetch(base + "/session", { headers: { Authorization: "Bearer " + member } });
    assert.equal((await session.json()).organization.description, "Nouvelle description");
    assert.equal(db.prepare("SELECT name FROM organizations WHERE id = ?").get(otherId).name, "Autre association");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test("Only an active administrator can set the shared color of their association", async () => {
  const db = openAuthorityDatabase(":memory:");
  const organizationId = createOrganization(db, { name: "Première association" });
  const otherId = createOrganization(db, { name: "Seconde association" });
  const tokenFor = (role, id = organizationId) => createSession(db, createAccount(db, {
    organizationId: id, email: role + "@association-test.fr", password: "mot-de-passe-initial", role,
  })).token;
  const admin = tokenFor("administrator");
  const member = tokenFor("member");
  const facilitator = tokenFor("facilitator");
  const other = tokenFor("reader", otherId);
  const app = createAuthorityPilotApp({db, registrationDomains: ["association-test.fr"]});
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const call = (path, token, body) => fetch(origin + "/api/v1/" + path, {
    method: body ? "PATCH" : "GET",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Origin: origin },
    body: body && JSON.stringify(body),
  });
  const theme = "organization/theme";
  try {
    assert.equal((await (await call(theme, member)).json()).themeColor, null);
    assert.equal((await call(theme, member, {themeColor:"#a615cd"})).status, 403);
    assert.equal((await call(theme, facilitator, {themeColor:"#a615cd"})).status, 403);
    assert.equal((await call(theme, admin, {themeColor:"red"})).status, 400);
    const saved = await call(theme, admin, {organizationId:otherId, themeColor:"#A615CD"});
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), {organizationId, themeColor:"#a615cd"});
    assert.deepEqual(await (await call(theme, member)).json(), {organizationId, themeColor:"#a615cd"});
    assert.equal((await (await call("session", member)).json()).organization.themeColor, "#a615cd");
    assert.deepEqual(await (await call(theme, other)).json(), {organizationId:otherId, themeColor:null});
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});


test("Member directory is opt-in, read-only and isolated from private account data", async () => {
  const db = openAuthorityDatabase(":memory:");
  const organizationId = createOrganization(db, {name:"Première association"});
  const otherId = createOrganization(db, {name:"Seconde association"});
  const make = (role, id = organizationId) => {
    const account = createAccount(db, {organizationId:id, email:role+"@example.test", role, password:"mot-de-passe-initial"});
    db.prepare("UPDATE accounts SET display_name = ? WHERE id = ?").run(role === "administrator" ? "Présidence" : role, account.id);
    return createSession(db, account).token;
  };
  const admin = make("administrator");
  const member = make("member");
  const reader = make("reader");
  const outsider = make("administrator", otherId);
  db.prepare("UPDATE organizations SET modules_json=? WHERE id=?").run(JSON.stringify(["members", "chat", "meetings"]), organizationId);
  const inactive = createAccount(db, {organizationId, email:"inactive@example.test", role:"member", password:"mot-de-passe-initial"});
  db.prepare("UPDATE accounts SET active=0,display_name='Inactive' WHERE id=?").run(inactive.id);
  const app = createAuthorityPilotApp({db, registrationDomains:["association-test.fr"]});
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const call = (path, token, body) => fetch(origin + "/api/v1/" + path, {
    method: body === undefined ? "GET" : "PATCH",
    headers: {...(token ? {Authorization:"Bearer "+token} : {}), "Content-Type":"application/json", Origin:origin},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const dir = "organization/member-directory";
  try {
    assert.equal((await call(dir+"?includeMembers=1", null)).status, 401);
    assert.deepEqual(await (await call(dir+"?includeMembers=1", member)).json(), {organizationId, enabled:false});
    assert.equal((await call(dir, member, {enabled:true})).status, 403);
    assert.equal((await call(dir, admin, {enabled:"yes"})).status, 400);
    assert.deepEqual(await (await call(dir, admin, {enabled:true, organizationId:otherId})).json(), {organizationId, enabled:true});
    assert.deepEqual(await (await call(dir, member)).json(), {organizationId, enabled:true});
    const response = await call(dir+"?includeMembers=1", reader);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const result = await response.json();
    assert.equal(result.members.length, 3);
    assert.deepEqual(result.members.map(m=>m.role).sort(), ["administrator","member","reader"]);
    for (const row of result.members) assert.deepEqual(Object.keys(row).sort(), ["displayName","role"]);
    assert.deepEqual(await (await call(dir+"?includeMembers=1", outsider)).json(), {organizationId:otherId, enabled:false});
    assert.equal((await call("accounts", member)).status, 403);
    assert.equal((await call(dir, admin, {enabled:false})).status, 200);
    assert.deepEqual(await (await call(dir+"?includeMembers=1", member)).json(), {organizationId, enabled:false});
    assert.deepEqual(JSON.parse(db.prepare("SELECT modules_json FROM organizations WHERE id=?").get(organizationId).modules_json), ["members","chat","meetings"]);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});
