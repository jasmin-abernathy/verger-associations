import { t, html, txt, localizeMarkup, getLocale } from "./i18n.js";
import { getApiBaseUrl } from "./platform.js";
import { getGovernanceTicket, getSharedGovernance, updateSharedGovernance } from "./consultations-api.js";

export const sharedGovernanceViews = ["meetings", "decisions", "actions"];
export const governanceForms = Object.freeze({
  meeting:"meeting.create", agenda:"agenda.create", proposal:"proposal.create",
  contribution:"contribution.create", decision:"decision.record",
  action:"action.create", "action-edit":"action.edit",
});

const manager = role => role === "administrator" || role === "facilitator";

export function governancePermissions(role) {
  return { manage: manager(role), contribute: manager(role) || role === "member" };
}

export function governanceSocketUrl(apiBase, pageUrl) {
  const url = new URL(apiBase, pageUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error(t("Le service partagé nécessite HTTPS."));
  if (!url.pathname.endsWith("/api/v1") || url.search || url.hash) throw new Error(t("Adresse du serveur Verger invalide."));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = url.pathname.slice(0, -"/api/v1".length) + "/sync";
  return url.href;
}

function connectGovernanceHttps({ onState, onDisconnect }) {
  let closed = false;
  let sending = false;
  let timer;
  let revision;

  function applySnapshot(snapshot, acknowledged) {
    if (closed || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < (revision ?? 0)) return;
    if (snapshot.revision === revision && !acknowledged) return;
    if (!snapshot.meetings || !snapshot.actions) throw new Error(t("Dossier partagé indisponible."));
    revision = snapshot.revision;
    onState(snapshot, acknowledged);
  }

  async function poll() {
    try {
      if (!document.hidden) applySnapshot(await getSharedGovernance(revision), false);
      if (!closed) timer = setTimeout(poll, 5000);
    } catch (error) {
      if (!closed) {
        closed = true;
        onDisconnect(error.message);
      }
    }
  }

  void poll();
  return {
    async send(command, input, expectedRevision) {
      if (closed || revision === undefined) throw new Error(t("Espace partagé hors ligne."));
      if (sending) throw new Error(t("Une opération est déjà en cours."));
      sending = true;
      try {
        applySnapshot(await updateSharedGovernance(command, input, expectedRevision), true);
      } finally {
        sending = false;
      }
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}

export function connectGovernance({ transport, onState, onDisconnect }) {
  if (transport === "https") return connectGovernanceHttps({ onState, onDisconnect });
  let socket;
  let closed = false;
  let pending;
  let sequence = 0;

  function failPending(message) {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.reject(new Error(message));
    pending = undefined;
  }

  async function open() {
    try {
      const url = governanceSocketUrl(getApiBaseUrl(), location.href);
      const {ticket} = await getGovernanceTicket();
      if (closed) return;
      socket = new WebSocket(url, ["verger-sync-v1", ticket]);
      socket.addEventListener("message", event => {
        if (closed) return;
        let frame;
        try { frame = JSON.parse(event.data); } catch { return; }
        if (frame.type === "state" && Number.isSafeInteger(frame.revision) && frame.meetings && frame.actions) {
          const ack = pending && frame.requestId === pending.id ? pending : undefined;
          if (ack) {
            clearTimeout(ack.timer);
            pending = undefined;
          }
          onState(frame, Boolean(ack));
          ack?.resolve();
        }
        if (frame.type === "error" && pending && frame.requestId === pending.id) failPending(frame.message || t("Opération impossible."));
      });
      socket.addEventListener("close", () => {
        if (!closed) {
          failPending(t("Connexion interrompue. Vérifiez le dossier avant de réessayer."));
          onDisconnect(t("Connexion à l’espace partagé interrompue."));
        }
      });
    } catch (error) {
      if (!closed) onDisconnect(error.message);
    }
  }

  function send(command, input, revision) {
    if (socket?.readyState !== WebSocket.OPEN || closed) return Promise.reject(new Error(t("Espace partagé hors ligne.")));
    if (pending) return Promise.reject(new Error(t("Une opération est déjà en cours.")));
    return new Promise((resolve, reject) => {
      const id = "op-" + (++sequence);
      const timer = setTimeout(() => failPending(t("Confirmation non reçue. Actualisez le dossier avant de réessayer.")), 12000);
      pending = { id, timer, resolve, reject };
      try { socket.send(JSON.stringify({ command, input, revision, requestId:id })); }
      catch { failPending(t("Impossible d’envoyer cette opération.")); }
    });
  }

  void open();
  return {
    send,
    close() {
      closed = true;
      failPending(t("Espace partagé fermé."));
      socket?.close();
    },
  };
}

