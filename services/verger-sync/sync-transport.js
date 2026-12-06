import { WebSocket, WebSocketServer } from "ws";
import { consumeSyncTicket, currentSyncActor } from "./sync-session.js";

export const SYNC_PROTOCOL = "verger-sync-v1";
const MAX_CONNECTIONS = 256;

export function attachSyncTransport(server, {db, path, origins, heartbeatMs = 30_000}) {
  const trustedOrigins = new Set(origins);
  if (!trustedOrigins.size) throw new Error("Synchronization requires an explicit origin allowlist");
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1024,
    handleProtocols: protocols => protocols.has(SYNC_PROTOCOL) ? SYNC_PROTOCOL : false,
  });
  const connections = new Map();

  function reject(socket, status) {
    socket.end("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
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
      // Domain writes will require their own checked contract. Only the authenticated handshake is available.
      client.on("message", () => client.close(1008, "Opération indisponible"));
      client.send(JSON.stringify({ type: "ready" }));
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
