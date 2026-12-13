import { t, html, txt, localizeMarkup, getLocale } from "./i18n.js";
import { governancePermissions, sharedGovernanceViews } from "./shared-governance.js";
import { moduleIcon } from "./module-icons.js";
import { DECISION_METHODS, WELCOME_STEPS, activeRecords, counts } from "./domain.js";
import { empty, escapeHtml as e, formatDate, heading, stat } from "./helpers.js";
import { meetingCard } from "./meetings.js";
import { renderIdeas, renderResources, renderAttendance, renderVolunteers } from "./community.js";
import { MODULES, DEFAULT_MODULES } from "./setup.js";
import { rememberSessionField } from "./role-entry.js";
import { DEFAULT_ASSOCIATION_COLOR, normalizeAssociationColor } from "./theme-palette.js";

export function canConsultMembers(state, authority) {
  const account = authority?.account;
  return Boolean(account?.active && !account.needsPassword && account.organizationId === state?.organization?.id && authority.memberDirectoryEnabled === true);
}

export function renderView(name, state, context) {
  const renderers = { dashboard, members, directory, welcome, meetings, decisions, actions, events, volunteers, help, ideas: renderIdeas, resources: renderResources, consultations, chat, more, admin, settings, profile };
  if (["members", "welcome", "settings"].includes(name) && (context.authority?.account?.role !== "administrator" || context.authority.account.organizationId !== state.organization?.id)) {
    return heading(t("Accès réservé"), t("Cette page est réservée aux responsables de l'association."));
  }
  const shared = context.sharedGovernance;
  if (shared?.available && sharedGovernanceViews.includes(name)) {
    const buttons = `<div class="button-row"><button type="button" class="secondary" data-action="governance-toggle" aria-pressed="${shared.selected}">${shared.selected ? t("Voir les dossiers de cet appareil") : t("Ouvrir les dossiers partagés")}</button>${shared.selected && shared.connected ? localizeMarkup("<button type=\"button\" class=\"secondary\" data-action=\"governance-refresh\">Actualiser les dossiers</button>") : ""}</div>`;
    if (!shared.selected) return buttons + (renderers[name]?.(state, context) || "");
    if (!shared.connected) {
      return buttons + heading(t("Dossiers partagés"), "") + `<article class="card"><p role="status">${e(shared.error || t("Connexion à l’espace partagé…"))}</p>${shared.error ? localizeMarkup("<button type=\"button\" data-action=\"governance-reconnect\">Réessayer</button>") : ""}</article>`;
    }
    const visibleState = {...state, meetings:shared.snapshot.meetings, actions:shared.snapshot.actions};
    return buttons + (renderers[name]?.(visibleState, {
      ...context, permissions:governancePermissions(context.authority.account.role),
    }) || "");
  }
  return renderers[name]?.(state, context) || "";
}

function dashboard(state, context) {
  const c = counts(state);
  const account = context.authority?.account;
  const signedIn = account?.active && account.organizationId === state.organization?.id;
  const registeredCount = context.authority?.memberCount;
  const memberCount = signedIn
    ? Number.isSafeInteger(registeredCount) && registeredCount >= 0 ? registeredCount : "—"
    : c.members;
  const nextActions = activeRecords(state.actions).filter((item) => !item.done).slice(0, 5);
  return html `${heading(t("Accueil"), t("Une vue simple de ce qui demande de l’attention."))}
    ${context.setupNeeded ? localizeMarkup("<article class=\"card\"><h2>Votre association n’est pas encore vérifiée</h2><p>Explorez en local ou configurez votre espace avec vérification DNS.</p><button type=\"button\" data-action=\"setup-resume\">Configurer mon association</button></article>") : ""}
    ${context.authority?.account?.needsPassword ? localizeMarkup("<article class=\"card\"><p>Choisissez votre nom et un mot de passe pour vos prochaines connexions.</p><button type=\"button\" data-action=\"open-view\" data-view=\"profile\">Personnaliser mon profil</button></article>") : ""}
    ${verificationCard(context, false)}
    ${accessNotice(context)}
    <div class="stats">${stat(memberCount,t("membres"))}${stat(c.meetings,t("réunions"))}${stat(c.decisions,t("décisions"))}${stat(c.openActions,t("actions ouvertes"))}${stat(c.events,t("événements"))}${stat(c.volunteerNeeds,t("besoins bénévoles"))}</div>
    <div class="grid-2"><article class="card"><h2>À faire</h2>${nextActions.length ? `<ul class="clean-list">${nextActions.map(actionRow).join("")}</ul>` : empty(t("Aucune action ouverte."))}</article>
    <article class="card"><h2>Principe du Verger</h2><p>Les données sont enregistrées d’abord sur cet appareil. La connexion sert à synchroniser, pas à rendre l’application utilisable.</p><p class="muted">Aucun compte externe, aucune publicité, aucune télémétrie.</p></article></div>`;
}

function directory(state, context) {
  if (!canConsultMembers(state, context.authority)) return heading(t("Accès réservé"), t("L’annuaire des membres n’est pas activé."));
  const members = context.authority.memberDirectory;
  const error = context.authority.memberDirectoryError;
  return html `${heading(t("Annuaire des membres"), t("Consultez les noms et les rôles des comptes actifs de votre association."))}
    <article class="card">
      <div class="card-head"><h2>Membres${Array.isArray(members) ? ` (${members.length})` : ""}</h2><button type="button" class="secondary" data-action="refresh-member-directory">Actualiser</button></div>
      ${error ? localizeMarkup("<p role=\"status\" class=\"warning\">Annuaire indisponible. Réessayez lorsque la connexion sera rétablie.</p>") : !Array.isArray(members) ? localizeMarkup("<p role=\"status\">Chargement de l’annuaire…</p>") : members.length ? `<ul class="clean-list">${members.map(member => `<li><strong>${e(member.displayName || t("Nom non renseigné"))}</strong><span>${e(accountRoleLabel(member.role))}</span></li>`).join("")}</ul>` : empty(t("Aucun membre."))}</article>`;
}

function members(state, context) {
  const list = activeRecords(state.members);
  const archived = archivedRecords(state.members);
  return html `${heading(t("Membres"), t("Retrouvez les comptes de l’association et gérez les fiches locales."))}
    <article class="card"><h2>Ajouter un membre</h2><form data-form="member" class="form"><label>Nom<input name="name" required maxlength="120"></label><label>Rôle<select name="role">${Object.entries(accountRoleLabels).map(([role,label]) => `<option value="${e(role)}"${role === "member" ? " selected" : ""}>${e(t(label))}</option>`).join("")}</select></label><label>Adresse e-mail<input name="email" type="email" autocomplete="email" required maxlength="180"></label><button>Ajouter et envoyer l’invitation</button></form>${invitationNotice(context.authority?.memberInvitation)}</article>
    ${accountDirectory(state, context)}
    <div class="grid-2"><article class="card"><h2>Fiches d’adhérents sur cet appareil</h2>${list.length ? `<div class="stack">${list.map((m) => html `<article class="subcard"><form data-form="member-edit" data-id="${e(m.id)}" class="form"><label>Nom<input name="name" required maxlength="120" value="${e(m.name)}"></label><label>Rôle dans la fiche<select name="role">${memberRoleOptions(m.role || "Membre")}</select></label><p class="muted">Ce rôle dans la fiche ne modifie pas les droits de connexion déjà attribués.</p><label>Contact facultatif<input name="contact" maxlength="180" value="${e(m.contact || "")}"></label><div class="button-row"><button>Enregistrer</button><button type="button" class="secondary" data-action="archive-item" data-collection="members" data-id="${e(m.id)}" data-archived="true">Archiver</button></div></form>${/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(m.contact || "").trim()) ? html `<form data-form="member-resend" data-id="${e(m.id)}" class="form"><button type="submit" class="secondary">Renvoyer l’invitation à ${e(m.contact)}</button></form>` : localizeMarkup("<p class=\"muted\">Enregistrez une adresse e-mail valide pour pouvoir renvoyer l’invitation.</p>")}</article>`).join("")}</div>` : empty(t("Aucun membre."))}${archivedList(t("Membres archivés"), archived, "members", (m) => m.name)}</article></div>`;
}

function welcome(state) {
  const list = activeRecords(state.members);
  return html `${heading(t("Accueil"), t("Suivre les premières étapes avec chaque nouveau membre."))}
    <p class="muted">Cette liste est partagée avec toutes les personnes qui accèdent à l’association. Elle ne transmet aucun document automatiquement.</p>
    <div class="stack">${list.length ? list.map((member) => `<article class="card"><h2>${e(member.name)}</h2><p class="muted">${e(t(member.role || "Membre"))}</p>
      <div class="form">${Object.entries(WELCOME_STEPS).map(([step, label]) => `<label><input type="checkbox" data-member-id="${e(member.id)}" data-welcome-step="${step}" ${member.welcome?.[step] ? "checked" : ""}> ${t(label)}</label>`).join("")}</div></article>`).join("") : empty(t("Ajoutez d’abord un membre."))}</div>`;
}

function meetings(state, { permissions } = {}) {
  const list = activeRecords(state.meetings).reverse();
  return `${heading(t("Réunions"), t("Préparer, délibérer, décider et créer les suites dans le même espace."))}
    ${permissions?.manage === false ? "" : html `<article class="card"><h2>Nouvelle réunion</h2><form data-form="meeting" class="form inline"><label>Titre<input name="title" required maxlength="180"></label><label>Date<input name="date" type="date"></label><button>Créer</button></form></article>`}
    <div class="stack">${list.length ? list.map(meeting => meetingCard(meeting, permissions)).join("") : empty(t("Aucune réunion pour le moment."))}</div>`;
}

function decisions(state, context) {
  const list = activeRecords(state.meetings).flatMap((meeting) => activeRecords(meeting.proposals || {}).filter((p) => ["accepted","rejected"].includes(p.status)).map((proposal) => ({ meeting, proposal })));
  return `${heading(t("Décisions"), t("Chaque décision reste reliée à sa réunion et à sa proposition."))}${(state.organization?.modules || DEFAULT_MODULES).includes("meetings") ? html `<article class="card"><p>Dans <strong>Réunions</strong>, ouvrez ou créez une réunion et ajoutez une proposition. Choisissez ensuite l’état <strong>Adoptée</strong> ou <strong>Rejetée</strong>, puis cliquez sur <strong>Enregistrer la décision</strong>.</p><button type="button" data-action="open-view" data-view="meetings">Ouvrir les réunions</button></article>` : html `<article class="card"><p>Les décisions sont enregistrées dans les réunions. Le module Réunions doit être activé dans les réglages de l’association.</p>${context.authority?.account?.role === "administrator" ? localizeMarkup("<button type=\"button\" data-action=\"open-view\" data-view=\"settings\">Ouvrir les réglages</button>") : ""}</article>`}
    ${list.length ? `<div class="stack">${list.map(({meeting,proposal}) => html `<article class="card"><div class="card-head"><div><h2>${e(proposal.title)}</h2><p class="muted">${e(meeting.title)} · ${formatDate(meeting.date)}</p></div><span class="badge status-${e(proposal.status)}">${proposal.status === "accepted" ? t("Adoptée") : t("Rejetée")}</span></div><p><strong>Méthode :</strong> ${e(t(DECISION_METHODS[proposal.decisionMethod] || "Autre"))}</p>${proposal.decisionText ? `<p>${e(proposal.decisionText)}</p>` : html `<p class="warning">Formulation finale à compléter.</p>`}</article>`).join("")}</div>` : empty(t("Aucune décision enregistrée."))}`;
}

function actions(state, { permissions } = {}) {
  const list = activeRecords(state.actions);
  const archived = archivedRecords(state.actions);
  const meetingsList = activeRecords(state.meetings);
  const manage = permissions?.manage !== false;
  return html `${heading(t("Actions"), t("Les suites de réunion et les tâches quotidiennes au même endroit."))}
    <div class="grid-2"><article class="card"><h2>Actions</h2>${list.length ? `<div class="stack">${list.map((action) => actionEditor(action, state, manage)).join("")}</div>` : empty(t("Aucune action."))}${manage ? archivedList(t("Actions archivées"), archived, "actions", (item) => item.text) : ""}</article>
    ${manage ? html `<article class="card"><h2>Nouvelle action</h2><form data-form="action" class="form"><label>Action<input name="text" required maxlength="1000"></label><label>Responsable<input name="owner" maxlength="120"></label><label>Échéance<input name="due" type="date"></label><label>Réunion liée<select name="meetingId"><option value="">Aucune</option>${meetingsList.map((m) => `<option value="${e(m.id)}">${e(m.title)}</option>`).join("")}</select></label><input type="hidden" name="proposalId" value=""><button>Ajouter</button></form></article>` : ""}</div>`;
}

function events(state) {
  const list = activeRecords(state.events).reverse();
  const archived = archivedRecords(state.events);
  return html `${heading(t("Événements"), t("Dates et informations pratiques, sans calendrier externe obligatoire."))}<div class="grid-2"><article class="card"><h2>Événements</h2>${list.length ? `<div class="stack">${list.map((item) => html `<article class="subcard"><form data-form="event-edit" data-id="${e(item.id)}" class="form"><label>Titre<input name="title" required maxlength="180" value="${e(item.title)}"></label><label>Date<input name="date" type="date" value="${e(item.date || "")}"></label><label>Lieu<input name="location" maxlength="240" value="${e(item.location || "")}"></label><div class="button-row"><button>Enregistrer</button><button type="button" class="secondary" data-action="archive-item" data-collection="events" data-id="${e(item.id)}" data-archived="true">Archiver</button></div></form>${renderAttendance(state, item)}</article>`).join("")}</div>` : empty(t("Aucun événement."))}${archivedList(t("Événements archivés"), archived, "events", (item) => item.title)}</article><article class="card"><h2>Ajouter</h2><form data-form="event" class="form"><label>Titre<input name="title" required maxlength="180"></label><label>Date<input name="date" type="date"></label><label>Lieu<input name="location" maxlength="240"></label><button>Créer l’événement</button></form></article></div>`;
}

function volunteers(state) {
  const needs = activeRecords(state.volunteerNeeds);
  const eventList = activeRecords(state.events);
  return html `${heading(t("Bénévolat"), t("Exprimer les besoins avant de construire une gestion complexe."))}<div class="grid-2"><article class="card">${needs.length ? `<ul class="clean-list">${needs.map((need) => html `<li><strong>${e(need.title)}</strong><span>${need.slots} personne${need.slots > 1 ? "s" : ""} recherchée${need.slots > 1 ? "s" : ""}${need.closed ? t(" · clôturé") : ""}</span>${renderVolunteers(state, need)}<button class="text-button" type="button" data-action="toggle-volunteer" data-id="${e(need.id)}" data-closed="${!need.closed}">${need.closed ? t("Rouvrir") : t("Clôturer")}</button></li>`).join("")}</ul>` : empty(t("Aucun besoin ouvert."))}</article><article class="card"><h2>Nouveau besoin</h2><form data-form="volunteer" class="form"><label>Besoin<input name="title" required maxlength="240"></label><label>Nombre de personnes<input name="slots" type="number" min="1" max="999" value="1"></label><label>Événement lié<select name="eventId"><option value="">Aucun</option>${eventList.map((item) => `<option value="${e(item.id)}">${e(item.title)}</option>`).join("")}</select></label><button>Ajouter</button></form></article></div>`;
}

function help(state) {
  const posts = activeRecords(state.helpPosts || {}).reverse();
  const archived = archivedRecords(state.helpPosts || {});
  return html `${heading(t("Entraide"), t("Partager une demande ou une proposition d’aide au sein de l’association."))}
    <p class="muted">Les annonces et leurs coordonnées sont visibles par toutes les personnes ayant accès à cet espace.</p>
    <div class="grid-2"><article class="card"><h2>Annonces</h2>${posts.length ? `<div class="stack">${posts.map((post) => html `<article class="subcard"><form data-form="help-edit" data-id="${e(post.id)}" class="form"><label>Type<select name="kind"><option value="request" ${post.kind === "request" ? "selected" : ""}>Demande</option><option value="offer" ${post.kind === "offer" ? "selected" : ""}>Offre</option></select></label><label>Titre<input name="title" required maxlength="240" value="${e(post.title)}"></label><label>Précisions<textarea name="details" maxlength="2000" rows="3">${e(post.details || "")}</textarea></label><label>Contact facultatif<input name="contact" maxlength="180" value="${e(post.contact || "")}"></label><span class="muted">${post.closed ? t("Clôturée") : t("Ouverte")}</span><div class="button-row"><button>Enregistrer</button><button type="button" class="secondary" data-action="toggle-help" data-id="${e(post.id)}" data-closed="${!post.closed}">${post.closed ? t("Rouvrir") : t("Clôturer")}</button><button type="button" class="secondary" data-action="archive-item" data-collection="helpPosts" data-id="${e(post.id)}" data-archived="true">Archiver</button></div></form></article>`).join("")}</div>` : empty(t("Aucune annonce."))}${archivedList(t("Annonces archivées"), archived, "helpPosts", (item) => item.title)}</article>
    <article class="card"><h2>Nouvelle annonce</h2><form data-form="help" class="form"><label>Type<select name="kind"><option value="request">Demande</option><option value="offer">Offre</option></select></label><label>Titre<input name="title" required maxlength="240"></label><label>Précisions<textarea name="details" maxlength="2000" rows="4"></textarea></label><label>Contact facultatif<input name="contact" maxlength="180"></label><button>Publier dans l’association</button></form></article></div>`;
}

function consultations(state, context) {
  const authority = context.authority || {};
  const legacy = Object.values(state.consultations || {})
    .filter(Boolean)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

  if (authority.publicMode) {
    return `${heading(t("Résultats publics"), t("Résultats agrégés d’une consultation clôturée."))}
      ${authority.loading ? localizeMarkup("<p class=\"muted\">Chargement des résultats…</p>") : authority.error ? `<p class="warning">${e(authority.error)}</p>` : renderPollResults(authority.publicResults, true)}`;
  }

  if (authority.loading && !authority.account) {
    return html `${heading(t("Consultations"), t("Choisir dans une liste proposée, avec un compte vérifié."))}
      <article class="card"><p class="muted">Vérification de la session…</p></article>
      ${legacyConsultations(legacy)}`;
  }

  if (!authority.account) {
    return html `${heading(t("Consultations"), t("Choisir dans une liste proposée, avec un compte vérifié."))}
      <div class="grid-2">
        <article class="card">
          <h2>Se connecter</h2>
          <p class="muted">Le compte sert à appliquer les droits côté serveur. Le rôle métier de la fiche membre reste séparé.</p>
          ${authority.error ? `<p class="warning">${e(authority.error)}</p>` : ""}
          <form data-form="account-login" class="form">
            <label>E-mail<input name="email" type="email" autocomplete="username" required maxlength="254"></label>
            <label>Mot de passe<input name="password" type="password" autocomplete="current-password" required minlength="12"></label>
            ${rememberSessionField(context.rememberSessionAvailable)}
            <button>Se connecter</button>
          </form>
          <p class="muted">Organisation : <code>${e(state.organization?.id || "")}</code></p>
        </article>
        <article class="card">
          <h2>Accepter une invitation</h2>
          <p class="muted">Le rôle a déjà été choisi par l’administrateur qui a créé l’invitation.</p>
          <form data-form="account-accept-invite" class="form">
            <label>Code d’invitation<input name="token" required autocomplete="off" value="${e(authority.inviteToken || "")}"></label>
            <label>Mot de passe personnel (12 caractères minimum)<input name="password" type="password" required minlength="12" maxlength="1024" autocomplete="new-password"></label>
            <label>Confirmez votre mot de passe<input name="passwordConfirm" type="password" required minlength="12" maxlength="1024" autocomplete="new-password"></label>
            ${rememberSessionField(context.rememberSessionAvailable)}
            <button>Activer mon compte</button>
          </form>
        </article>
      </div>
      ${legacyConsultations(legacy)}`;
  }

  const account = authority.account;
  const canCreate = ["administrator", "facilitator"].includes(account.role);
  const selected = authority.selectedPoll;

  return html `${heading(t("Consultations"), t("Un choix unique par compte, modifiable tant que la consultation reste ouverte."))}
    <div class="account-strip">
      <div><strong>${e(account.email)}</strong><span>${e(accountRoleLabel(account.role))}</span></div>
      <button type="button" class="secondary" data-action="account-logout">Se déconnecter</button>
    </div>
    ${authority.error ? `<p class="warning">${e(authority.error)}</p>` : ""}
    ${selected ? pollDetail(selected, authority, account) : pollHome(state, authority, canCreate)}
    ${legacyConsultations(legacy)}`;
}

function pollHome(state, authority, canCreate) {
  const polls = authority.polls || [];
  const members = activeRecords(state.members);
  return html `<div class="consultation-layout">
    <section class="stack">
      <article class="card">
        <div class="card-head"><div><h2>Consultations</h2><p class="muted">Les consultations ouvertes apparaissent en premier.</p></div>${canCreate ? localizeMarkup("<button type=\"button\" class=\"secondary\" data-action=\"toggle-poll-create\">Créer</button>") : ""}</div>
        ${polls.length ? `<div class="poll-list">${polls.map(pollListItem).join("")}</div>` : empty(t("Aucune consultation vérifiée."))}
      </article>
      ${authority.account?.role === "administrator" ? html `<article class="card"><details ${authority.accountInvitation ? "open" : ""}><summary>Inviter un compte</summary>
        <form data-form="account-invite" class="form">
          <label>E-mail<input name="email" type="email" required maxlength="254"></label>
          <label>Rôle<select name="role"><option value="member">Membre</option><option value="facilitator">Animateur</option><option value="reader">Lecteur</option><option value="administrator">Administrateur</option></select></label>
          <label>Fiche membre associée <span class="muted">(facultatif)</span><select name="memberId"><option value="">Aucune</option>${members.map((member) => `<option value="${e(member.id)}">${e(member.name)}</option>`).join("")}</select></label>
          <button>Créer le code d’invitation</button>
        </form>
        ${invitationNotice(authority.accountInvitation)}
      </details></article>` : ""}
    </section>
    ${canCreate ? html `<aside class="card poll-create-panel" data-poll-create hidden>
      <div class="card-head"><div><h2>Créer</h2><p class="muted">2 à 8 réponses proposées.</p></div><button type="button" class="text-button" data-action="toggle-poll-create">Fermer</button></div>
      <form data-form="poll-create" class="form">
        <label>Titre<input name="title" required maxlength="240"></label>
        <label>Question<textarea name="question" required maxlength="2000" rows="3"></textarea></label>
        <div>
          <span class="field-label">Réponses proposées</span>
          <div class="option-editor" data-option-list>
            ${pollOptionRow(1, true)}
            ${pollOptionRow(2, true)}
          </div>
          <button type="button" class="secondary" data-action="option-add">Ajouter une réponse</button>
        </div>
        <label>Échéance <span class="muted">(facultative)</span><input name="deadlineAt" type="datetime-local"></label>
        <label>Résultats<select name="resultsVisibility"><option value="members">Membres seulement</option><option value="public_after_close">Page publique après clôture</option></select></label>
        <button>Ouvrir la consultation</button>
      </form>
    </aside>` : ""}
  </div>`;
}

function pollListItem(poll) {
  const status = poll.status === "open" ? t("Ouverte") : poll.status === "closed" ? t("Clôturée") : t("Annulée");
  return html `<article class="poll-list-item">
    <button type="button" class="poll-open-button" data-action="open-poll" data-id="${e(poll.id)}">
      <span><strong>${e(poll.title)}</strong><small>${poll.deadlineAt ? txt `Échéance : ${e(formatDateTime(poll.deadlineAt))} · ` : ""}${poll.responseCount} réponse${poll.responseCount > 1 ? "s" : ""}</small></span>
      <span class="badge">${status}</span>
    </button>
  </article>`;
}

function pollDetail(poll, authority, account) {
  const results = authority.results;
  return html `<section class="stack">
    <button type="button" class="text-button" data-action="poll-back">← Toutes les consultations</button>
    <article class="card">
      <div class="card-head"><div><h2>${e(poll.title)}</h2><p>${e(poll.question)}</p></div><span class="badge">${poll.status === "open" ? t("Ouverte") : poll.status === "closed" ? t("Clôturée") : t("Annulée")}</span></div>
      <p class="muted">${poll.responseCount} réponse${poll.responseCount > 1 ? "s" : ""}${poll.deadlineAt ? txt ` · Échéance : ${e(formatDateTime(poll.deadlineAt))}` : ""}</p>
      ${poll.canEdit ? pollEditForm(poll) : ""}
      ${poll.status === "open" ? pollResponseForm(poll) : ""}
      ${poll.status === "closed" ? renderPollResults(results, false) : ""}
      ${poll.status === "open" && poll.canClose ? '<div class="button-row"><button type="button" data-action="close-poll" data-id="'+e(poll.id)+localizeMarkup("\">Clôturer la consultation</button></div>") : ""}
      ${poll.status === "open" && account.role === "administrator" ? html `<details><summary>Administration</summary><form data-form="poll-cancel" data-id="${e(poll.id)}" class="form"><label>Motif d’annulation<input name="reason" maxlength="500"></label><button class="secondary">Annuler administrativement</button></form></details>` : ""}
      ${poll.status === "closed" && poll.resultsVisibility === "public_after_close" ? html `<button type="button" class="secondary" data-action="copy-public-poll-link" data-id="${e(poll.id)}">Copier le lien public des résultats</button>` : ""}
    </article>
  </section>`;
}

function pollEditForm(poll) {
  return html `<details><summary>Modifier avant la première réponse</summary>
    <form data-form="poll-edit" data-id="${e(poll.id)}" class="form">
      <label>Titre<input name="title" required maxlength="240" value="${e(poll.title)}"></label>
      <label>Question<textarea name="question" required maxlength="2000" rows="3">${e(poll.question)}</textarea></label>
      <div><span class="field-label">Réponses proposées</span><div class="option-editor" data-option-list>
        ${poll.options.map((option, index) => pollOptionRow(index + 1, true, option.label)).join("")}
      </div><button type="button" class="secondary" data-action="option-add">Ajouter une réponse</button></div>
      <label>Échéance indicative <span class="muted">(facultative)</span><input name="deadlineAt" type="datetime-local" value="${e(toLocalDateTime(poll.deadlineAt))}"></label>
      <label>Résultats<select name="resultsVisibility"><option value="members" ${poll.resultsVisibility === "members" ? "selected" : ""}>Membres seulement</option><option value="public_after_close" ${poll.resultsVisibility === "public_after_close" ? "selected" : ""}>Page publique après clôture</option></select></label>
      <button>Enregistrer les modifications</button>
    </form>
  </details>`;
}

function pollResponseForm(poll) {
  if (!poll.canRespond) return localizeMarkup("<p class=\"muted\">Votre rôle permet de consulter cette question, mais pas d’y répondre.</p>");
  return html `<form data-form="poll-response" data-id="${e(poll.id)}" class="form">
    <fieldset class="radio-group"><legend>Votre choix</legend>
      ${poll.options.map((option) => `<label class="radio-choice"><input type="radio" name="optionId" value="${e(option.id)}" ${poll.myOptionId === option.id ? "checked" : ""} required><span>${e(option.label)}</span></label>`).join("")}
    </fieldset>
    <button>${poll.myOptionId ? t("Modifier mon choix") : t("Enregistrer mon choix")}</button>
    <p class="muted">Votre réponse n’est comptabilisée qu’après confirmation du serveur.</p>
  </form>`;
}

function renderPollResults(results, publicView) {
  if (!results) return localizeMarkup("<p class=\"muted\">Chargement des résultats…</p>");
  if (!results.total) {
    return html `<section class="poll-results"><h2>Résultats${publicView ? " publics" : ""}</h2><p>Aucune réponse enregistrée.</p></section>`;
  }
  const colors = ["#315f3a","#557a46","#7e944e","#a5a55d","#94764c","#756057","#5f6c7a","#6d5b83"];
  let cursor = 0;
  const stops = results.options.map((option, index) => {
    const start = Math.min(100, cursor);
    cursor = index === results.options.length - 1 ? 100 : Math.min(100, cursor + option.percent);
    return `${colors[index % colors.length]} ${start}% ${cursor}%`;
  }).join(", ");
  return html `<section class="poll-results"><h2>Résultats${publicView ? " publics" : ""}</h2><p><strong>${results.total}</strong> réponse${results.total > 1 ? "s" : ""}</p>
    <div class="poll-result-grid">
      <div class="poll-chart" style="background:conic-gradient(${stops})" aria-hidden="true"></div>
      <ul class="poll-legend">${results.options.map((option, index) => `<li><span class="legend-swatch" style="background:${colors[index % colors.length]}" aria-hidden="true"></span><span><strong>${e(option.label)}</strong> — ${option.count} (${option.percent} %)</span></li>`).join("")}</ul>
    </div>
  </section>`;
}

function legacyConsultations(items) {
  if (!items.length) return "";
  return html `<details class="card legacy-consultations"><summary>Anciennes consultations locales (${items.length})</summary>
    <p class="warning">Ces éléments proviennent de l’ancien format Automerge. Les noms et réponses n’ont pas été vérifiés par un compte serveur et ne constituent pas des votes authentifiés.</p>
    <ul class="clean-list">${items.map((item) => html `<li><strong>${e(item.title || t("Consultation"))}</strong><span>${e(item.question || "")} · ${Object.keys(item.responses || {}).length} réponse(s)</span></li>`).join("")}</ul>
  </details>`;
}

function pollOptionRow(position, required = false, value = "") {
  return html `<div class="option-row" data-option-row><span class="option-position">${position}</span><input name="option" maxlength="240" ${required ? "required" : ""} value="${e(value)}" aria-label="Réponse proposée ${position}"><div class="option-buttons"><button type="button" class="text-button" data-action="option-up" aria-label="Monter cette réponse">↑</button><button type="button" class="text-button" data-action="option-down" aria-label="Descendre cette réponse">↓</button><button type="button" class="text-button" data-action="option-remove" aria-label="Retirer cette réponse">×</button></div></div>`;
}

function accountRoleLabel(role) {
  return ({ administrator: t("Administrateur"), facilitator: t("Animateur"), member: t("Membre"), reader: t("Lecteur") })[role] || role;
}

function toLocalDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function formatDateTime(value) {
  if (!value) return "";
  try { return new Intl.DateTimeFormat(getLocale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)); }
  catch { return value; }
}

function more(state, context) {
  const enabled = state.organization?.modules || DEFAULT_MODULES;
  const account = context.authority?.account;
  const isAdmin = account?.role === "administrator" && account.organizationId === state.organization?.id;
  const labels = new Map(MODULES);
  const available = modules => modules
    .filter(([id]) => enabled.includes(id))
    .map(([id, icon]) => [id, labels.get(id), icon]);
  const tabs = [
    { id:"admin", label:t("Administration"), icon:"shield-check", links:isAdmin ? [["admin", t("Demandes d’accès"), "shield-check"], ["members", t("Membres et invitations"), "users-round"], ["settings", t("Réglages de l’association"), "settings"], ["welcome", t("Accueil des nouveaux"), "sprout"]] : [] },
    { id:"organization", label:t("Organisation"), icon:"clipboard-list", links:available([["meetings", "calendar-days"], ["decisions", "gavel"], ["actions", "list-checks"], ["consultations", "vote"]]) },
    { id:"community", label:t("Vie associative"), icon:"leaf", links:[...(canConsultMembers(state, context.authority) ? [["directory", t("Annuaire des membres"), "users-round"]] : []), ...available([["events", "calendar-days"], ["volunteers", "hand-heart"], ["help", "heart-handshake"], ["ideas", "lightbulb"], ["resources", "folder-open"]])] },
    { id:"account", label:t("Mon compte"), icon:"circle-user-round", links:account ? [["profile", t("Mon profil"), "user-round"], ["profile", t("Notifications"), "bell", "profile-notifications"]] : [] },
  ].filter(tab => tab.links.length);
  const active = tabs.find(tab => tab.id === context.moreTab) ?? tabs[0];
  return `${heading(t("Tous les modules"), "", state.organization?.name)}
    ${active ? html `<div class="module-tabs" role="tablist" aria-label="Catégories de modules">${tabs.map(tab =>
      `<button role="tab" class="secondary" type="button" id="modules-tab-${tab.id}" aria-controls="modules-panel-${tab.id}" aria-selected="${tab === active}" tabindex="${tab === active ? 0 : -1}" data-more-tab="${tab.id}">${moduleIcon(tab.icon)}<span>${e(tab.label)}</span></button>`).join("")}</div>
    ${tabs.map(tab => `<div role="tabpanel" class="module-tab-panel" id="modules-panel-${tab.id}" aria-labelledby="modules-tab-${tab.id}"${tab === active ? "" : " hidden"}>
      ${tab.links.map(([id,label,icon,focus]) => `<button class="module-link secondary" type="button" data-action="open-view" data-view="${e(id)}"${focus ? ` data-focus="${e(focus)}"` : ""}>${moduleIcon(icon)}<span>${e(label)}</span></button>`).join("")}</div>`).join("")}` : empty(t("Aucun module disponible."))}`;
}

function admin(state, context) {
  const account = context.authority?.account;
  const isAdmin = account?.role === "administrator" && account.organizationId === state.organization?.id;
  if (!isAdmin) {
    return "";
  }
  const requests = context.authority?.accessRequests || [];
  const approval = context.authority?.accessApproval;
  return html `${heading(t("Administration"), "")}
    <article class="card" id="admin-access-requests" tabindex="-1"><h2>Demandes d’accès${requests.length ? ` (${requests.length})` : ""}</h2>
      <p class="muted">Seule la présidence peut les valider. L’adresse e-mail déclarée par la personne n’est pas vérifiée automatiquement.</p>
      <button type="button" class="secondary" data-action="refresh-access-requests">Actualiser les demandes</button>
      ${context.authority?.accessError ? `<p role="alert" class="warning">${e(context.authority.accessError)}</p>` : ""}
      ${invitationNotice(approval)}
      ${requests.length ? `<div class="stack">${requests.map(req=>html `<div class="subcard"><p><strong>${e(req.email)}</strong> — ${e(t(accountRoleLabels[req.role] || req.role))}</p>${req.accountState === "activation" ? localizeMarkup("<p>Compte existant à activer. Les droits actuels sont conservés.</p>") : req.accountState === "active" ? localizeMarkup("<p>Compte déjà activé : renvoyer les consignes de connexion sans modifier ses droits.</p>") : req.accountState === "disabled" ? localizeMarkup("<p>Compte désactivé : accès non rétabli automatiquement.</p>") : ""}${req.existingRole ? html `<p>Rôle actuel : ${e(t(accountRoleLabels[req.existingRole] || req.existingRole))}</p>` : ""}${req.message ? `<p>${e(req.message)}</p>` : ""}<div class="button-row"><form data-form="access-approve"><input type="hidden" name="requestId" value="${e(req.id)}"><button${req.accountState === "disabled" ? " disabled" : ""}>${req.accountState === "activation" ? t("Renvoyer le code d’activation") : req.accountState === "active" ? t("Renvoyer les consignes") : req.role === "administrator" ? t("Accorder les droits de présidence") : t("Approuver")}</button></form><form data-form="access-reject"><input type="hidden" name="requestId" value="${e(req.id)}"><button class="secondary">Refuser</button></form></div></div>`).join("")}</div>` : localizeMarkup("<p>Aucune demande en attente.</p>")}
    </article>
    <div class="module-grid">
      <article class="card"><h2>Membres et invitations</h2><p>Invitez des membres, gérez les comptes et leurs droits.</p><button type="button" data-action="open-view" data-view="members">Gérer les membres</button></article>
      <article class="card"><h2>Réglages de l’association</h2><p>Couleur commune, logo, modules et sauvegardes.</p><button type="button" data-action="open-view" data-view="settings">Ouvrir les réglages</button></article>
      <article class="card"><h2>Accueil des nouveaux</h2><p>Suivez l’intégration des membres.</p><button type="button" data-action="open-view" data-view="welcome">Voir les suivis</button></article>
    </div>
    ${context.authority?.organization?.joinCode ? html `<article class="card"><h2>Code de l’association</h2><p>Transmettez ce code fixe aux personnes qui souhaitent demander un accès.</p><div class="button-row"><code>${e(context.authority.organization.joinCode)}</code><button class="secondary" type="button" data-action="copy-association-code">Copier le code</button></div></article>` : ""}
    ${messagingRegistryCard(context)}`;
}

function settings(state, context) {
  const legacyColor = normalizeAssociationColor(state.organization.themeColor);
  const selectedColor = context.themeColor ?? legacyColor ?? DEFAULT_ASSOCIATION_COLOR;
  return html `${heading(t("Réglages de l’association"), "")}
    <div class="grid-2">
      <article class="card"><h2>Couleur de l’interface</h2>
        <form data-form="association-theme" class="form">
          <label>Couleur principale <input name="themeColor" type="color" value="${e(selectedColor)}" aria-describedby="association-theme-help"></label>
          <p id="association-theme-help" class="muted">Cette couleur s’applique à tous les comptes de l’association. Chaque personne garde le choix du mode d’accessibilité.</p>
          ${!context.themeColor && legacyColor && legacyColor !== DEFAULT_ASSOCIATION_COLOR ? localizeMarkup("<p class=\"muted\">La couleur de cet appareil est présélectionnée. Enregistrez-la pour l’appliquer à toute l’association.</p>") : ""}
          ${context.themeColor && legacyColor && legacyColor !== DEFAULT_ASSOCIATION_COLOR && legacyColor !== context.themeColor ? html `<button class="secondary" type="button" data-action="use-local-color" data-color="${e(legacyColor)}">Reprendre l’ancienne couleur de cet appareil</button>` : ""}
          <button type="submit">Appliquer à toute l’association</button>
        </form>
      </article>
      <article class="card"><h2>Association</h2><form data-form="organization" class="form"><label>Nom<input name="name" required maxlength="180" value="${e(state.organization.name || "")}"></label><label>Description<textarea name="description" maxlength="1000" rows="3">${e(state.organization.description || "")}</textarea></label><button>Enregistrer</button></form></article>
      <article class="card"><h2>Logo et modules</h2><form data-form="modules" class="form">
        <label>Logo (PNG, JPEG ou WebP)<input name="logo" type="file" accept="image/png,image/jpeg,image/webp"></label>
        ${/^data:image\/webp;base64,/.test(state.organization.logoDataUrl || "") ? html `<img class="setup-logo-preview" src="${e(state.organization.logoDataUrl)}" alt="Logo actuel"><label class="module-choice"><input name="removeLogo" type="checkbox">Retirer le logo actuel</label>` : ""}
        <fieldset class="setup-modules"><legend>Modules activés</legend><p class="muted">L’annuaire permet aux comptes de l’association de consulter les noms et rôles, sans afficher leurs coordonnées.</p>${MODULES.map(([id,title]) => `<label class="module-choice"><input type="checkbox" name="module" value="${e(id)}" ${(id === "members" ? context.authority?.memberDirectoryEnabled === true : (state.organization.modules || DEFAULT_MODULES).includes(id)) ? "checked" : ""}><span>${e(title)}</span></label>`).join("")}</fieldset>
        <button>Enregistrer</button></form>
        <p class="muted">Domaine : <strong>${e(state.organization.domain || t("Non vérifié"))}</strong></p></article>
      <article class="card"><h2>Sauvegarde et partage</h2><p>Partagez le lien uniquement avec les personnes qui doivent accéder à cet espace. La sauvegarde contient une copie des données de gestion présentes sur cet appareil.</p><p>Importer une sauvegarde l’ouvre dans un nouvel espace. Vos données actuelles sont conservées.</p><div class="button-row"><button type="button" data-action="copy-link">Copier le lien privé</button><button type="button" class="secondary" data-action="export">Télécharger une sauvegarde</button><button type="button" class="secondary" data-action="import">Importer une sauvegarde</button><input id="import-file" type="file" accept="application/json,.json" hidden></div></article>
      ${verificationCard(context, true)}
      ${messagingSettings(context)}
      <details class="card"><summary>Réglages avancés du serveur</summary><form data-form="sync" class="form">
        <label>API comptes et consultations<input name="apiUrl" type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://verger.exemple.fr/api/v1" value="${e(context.apiUrl)}"></label>
        <label>Synchronisation WebSocket<input name="url" type="url" placeholder="wss://verger.exemple.fr/sync" value="${e(context.syncUrl)}"></label>
        <label>Jeton Sync<input name="token" type="password" autocomplete="off" value="${e(context.syncToken)}"></label>
        <label>URL publique du Verger <span class="muted">(pour partager des résultats)</span><input name="publicWebUrl" type="url" placeholder="https://verger.exemple.fr/" value="${e(context.publicWebUrl)}"></label>
        <button>Enregistrer le serveur</button>
      </form><p class="warning">Ces réglages sont destinés à la personne qui héberge le serveur.</p>
      <h2>État technique</h2><dl class="tech"><dt>Plateforme</dt><dd>${context.nativePlatform ? `Application ${e(context.platformName)}` : "Web / PWA"}</dd><dt>Document</dt><dd><code>${e(context.docUrl)}</code></dd><dt>Stockage</dt><dd>IndexedDB local</dd><dt>Conflits</dt><dd>Automerge CRDT</dd><dt>API</dt><dd>${context.apiUrl ? e(context.apiUrl) : t("Non configurée")}</dd><dt>Réseau</dt><dd>${context.syncUrl ? "Local + WebSocket" : t("Local uniquement")}</dd></dl></details>
    </div>`;
}
function messagingSettings(context) {
  const members = context.authority?.messagingMembers;
  const accountId = context.authority?.account?.id;
  return html `<article class="card"><h2>Accès à la messagerie</h2><p>Tous les comptes actifs peuvent rejoindre la discussion par défaut. Vous pouvez bloquer l’accès depuis Verger sans désactiver le compte.</p><p class="muted">Pour retirer une personne déjà membre du groupe chiffré, retirez-la aussi dans les membres du groupe SimpleX. Les messages déjà reçus ne peuvent pas être effacés à distance.</p><button class="secondary" type="button" data-action="refresh-messaging-members">Actualiser la liste</button>${Array.isArray(members) ? (members.length ? '<div class="stack">'+members.map(m=>`<div class="subcard"><p><strong>${e(m.displayName || m.email)}</strong> · ${e(m.email)}</p><p>${m.allowed ? t("Accès autorisé") : t("Accès bloqué")}</p>${m.id===accountId?"":`<form data-form="messaging-access" data-id="${e(m.id)}"><input type="hidden" name="allowed" value="${m.allowed?"false":"true"}"><button class="secondary">${m.allowed?t("Bloquer l’accès"):t("Rétablir l’accès")}</button></form>`}</div>`).join("")+'</div>' : localizeMarkup("<p>Aucun compte actif.</p>")) : localizeMarkup("<p class=\"muted\">Chargez les comptes pour modifier leurs accès.</p>")}</article>`;
}
function archivedRecords(map = {}) {
  return Object.values(map)
    .filter((item) => item?.archived)
    .sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")));
}

function archivedList(title, items, collection, label) {
  if (!items.length) return "";
  return `<details class="archive-box"><summary>${e(title)} (${items.length})</summary><ul class="clean-list">${items.map((item) => html `<li><strong>${e(label(item))}</strong><button type="button" class="text-button" data-action="archive-item" data-collection="${e(collection)}" data-id="${e(item.id)}" data-archived="false">Restaurer</button></li>`).join("")}</ul></details>`;
}

function actionEditor(action, state, manage) {
  const meeting = state.meetings?.[action.meetingId];
  let proposal = null;
  if (meeting && action.proposalId) proposal = meeting.proposals?.[action.proposalId];
  const context = [
    meeting?.title && txt `Réunion : ${meeting.title}`,
    proposal?.title && txt `Décision : ${proposal.title}`,
  ].filter(Boolean).join(" · ");
  return html `<article class="subcard"><div class="check-row"><input type="checkbox" ${action.done ? "checked" : ""} ${manage ? "" : "disabled"} data-toggle-action="${e(action.id)}" aria-label="Marquer ${e(action.text)} comme terminée"><div><strong class="${action.done ? "done" : ""}">${e(action.text)}</strong>${context ? `<span>${e(context)}</span>` : ""}</div></div>${manage ? html `<details><summary>Modifier</summary><form data-form="action-edit" data-id="${e(action.id)}" class="form"><label>Action<input name="text" required maxlength="1000" value="${e(action.text)}"></label><label>Responsable<input name="owner" maxlength="120" value="${e(action.owner || "")}"></label><label>Échéance<input name="due" type="date" value="${e(action.due || "")}"></label><div class="button-row"><button>Enregistrer</button><button type="button" class="secondary" data-action="archive-item" data-collection="actions" data-id="${e(action.id)}" data-archived="true">Archiver</button></div></form></details>` : ""}</article>`;
}

function consultationCard(item) {
  const responses = activeRecords(item.responses || {});
  return html `<article class="subcard"><div class="card-head"><div><h3>${e(item.title)}</h3><p>${e(item.question)}</p></div><span class="badge">${item.closed ? t("Clôturée") : t("Ouverte")}</span></div><h4>Réponses nominatives (${responses.length})</h4>${responses.length ? `<ul class="clean-list">${responses.map((response) => `<li><strong>${e(response.author)}</strong><span>${e(response.answer)}</span></li>`).join("")}</ul>` : empty(t("Aucune réponse."))}${item.closed ? "" : html `<form data-form="consultation-response" data-id="${e(item.id)}" class="form"><label>Votre nom<input name="author" required maxlength="120"></label><label>Réponse<textarea name="answer" required maxlength="4000" rows="3"></textarea></label><button>Répondre nominativement</button></form>`}<div class="button-row"><button type="button" class="secondary" data-action="toggle-consultation" data-id="${e(item.id)}" data-closed="${!item.closed}">${item.closed ? t("Rouvrir") : t("Clôturer")}</button><button type="button" class="secondary" data-action="archive-item" data-collection="consultations" data-id="${e(item.id)}" data-archived="true">Archiver</button></div></article>`;
}

function actionRow(action) {
  return html `<li class="check-row"><input type="checkbox" ${action.done ? "checked" : ""} data-toggle-action="${e(action.id)}" aria-label="Marquer ${e(action.text)} comme terminée"><div><strong class="${action.done ? "done" : ""}">${e(action.text)}</strong><span>${action.owner ? txt `Responsable : ${e(action.owner)}` : t("Sans responsable")}${action.due ? ` · ${formatDate(action.due)}` : ""}</span></div></li>`;
}

function chat(_state, context) {
  if (context.embeddedSimplex) {
    const presidence=context.authority?.account?.role==="administrator" && context.authority.account.organizationId===_state.organization?.id;
    return html `${heading(t("Discussion"), t("Les échanges restent dans cette application."))}
      <article class="card"><h2>Votre messagerie</h2><p>${presidence ? t("Créez ou retrouvez le groupe privé de l’association. Son invitation sera mise à disposition des comptes autorisés.") : t("Retrouvez la discussion de votre association. Aucun lien à saisir.")} La première utilisation nécessite un profil de messagerie chiffrée.</p>
      <button type="button" data-action="open-embedded-chat">${presidence ? t("Créer ou ouvrir le groupe") : t("Ouvrir la messagerie")}</button>
      <p class="muted">Les invitations sont gérées par les responsables. Chaque appareil rejoint son groupe de manière chiffrée.</p></article>`;
  }
  const link = context.simplexLink || "";
  return html `${heading(t("Discussion SimpleX"), t("Retrouver le groupe de votre association dans SimpleX."))}
    <article class="card"><h2>Échanger avec le groupe</h2>
      <p>Cette première passerelle ouvre SimpleX, où vous choisissez votre profil et confirmez la connexion. Les messages restent dans SimpleX ; ils ne sont pas intégrés à Verger à ce stade.</p>
      ${link ? html `<div class="button-row"><a class="button" href="${e(link)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Ouvrir l’invitation dans SimpleX</a><button type="button" class="secondary" data-action="copy-simplex-link">Copier le lien</button></div>` : localizeMarkup("<p class=\"empty\">Aucun groupe associé sur cet appareil. Demandez le lien d’invitation à une personne du groupe.</p>")}
      <p>SimpleX doit être installé pour discuter. Si plusieurs versions sont installées, choisissez celle que vous utilisez pour cette association. Aucun message ni relevé n’est envoyé automatiquement.</p>
    </article>
    <article class="card"><h2>${link ? t("Modifier le lien") : t("Associer un groupe")}</h2>
      <form data-form="simplex-settings" class="form"><label>Lien d’invitation SimpleX<input name="link" type="url" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="16384" placeholder="https://simplex.chat/…" value="${e(link)}" aria-describedby="simplex-storage"></label>
      <p id="simplex-storage" class="muted">Conservé uniquement sur cet appareil, pour cet espace Verger. Ce lien privé n’est ni synchronisé ni inclus dans les exports. Videz le champ puis enregistrez pour le retirer ; cela ne quitte pas le groupe SimpleX.</p><button>Enregistrer le lien</button></form>
    </article>`;
}

export const accountRoleLabels = {
  member: "Membre / bénévole",
  facilitator: "Bureau / fondateurs",
  reader: "Lecteur",
  administrator: "Présidence / coprésidence",
};

function messagingRegistryCard(context) {
  const registry=context.authority?.messagingRegistry;
  if (!registry) return "";
  const ready=registry.state==="ready";
  const stages={local_group_found:t("Groupe retrouvé sur l’appareil"),reading_link:t("Lecture du lien existant"),creating_link:t("Préparation du lien d’accès"),invalid_link:t("Format du lien non reconnu"),publishing:t("Enregistrement auprès du Verger"),link_unavailable:t("Lien indisponible sur l’appareil"),server_rejected:t("Enregistrement refusé par le serveur"),network_error:t("Connexion momentanément indisponible")};
  return html `<article class="card"><h2>Discussion commune</h2><p role="status">${ready ? t("Groupe enregistré : les comptes autorisés peuvent le rejoindre.") : registry.state==="reserved" ? t("Groupe réservé, rattachement au serveur en attente. Ne recréez pas la discussion.") : t("Aucun groupe enregistré.")}</p>${!ready&&registry.stage ? html `<p>Dernière étape : ${e(stages[registry.stage] || t("Synchronisation"))}</p>` : ""}${context.embeddedSimplex ? localizeMarkup("<button type=\"button\" data-action=\"open-embedded-chat\">Ouvrir / synchroniser la discussion</button>") : ""}<button type="button" class="secondary" data-action="refresh-accounts">Actualiser l’état</button></article>`;
}

function accountDirectory(state, context) {
  const account = context.authority?.account;
  if (account?.role !== "administrator" || account.needsPassword || account.organizationId !== state.organization?.id) return "";
  const accounts = context.authority?.associationAccounts;
  const invitations = context.authority?.associationInvitations || [];
  const status = context.authority?.accountsError;
  const cards = Array.isArray(accounts) ? accounts.map(member => {
    const linked = Object.values(state.members || {}).some(m => (member.memberId && m.id === member.memberId) || String(m.contact || "").trim().toLowerCase() === member.email.toLowerCase());
    const label = !member.active ? t("Compte désactivé") : member.needsPassword ? t("Activation en attente") : t("Compte actif");
    return `<div class="subcard"><p><strong>${e(member.displayName || member.email)}</strong>${member.displayName ? ` · ${e(member.email)}` : ""}</p><p>${label} · ${e(t(accountRoleLabels[member.role] || member.role))}</p>
      ${linked ? localizeMarkup("<p class=\"muted\">Une fiche correspondante existe sur cet appareil.</p>") : localizeMarkup("<p class=\"muted\">Compte inscrit au serveur, sans fiche locale.</p>")}
      ${member.id === account.id ? localizeMarkup("<p class=\"muted\">Votre compte</p>") : member.active ? html `<form data-form="account-role" data-id="${e(member.id)}" class="form"><label>Droits de connexion<select name="role">${Object.entries(accountRoleLabels).map(([role,label])=>`<option value="${e(role)}"${role===member.role?" selected":""}>${e(t(label))}</option>`).join("")}</select></label><button class="secondary">Enregistrer le rôle</button></form>
      <form data-form="account-resend" data-id="${e(member.id)}"><button class="secondary">Renvoyer les consignes de connexion</button></form>` : ""}
      ${member.id !== account.id ? html `<details><summary>Supprimer le compte</summary><form class="form" data-form="account-delete" data-id="${e(member.id)}"><p>Les sessions et codes seront supprimés. L’adresse sera réutilisable. Les fiches locales, consultations et discussion commune sont conservées. Si la personne a rejoint la discussion, retirez-la aussi du groupe pour révoquer cet accès.</p><label>Confirmez l’adresse e-mail<input name="confirmEmail" type="email" autocomplete="off" required placeholder="${e(member.email)}"></label><button class="secondary danger">Supprimer définitivement le compte</button></form></details>` : ""}</div>`;
  }).join("") : "";
  const pending = invitations.length ? html `<h3>Invitations en attente d’activation (${invitations.length})</h3><div class="stack">${invitations.map(inv=>html `<div class="subcard"><p><strong>${e(inv.email)}</strong> · ${e(t(accountRoleLabels[inv.role] || inv.role))}</p><p>Invitation en attente</p><form data-form="account-invitation-resend" data-id="${e(inv.id)}"><button class="secondary">Renvoyer l’invitation</button></form><details><summary>Annuler l’invitation</summary><form class="form" data-form="account-invitation-delete" data-id="${e(inv.id)}"><label>Confirmez l’adresse e-mail<input name="confirmEmail" type="email" autocomplete="off" required placeholder="${e(inv.email)}"></label><button class="secondary danger">Annuler définitivement l’invitation</button></form></details></div>`).join("")}</div>` : "";
  return html `<article class="card"><h2>Comptes de l’association${Array.isArray(accounts) ? ` (${accounts.length})` : ""}</h2><p>Gérez ici les accès à l’association. Les fiches d’adhérents se trouvent sous la liste.</p><button class="secondary" type="button" data-action="refresh-accounts">Actualiser les comptes</button>
    ${status ? `<p class="warning" role="alert">${e(status)}</p>` : ""}${invitationNotice(context.authority?.directoryInvitation)}
    ${Array.isArray(accounts) ? (accounts.length ? `<div class="stack">${cards}</div>` : localizeMarkup("<p>Aucun compte enregistré.</p>")) : localizeMarkup("<p class=\"muted\">Le registre du serveur est en cours de chargement. Si nécessaire, utilisez Actualiser les comptes.</p>")}${pending}</article>`;
}

function memberRoleOptions(current) {
  const values = Object.values(accountRoleLabels);
  if (!values.includes(current)) values.push(current);
  return values.map(value => `<option value="${e(value)}"${value === current ? " selected" : ""}>${e(t(value))}</option>`).join("");
}

function invitationNotice(invitation) {
  if (!invitation) return "";
  const status = invitation.kind === "recovery" ? (invitation.emailed ? t("E-mail d’activation envoyé") : t("Échec de l’envoi de l’e-mail d’activation. Réessayez.")) : invitation.kind === "active" ? (invitation.emailed ? t("Rappel de connexion envoyé") : t("Échec de l’envoi du rappel. Réessayez.")) : (invitation.emailed ? t("Invitation envoyée") : t("E-mail indisponible · code à transmettre"));
  return `<div class="invitation-code" role="status"><strong>${status} · ${e(invitation.email)}</strong>${invitation.token ? html `<code>${e(invitation.token)}</code><button type="button" class="secondary" data-action="copy-invitation-code" data-code="${e(invitation.token)}">Copier le code</button>` : ""}</div>`;
}

function accessNotice(context) {
  if (context.authority?.account?.role !== "administrator") return "";
  const count = context.authority?.accessRequests?.length;
  if (!count) return "";
  return html `<article class="card"><p>${count} ${t(count === 1 ? "demande d’accès en attente" : "demandes d’accès en attente")}</p><button type="button" data-action="open-view" data-view="admin" data-focus="admin-access-requests">Voir les demandes</button></article>`;
}

function profile(_state, { authority, activity, embeddedSimplex, canOpenAndroidNotifications }) {
  const account = authority.account;
  if (!account) return "";
  return html `${heading(t("Mon profil"), t("Personnalisez votre espace et vos identifiants."))}
    <article class="card"><p>${e(account.email)} · ${e(t(accountRoleLabels[account.role]))}</p>
      <form class="form" data-form="account-profile">
        <label>Nom affiché<input name="displayName" autocomplete="name" maxlength="120" required value="${e(account.displayName || "")}"></label>
        ${account.needsPassword ? "" : localizeMarkup("<label>Mot de passe actuel (pour le modifier)<input type=\"password\" name=\"currentPassword\" maxlength=\"1024\" autocomplete=\"current-password\"></label>")}
        <label>${account.needsPassword ? t("Choisissez un mot de passe pour les prochaines connexions") : t("Nouveau mot de passe (facultatif)")}<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="1024" ${account.needsPassword ? "required" : ""}></label>
        <button>Enregistrer mon profil</button>
      </form>
      ${authority.error ? `<p role="alert" class="warning">${e(authority.error)}</p>` : ""}
      <button type="button" class="secondary" data-action="account-logout">Se déconnecter / changer d’association</button>
    </article>
    ${activity ? html `<article class="card" id="profile-notifications" tabindex="-1">
      <h2>Notifications</h2>
      <p class="muted">Les nouvelles consultations et les demandes d’accès sont vérifiées quand Verger est ouvert ou au prochain retour dans l’application.</p>
      <form class="form" data-form="activity-preferences">
        <label class="module-choice"><input type="checkbox" name="consultations"${activity.consultations.enabled ? " checked" : ""}> Nouvelles consultations</label>
        ${account.role === "administrator" ? html `<label class="module-choice"><input type="checkbox" name="accessRequests"${activity.accessRequests.enabled ? " checked" : ""}> Nouvelles demandes d’accès</label>` : ""}
        <button>Enregistrer mes préférences</button>
      </form>
      <div class="button-row">
        ${(_state.organization?.modules || DEFAULT_MODULES).includes("consultations") ? localizeMarkup("<button class=\"secondary\" type=\"button\" data-action=\"open-view\" data-view=\"consultations\">Voir les consultations <span id=\"consultation-alert-count\"></span></button>") : ""}
        ${account.role === "administrator" ? localizeMarkup("<button class=\"secondary\" type=\"button\" data-action=\"open-view\" data-view=\"admin\" data-focus=\"admin-access-requests\">Voir les demandes <span id=\"access-alert-count\"></span></button>") : ""}
      </div>
      ${canOpenAndroidNotifications ? localizeMarkup("<div class=\"button-row\"><button type=\"button\" class=\"secondary\" data-action=\"android-notification-settings\" data-category=\"activity\">Autoriser les notifications dans Android</button><button type=\"button\" class=\"secondary\" data-action=\"android-notification-settings\" data-category=\"messages\">Notifications de nouveaux messages</button></div>") : embeddedSimplex ? localizeMarkup("<p class=\"muted\">Pour les nouveaux messages, activez les notifications de Verger Associations dans les réglages Android.</p>") : ""}
    </article>` : ""}
    <article class="card"><h2>Soutenir le développement</h2><p>Si l’application vous est utile, vous pouvez soutenir son développement avec une contribution libre et facultative.</p><p><a href="https://revolut.me/jasumino">☕ Offrir un café au développeur</a></p></article>`;
}


// Server-issued profile only; never infer a status from locally entered fields.
function verificationCard(context, editable) {
  const account = context.authority?.account;
  const organization = context.authority?.organization;
  if (!account?.active || !organization || organization.id !== account.organizationId) return "";
  const identity = organization.registry || {status:"unidentified"};
  const challenge = context.authority?.registryChallenge;
  const activeChallenge = challenge?.organizationId === organization.id && challenge?.accountId === account.id && Date.parse(challenge.expiresAt) > Date.now() ? challenge : null;
  const fresh = identity.status === "identified" && Date.parse(identity.checkedAt) + 90 * 86400000 > Date.now();
  return html `<article class="card"><h2>${t("Identité de l’organisation")}</h2>
    <p><strong>${t("Domaine :")}</strong> ${e(organization.domain || "—")} · ${t(organization.domainVerifiedAt ? "Domaine vérifié" : "Domaine non confirmé")}</p>
    <p><strong>${fresh ? t(identity.source === "FR_MANUAL_REVIEW" ? "Association identifiée — habilitation examinée" : "Association identifiée — site officiel confirmé") : t(identity.status === "expired" || identity.status === "identified" ? "Identification à renouveler" : "Nom déclaré — identité non authentifiée")}</strong></p>
    ${fresh ? html `<p>${e(identity.officialName)} · ${e(identity.identifier)} ${identity.siren ? html `· <a href="https://annuaire-entreprises.data.gouv.fr/entreprise/${e(identity.siren)}" target="_blank" rel="noopener noreferrer">${t("Voir le registre public")}</a>` : ""}</p>` : ""}
    <p class="muted">${t("Un nom, un numéro de registre ou un logo peuvent être copiés. L’identification exige la confirmation indépendante du site ou un contrôle humain du mandat. Elle ne confère aucun droit sur un espace existant.")}</p>
    ${editable && account.role === "administrator" && organization.domainVerifiedAt ? html `<p>${t("Facultatif : les collectifs informels et organisations non déclarées peuvent utiliser Verger sans identification officielle.")}</p>
      <p class="muted">${t("Le nom et le site doivent correspondre aux sources publiques. Si le registre ne fournit pas votre site, vous pouvez continuer sans identification officielle.")}</p>
      <form data-form="association-registry-start"><button class="secondary">${t(activeChallenge ? "Générer un nouveau code" : "Confirmer le rattachement officiel")}</button></form>
      ${activeChallenge ? html `<form class="form" data-form="association-registry">
        <label>${t("SIREN ou RNA (France)")}<input name="identifier" required maxlength="20" autocomplete="off" value="${e(identity.identifier || "")}"></label>
        <p>${t("Publiez le nouveau code sur le domaine déjà vérifié, par DNS TXT ou dans un fichier HTTPS. Ce code expire après une heure.")}</p>
        <p>DNS TXT : <code>${e(activeChallenge.dnsName)}</code></p><p><code>${e(activeChallenge.dnsValue)}</code></p>
        <p>HTTPS : <code>${e(activeChallenge.fileUrl)}</code></p><p><code>${e(activeChallenge.fileContents)}</code></p>
        <label>${t("Méthode de vérification")}<select name="method"><option value="dns">DNS TXT</option><option value="file">${t("Fichier HTTPS")}</option></select></label>
        <button>${t("Vérifier le registre et le domaine")}</button>
      </form>` : ""}
      ${identity.identifier ? html `<form data-form="association-registry-clear"><button class="secondary">${t("Retirer l’identification")}</button></form>` : ""}
       ${humanVerificationCard(context,organization)}` : ""}
  </article>`;
}


function humanVerificationCard(context,organization) {
  const mode=organization.identityReview;
  const review=mode?.review;
  if (!mode?.available || !context.trustedReviewServer) return "";
  const current=review && ["draft","pending"].includes(review.status);
  const statuses={approved:"Validation humaine approuvée",rejected:"Demande refusée",expired:"Demande expirée",cancelled:"Demande annulée"};
  return html `<section class="card"><h3>${t("Validation humaine facultative")}</h3>
    <p>${t("Cette vérification protège votre association contre les tentatives d’usurpation à partir de son nom, de son logo ou de numéros trouvés sur Internet. Elle est facultative : les collectifs non officiels peuvent utiliser Verger sans envoyer de document.")}</p>
    <p>${t("Si le site de votre association ne peut pas être confirmé par le registre, Le Potager du Web examine votre mandat et le confirme par un contact indépendant. Le dossier reste privé et ne donne aucun accès à un espace existant.")}</p>
    <p><strong>${t("Suppression automatique des justificatifs")}</strong> — ${t("Le PDF est chiffré et réservé au service de validation. Il est supprimé automatiquement du serveur après acceptation, refus ou annulation, ou au plus tard à l’expiration du délai de 30 jours. Seul le résultat de la vérification est conservé pour gérer le statut de l’association.")}</p>
    ${!current && review ? html `<p role="status">${t(statuses[review.status]||"")}</p>` : ""}
    ${!current ? html `<form class="form" data-form="identity-review-start"><label>${t("SIREN ou RNA (France)")}<input name="identifier" required maxlength="20" autocomplete="off"></label><button>${t("Créer un dossier de validation")}</button></form>` : ""}
    ${review?.status==="draft" && review.canUpload ? html `<p>${t("Joignez un extrait expurgé de la désignation du représentant ou une délégation signée et datée, avec le domaine, la personne autorisée à administrer Verger et le code unique du dossier. Un document public seul ne suffit pas.")}</p>
      <p>${t("Code du dossier :")} <code>${e(review.id)}</code></p>
      <form class="form" data-form="identity-review-upload"><input type="hidden" name="id" value="${e(review.id)}">
      <label>${t("Justificatif expurgé (PDF, 2 Mo maximum)")}<input type="file" name="document" required accept="application/pdf,.pdf"></label>
      <label class="check-row"><input type="checkbox" name="acknowledged" required>${t("Je fournis uniquement l’extrait nécessaire : ni pièce d’identité, ni liste de membres, ni coordonnées privées, ni données sensibles inutiles. Le document sera chiffré, accessible au seul service de validation et supprimé après décision ou après 30 jours.")}</label>
      <button>${t("Transmettre le justificatif")}</button></form>` : ""}
    ${review?.status==="draft" && !review.canUpload ? html `<p>${t("Le dossier est ouvert par un autre administrateur.")}</p>` : ""}
    ${review?.status==="pending" ? html `<p role="status">${t("Dossier en attente d’un contrôle humain. Aucun statut officiel avant validation.")}</p>` : ""}
    ${current ? html `<form data-form="identity-review-cancel"><input type="hidden" name="id" value="${e(review.id)}"><button class="secondary">${t("Annuler et supprimer le justificatif")}</button></form>` : ""}
  </section>`;
}
