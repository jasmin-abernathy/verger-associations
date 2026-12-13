import { t, html, txt, localizeMarkup, getLocale } from "./i18n.js";
import { escapeHtml as e } from "./helpers.js";

export const ENTRY_ROLES = Object.freeze([
  { key: "volunteer", title: t("Bénévoles"), detail: t("Se connecter ou demander à rejoindre l’association."), serverRole: "member" },
  { key: "founders", title: t("Bureau / fondateurs"), detail: t("Se connecter à l’espace des membres du bureau et fondateurs."), serverRole: "facilitator" },
  { key: "presidents", title: t("Présidence / coprésidence"), detail: t("Créer l’espace de l’association ou l’administrer."), serverRole: "administrator" },
]);
export function roleForAccount(account) {
  if (account?.role === "administrator") return "presidents";
  if (account?.role === "facilitator") return "founders";
  if (["member", "reader"].includes(account?.role)) return "volunteer";
  return "";
}
export function rememberSessionField(enabled, checked = false) {
  return enabled ? '<label class="check-row"><input type="checkbox" name="rememberSession" value="yes"'+(checked?' checked':'')+localizeMarkup("> <span>Rester connecté sur cet appareil (30 jours)</span></label>") : "";
}
export function renderRoleEntry(state, { apiUrl = "", error = "", loading = false, rememberSessionAvailable = false, restoringSession = false, canRetrySession = false } = {}) {
  const home = localizeMarkup("<button type=\"button\" class=\"secondary\" data-action=\"entry-home\">Retour aux accès</button>");
  const title = localizeMarkup("<header class=\"view-heading role-intro\"><p class=\"eyebrow\">Verger Associations</p><h1>Bienvenue dans votre association 🌱</h1><p>Choisissez votre accès. Les permissions dépendent de votre compte, et non du bouton sélectionné.</p></header>");
  if (restoringSession) return title + localizeMarkup("<article class=\"card\"><p role=\"status\">Vérification de votre session…</p></article>");
  const remember = rememberSessionField(rememberSessionAvailable,state.rememberSession);
  const retry = canRetrySession ? localizeMarkup("<button type=\"button\" class=\"secondary\" data-action=\"entry-restore-session\">Réessayer ma connexion</button>") : "";
  if (state.view === "choices") {
    return title + localizeMarkup("<section class=\"entry-choices\" aria-label=\"Choisir votre accès\">") +
      ENTRY_ROLES.map(role => '<button type="button" class="entry-choice" data-action="entry-role" data-role="'+e(role.key)+'"><strong>'+e(role.title)+'</strong><span>'+e(role.detail)+'</span></button>').join("") +
      '</section><div class="entry-actions">'+retry+localizeMarkup("<button type=\"button\" data-action=\"entry-accept\">J’ai reçu un code de connexion</button><button type=\"button\" class=\"secondary\" data-action=\"entry-recovery\">Mot de passe oublié / premier mot de passe</button></div>");
  }
  const selected = ENTRY_ROLES.find(r => r.key === state.role) || ENTRY_ROLES[0];
  const prefix = title + '<article class="card entry-form"><h2>'+e(({accept:t("Activer mon compte"),login:t("Connexion"),recovery:t("Récupérer mon accès"),request:t("Demander un accès")})[state.view] || selected.title)+'</h2>' +
    (error ? '<p role="alert" class="warning">'+e(error)+'</p>' : '') +
    (loading ? localizeMarkup("<p class=\"muted\" role=\"status\">Vérification en cours…</p>") : '');
  if (state.view === "presidents") {
    return prefix + localizeMarkup("<p>La présidence et la coprésidence gèrent le premier compte de l’association et les accès de l’équipe.</p><div class=\"entry-actions\"><button type=\"button\" data-action=\"entry-create\">Créer et vérifier l’association</button><button type=\"button\" class=\"secondary\" data-action=\"entry-login\">Se connecter à un espace existant</button><button type=\"button\" class=\"secondary\" data-action=\"entry-accept\">J’ai reçu un code de connexion</button><button type=\"button\" class=\"secondary\" data-action=\"entry-request\">Demander un accès à la présidence</button><button type=\"button\" class=\"secondary\" data-action=\"entry-recovery\">Mot de passe oublié / premier mot de passe</button>")+home+'</div></article>';
  }
  const known = Array.isArray(state.associations) ? state.associations.filter(org => org.domain) : [];
  const selectedDomain = state.domain || "";
  const newDomain = known.length && !known.some(org => org.domain === selectedDomain);
  const domainInput = localizeMarkup("<label>Nom de domaine de l’association<input name=\"newDomain\" required placeholder=\"association.fr\" autocapitalize=\"none\" spellcheck=\"false\" value=\"")+e(newDomain ? selectedDomain : "")+'"></label>';
  const domain = known.length
    ? localizeMarkup("<label>Association<select name=\"domain\" data-association-select>") + known.map(org =>
      '<option value="'+e(org.domain)+'"'+(org.domain===selectedDomain?' selected':'')+'>'+e(org.name ? org.name + ' — ' + org.domain : org.domain)+'</option>').join("") +
      '<option value="__new__"'+(newDomain?' selected':'')+localizeMarkup(">Autre association…</option></select></label>") + (newDomain ? domainInput : '')
    : localizeMarkup("<label>Nom de domaine de l’association<input name=\"domain\" required placeholder=\"association.fr\" autocapitalize=\"none\" spellcheck=\"false\" value=\"")+e(selectedDomain)+'"></label>';
  const domainWarning = html `<p class="muted">${t("Vérifiez le domaine auprès de l’association par un canal de confiance. Un nom ou un logo affiché ne suffit pas à prouver son identité.")}</p>`;
  if (state.view === "login") {
    return prefix + domainWarning + localizeMarkup("<p>Connectez-vous avec votre compte personnel. Vos droits sont déterminés par le serveur.</p><form data-form=\"entry-login\" class=\"form\">")+domain+
      localizeMarkup("<label>Adresse e-mail<input name=\"email\" type=\"email\" autocomplete=\"username\" maxlength=\"254\" value=\"")+e(state.email || '')+'" required></label>'+
      localizeMarkup("<label>Mot de passe<input name=\"password\" type=\"password\" autocomplete=\"current-password\" required></label>")+remember+localizeMarkup("<button>Se connecter</button>")+retry+localizeMarkup("<button type=\"button\" class=\"secondary\" data-action=\"entry-recovery\">Mot de passe oublié / premier mot de passe</button></form>")+
      localizeMarkup("<div class=\"entry-actions\"><button type=\"button\" class=\"secondary\" data-action=\"entry-accept\">J’ai un code d’invitation</button>")+
      localizeMarkup("<button type=\"button\" class=\"secondary\" data-action=\"entry-request\">Demander un accès</button>")+
      home+'</div></article>';
  }
  if (state.view === "recovery") {
    return prefix + (state.recoveryRequested
      ? localizeMarkup("<p role=\"status\">Si le compte existe, un code personnel est envoyé à son adresse e-mail. Vérifiez aussi les indésirables. Il expire après 30 minutes. En cas de renvoi, utilisez le dernier code reçu.</p><form data-form=\"entry-recovery-complete\" class=\"form\"><label>Code reçu par e-mail<input name=\"code\" autocomplete=\"one-time-code\" autocapitalize=\"none\" spellcheck=\"false\" maxlength=\"256\" required></label><label>Nouveau mot de passe (12 caractères minimum)<input name=\"password\" type=\"password\" autocomplete=\"new-password\" minlength=\"12\" maxlength=\"1024\" required></label><label>Confirmez votre mot de passe<input name=\"passwordConfirm\" type=\"password\" autocomplete=\"new-password\" minlength=\"12\" maxlength=\"1024\" required></label><button>Enregistrer le mot de passe</button></form><button type=\"button\" class=\"secondary\" data-action=\"entry-recovery\">Recevoir un nouveau code (après une minute)</button>")
      : localizeMarkup("<p>Vous avez oublié votre mot de passe ou votre compte a déjà été créé sans mot de passe ? Définissez-le directement par e-mail, sans passer par l’administration.</p><form data-form=\"entry-recovery-request\" class=\"form\">") + domain + localizeMarkup("<label>Adresse e-mail du compte<input name=\"email\" type=\"email\" autocomplete=\"email\" required maxlength=\"254\" value=\"")+e(state.email || '')+localizeMarkup("\"></label><button>Recevoir un code</button><button type=\"button\" class=\"secondary\" data-action=\"entry-recovery-code\">J’ai déjà reçu un code</button></form>")) +
      localizeMarkup("<div class=\"entry-actions\"><button type=\"button\" class=\"secondary\" data-action=\"entry-login\">Retour à la connexion</button></div></article>");
  }
  if (state.view === "request") {
    return prefix + domainWarning +
      (state.requestDone ? localizeMarkup("<p role=\"status\">Votre demande a été transmise si l’association dispose d’un espace actif. Après validation par la présidence, vous recevrez votre code personnel de connexion.</p>") :
      localizeMarkup("<p>La demande est destinée à la présidence de l’association. Elle ne crée pas de compte sans validation. Renseignez le domaine de l’association ou son code : un seul des deux suffit.</p><form data-form=\"entry-request\" class=\"form\"><label>Accès demandé<select name=\"requestRole\">")+ENTRY_ROLES.map(role=>'<option value="'+e(role.serverRole)+'"'+(role.key===state.role?' selected':'')+'>'+e(role.title)+'</option>').join("")+'</select></label>'+domain.replaceAll(" required", "")+ localizeMarkup("<label>Code de l’association (facultatif si le domaine est renseigné)<input name=\"joinCode\" maxlength=\"20\" autocapitalize=\"characters\" autocomplete=\"off\" spellcheck=\"false\" value=\"")+e(state.joinCode || '')+'"></label>'+
      localizeMarkup("<label>Votre adresse e-mail<input name=\"email\" type=\"email\" autocomplete=\"email\" required maxlength=\"254\" value=\"")+e(state.email || '')+'"></label>'+
      localizeMarkup("<label>Présentation (facultative)<textarea name=\"message\" rows=\"3\" maxlength=\"1000\" placeholder=\"Quelques mots pour les responsables\"></textarea></label><button>Envoyer ma demande</button></form>"))+
      localizeMarkup("<div class=\"entry-actions\"><button type=\"button\" class=\"secondary\" data-action=\"entry-login\">Déjà un compte ? Se connecter</button>")+home+'</div></article>';
  }
  if (state.view === "accept") {
    return prefix+localizeMarkup("<p>Saisissez le dernier code personnel reçu par e-mail et créez votre mot de passe. Il servira à toutes vos prochaines connexions. Un ancien code utilisé ou remplacé ne fonctionne plus.</p><form data-form=\"entry-accept\" class=\"form\"><label>Code de connexion<input name=\"token\" required autocomplete=\"one-time-code\" autocapitalize=\"none\" spellcheck=\"false\" maxlength=\"256\"></label><label>Mot de passe personnel (12 caractères minimum)<input name=\"password\" type=\"password\" required minlength=\"12\" maxlength=\"1024\" autocomplete=\"new-password\"></label><label>Confirmez votre mot de passe<input name=\"passwordConfirm\" type=\"password\" required minlength=\"12\" maxlength=\"1024\" autocomplete=\"new-password\"></label>")+remember+localizeMarkup("<button>Activer mon compte</button></form><div class=\"entry-actions\"><button type=\"button\" class=\"secondary\" data-action=\"entry-login\">Retour à la connexion</button><button type=\"button\" class=\"secondary\" data-action=\"entry-recovery\">Mot de passe oublié / premier mot de passe</button>")+home+'</div></article>';
  }
  return title;
}

