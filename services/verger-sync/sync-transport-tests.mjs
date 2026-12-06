import assert from "node:assert/strict";
import { on, once } from "node:events";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, chmodSync, unlinkSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { governanceHttpsEnabled } from "./pilot-governance-config.js";
import { WebSocket } from "ws";
import { openAuthorityDatabase } from "./authority-db.js";
import { createOrganization, createAccount, createSession, revokeSession } from "./consultations-service.js";
import { createAuthorityPilotApp } from "./authority-pilot.js";
import { issueSyncTicket } from "./sync-session.js";
import { createGovernanceStore } from "./sync-governance.js";
import { attachSyncTransport, SYNC_PROTOCOL } from "./sync-transport.js";

const origin = "https://appassets.androidplatform.net";

test("HTTPS : les mêmes droits s’appliquent aux dossiers partagés", async t => {
  const db = openAuthorityDatabase(":memory:");
  const organizationId = createOrganization(db, {name:"Association de recette"});
  const otherId = createOrganization(db, {name:"Autre association"});
  function session(role, id = organizationId) {
    const account = createAccount(db, {organizationId:id, role, email:role+"@example.test", password:"mot-de-passe-de-test"});
    return createSession(db, account).token;
  }
  const admin = session("administrator");
  const member = session("member");
  const outsider = session("administrator", otherId);
  const app = createAuthorityPilotApp({db, registrationDomains:["association-test.fr"], nativeOrigins:[origin],
    governanceHttps:createGovernanceStore(db)});
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close(() => db.close());
  });
  const base = "http://127.0.0.1:"+server.address().port;
  const api = base+"/api/v1";
  assert.deepEqual(await (await fetch(base+"/health")).json(), {ok:true,service:"verger-authority-pilot",syncProvisioned:false,sharedGovernanceTransport:"https"});
  const get = (path, token) => fetch(api+path, {headers:token ? {Authorization:"Bearer "+token} : {}});
  const command = (token, source = origin) => fetch(api+"/sync/governance", {
    method:"POST", headers:{Authorization:"Bearer "+token, Origin:source, "Content-Type":"application/json"},
    body:JSON.stringify({command:"meeting.create", revision:0, input:{title:"Réunion privée"}}),
  });
  const sessionReply = await (await get("/session", member)).json();
  assert.equal(sessionReply.organization.sharedGovernanceTransport, "https");
  assert.equal((await get("/sync/governance")).status, 401);
  assert.equal((await command(admin, "https://example.net")).status, 403);
  assert.equal((await command(member)).status, 403);
  assert.equal((await command(admin)).status, 200);
  assert.equal((await command(admin)).status, 409);
  const state = await (await get("/sync/governance", member)).json();
  assert.equal(Object.values(state.meetings)[0].title, "Réunion privée");
  assert.deepEqual(await (await get("/sync/governance?revision=1", member)).json(), {revision:1});
  assert.deepEqual(await (await get("/sync/governance", outsider)).json(), {revision:0, meetings:{}, actions:{}});
  revokeSession(db, member);
  assert.equal((await get("/sync/governance", member)).status, 401);
});

test("the test socket authenticates a session and disconnects it on revocation", async t => {
  const db = openAuthorityDatabase(":memory:");
  const organizationId = createOrganization(db, {name:"Association de recette"});
  const account = createAccount(db, {
    organizationId, email:"membre@example.test", password:"mot-de-passe-de-test", role:"member",
  });
  const session = createSession(db, account);
  const app = createAuthorityPilotApp({
    db, registrationDomains: ["association-test.fr"], nativeOrigins: [origin],
    issueTransportTicket: token => issueSyncTicket(db, token),
  });
  const server = app.listen(0, "127.0.0.1");
  const stop = attachSyncTransport(server, {db, path:"/sync", origins:[origin], heartbeatMs:50});
  t.after(() => {
    stop();
    server.closeAllConnections();
    server.close(() => db.close());
  });
  await once(server, "listening");
  const address = "127.0.0.1:" + server.address().port;
  const getTicket = token => fetch("http://" + address + "/api/v1/sync/ticket", {
    method:"POST", headers:{Origin:origin, ...(token ? {Authorization:"Bearer " + token} : {})},
  });
  assert.equal((await getTicket()).status, 401);
  const response = await getTicket(session.token);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const {ticket} = await response.json();

  const exchange = requestOrigin => new WebSocket("ws://" + address + "/sync", [SYNC_PROTOCOL, ticket], {origin:requestOrigin});
  await assert.rejects(once(exchange("https://example.net"), "open"), /403/);
  const valid = exchange(origin);
  const firstFrame = once(valid, "message");
  assert.deepEqual(JSON.parse((await firstFrame)[0]), {type:"ready"});
  assert.equal(valid.protocol, SYNC_PROTOCOL);
  await assert.rejects(once(exchange(origin), "open"), /401/);
  const closed = once(valid, "close");
  revokeSession(db, session.token);
  const [code] = await closed;
  assert.equal(code, 1008);
});

test("dossiers partagés : gestion par le bureau, contribution du membre, lecture et isolation", {timeout: 5000}, async t => {
  const db = openAuthorityDatabase(":memory:");
  const a = createOrganization(db, {name:"Première association"});
  const b = createOrganization(db, {name:"Deuxième association"});
  function token(organizationId, role, displayName = "") {
    const account = createAccount(db, {
      organizationId, email:role+"@example.test", role, password:"mot-de-passe-de-test",
    });
    db.prepare("UPDATE accounts SET display_name = ? WHERE id = ?").run(displayName, account.id);
    return createSession(db, account).token;
  }
  const bureauToken = token(a, "facilitator");
  const memberToken = token(a, "member", "Personne membre");
  const readerToken = token(a, "reader");
  const outsiderToken = token(b, "administrator");
  const app = createAuthorityPilotApp({
    db, registrationDomains:["association-test.fr"], nativeOrigins:[origin],
    issueTransportTicket: session => issueSyncTicket(db, session),
  });
  const server = app.listen(0, "127.0.0.1");
  const stop = attachSyncTransport(server, {
    db, path:"/sync", origins:[origin], governance:createGovernanceStore(db),
  });
  t.after(() => {
    stop();
    server.closeAllConnections();
    server.close(() => db.close());
  });
  await once(server, "listening");
  const address = "127.0.0.1:" + server.address().port;
  async function connect(token) {
    const response = await fetch("http://" + address + "/api/v1/sync/ticket", {
      method:"POST", headers:{Origin:origin, Authorization:"Bearer " + token},
    });
    assert.equal(response.status, 200);
    const {ticket} = await response.json();
    const ws = new WebSocket("ws://" + address + "/sync", [SYNC_PROTOCOL, ticket], {origin});
    const frames = on(ws, "message");
    const receive = async () => JSON.parse((await frames.next()).value[0]);
    const send = payload => ws.send(JSON.stringify(payload));
    assert.equal((await receive()).type, "ready");
    assert.deepEqual(await receive(), {type:"state", revision:0, meetings:{}, actions:{}});
    return {send, receive};
  }
  const [bureau, member, reader, outside] = await Promise.all([
    connect(bureauToken), connect(memberToken), connect(readerToken), connect(outsiderToken),
  ]);
  member.send({command:"meeting.create", revision:0, input:{title:"Interdit"}});
  assert.equal((await member.receive()).code, "forbidden");

  bureau.send({command:"meeting.create", revision:0, input:{title:"Assemblée de recette"}});
  const first = await bureau.receive();
  const meetingId = Object.keys(first.meetings)[0];
  assert.ok(meetingId);
  assert.deepEqual(await member.receive(), first);
  assert.deepEqual(await reader.receive(), first);

  outside.send({type:"read"});
  assert.deepEqual(await outside.receive(), {type:"state", revision:0, meetings:{}, actions:{}});

  bureau.send({command:"proposal.create", revision:0, input:{meetingId, title:"Proposition périmée"}});
  assert.equal((await bureau.receive()).code, "outdated_revision");
  bureau.send({command:"proposal.create", revision:1, input:{meetingId, title:"Proposition de recette"}});
  const next = await bureau.receive();
  const proposalId = Object.keys(next.meetings[meetingId].proposals)[0];
  await member.receive();
  await reader.receive();

  reader.send({command:"contribution.create", revision:2, input:{meetingId, proposalId, text:"Interdit"}});
  assert.equal((await reader.receive()).code, "forbidden");
  member.send({command:"contribution.create", revision:2, input:{meetingId, proposalId, text:"Je participe", author:"Usurpation"}});
  const third = await bureau.receive();
  const contribution = Object.values(third.meetings[meetingId].proposals[proposalId].contributions)[0];
  assert.equal(contribution.text, "Je participe");
  assert.equal(contribution.author, "Personne membre");
  assert.deepEqual(await member.receive(), third);
  await reader.receive();

  member.send({command:"decision.record", revision:3, input:{meetingId, proposalId, status:"accepted"}});
  assert.equal((await member.receive()).code, "forbidden");
  bureau.send({command:"decision.record", revision:3, input:{meetingId, proposalId, status:"accepted", method:"consensus"}});
  const fourth = await bureau.receive();
  assert.equal(fourth.meetings[meetingId].proposals[proposalId].status, "accepted");
  await member.receive();
  await reader.receive();

  bureau.send({command:"action.create", revision:4, input:{text:"Publier le compte rendu", meetingId, proposalId}});
  const last = await bureau.receive();
  assert.equal(Object.values(last.actions)[0].text, "Publier le compte rendu");
  assert.deepEqual(await reader.receive(), last);
  assert.deepEqual(await member.receive(), last);
});

test("Private marker enables only its database and explicit environment overrides it", () => {
  const dir=mkdtempSync(path.join(tmpdir(),"verger-https-flag-"));
  try {
    const db=path.join(dir,"authority.sqlite");
    const flag=db+".governance-https.enabled";
    assert.equal(governanceHttpsEnabled(db,{}),false);
    assert.equal(governanceHttpsEnabled(db,{VERGER_GOVERNANCE_HTTPS_TEST:"true"}),true);
    writeFileSync(flag,"enabled\n",{mode:0o600});
    assert.equal(governanceHttpsEnabled(db,{}),true);
    assert.equal(governanceHttpsEnabled(path.join(dir,"other.sqlite"),{}),false);
    assert.equal(governanceHttpsEnabled(db,{VERGER_GOVERNANCE_HTTPS_TEST:"false"}),false);
    chmodSync(flag,0o644);
    assert.equal(governanceHttpsEnabled(db,{}),false);
    chmodSync(flag,0o600);
    writeFileSync(flag,"invalid\n");
    assert.equal(governanceHttpsEnabled(db,{}),false);
    unlinkSync(flag);
    const target=path.join(dir,"other-flag");
    writeFileSync(target,"enabled\n",{mode:0o600});
    symlinkSync(target,flag);
    assert.equal(governanceHttpsEnabled(db,{}),false);
    unlinkSync(flag);
    assert.equal(governanceHttpsEnabled(db,{}),false);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
