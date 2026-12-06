import { transaction } from "./authority-db.js";
import { AuthorityError } from "./consultations-service.js";
import {
  addMeeting, addAgendaItem, addProposal, addContribution, recordDecision,
  addAction, updateAction, setArchived,
} from "../../apps/verger-pwa/src/domain.js";

const managers = new Set(["administrator", "facilitator"]);
const participants = new Set([...managers, "member"]);
const readable = new Set([...participants, "reader"]);
const maxStateBytes = 256 * 1024;

function fail(status, code, message) {
  throw new AuthorityError(status, code, message);
}

function activeRecord(collection, id) {
  if (typeof id !== "string" || !Object.hasOwn(collection, id) || collection[id].archived) {
    fail(404, "record_not_found", "Dossier introuvable.");
  }
  return collection[id];
}

function setCompleted(record, completed) {
  if (typeof completed !== "boolean") fail(400, "invalid_command", "État invalide.");
  record.done = completed;
  record.updatedAt = new Date().toISOString();
}

function setArchive(state, collection, id, archived) {
  if (typeof archived !== "boolean") fail(400, "invalid_command", "État invalide.");
  if (typeof id !== "string" || !Object.hasOwn(state[collection], id)) {
    fail(404, "record_not_found", "Dossier introuvable.");
  }
  setArchived(state, collection, id, archived);
}

function proposalIn(state, {meetingId, proposalId}) {
  const meeting = activeRecord(state.meetings, meetingId);
  return activeRecord(meeting.proposals, proposalId);
}

const commands = {
  "meeting.create": (state, input) => addMeeting(state, input),
  "meeting.archive": (state, input) => setArchive(state, "meetings", input.id, input.archived),
  "agenda.create": (state, input) => {
    activeRecord(state.meetings, input.meetingId);
    addAgendaItem(state, input.meetingId, input.text);
  },
  "agenda.complete": (state, input) => {
    const meeting = activeRecord(state.meetings, input.meetingId);
    setCompleted(activeRecord(meeting.agenda, input.id), input.done);
  },
  "proposal.create": (state, input) => {
    activeRecord(state.meetings, input.meetingId);
    addProposal(state, input.meetingId, input);
  },
  "contribution.create": (state, input, actor) => {
    const proposal = proposalIn(state, input);
    if (proposal.status === "accepted" || proposal.status === "rejected") {
      fail(409, "decision_closed", "Cette décision est close.");
    }
    addContribution(state, input.meetingId, input.proposalId, {
      type: input.type, text: input.text, author: actor.displayName || "Membre",
    });
  },
  "decision.record": (state, input) => {
    proposalIn(state, input);
    recordDecision(state, input.meetingId, input.proposalId, input);
  },
  "action.create": (state, input) => {
    if (input.proposalId) proposalIn(state, input);
    else if (input.meetingId) activeRecord(state.meetings, input.meetingId);
    addAction(state, input);
  },
  "action.edit": (state, input) => {
    activeRecord(state.actions, input.id);
    updateAction(state, input.id, input);
  },
  "action.complete": (state, input) => setCompleted(activeRecord(state.actions, input.id), input.done),
  "action.archive": (state, input) => setArchive(state, "actions", input.id, input.archived),
};

export function createGovernanceStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS shared_governance (
    organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    document_json TEXT NOT NULL
  ) STRICT`);

  function read(actor) {
    if (!readable.has(actor?.role)) fail(403, "forbidden", "Accès réservé à votre association.");
    const row = db.prepare("SELECT revision, document_json FROM shared_governance WHERE organization_id = ?")
      .get(actor.organizationId);
    return row ? { revision: row.revision, ...JSON.parse(row.document_json) }
      : { revision: 0, meetings: {}, actions: {} };
  }

  function apply(actor, message) {
    const { command, input, revision } = message || {};
    if (typeof command !== "string" || !Object.hasOwn(commands, command) ||
        !input || typeof input !== "object" || Array.isArray(input) ||
        !Number.isSafeInteger(revision) || revision < 0 ||
        Object.values(input).some(value => typeof value !== "string" && typeof value !== "boolean")) {
      fail(400, "invalid_command", "Opération inconnue ou invalide.");
    }
    const roles = command === "contribution.create" ? participants : managers;
    if (!roles.has(actor?.role)) fail(403, "forbidden", "Cette action est réservée au bureau et à l’administration.");

    return transaction(db, () => {
      const current = read(actor);
      // The client must refresh before reapplying a stale change. It never replaces a document.
      if (current.revision !== revision) fail(409, "outdated_revision", "Le dossier a changé. Actualisez-le avant de réessayer.");
      const state = {meetings:current.meetings, actions:current.actions, metadata:{}};
      try {
        commands[command](state, input, actor);
      } catch (error) {
        if (error instanceof AuthorityError) throw error;
        fail(400, "invalid_command", "Vérifiez les champs de l’opération.");
      }
      const document = { meetings: state.meetings, actions: state.actions };
      const raw = JSON.stringify(document);
      if (Buffer.byteLength(raw) > maxStateBytes) fail(413, "workspace_limit", "Le dossier partagé est trop volumineux.");
      const updatedRevision = revision + 1;
      db.prepare(`INSERT INTO shared_governance (organization_id, revision, document_json) VALUES (?, ?, ?)
        ON CONFLICT(organization_id) DO UPDATE SET revision = excluded.revision,
          document_json = excluded.document_json`).run(actor.organizationId, updatedRevision, raw);
      return { revision: updatedRevision, ...document };
    });
  }

  return { read, apply };
}
