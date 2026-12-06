import assert from "node:assert/strict";
import { on, once } from "node:events";
import { test } from "node:test";
import { WebSocket } from "ws";
import { openAuthorityDatabase } from "./authority-db.js";
import { createOrganization, createAccount, createSession, revokeSession } from "./consultations-service.js";
import { createAuthorityPilotApp } from "./authority-pilot.js";
import { issueSyncTicket } from "./sync-session.js";
import { createGovernanceStore } from "./sync-governance.js";
import { attachSyncTransport, SYNC_PROTOCOL } from "./sync-transport.js";

const origin = "https://appassets.androidplatform.net";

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
