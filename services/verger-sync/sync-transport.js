import { WebSocket, WebSocketServer } from "ws";
import { consumeSyncTicket, currentSyncActor } from "./sync-session.js";

export const SYNC_PROTOCOL = "verger-sync-v1";
const MAX_CONNECTIONS = 256;

export function attachSyncTransport(server, {db, path, origins, heartbeatMs = 30_000, governance}) {
  const trustedOrigins = new Set(origins);
  if (!trustedOrigins.size) throw new Error("Synchronization requires an explicit origin allowlist");
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: governance ? 32 * 1024 : 1024,
    handleProtocols: protocols => protocols.has(SYNC_PROTOCOL) ? SYNC_PROTOCOL : false,
  });
  const connections = new Map();

  function reject(socket, status) {
    socket.end("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  }

  function send(client, frame) {
    if (client.readyState !== WebSocket.OPEN) return;
    if (client.bufferedAmount > 512 * 1024) {
      client.close(1013, "Connexion trop lente");
      return;
    }
    client.send(JSON.stringify(frame));
  }

  function authenticated(client, scope) {
    const actor = currentSyncActor(db, scope);
    if (!actor) client.close(1008, "Session terminée");
    return actor;
  }

  function receive(client, scope, data, binary) {
    if (!governance || binary) {
      client.close(1008, "Opération indisponible");
      return;
    }
    let requestId;
    try {
      const actor = authenticated(client, scope);
      if (!actor) return;
      const frame = JSON.parse(data.toString());
      if (frame?.type === "read") {
        send(client, {type:"state", ...governance.read(actor)});
        return;
      }
      requestId = typeof frame?.requestId === "string" && /^[a-z0-9-]{1,60}$/i.test(frame.requestId)
        ? frame.requestId : undefined;
      const updated = governance.apply(actor, frame);
      for (const [peer, connection] of connections) {
        if (connection.actor.organizationId === actor.organizationId && authenticated(peer, connection.actor)) {
          send(peer, {type:"state", ...updated, ...(peer === client && requestId ? {requestId} : {})});
        }
      }
    } catch (error) {
      const expected = Number.isInteger(error?.status) && error.status < 500;
      send(client, {
        type:"error", requestId,
        code: expected ? error.code : "invalid_message",
        message: expected ? error.message : "Impossible de traiter cette opération.",
      });
    }
  }

  function upgrade(request, socket, head) {
    if (request.url !== path) return reject(socket, "404 Not Found");
    if (!trustedOrigins.has(request.headers.origin)) return reject(socket, "403 Forbidden");
    const protocols = String(request.headers["sec-websocket-protocol"] ?? "").split(",").map(value => value.trim());
    if (protocols.length !== 2 || protocols[0] !== SYNC_PROTOCOL || !/^[A-Za-z0-9_-]{43}$/.test(protocols[1])) {
      return reject(socket, "401 Unauthorized");
    }
    if (connections.size >= MAX_CONNECTIONS) return reject(socket, "503 Service Unavailable");
    let actor;
    try {
      actor = consumeSyncTicket(db, protocols[1]);
    } catch {
      return reject(socket, "503 Service Unavailable");
    }
    if (!actor) return reject(socket, "401 Unauthorized");
    sockets.handleUpgrade(request, socket, head, client => {
      const connection = { actor, alive: true };
      connections.set(client, connection);
      client.on("pong", () => { connection.alive = true; });
      client.on("error", () => client.terminate());
      client.on("close", () => connections.delete(client));
      client.on("message", (data, binary) => receive(client, actor, data, binary));
      send(client, {type:"ready"});
      if (governance) {
        try { send(client, {type:"state", ...governance.read(actor)}); }
        catch { client.close(1011, "Service indisponible"); }
      }
    });
  }

  server.on("upgrade", upgrade);
  const heartbeat = setInterval(() => {
    for (const [client, {actor, alive}] of connections) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (!alive) {
        client.terminate();
        continue;
      }
      try {
        if (!currentSyncActor(db, actor)) {
          client.close(1008, "Session terminée");
          continue;
        }
      } catch {
        client.close(1011, "Service indisponible");
        continue;
      }
      connections.get(client).alive = false;
      client.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();

  return () => {
    clearInterval(heartbeat);
    server.off("upgrade", upgrade);
    for (const client of connections.keys()) client.terminate();
    sockets.close();
  };
}
