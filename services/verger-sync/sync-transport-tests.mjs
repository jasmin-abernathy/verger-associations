import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocket } from "ws";
import { openAuthorityDatabase } from "./authority-db.js";
import { createOrganization, createAccount, createSession, revokeSession } from "./consultations-service.js";
import { createAuthorityPilotApp } from "./authority-pilot.js";
import { issueSyncTicket } from "./sync-session.js";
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
