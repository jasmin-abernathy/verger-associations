import { t, html, txt, localizeMarkup, getLocale } from "./i18n.js";
import { connectGovernance, governanceForms, sharedGovernanceViews } from "./shared-governance.js";
import { createActivityAlerts } from "./activity-alerts.js";
import { readSimplexLink, saveSimplexLink } from "./simplex.js";
import { DEFAULT_MODULES, MODULES, renderSetupWizard } from "./setup.js";
import { renderRoleEntry, roleForAccount, ENTRY_ROLES } from "./role-entry.js";
import { applyAssociationPalette, DEFAULT_ASSOCIATION_COLOR, normalizeAssociationColor } from "./theme-palette.js";
import {
  addAction,
  addAgendaItem,
  addContribution,
  addEvent,
  addHelpPost,
  addMeeting,
  addMember,
  addProposal,
  addVolunteerNeed,
  exportPortableJson,
  recordDecision,
  setArchived,
  setHelpPostClosed,
  setWelcomeStep,
  updateAction,
  updateEvent,
  updateHelpPost,
  updateMember,
} from "./domain.js";
import { slug } from "./helpers.js";
import { addIdea, updateIdea, addResource, updateResource, setEventParticipant, setVolunteerParticipant, setVolunteerClosed, exportEventIcs } from "./community.js";
import { exportMeetingMarkdown, importAnyJson } from "./portability.js";
import {
  STORAGE_KEYS,
  activateAssociation,
  rememberAssociation,
  rememberedAssociations,
  changeDoc,
  currentDoc,
  handle,
  openImportedDocument,
  saveSyncSettings,
  syncToken,
  syncUrl,
} from "./repo.js";
import { accountRoleLabels, canConsultMembers, renderView } from "./views.js";
import {
  getApiBaseUrl,
  getPublicWebUrl,
  nativePlatform,
  embeddedSimplex,
  platformName,
  saveServerSettings,
} from "./platform.js";
import {
  beginDomainVerification,
  requestPasswordRecovery,
  completePasswordRecovery,
  updateOrganizationProfile,
  updateAssociationRegistry,
  identityReviewAction, trustedReviewServer,
  updateOrganizationLogo,
  updateAccountProfile,
  organizationByDomain,
  requestAssociationAccess,
  listAssociationAccessRequests,
  approveAssociationAccessRequest,
  rejectAssociationAccessRequest,
  completeDomainRegistration,
  acceptInvitation as acceptAccountInvitation,
  cancelPoll as cancelAuthorityPoll,
  closePoll as closeAuthorityPoll,
  createInvitation as createAccountInvitation,
  resendInvitation,
  listMessagingMembers,
  listAssociationAccounts,
  getOrganizationMemberCount,
  getMemberDirectory,
  updateMemberDirectory,
  getOrganizationTheme,
  updateOrganizationTheme,
  changeAssociationAccountRole,
  deleteAssociationAccount,
  deleteAssociationInvitation,
  setMessagingAccess,
  createPoll as createAuthorityPoll,
  getPoll as getAuthorityPoll,
  getPollResults,
  getPublicPollResults,
  getSession,
  canRememberNativeSession,
  nativeChatSessionToken,
  listPolls,
  login as loginAccount,
  logout as logoutAccount,
  savePollResponse,
  updatePoll as updateAuthorityPoll,
} from "./consultations-api.js";

const panels = [...document.querySelectorAll("[data-panel]")];
const navItems = [...document.querySelectorAll(".sidebar [data-view]")];
const headerName = document.getElementById("org-name-header");
const connectionState = document.getElementById("connection-state");
const installButton = document.getElementById("install-app");
const accessibleButton = document.getElementById("accessible-mode");
const backButton = document.getElementById("back-button");
const accessButton = document.getElementById("access-alert");
const toast = document.getElementById("toast");
const activityButton = document.getElementById("activity-alert");
const query = new URLSearchParams(location.search);
const publicPollId = query.get("publicPoll") || "";
let currentView = publicPollId ? "consultations" : "dashboard";
let sharedGovernance = { available:false, selected:false };
let moreTab = "";
let unreadContext = {token:"",organizationId:""};
let messagingUnreadCount = 0;
let restoringSession = !publicPollId && canRememberNativeSession();
const initialAssociation = currentDoc()?.organization || {};
const setup = {
  active: !publicPollId && initialAssociation.setupCompleted !== true,
  step: 0,
  name: initialAssociation.name === "Mon association" ? "" : (initialAssociation.name || ""),
  description: initialAssociation.description || "",
  domain: initialAssociation.domain || "",
  email: "",
  password: "",
  themeColor: initialAssociation.themeColor || "#315f3a",
  modules: initialAssociation.modules || [...DEFAULT_MODULES],
  challenge: null,
  method: "dns",
  logoDataUrl: /^data:image\/webp;base64,/.test(initialAssociation.logoDataUrl || "") ? initialAssociation.logoDataUrl : "",
};
rememberAssociation();
const entry = {view:initialAssociation.domainVerified ? "login" : "choices",role:"volunteer",domain:initialAssociation.domain || "",email:"",requestDone:false,associations:rememberedAssociations()};
function refreshRememberedAssociations() {
  rememberAssociation();
  entry.associations = rememberedAssociations();
  entry.domain = currentDoc()?.organization?.domain || entry.domain;
}
function selectedDomain(values) {
  return String(values.domain === "__new__" ? values.newDomain : values.domain || "").trim();
}
function resetAuthorityView() {
  Object.assign(authorityState, {polls:[],selectedPoll:null,results:null,organization:null,registryChallenge:null,themeColor:null,memberCount:null,memberDirectoryEnabled:null,memberDirectory:null,memberDirectoryError:false,memberInvitation:null,accountInvitation:null,accessRequests:[],accessApproval:null,messagingMembers:null,associationAccounts:null,associationInvitations:[],messagingRegistry:null,accountsError:"",directoryInvitation:null});
  pollRoute = "";
  moreTab = "";
}
function resetSharedGovernance() {
  const previous = sharedGovernance.connection;
  sharedGovernance = { available:false, selected:false };
  previous?.close();
}

function openSharedGovernance() {
  const previous = sharedGovernance.connection;
  const shared = { available:true, selected:true, connected:false, transport:sharedGovernance.transport };
  sharedGovernance = shared;
  previous?.close();
  shared.connection = connectGovernance({
    transport:shared.transport,
    onState(snapshot, acknowledged) {
      if (sharedGovernance !== shared) return;
      shared.connected = true;
      shared.snapshot = snapshot;
      if (!sharedGovernanceViews.includes(currentView)) return;
      if (acknowledged || !document.activeElement?.closest("form")) render();
    },
    onDisconnect(error) {
      if (sharedGovernance !== shared) return;
      shared.connected = false;
      shared.error = error;
      if (sharedGovernanceViews.includes(currentView)) render();
    },
  });
  render();
}

function inSharedGovernance() {
  return sharedGovernance.selected && sharedGovernanceViews.includes(currentView);
}

async function changeSharedGovernance(command, input) {
  const shared = sharedGovernance;
  try {
    await shared.connection.send(command, input, shared.renderedRevision);
    if (sharedGovernance === shared) showToast(t("Dossier partagé mis à jour"));
  } catch (error) {
    if (sharedGovernance === shared) showToast(error.message, true);
  }
}

async function enterAssociation(data) {
  if (!data.account || !data.organization || data.account.organizationId !== data.organization.id) throw new Error(t("Compte et association incohérents"));
  resetSharedGovernance();
  try { await activateAssociation(data.organization, render); }
  catch (error) { try { await logoutAccount(); } catch {} authorityState.account = null; throw error; }
  resetAuthorityView();
  authorityState.account = data.account;
  setup.active = false;
  entry.view = "inside";
  entry.role = roleForAccount(data.account);
  entry.email = data.account.email;
  refreshRememberedAssociations();
  currentView = data.account.needsPassword ? "profile" : "dashboard";
  await applyOrganizationProfile(data.organization);
  sharedGovernance.available = data.organization.sharedGovernance === true && !data.account.needsPassword;
  sharedGovernance.transport = data.organization.sharedGovernanceTransport;
  void refreshAssociationMemberCount();
  refreshRememberedAssociations();
  if (isAdministrator()) void refreshAssociationAccounts();
}
let pollRoute = "";
let installPrompt = null;
let toastTimer = null;
let authorityState = {
  loading: false,
  account: null,
  polls: [],
  selectedPoll: null,
  results: null,
  error: "",
  organization: null,
  themeColor: null,
  memberCount: null,
  memberDirectoryEnabled: null,
  memberDirectory: null,
  memberDirectoryError: false,
  memberInvitation: null,
  accountInvitation: null,
  accessRequests: [],
  accessApproval: null,
  inviteToken: "",
  publicMode: Boolean(publicPollId),
  publicResults: null,
};
let navigationScope;
let lastScreen;
let navigationDepth = 0;
let restoringNavigation = false;
let backPending = false;

function trackNavigation(screen) {
  const scope = authorityState.account?.id || (authorityState.publicMode ? "public" : "guest");
  if (scope !== navigationScope) {
    navigationScope = scope;
    navigationDepth = 0;
    history.replaceState({ verger: { scope, screen, depth: 0 } }, "");
  } else if (!restoringNavigation && JSON.stringify(screen) !== JSON.stringify(lastScreen)) {
    history.pushState({ verger: { scope, screen, depth: ++navigationDepth } }, "");
  }
  lastScreen = screen;
  backButton.hidden = navigationDepth < 1;
}

function navigateBack() {
  if (navigationDepth < 1) return false;
  if (!backPending) {
    backPending = true;
    history.back();
  }
  return true;
}

window.VergerBack = navigateBack;

// Called by the trusted Android activity when returning from embedded SimpleX.
// Reuse the current authenticated workspace and never reload or reset its data.
window.VergerReturnHome = () => {
  const account = authorityState.account;
  if (!embeddedSimplex || authorityState.publicMode || !account?.active ||
      account.needsPassword || !isCurrentAssociation(account, account.organizationId)) return false;
  currentView = "dashboard";
  render();
  checkAssociationAccounts();
  document.getElementById("content")?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  return true;
};
backButton.addEventListener("click", navigateBack);
window.addEventListener("popstate", (event) => {
  backPending = false;
  const previous = event.state?.verger;
  if (!previous || previous.scope !== navigationScope) {
    history.replaceState({ verger: { scope: navigationScope, screen: lastScreen, depth: 0 } }, "");
    navigationDepth = 0;
    backButton.hidden = true;
    return;
  }
  const screen = previous.screen;
  restoringNavigation = true;
  try {
    navigationDepth = previous.depth;
    currentView = screen.view;
    if (!authorityState.account) {
      entry.view = screen.entry;
      entry.role = screen.role;
      setup.active = screen.setupActive;
      setup.step = screen.step;
    }
    authorityState.error = "";
    if (pollRoute !== screen.poll) {
      pollRoute = screen.poll;
      authorityState.selectedPoll = null;
      authorityState.results = null;
    }
    render();
    if (["dashboard","admin","members","more","directory","settings"].includes(currentView)) checkAssociationAccounts();
    if (screen.poll && !authorityState.selectedPoll) void openAuthorityPoll(screen.poll);
  } finally {
    restoringNavigation = false;
  }
});

if (publicPollId) document.documentElement.dataset.publicPoll = "true";
document.documentElement.dataset.native = String(nativePlatform);
document.documentElement.dataset.platform = platformName;
if (nativePlatform) installButton.hidden = true;

async function prepareLogo(file) {
  if (!file) return "";
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) {
    throw new Error(t("Utilisez un logo PNG, JPEG ou WebP de 8 Mo maximum"));
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const side = 512;
    const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(t("Conversion du logo indisponible sur cet appareil"));
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const output = canvas.toDataURL("image/webp", .8);
    if (!output.startsWith("data:image/webp;base64,") || output.length > 320_000) {
      throw new Error(t("Logo trop volumineux après optimisation"));
    }
    return output;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function openExistingAssociationLogin(domain = setup.domain, email = setup.email, message = "") {
  setup.password = "";
  setup.challenge = null;
  entry.role = "presidents";
  entry.view = "login";
  entry.domain = String(domain || "").trim();
  entry.email = String(email || "").trim();
  authorityState.error = message;
  render();
}

async function handleSetupForm(form, type, values) {
  try {
    if (currentDoc()?.organization?.domainVerified) {
      throw new Error(t("Cet appareil est déjà lié à une association. Connectez-vous plutôt que de recréer un espace."));
    }
    if (type === "setup-identity") {
      setup.name = String(values.name || "").trim();
      if (!setup.name) throw new Error(t("Indiquez le nom de votre association"));
      setup.description = String(values.description || "").trim();
      setup.step = 1;
    }
    if (type === "setup-features") {
      setup.themeColor = String(values.themeColor || "#315f3a");
      const upload = form.querySelector('input[name="logo"]')?.files?.[0];
      if (upload) setup.logoDataUrl = await prepareLogo(upload);
      setup.modules = new FormData(form).getAll("module").filter(m => MODULES.some(([id]) => id === m));
      setup.step = 2;
    }
    if (type === "setup-owner") {
      setup.domain = String(values.domain || "").trim();
      setup.email = String(values.email || "").trim();
      setup.password = String(values.password || "");
      const serverUrl = String(values.apiUrl || "").trim();
      if (serverUrl) {
        const u = new URL(serverUrl);
        if (u.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(u.hostname)) {
          throw new Error(t("La vérification du domaine nécessite un serveur HTTPS"));
        }
        saveServerSettings({ apiUrl: serverUrl });
      }
      if (!getApiBaseUrl()) throw new Error(t("Serveur Verger non configuré : vérification DNS impossible"));
      setup.challenge = await beginDomainVerification(setup.domain);
      setup.step = 3;
      showToast(t("Code de vérification créé"));
    }
    if (type === "setup-verify") {
      if (!setup.challenge) throw new Error(t("Demandez à nouveau un code de vérification"));
      const data = await completeDomainRegistration({
        challengeId: setup.challenge.challengeId, dnsValue: setup.challenge.dnsValue, method: setup.method,
        name: setup.name, description: setup.description, domain: setup.challenge.domain,
        email: setup.email, password: setup.password, themeColor: setup.themeColor, modules: setup.modules,
      });
      changeDoc(doc => {
        doc.organization.id = data.organization.id;
        doc.organization.name = data.organization.name;
        doc.organization.description = data.organization.description;
        doc.organization.domain = data.organization.domain;
        doc.organization.domainVerified = true;
        doc.organization.setupCompleted = true;
        doc.organization.themeColor = data.organization.themeColor;
        if (setup.logoDataUrl) doc.organization.logoDataUrl = setup.logoDataUrl;
        doc.organization.modules = [...data.organization.modules];
      });
      if (setup.logoDataUrl) {
        try { await updateOrganizationLogo(setup.logoDataUrl, true); }
        catch { /* The next authenticated session retries publishing the local logo. */ }
      }
      setup.password = "";
      setup.challenge = null;
      setup.active = false;
      entry.view = "inside";
      authorityState.account = data.account;
      authorityState.themeColor = normalizeAssociationColor(data.organization.themeColor);
      authorityState.memberDirectoryEnabled = data.organization.memberDirectoryEnabled === true;
      refreshRememberedAssociations();
      currentView = "dashboard";
      showToast(t("Association créée et domaine vérifié ✓"));
      void loadAuthority();
    }
    render();
  } catch (error) {
    if (type === "setup-owner" && error?.status === 409) {
      openExistingAssociationLogin(setup.domain, setup.email, t("Ce domaine est déjà associé à un espace. Utilisez le mot de passe de votre compte existant."));
      return;
    }
    showToast(error?.message || t("Configuration impossible"), true);
    render();
  }
}

function showToast(message, isError = false) {
  clearTimeout(toastTimer);
  toast.textContent = t(String(message));
  toast.dataset.error = String(Boolean(isError));
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

function context() {
  return {
    syncUrl,
    syncToken,
    apiUrl: getApiBaseUrl(),
    publicWebUrl: getPublicWebUrl(),
    docUrl: handle.url,
    nativePlatform,
    platformName,
    embeddedSimplex,
    rememberSessionAvailable: canRememberNativeSession(),
    authority: authorityState,
    trustedReviewServer: trustedReviewServer(),
    themeColor: authorityState.themeColor,
    sharedGovernance,
    moreTab,
    activity: activityAlerts()?.state,
    canOpenAndroidNotifications: typeof window.VergerNative?.openNotificationSettings === "function",
    simplexLink: readSimplexLink(localStorage, handle.url),
    setupNeeded: currentDoc()?.organization?.setupCompleted !== true,
  };
}

function isAdministrator() {
  return authorityState.account?.role === "administrator" && !authorityState.account.needsPassword &&
    authorityState.account.organizationId === currentDoc()?.organization?.id;
}

function viewAllowed(view, state = currentDoc()) {
  if (authorityState.account?.needsPassword) return view === "profile";
  if (view === "admin") return isAdministrator();
  if (view === "directory") return canConsultMembers(state, authorityState);
  if (view === "profile") return Boolean(authorityState.account);
  if (["members", "welcome", "settings"].includes(view)) return isAdministrator();
  if (["dashboard", "more"].includes(view)) return true;
  return (state?.organization?.modules || DEFAULT_MODULES).includes(view);
}

function render() {
  const state = currentDoc();
  if (!state) return;
  if (authorityState.account?.needsPassword) currentView = "profile";
  const entryVisible = !authorityState.publicMode && !authorityState.account && entry.view !== "inside" && entry.view !== "create";
  const onboarding = !entryVisible && setup.active && !authorityState.publicMode;
  document.documentElement.dataset.entry = String(entryVisible);
  document.documentElement.dataset.setup = String(onboarding);
  const icon = document.querySelector(".brand img");
  const logoDataUrl = (onboarding && setup.logoDataUrl) || state.organization?.logoDataUrl || "";
  const hasLogo = !authorityState.publicMode && /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(logoDataUrl);
  if (icon) {
    icon.src = hasLogo ? logoDataUrl : "./icon.svg";
    icon.classList.toggle("association-logo", hasLogo);
  }
  renderAssociationPalette(onboarding);
  headerName.textContent = authorityState.publicMode ? t("Résultats publics") : (state.organization?.name || t("Mon association"));
  if (!onboarding && !viewAllowed(currentView, state)) currentView = "dashboard";
  if (inSharedGovernance() && sharedGovernance.connected) {
    sharedGovernance.renderedRevision = sharedGovernance.snapshot.revision;
  }
  for (const panel of panels) {
    const active = panel.dataset.panel === (entryVisible || onboarding ? "dashboard" : currentView);
    panel.hidden = !active;
    if (!active && (panel.dataset.panel === "directory" || sharedGovernanceViews.includes(panel.dataset.panel))) panel.replaceChildren();
    if (active) panel.innerHTML = entryVisible
      ? renderRoleEntry(entry,{apiUrl:getApiBaseUrl(),error:authorityState.error,loading:authorityState.loading,rememberSessionAvailable:canRememberNativeSession(),restoringSession,canRetrySession:Boolean(!authorityState.account && nativeChatSessionToken())})
      : onboarding ? renderSetupWizard(setup, getApiBaseUrl()) : renderView(currentView, state, context());
  }
  for (const item of navItems) {
    item.hidden = entryVisible || onboarding || ["members", "welcome", "settings"].includes(item.dataset.view) || !viewAllowed(item.dataset.view, state);
    const active = !item.hidden && item.dataset.view === currentView;
    item.classList.toggle("is-active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  trackNavigation({
    view: currentView,
    entry: authorityState.account ? "inside" : entry.view,
    role: authorityState.account ? "" : entry.role,
    setupActive: !authorityState.account && setup.active,
    step: onboarding ? setup.step : 0,
    poll: currentView === "consultations" ? pollRoute : "",
  });
  if (currentView === "consultations" && !pollRoute) activityAlerts()?.markSeen("consultations");
  if (currentView === "admin") activityAlerts()?.markSeen("accessRequests");
  renderActivityIndicator();
  renderAccessIndicator();
  syncMessagingIndicator();
  updateConnectionState();
}

function updateConnectionState() {
  const online = navigator.onLine;
  connectionState.dataset.state = "offline";
  connectionState.textContent = syncUrl
    ? (online ? t("Local · serveur configuré (état inconnu)") : t("Hors ligne · local"))
    : t("Local uniquement");
}

function formValues(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function mutate(action, successMessage) {
  try {
    changeDoc(action);
    showToast(successMessage);
  } catch (error) {
    console.error(error);
    showToast(error?.message || String(error), true);
  }
}

async function handleForm(form) {
  const type = form.dataset.form;
  const values = formValues(form);
  if (inSharedGovernance() && Object.hasOwn(governanceForms, type)) {
    await changeSharedGovernance(governanceForms[type], {
      ...values, ...form.dataset, form:type,
    });
    return;
  }
  if (type === "activity-preferences") {
    const alerts = activityAlerts();
    if (!alerts) return;
    alerts.toggle("consultations", values.consultations === "on");
    if (isAdministrator()) alerts.toggle("accessRequests", values.accessRequests === "on");
    void refreshActivityConsultations();
    if (isAdministrator()) checkAccessRequests();
    renderActivityIndicator();
    showToast(t("Préférences de notification enregistrées"));
    return;
  }
  if (type.startsWith("setup-")) {
    await handleSetupForm(form, type, values);
    return;
  }
  if (["member", "member-edit", "member-resend", "organization", "sync", "modules", "association-theme", "account-invite", "association-registry", "association-registry-clear", "association-registry-start"].includes(type) && !isAdministrator()) {
    showToast(t("Fonction réservée aux administrateurs"), true);
    return;
  }
  if (type.startsWith("identity-review-")) {
    if (!isAdministrator()) return;
    const account=authorityState.account,button=form.querySelector("button");
    if (button) button.disabled=true;
    try {
      const action=type.slice("identity-review-".length);
      let payload={identifier:values.identifier,id:values.id};
      if (action==="upload") {
        const file=values.document;
        if (!(file instanceof File) || !file.size || file.size>2*1024*1024) throw new Error(t("Choisissez un PDF de 2 Mo maximum."));
        if (values.acknowledged!=="on") throw new Error(t("Confirmez les consignes de confidentialité."));
        const bytes=new Uint8Array(await file.arrayBuffer());let data="";
        for(let i=0;i<bytes.length;i+=8192)data+=String.fromCharCode(...bytes.subarray(i,i+8192));
        payload={id:values.id,acknowledged:true,document:btoa(data)};
        bytes.fill(0);data="";
      }
      if (!isCurrentAssociation(account,account.organizationId))return;
      const result=await identityReviewAction(action,payload);
      if (!isCurrentAssociation(account,account.organizationId))return;
      authorityState.organization={...authorityState.organization,identityReview:{available:true,review:result.review||null}};
      form.reset();render();
      showToast(t(action==="upload"?"Justificatif transmis pour validation.":action==="cancel"?"Demande annulée.":"Dossier de validation créé."));
    } catch(error) {showToast(authorityMessage(error),true);}
    finally {if(button)button.disabled=false;}
    return;
  }
  if (["account-role","account-resend","account-invitation-resend","account-delete","account-invitation-delete"].includes(type)) {
    if (!isAdministrator()) return;
    const actorId = authorityState.account.id;
    const orgId = authorityState.account.organizationId;
    const isInvitation = type.startsWith("account-invitation-");
    const isDeletion = type.endsWith("-delete");
    const list = isInvitation ? authorityState.associationInvitations : authorityState.associationAccounts;
    const target = list?.find(item=>item.id===form.dataset.id);
    if (!target || target.id === actorId || (!isDeletion && target.active === false)) return;
    const submit = form.querySelector("button");
    if (submit.disabled) return;
    if (type === "account-role") {
      if (!Object.hasOwn(accountRoleLabels,values.role)) return;
      if (target.role === values.role) { showToast(t("Ce rôle est déjà attribué.")); return; }
      if (!confirm(t("Modifier les droits de ")+target.email+" : "+t(accountRoleLabels[values.role])+" ? "+(values.role==="administrator"?t("Cette personne aura accès à toute l’administration. "):"")+t("Elle devra se reconnecter."))) return;
    } else if (isDeletion) {
      const confirmedEmail = String(values.confirmEmail || "").trim().toLowerCase();
      if (confirmedEmail !== target.email.toLowerCase()) {
        showToast(t("Adresse de confirmation incorrecte."),true);
        return;
      }
    } else if (!confirm("Envoyer un e-mail à "+target.email+" ?")) return;
    submit.disabled = true;
    try {
      if (type === "account-role") {
        await changeAssociationAccountRole(target.id,values.role,values.role==="administrator");
      } else if (isDeletion) {
        if (isInvitation) await deleteAssociationInvitation(target.id,target.email);
        else await deleteAssociationAccount(target.id,target.email);
        if (!isAdministrator() || authorityState.account.id!==actorId || authorityState.account.organizationId!==orgId) return;
        authorityState.directoryInvitation=null;
        if (isInvitation) authorityState.associationInvitations=authorityState.associationInvitations.filter(item=>item.id!==target.id);
        else authorityState.associationAccounts=authorityState.associationAccounts.filter(item=>item.id!==target.id);
        showToast(isInvitation ? t("Invitation annulée. Les anciens codes ne sont plus utilisables.") : t("Compte supprimé. L’adresse e-mail est de nouveau disponible."));
        void refreshAccessRequests();
      } else {
        const data = await resendInvitation({email:target.email,role:target.role,memberId:target.memberId});
        if (!isAdministrator() || authorityState.account.id!==actorId || authorityState.account.organizationId!==orgId) return;
        authorityState.directoryInvitation={...data,email:target.email};
        showToast(data.emailed ? t("E-mail transmis") : t("Échec de l’envoi. Utilisez le code si disponible."),!data.emailed);
      }
      if (!isAdministrator() || authorityState.account.id!==actorId || authorityState.account.organizationId!==orgId) return;
      await refreshAssociationAccounts();
      if (type === "account-role") showToast(t("Droits de connexion modifiés. Le membre doit se reconnecter."));
      render();
    } catch (error) { showToast(authorityMessage(error),true); }
    finally { submit.disabled=false; }
    return;
  }
  if (type === "messaging-access") {
    if (!isAdministrator()) return;
    const allowed = values.allowed === "true";
    if (!allowed && !confirm(t("Bloquer l’accès à la messagerie depuis Verger ? Si cette personne a déjà rejoint le groupe, retirez-la également dans SimpleX."))) return;
    const orgId = currentDoc().organization.id;
    try {
      await setMessagingAccess(form.dataset.id, allowed);
      if (currentDoc()?.organization?.id !== orgId || !isAdministrator()) return;
      await refreshMessagingMembers();
      showToast(allowed ? t("Accès rétabli") : t("Accès depuis Verger bloqué"));
    } catch (error) { showToast(authorityMessage(error), true); }
    return;
  }
  if (type === "member-resend") {
    const member = currentDoc()?.members?.[form.dataset.id];
    if (!member || member.archived) return;
    const email = String(member.contact || "").trim().toLowerCase();
    const role = Object.keys(accountRoleLabels).find(key=>accountRoleLabels[key] === member.role) || "member";
    if (!confirm("Renvoyer un e-mail à " + email + " ? Les droits d’un compte existant ne seront pas modifiés.")) return;
    const button = form.querySelector("button");
    if (button.disabled) return;
    button.disabled = true;
    const orgId = currentDoc().organization.id;
    try {
      const data = await resendInvitation({email,role,memberId:member.id});
      if (!isAdministrator() || currentDoc()?.organization?.id !== orgId) return;
      authorityState.memberInvitation = {...data,email};
      showToast(data.emailed ? t("E-mail transmis au serveur d’envoi") : t("Échec de l’envoi. Réessayez ou utilisez le code si disponible."), !data.emailed);
      render();
    } catch (error) {
      showToast(authorityMessage(error), true);
    } finally { button.disabled = false; }
    return;
  }
  if (type === "member") {
    const submit = form.querySelector("button");
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const name = String(values.name || "").trim();
      const email = String(values.email || "").trim().toLowerCase();
      if (!name || !Object.hasOwn(accountRoleLabels, values.role)) throw new Error(t("Indiquez un nom et un rôle."));
      const orgId = currentDoc().organization.id;
      const existing = Object.values(currentDoc().members || {}).find(member =>
        !member.archived && String(member.contact || "").trim().toLowerCase() === email);
      const id = existing?.id || "member-" + crypto.randomUUID();
      const data = await createAccountInvitation({ email, role: values.role, memberId: id });
      if (!isAdministrator() || currentDoc().organization.id !== orgId) return;
      mutate((doc) => {
        const member = { name, role: accountRoleLabels[values.role], contact: email };
        if (existing) updateMember(doc, id, member);
        else addMember(doc, { ...member, id });
      }, data.emailed ? t("Membre invité par e-mail") : t("Membre ajouté. Copiez le code pour le lui transmettre."));
      authorityState.memberInvitation = { ...data, email };
      void refreshAssociationAccounts();
      render();
    } catch (error) {
      showToast(authorityMessage(error), true);
    } finally {
      submit.disabled = false;
    }
    return;
  }
  const meetingId = form.dataset.meetingId || values.meetingId || "";
  const proposalId = form.dataset.proposalId || values.proposalId || "";

  if (["account-profile","entry-login","entry-recovery-request","entry-recovery-complete","entry-request","entry-accept","access-approve","access-reject","account-login","account-accept-invite","account-invite","poll-create","poll-edit","poll-response","poll-cancel"].includes(type)) {
    await handleAuthorityForm(form, type, values);
    return;
  }

  if (type === "simplex-settings") {
    try {
      saveSimplexLink(localStorage, handle.url, values.link);
      showToast(values.link.trim() ? t("Lien SimpleX enregistré sur cet appareil") : t("Lien SimpleX retiré"));
      render();
    } catch (error) { showToast(error.message, true); }
    return;
  }

  switch (type) {
    case "member-edit":
      mutate((doc) => updateMember(doc, form.dataset.id, values), t("Membre mis à jour"));
      break;
    case "meeting":
      mutate((doc) => addMeeting(doc, values), t("Réunion créée"));
      break;
    case "agenda":
      mutate((doc) => addAgendaItem(doc, meetingId, values.text), t("Point ajouté"));
      break;
    case "proposal":
      mutate((doc) => addProposal(doc, meetingId, values), t("Proposition ajoutée"));
      break;
    case "contribution":
      mutate((doc) => addContribution(doc, meetingId, proposalId, values), t("Contribution ajoutée"));
      break;
    case "decision":
      mutate((doc) => recordDecision(doc, meetingId, proposalId, values), t("Décision mise à jour"));
      break;
    case "action":
      mutate((doc) => addAction(doc, { ...values, meetingId, proposalId }), t("Action ajoutée"));
      break;
    case "action-edit":
      mutate((doc) => updateAction(doc, form.dataset.id, values), t("Action mise à jour"));
      break;
    case "event":
      mutate((doc) => addEvent(doc, values), t("Événement créé"));
      break;
    case "event-edit":
      mutate((doc) => updateEvent(doc, form.dataset.id, values), t("Événement mis à jour"));
      break;
    case "volunteer":
      mutate((doc) => addVolunteerNeed(doc, values), t("Besoin bénévole ajouté"));
      break;
    case "help":
      mutate((doc) => addHelpPost(doc, values), t("Annonce ajoutée"));
      break;
    case "help-edit":
      mutate((doc) => updateHelpPost(doc, form.dataset.id, values), t("Annonce mise à jour"));
      break;
    case "idea":
      mutate((doc) => addIdea(doc, values), t("Idée ajoutée"));
      break;
    case "idea-edit":
      mutate((doc) => updateIdea(doc, form.dataset.id, values), t("Idée mise à jour"));
      break;
    case "resource":
      mutate((doc) => addResource(doc, values), t("Ressource ajoutée"));
      break;
    case "resource-edit":
      mutate((doc) => updateResource(doc, form.dataset.id, values), t("Ressource mise à jour"));
      break;
    case "association-registry-start":
    case "association-registry":
    case "association-registry-clear": {
      const account = authorityState.account;
      const button = form.querySelector("button");
      if (button) button.disabled = true;
      try {
        if (type === "association-registry-start") {
          const {challenge} = await updateAssociationRegistry({start:true});
          if (!isCurrentAssociation(account, account.organizationId)) return;
          authorityState.registryChallenge = {...challenge,organizationId:account.organizationId,accountId:account.id};
          render();
          return;
        }
        const challenge = authorityState.registryChallenge;
        if (type === "association-registry" && (!challenge || challenge.organizationId !== account.organizationId || challenge.accountId !== account.id))
          throw new Error(t("Générez d’abord un nouveau code."));
        const {organization} = await updateAssociationRegistry(type === "association-registry-clear" ? {clear:true} : {identifier:values.identifier,method:values.method,challengeId:challenge.challengeId,dnsValue:challenge.dnsValue});
        if (!isCurrentAssociation(account, organization.id)) return;
        authorityState.registryChallenge = null;
        authorityState.organization = organization;
        render();
        showToast(t(type === "association-registry-clear" ? "Identification retirée." : "Association identifiée — site officiel confirmé."));
      } catch (error) { showToast(authorityMessage(error), true); }
      finally { if (button) button.disabled = false; }
      return;
    }
    case "organization": {
      let organization;
      try { ({ organization } = await updateOrganizationProfile(values)); }
      catch (error) { showToast(authorityMessage(error), true); return; }
      if (organization.id !== currentDoc()?.organization?.id) return;
      authorityState.organization = organization;
      mutate(doc => {
        doc.organization.name = organization.name;
        doc.organization.description = organization.description;
      }, t("Association mise à jour"));
      break;
    }
    case "association-theme": {
      await saveAssociationTheme(form, values.themeColor);
      return;
    }
    case "modules": {
      const account = authorityState.account;
      const modules = new FormData(form).getAll("module").filter(m => MODULES.some(([id]) => id === m));
      let logoDataUrl = "";
      try {
        const file = form.querySelector('input[name="logo"]')?.files?.[0];
        if (file) logoDataUrl = await prepareLogo(file);
        if (file || values.removeLogo) {
          const result = await updateOrganizationLogo(file ? logoDataUrl : "");
          if (!isAdministrator() || result.organization.id !== currentDoc()?.organization?.id) return;
          authorityState.organization = result.organization;
        }
        if (!isCurrentAssociation(account, account.organizationId)) return;
        if ((authorityState.memberDirectoryEnabled === true) !== modules.includes("members")) await saveMemberDirectory(account, modules.includes("members"));
        if (!isCurrentAssociation(account, account.organizationId)) return;
      } catch (error) {
        showToast(error.message, true);
        return;
      }
      mutate((doc) => {
        doc.organization.modules = modules;
        if (logoDataUrl) doc.organization.logoDataUrl = logoDataUrl;
        else if (values.removeLogo) delete doc.organization.logoDataUrl;
      }, t("Personnalisation enregistrée"));
      break;
    }
    case "sync":
      saveServerSettings({ apiUrl: values.apiUrl, publicWebUrl: values.publicWebUrl });
      saveSyncSettings(values.url, values.token);
      showToast(t("Serveur enregistré · recharge de l’application"));
      setTimeout(() => location.reload(), 300);
      return;
    default:
      return;
  }

  form.reset();
  render();
}

function toggleAgenda(input) {
  const meetingId = input.dataset.meetingId;
  const itemId = input.dataset.toggleAgenda;
  if (inSharedGovernance()) {
    const done = input.checked;
    input.checked = !done;
    void changeSharedGovernance("agenda.complete", { meetingId, id:itemId, done });
    return;
  }
  mutate((doc) => {
    const item = doc.meetings?.[meetingId]?.agenda?.[itemId];
    if (!item) throw new Error(t("Point d’ordre du jour introuvable"));
    item.done = input.checked;
    item.updatedAt = new Date().toISOString();
  }, t("Ordre du jour mis à jour"));
}

function toggleAction(input) {
  const id = input.dataset.toggleAction;
  if (inSharedGovernance()) {
    const done = input.checked;
    input.checked = !done;
    void changeSharedGovernance("action.complete", { id, done });
    return;
  }
  mutate((doc) => {
    const action = doc.actions?.[id];
    if (!action) throw new Error(t("Action introuvable"));
    action.done = input.checked;
    action.updatedAt = new Date().toISOString();
  }, t("Action mise à jour"));
}

function toggleVolunteer(button) {
  mutate((doc) => setVolunteerClosed(doc, button.dataset.id, button.dataset.closed === "true"), t("Besoin mis à jour"));
}

function updateParticipants(kind, id, memberId, attending) {
  if (!memberId) return;
  mutate((doc) => {
    if (kind === "event") setEventParticipant(doc, id, memberId, attending);
    else setVolunteerParticipant(doc, id, memberId, attending);
  }, attending ? t("Membre inscrit") : t("Inscription retirée"));
  render();
}

function exportCalendarEvent(id) {
  try {
    const event = currentDoc().events?.[id];
    if (!event) throw new Error(t("Événement introuvable"));
    const ics = exportEventIcs(event);
    saveDownloadedText(slug(event.title) + ".ics", "text/calendar", ics);
  } catch (error) { showToast(error?.message || t("Export impossible"), true); }
}

function toggleWelcome(input) {
  if (!isAdministrator()) return;
  mutate((doc) => setWelcomeStep(doc, input.dataset.memberId, input.dataset.welcomeStep, input.checked), t("Accueil mis à jour"));
}

function toggleHelp(button) {
  mutate((doc) => setHelpPostClosed(doc, button.dataset.id, button.dataset.closed === "true"), t("Annonce mise à jour"));
}

function archiveItem(button) {
  if (inSharedGovernance() && ["meetings", "actions"].includes(button.dataset.collection)) {
    const command = button.dataset.collection === "meetings" ? "meeting.archive" : "action.archive";
    void changeSharedGovernance(command, { id:button.dataset.id, archived:button.dataset.archived === "true" });
    return;
  }
  if (button.dataset.collection === "members" && !isAdministrator()) return;
  mutate(
    (doc) => setArchived(doc, button.dataset.collection, button.dataset.id, button.dataset.archived === "true"),
    button.dataset.archived === "true" ? t("Élément archivé") : t("Élément restauré"),
  );
}

async function loadAuthority() {
  authorityState.loading = true;
  authorityState.error = "";
  render();
  try {
    if (authorityState.publicMode) {
      const data = await getPublicPollResults(publicPollId);
      authorityState.publicResults = data.results;
      return;
    }
    const session = await getSession();
    if (session.account) await enterAssociation(session);
    else authorityState.account = null;
    if (authorityState.account) {
      await refreshAccessRequests();
      const data = await listPolls();
      authorityState.polls = data.polls || [];
      observeActivity("consultations", authorityState.polls);
    } else {
      authorityState.polls = [];
      authorityState.accessRequests = [];
      authorityState.selectedPoll = null;
      authorityState.results = null;
    }
  } catch (error) {
    authorityState.error = authorityMessage(error);
  } finally {
    restoringSession = false;
    authorityState.loading = false;
    render();
  }
}

async function refreshAssociationAccounts() {
  if (!isAdministrator()) return;
  const actorId=authorityState.account.id;
  const organizationId=authorityState.account.organizationId;
  try {
    const data=await listAssociationAccounts();
    if (!isAdministrator() || authorityState.account.id!==actorId || authorityState.account.organizationId!==organizationId) return;
    const changed=Boolean(authorityState.accountsError) || JSON.stringify(data.accounts)!==JSON.stringify(authorityState.associationAccounts) || JSON.stringify(data.invitations)!==JSON.stringify(authorityState.associationInvitations) || JSON.stringify(data.messaging)!==JSON.stringify(authorityState.messagingRegistry);
    authorityState.associationAccounts=data.accounts || [];
    authorityState.associationInvitations=data.invitations || [];
    authorityState.messagingRegistry=data.messaging || null;
    authorityState.accountsError="";
    if (changed && ["admin","members"].includes(currentView)) render();
  } catch(error) {
    if (!isAdministrator() || authorityState.account.id!==actorId || authorityState.account.organizationId!==organizationId) return;
    authorityState.accountsError="Impossible d’actualiser les comptes : "+authorityMessage(error);
    if (["admin","members"].includes(currentView)) render();
  }
}
// The aggregate is available to every signed-in role. Keep it separate from
// the private account list and discard responses after a session change.
let memberCountRequest = null;
async function refreshAssociationMemberCount() {
  const account = authorityState.account;
  if (!account?.active || account.needsPassword || account.organizationId !== currentDoc()?.organization?.id) return;
  const token = nativeChatSessionToken();
  if (memberCountRequest?.account === account && memberCountRequest.token === token) return;
  const pending = {account, token};
  memberCountRequest = pending;
  try {
    const data = await getOrganizationMemberCount();
    if (memberCountRequest !== pending || authorityState.account !== account ||
        token !== nativeChatSessionToken() || data.organizationId !== currentDoc()?.organization?.id) return;
    if (!Number.isSafeInteger(data.memberCount) || data.memberCount < 0) return;
    if (authorityState.memberCount !== data.memberCount) {
      authorityState.memberCount = data.memberCount;
      if (currentView === "dashboard") render();
    }
  } catch { /* Retain the last confirmed count during temporary offline periods. */ }
  finally { if (memberCountRequest === pending) memberCountRequest = null; }
}
function currentAssociationColor() {
  const account = authorityState.account;
  return account?.organizationId === currentDoc()?.organization?.id
    ? authorityState.themeColor ?? DEFAULT_ASSOCIATION_COLOR
    : DEFAULT_ASSOCIATION_COLOR;
}

function renderAssociationPalette(onboarding = setup.active && entry.view === "create") {
  const root = document.documentElement;
  const dark = root.dataset.accessible !== "true" && (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false);
  const palette = applyAssociationPalette(root, onboarding ? setup.themeColor : currentAssociationColor(), dark);
  window.VergerNative?.setAssociationTheme?.(palette["--green"], palette["--button-text"]);
}

let themeRequest = null;
let themeSave = null;

function isCurrentAssociation(account, organizationId) {
  return authorityState.account === account &&
    organizationId === account.organizationId && organizationId === currentDoc()?.organization?.id;
}

async function refreshAssociationTheme() {
  const account = authorityState.account;
  if (!account?.active || !navigator.onLine || themeSave === account || themeRequest?.account === account) return;
  const pending = { account };
  themeRequest = pending;
  try {
    const { organizationId, themeColor } = await getOrganizationTheme();
    if (themeRequest !== pending || !isCurrentAssociation(account, organizationId)) return;
    const color = normalizeAssociationColor(themeColor);
    if (color === authorityState.themeColor) return;
    authorityState.themeColor = color;
    renderAssociationPalette();
    const picker = document.querySelector('[data-form="association-theme"] input[name="themeColor"]');
    if (picker && color && picker.value === picker.defaultValue) {
      picker.defaultValue = color;
      picker.value = color;
    }
  } catch { /* Keep the last confirmed color during temporary connection failures. */ }
  finally { if (themeRequest === pending) themeRequest = null; }
}

async function saveAssociationTheme(form, color) {
  const account = authorityState.account;
  if (themeSave === account) return;
  themeRequest = null;
  themeSave = account;
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const { organizationId, themeColor } = await updateOrganizationTheme(color);
    if (!isCurrentAssociation(account, organizationId)) return;
    authorityState.themeColor = normalizeAssociationColor(themeColor);
    const picker = form.elements.themeColor;
    picker.defaultValue = currentAssociationColor();
    renderAssociationPalette();
    if (currentDoc()?.organization?.themeColor !== picker.defaultValue) {
      try { changeDoc(doc => { doc.organization.themeColor = picker.defaultValue; }); }
      catch { /* The server has already saved the color. */ }
    }
    showToast(t("Couleur enregistrée pour toute l’association"));
  } catch (error) {
    if (authorityState.account === account) showToast(authorityMessage(error), true);
  } finally {
    if (themeSave === account) themeSave = null;
    submit.disabled = false;
  }
}

let directoryRequest = null;
let directorySave = null;

async function refreshMemberDirectory() {
  const account = authorityState.account;
  if (!account?.active || account.needsPassword || !isCurrentAssociation(account, account.organizationId) || directorySave === account) return;
  const includeMembers = currentView === "directory";
  if (directoryRequest?.account === account && (directoryRequest.includeMembers || !includeMembers)) return;
  const pending = {account, includeMembers};
  directoryRequest = pending;
  try {
    const data = await getMemberDirectory(includeMembers);
    if (directoryRequest !== pending || !isCurrentAssociation(account, data.organizationId)) return;
    if (typeof data.enabled !== "boolean") throw new Error(t("État invalide"));
    const enabledChanged = authorityState.memberDirectoryEnabled !== data.enabled;
    const members = data.enabled && includeMembers && currentView === "directory" && Array.isArray(data.members) ? data.members : null;
    const membersChanged = JSON.stringify(authorityState.memberDirectory) !== JSON.stringify(members);
    const hadError = authorityState.memberDirectoryError;
    authorityState.memberDirectoryEnabled = data.enabled;
    authorityState.memberDirectory = members;
    authorityState.memberDirectoryError = false;
    if (currentView === "settings" && enabledChanged) {
      const field = document.querySelector('[data-form="modules"] input[name="module"][value="members"]');
      if (field && field.checked === field.defaultChecked) field.checked = field.defaultChecked = data.enabled;
    }
    if ((currentView === "more" && enabledChanged) || (currentView === "directory" && (enabledChanged || membersChanged || hadError))) render();
  } catch {
    if (directoryRequest !== pending || !isCurrentAssociation(account, account.organizationId)) return;
    const changed = !authorityState.memberDirectoryError || authorityState.memberDirectory !== null;
    authorityState.memberDirectory = null;
    authorityState.memberDirectoryError = true;
    if (changed && currentView === "directory") render();
  } finally { if (directoryRequest === pending) directoryRequest = null; }
}

async function saveMemberDirectory(account, enabled) {
  directoryRequest = null;
  directorySave = account;
  try {
    const data = await updateMemberDirectory(enabled);
    if (!isCurrentAssociation(account, data.organizationId)) return;
    authorityState.memberDirectoryEnabled = data.enabled;
    authorityState.memberDirectory = null;
    authorityState.memberDirectoryError = false;
  } finally { if (directorySave === account) directorySave = null; }
}

function checkAssociationAccounts() {
  if (document.hidden) return;
  void refreshAssociationTheme();
  void refreshActivityConsultations();
  if (["more","directory","settings"].includes(currentView)) void refreshMemberDirectory();
  if (currentView === "dashboard") void refreshAssociationMemberCount();
  if (["admin","members"].includes(currentView) && isAdministrator()) void refreshAssociationAccounts();
}
window.addEventListener("focus",checkAssociationAccounts);
document.addEventListener("visibilitychange",checkAssociationAccounts);
window.addEventListener("online",checkAssociationAccounts);
setInterval(checkAssociationAccounts,15000);

async function refreshMessagingMembers() {
  if (!isAdministrator()) return;
  const accountId = authorityState.account.id;
  const {members} = await listMessagingMembers();
  if (authorityState.account?.id !== accountId || !isAdministrator()) return;
  authorityState.messagingMembers = members;
  render();
}
async function refreshAuthorityPolls() {
  if (!authorityState.account) return;
  const data = await listPolls();
  authorityState.polls = data.polls || [];
  observeActivity("consultations", authorityState.polls);
  await refreshAccessRequests();
}

async function applyOrganizationProfile(profile) {
  const local = currentDoc()?.organization;
  if (!profile || profile.id !== local?.id) return;
  authorityState.organization = profile;
  authorityState.themeColor = normalizeAssociationColor(profile.themeColor);
  authorityState.memberDirectoryEnabled = typeof profile.memberDirectoryEnabled === "boolean" ? profile.memberDirectoryEnabled : null;
  if (Number.isSafeInteger(profile.memberCount) && profile.memberCount >= 0) authorityState.memberCount = profile.memberCount;
  if (profile.logoDataUrl === null && local.logoDataUrl && isAdministrator()) {
    try {
      const { organization } = await updateOrganizationLogo(local.logoDataUrl, true);
      profile = authorityState.organization = organization;
    } catch { /* Keep displaying the existing logo on this device. */ }
  }
  const fields = ["name", "description", "logoDataUrl"];
  if (fields.some(field => typeof profile[field] === "string" && profile[field] !== (local[field] ?? ""))) {
    changeDoc(doc => {
      for (const field of fields) {
        if (typeof profile[field] === "string") doc.organization[field] = profile[field];
      }
    });
  }
}

let activityIdentity = null;
let activity = null;
let activityRequest = null;

function activityAlerts() {
  const account = authorityState.account;
  if (!account?.active || account.needsPassword || account.organizationId !== currentDoc()?.organization?.id) {
    activityIdentity = activity = null;
    return null;
  }
  const server = getApiBaseUrl();
  const identity = JSON.stringify([server, account.organizationId, account.id]);
  if (identity !== activityIdentity) {
    activityIdentity = identity;
    activity = createActivityAlerts(localStorage, server, account);
  }
  return activity;
}

function renderActivityIndicator() {
  const alerts = activityAlerts()?.state;
  const consultations = alerts?.consultations.unseen.length ?? 0;
  const requests = isAdministrator() ? alerts?.accessRequests.unseen.length ?? 0 : 0;
  const count = consultations + requests;
  activityButton.hidden = !count;
  activityButton.textContent = count === 1 ? t("1 nouveauté") : count + t(" nouveautés");
  const consultationCount = document.getElementById("consultation-alert-count");
  if (consultationCount) consultationCount.textContent = consultations || "";
  const accessCount = document.getElementById("access-alert-count");
  if (accessCount) accessCount.textContent = requests || "";
}

function observeActivity(kind, items) {
  const alerts = activityAlerts();
  if (!alerts?.state[kind].enabled) return;
  const consultations = kind === "consultations";
  const account = authorityState.account;
  if ((!consultations && !isAdministrator()) || (consultations && !viewAllowed("consultations"))) return;
  const eligible = consultations ? items.filter(poll => poll.status === "open" && poll.createdBy !== account.id) : items;
  const viewing = consultations ? currentView === "consultations" && !pollRoute : currentView === "admin";
  const added = alerts.observe(kind, eligible, viewing && !document.hidden);
  renderActivityIndicator();
  if (added && typeof window.VergerNative?.postActivityNotification === "function") {
    window.VergerNative.postActivityNotification(kind, added);
  }
}

async function refreshActivityConsultations() {
  const alerts = activityAlerts();
  const account = authorityState.account;
  if (!alerts?.state.consultations.enabled || !viewAllowed("consultations") ||
      !navigator.onLine || activityRequest?.account === account) return;
  const pending = { account };
  activityRequest = pending;
  try {
    const { polls } = await listPolls();
    if (activityRequest !== pending || !isCurrentAssociation(account, account.organizationId)) return;
    const updated = polls || [];
    const changed = JSON.stringify(updated) !== JSON.stringify(authorityState.polls);
    authorityState.polls = updated;
    if (changed && currentView === "consultations" && !pollRoute && !document.activeElement?.closest("form")) render();
    observeActivity("consultations", updated);
  } catch { /* Retry only while the app can reach the association. */ }
  finally { if (activityRequest === pending) activityRequest = null; }
}

function renderAccessIndicator() {
  const count = isAdministrator() ? authorityState.accessRequests.length : 0;
  accessButton.hidden = !count;
  accessButton.textContent = count === 1 ? t("1 demande d’accès") : count + t(" demandes d’accès");
}

async function refreshAccessRequests() {
  if (!isAdministrator()) return;
  const accountId = authorityState.account.id;
  const { requests } = await listAssociationAccessRequests();
  if (authorityState.account?.id !== accountId) return;
  const updated = requests || [];
  const changed = Boolean(authorityState.accessError) || JSON.stringify(updated) !== JSON.stringify(authorityState.accessRequests);
  authorityState.accessError = "";
  authorityState.accessRequests = updated;
  observeActivity("accessRequests", updated);
  renderAccessIndicator();
  if (changed && ["admin", "dashboard"].includes(currentView)) render();
}

function checkAccessRequests() {
  if (!document.hidden && navigator.onLine && isAdministrator()) void refreshAccessRequests().catch(error => {
    if (!isAdministrator()) return;
    authorityState.accessError = "Impossible d’actualiser les demandes : " + authorityMessage(error);
    if (currentView === "admin") render();
  });
}
window.addEventListener("focus", checkAccessRequests);
document.addEventListener("visibilitychange", checkAccessRequests);
setInterval(checkAccessRequests, 30000);

async function openAuthorityPoll(id) {
  pollRoute = id;
  authorityState.loading = true;
  authorityState.error = "";
  render();
  try {
    const data = await getAuthorityPoll(id);
    if (pollRoute !== id) return;
    authorityState.selectedPoll = data.poll;
    authorityState.results = null;
    if (data.poll.status === "closed") {
      const resultData = await getPollResults(id);
      if (pollRoute === id) authorityState.results = resultData.results;
    }
  } catch (error) {
    authorityState.error = authorityMessage(error);
  } finally {
    authorityState.loading = false;
    render();
  }
}

async function handleAuthorityForm(form, type, values) {
  try {
    authorityState.error = "";
    if (type === "entry-recovery-request") {
      entry.domain = selectedDomain(values);
      entry.email = String(values.email || "").trim();
      await requestPasswordRecovery({ domain: entry.domain, email: entry.email });
      entry.recoveryRequested = true;
      render();
      return;
    }
    if (type === "entry-recovery-complete") {
      if (values.password !== values.passwordConfirm) throw new Error(t("Les mots de passe ne correspondent pas."));
      await completePasswordRecovery({ code: values.code, password: values.password });
      entry.recoveryRequested = false;
      entry.view = "login";
      showToast(t("Mot de passe modifié. Vous pouvez vous connecter."));
      render();
      return;
    }
    if (type === "entry-request") {
      entry.joinCode = String(values.joinCode || "").trim();
      entry.domain = selectedDomain(values);
      entry.email = String(values.email || "").trim();
      await requestAssociationAccess({ domain: entry.domain, joinCode: entry.joinCode, email: entry.email, role: values.requestRole, message: values.message });
      entry.requestDone = true;
      render();
      return;
    }
    if (type === "entry-login") {
      entry.rememberSession = values.rememberSession === "yes";
      entry.domain = selectedDomain(values);
      entry.email = String(values.email || "").trim();
      const { organization } = await organizationByDomain(entry.domain);
      const data = await loginAccount({organizationId:organization.id,email:entry.email,password:values.password,rememberSession:entry.rememberSession});
      await enterAssociation(data);
      try { await refreshAuthorityPolls(); } catch {}
      showToast(entry.rememberSession && !data.sessionRemembered ? t("Connecté, mais la session n’a pas pu être mémorisée.") : t("Compte connecté."),entry.rememberSession && !data.sessionRemembered);
      render();
      return;
    }
    if (type === "entry-accept" || type === "account-accept-invite") {
      if (values.password !== values.passwordConfirm) throw new Error(t("Les mots de passe ne correspondent pas."));
      entry.rememberSession = values.rememberSession === "yes";
      const data = await acceptAccountInvitation({token:values.token,password:values.password,rememberSession:entry.rememberSession});
      await enterAssociation(data);
      showToast(entry.rememberSession && !data.sessionRemembered ? t("Compte activé, mais la session n’a pas pu être mémorisée.") : t("Compte activé."),entry.rememberSession && !data.sessionRemembered);
      render();
      void refreshAuthorityPolls().then(render).catch(() => {});
      return;
    }

    if (type === "account-profile") {
      const passwordChanged = Boolean(values.password || authorityState.account?.needsPassword);
      const data = await updateAccountProfile(values);
      if (passwordChanged) {
        await logOutAuthority();
        showToast(t("Mot de passe enregistré. Reconnectez-vous avec vos nouveaux identifiants."));
        return;
      }
      authorityState.account = data.account;
      currentView = "dashboard";
      showToast(t("Profil enregistré"));
    }
    if (type === "account-login") {
      const data = await loginAccount({
        organizationId: currentDoc().organization.id,
        email: values.email,
        password: values.password,
        rememberSession: values.rememberSession === "yes",
      });
      await enterAssociation(data);
      await refreshAuthorityPolls();
      showToast(values.rememberSession === "yes" && !data.sessionRemembered ? t("Connecté, mais la session n’a pas pu être mémorisée.") : t("Connexion réussie"),values.rememberSession === "yes" && !data.sessionRemembered);
    }

    if (type === "access-approve") {
      const requested = authorityState.accessRequests.find(item => item.id === values.requestId);
      if (requested?.role === "administrator" && !requested.existingRole && !confirm(t("Accorder à cette personne les droits complets de présidence ?"))) return;
      const data = await approveAssociationAccessRequest(values.requestId);
      authorityState.accessApproval = { email: data.email, token: data.invitation?.token, emailed: data.emailed, kind: data.kind };
      await refreshAccessRequests();
      void refreshAssociationAccounts();
      showToast(data.emailed ? t("Demande approuvée, e-mail envoyé") : data.invitation?.token ? t("Demande approuvée. Copiez le code pour le transmettre.") : t("Demande approuvée, mais l’e-mail n’a pas pu être envoyé."), !data.emailed);
      render();
      return;
    }
    if (type === "access-reject") {
      await rejectAssociationAccessRequest(values.requestId);
      authorityState.accessApproval = null;
      await refreshAuthorityPolls();
      showToast(t("Demande refusée"));
      render();
      return;
    }
    if (type === "account-invite") {
      const data = await createAccountInvitation({
        email: values.email,
        role: values.role,
        memberId: values.memberId || null,
      });
      authorityState.accountInvitation = { ...data, email: values.email };
      showToast(data.emailed ? t("Code envoyé") : t("Copiez le code pour le transmettre."));
    }

    if (type === "poll-create") {
      const options = new FormData(form).getAll("option").map((value) => String(value).trim()).filter(Boolean);
      if (values.resultsVisibility === "public_after_close") {
        const accepted = confirm(t("Après clôture, les résultats agrégés pourront être publics. Dans un petit groupe, un choix peut parfois être déduit. Continuer ?"));
        if (!accepted) return;
      }
      const data = await createAuthorityPoll({
        title: values.title,
        question: values.question,
        options,
        resultsVisibility: values.resultsVisibility,
        deadlineAt: values.deadlineAt ? new Date(values.deadlineAt).toISOString() : null,
      });
      await refreshAuthorityPolls();
      pollRoute = data.poll.id;
      authorityState.selectedPoll = data.poll;
      authorityState.results = null;
      showToast(t("Consultation ouverte"));
    }

    if (type === "poll-edit") {
      const options = new FormData(form).getAll("option").map((value) => String(value).trim()).filter(Boolean);
      if (values.resultsVisibility === "public_after_close" && authorityState.selectedPoll?.resultsVisibility !== "public_after_close") {
        const accepted = confirm(t("Après clôture, les résultats agrégés pourront être publics. Dans un petit groupe, un choix peut parfois être déduit. Continuer ?"));
        if (!accepted) return;
      }
      const data = await updateAuthorityPoll(form.dataset.id, {
        title: values.title,
        question: values.question,
        options,
        resultsVisibility: values.resultsVisibility,
        deadlineAt: values.deadlineAt ? new Date(values.deadlineAt).toISOString() : null,
      });
      authorityState.selectedPoll = data.poll;
      await refreshAuthorityPolls();
      showToast(t("Consultation mise à jour"));
    }

    if (type === "poll-response") {
      await savePollResponse(form.dataset.id, values.optionId);
      showToast(t("Choix enregistré par le serveur"));
      await openAuthorityPoll(form.dataset.id);
      return;
    }

    if (type === "poll-cancel") {
      const accepted = confirm(t("Annuler administrativement cette consultation ? Cette action est distincte d’une clôture par le créateur."));
      if (!accepted) return;
      await cancelAuthorityPoll(form.dataset.id, values.reason || "");
      pollRoute = "";
      authorityState.selectedPoll = null;
      authorityState.results = null;
      await refreshAuthorityPolls();
      showToast(t("Consultation annulée"));
    }

    form.reset();
    render();
  } catch (error) {
    authorityState.error = authorityMessage(error);
    showToast(authorityState.error, true);
    render();
  }
}

function authorityMessage(error) {
  if (error?.status === 404 && error?.code === "http_error") return t("Service de comptes et consultations indisponible.");
  if (error instanceof TypeError && /fetch/i.test(error.message || "")) return t("Serveur Verger indisponible. Vérifiez votre connexion puis réessayez.");
  return error?.message ? t(error.message) : t("Opération impossible");
}

async function closeSelectedPoll(id) {
  if (!confirm(t("Clôturer cette consultation ? Les réponses ne pourront plus être modifiées."))) return;
  try {
    const data = await closeAuthorityPoll(id);
    authorityState.results = data.results;
    await refreshAuthorityPolls();
    const refreshed = await getAuthorityPoll(id);
    authorityState.selectedPoll = refreshed.poll;
    showToast(t("Consultation clôturée"));
    render();
  } catch (error) {
    authorityState.error = authorityMessage(error);
    showToast(authorityState.error, true);
    render();
  }
}

async function logOutAuthority() {
  resetSharedGovernance();
  messagingUnreadCount = 0;
  unreadContext = {token:"",organizationId:""};
  if (embeddedSimplex) window.VergerNative?.setUnreadContext?.("", "");
  renderMessagingIndicator();
  try { await logoutAccount(); } catch {}
  authorityState.account = null;
  authorityState.polls = [];
  authorityState.selectedPoll = null;
  authorityState.results = null;
  authorityState.organization = null;
  authorityState.themeColor = null;
  authorityState.memberCount = null;
  authorityState.memberDirectoryEnabled = null;
  authorityState.memberDirectory = null;
  authorityState.memberDirectoryError = false;
  authorityState.memberInvitation = null;
  authorityState.accountInvitation = null;
  authorityState.accessRequests = [];
  authorityState.accessError = "";
  authorityState.accessApproval = null;
  authorityState.messagingMembers = null;
  authorityState.associationAccounts = null;
  authorityState.associationInvitations = [];
  authorityState.messagingRegistry = null;
  authorityState.accountsError = "";
  authorityState.directoryInvitation = null;
  refreshRememberedAssociations();
  entry.view = entry.associations.length ? "login" : "choices";
  currentView = "dashboard";
  pollRoute = "";
  moreTab = "";
  showToast(t("Déconnecté"));
  render();
}

async function copyText(value, success) {
  try {
    await navigator.clipboard.writeText(String(value || ""));
    showToast(success);
  } catch {
    showToast(t("Impossible d’accéder au presse-papiers"), true);
  }
}

function publicPollLink(id) {
  const configured = getPublicWebUrl();
  if (nativePlatform && !configured) return "";
  const base = configured || (location.origin + location.pathname);
  const url = new URL(base);
  url.searchParams.set("publicPoll", id);
  return url.toString();
}

function togglePollCreate() {
  const panel = document.querySelector("[data-poll-create]");
  if (!panel) return;
  panel.hidden = !panel.hidden;
  if (!panel.hidden) panel.querySelector("input")?.focus();
}

function editPollOptions(button) {
  const list = button.closest("form")?.querySelector("[data-option-list]");
  if (!list) return;
  const rows = [...list.querySelectorAll("[data-option-row]")];

  if (button.dataset.action === "option-add") {
    if (rows.length >= 8) {
      showToast(t("Maximum : 8 réponses"), true);
      return;
    }
    const row = document.createElement("div");
    row.className = "option-row";
    row.dataset.optionRow = "";
    row.innerHTML = localizeMarkup("<span class=\"option-position\"></span><input name=\"option\" maxlength=\"240\" required><div class=\"option-buttons\"><button type=\"button\" class=\"text-button\" data-action=\"option-up\" aria-label=\"Monter cette réponse\">↑</button><button type=\"button\" class=\"text-button\" data-action=\"option-down\" aria-label=\"Descendre cette réponse\">↓</button><button type=\"button\" class=\"text-button\" data-action=\"option-remove\" aria-label=\"Retirer cette réponse\">×</button></div>");
    list.append(row);
    renumberPollOptions(list);
    row.querySelector("input")?.focus();
    return;
  }

  const row = button.closest("[data-option-row]");
  if (!row) return;
  if (button.dataset.action === "option-remove") {
    if (rows.length <= 2) {
      showToast(t("Une consultation doit proposer au moins 2 réponses"), true);
      return;
    }
    row.remove();
  }
  if (button.dataset.action === "option-up" && row.previousElementSibling) {
    list.insertBefore(row, row.previousElementSibling);
  }
  if (button.dataset.action === "option-down" && row.nextElementSibling) {
    list.insertBefore(row.nextElementSibling, row);
  }
  renumberPollOptions(list);
}

function renumberPollOptions(list) {
  [...list.querySelectorAll("[data-option-row]")].forEach((row, index) => {
    row.querySelector(".option-position").textContent = String(index + 1);
    row.querySelector("input").setAttribute("aria-label", txt `Réponse proposée ${index + 1}`);
  });
}

function saveDownloadedText(filename, type, text) {
  if (typeof window.VergerNative?.saveText === "function") {
    window.VergerNative.saveText(filename, type, text);
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: type + ";charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(t("Fichier exporté"));
}
function downloadMeetingMarkdown(meetingId) {
  try {
    const local = currentDoc();
    const state = inSharedGovernance() ? {...local, ...sharedGovernance.snapshot} : local;
    const meeting = state.meetings?.[meetingId];
    const text = exportMeetingMarkdown(state, meetingId);
    saveDownloadedText(`${slug(meeting?.title || "reunion")}.md`, "text/markdown", text);
  } catch (error) {
    showToast(error?.message || t("Export impossible"), true);
  }
}

function downloadExport() {
  const text = exportPortableJson(currentDoc());
  saveDownloadedText(`${slug(currentDoc()?.organization?.name || "verger-associations")}.verger.json`, "application/json", text);
}
async function importExport(file) {
  try {
    const data = importAnyJson(await file.text());
    const orgId = authorityState.account?.organizationId;
    if (orgId && data.organization?.id !== orgId) throw new Error(t("Cette sauvegarde appartient à une autre association. Connectez-vous d’abord à celle-ci."));
    handle.off?.("change", render);
    openImportedDocument(data).on("change", render);
    refreshRememberedAssociations();
    showToast(t("Sauvegarde ouverte dans un nouvel espace"));
    render();
  } catch (error) {
    showToast(error?.message || t("Import impossible"), true);
  }
}

async function copyDocumentLink() {
  try {
    await navigator.clipboard.writeText(location.href);
    showToast(t("Lien privé copié"));
  } catch {
    showToast(t("Impossible d’accéder au presse-papiers"), true);
  }
}

function setAccessible(enabled) {
  document.documentElement.dataset.accessible = String(enabled);
  accessibleButton.setAttribute("aria-pressed", String(enabled));
  accessibleButton.textContent = enabled ? t("Version standard") : t("Version accessible");
  renderAssociationPalette();
  try { localStorage.setItem(STORAGE_KEYS.accessible, String(enabled)); } catch {}
}

// Only the embedded native engine knows the actual unread count. Keep it
// ephemeral, scoped to the current signed-in association, and never query
// the server for message content. Updating badges must not re-render forms.
function renderMessagingIndicator() {
  const count = messagingUnreadCount;
  for (const button of document.querySelectorAll('button[data-view="chat"],button[data-action="open-embedded-chat"]')) {
    let badge = button.querySelector(".messaging-unread");
    if (!count) { badge?.remove(); continue; }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "messaging-unread";
      button.append(badge);
    }
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.setAttribute("aria-label", count === 1 ? t("1 message non lu") : count + t(" messages non lus"));
  }
}
function syncMessagingIndicator() {
  if (!embeddedSimplex || typeof window.VergerNative?.setUnreadContext !== "function") return;
  const account = authorityState.account;
  const org = currentDoc()?.organization;
  const token = account?.active && !account.needsPassword && account.organizationId === org?.id ? nativeChatSessionToken() : "";
  const organizationId = token ? org.id : "";
  if (unreadContext.token !== token || unreadContext.organizationId !== organizationId) {
    unreadContext = {token,organizationId};
    messagingUnreadCount = 0;
    window.VergerNative.setUnreadContext(token, organizationId);
  }
  renderMessagingIndicator();
}
window.VergerUnreadCount = (organizationId, count) => {
  if (organizationId !== unreadContext.organizationId || !unreadContext.token ||
      nativeChatSessionToken() !== unreadContext.token || !Number.isSafeInteger(count) || count < 0) return;
  messagingUnreadCount = count;
  renderMessagingIndicator();
};

function openEmbeddedChat() {
  const org=currentDoc()?.organization;
  const account=authorityState.account;
  const token=nativeChatSessionToken();
  if (!account || account.needsPassword || !token || !org?.domainVerified || account.organizationId!==org.id) {
    showToast(t("Connectez-vous à votre association avant d’ouvrir la messagerie."),true);
    return;
  }
  window.VergerNative.openChat(token, org.id, currentAssociationColor());
}
for (const item of navItems) {
  item.addEventListener("click", () => {
    if (setup.active || !viewAllowed(item.dataset.view)) return;
    if (item.dataset.view === "chat" && embeddedSimplex) { openEmbeddedChat(); return; }
    currentView = item.dataset.view;
    render();
    if (currentView === "admin") checkAccessRequests();
    if (["dashboard","admin","members","more","directory","settings"].includes(currentView)) checkAssociationAccounts();
    document.getElementById("content")?.focus({ preventScroll: true });
  });
}

document.addEventListener("submit", (event) => {
  const form = event.target.closest?.("form[data-form]");
  if (!form) return;
  event.preventDefault();
  void handleForm(form);
});

document.addEventListener("change", (event) => {
  const target = event.target;
  if (target.matches?.("[data-association-select]")) {
    entry.email = String(new FormData(target.form).get("email") || entry.email || "");
    entry.domain = target.value === "__new__" ? "" : target.value;
    render();
    document.querySelector('[name="newDomain"]')?.focus();
    return;
  }
  if (target.matches?.("[data-toggle-agenda]")) toggleAgenda(target);
  if (target.matches?.("[data-toggle-action]")) toggleAction(target);
  if (target.matches?.("[data-welcome-step]")) toggleWelcome(target);
  if (target.matches?.("[data-assignment-kind]") && target.value) updateParticipants(target.dataset.assignmentKind, target.dataset.assignmentId, target.value, true);
});

function selectMoreTab(id) {
  moreTab = id;
  render();
  document.getElementById("modules-tab-" + id)?.focus();
}

document.addEventListener("keydown", event => {
  const tab = event.target.closest?.("[data-more-tab]");
  if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const tabs = [...tab.parentElement.querySelectorAll("[data-more-tab]")];
  const index = tabs.indexOf(tab);
  const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
    : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  selectMoreTab(tabs[next].dataset.moreTab);
});

document.addEventListener("click", (event) => {
  const tab = event.target.closest?.("[data-more-tab]");
  if (tab) {
    selectMoreTab(tab.dataset.moreTab);
    return;
  }
  const external = event.target.closest?.('a[target="_blank"][href]');
  if (external && typeof window.VergerNative?.openExternal === "function") {
    event.preventDefault();
    window.VergerNative.openExternal(external.href);
    return;
  }
  const button = event.target.closest?.("[data-action]");
  if (!button) return;
  const action = button.dataset.action;
  if (action === "setup-existing-login") {
    const ownerForm = button.closest(".setup-card")?.querySelector('[data-form="setup-owner"]');
    const values = ownerForm ? new FormData(ownerForm) : null;
    openExistingAssociationLogin(values?.get("domain") ?? setup.domain, values?.get("email") ?? setup.email);
    return;
  }
  if (action === "entry-home") { entry.view="choices"; authorityState.error=""; entry.requestDone=false; render(); return; }
  if (action === "entry-role" && ENTRY_ROLES.some(role=>role.key===button.dataset.role)) {
    entry.role=button.dataset.role;
    entry.view=entry.role==="presidents"?"presidents":"login";
    authorityState.error=""; entry.requestDone=false; render(); return;
  }
  if (action === "entry-recovery-code") {
    entry.recoveryRequested = true;
    entry.view = "recovery";
    authorityState.error = "";
    render();
    return;
  }
  if (action === "entry-recovery") {
    if (button.form) {
      const values = new FormData(button.form);
      if (values.has("domain")) entry.domain = selectedDomain(Object.fromEntries(values));
      if (values.has("email")) entry.email = String(values.get("email") || "").trim();
    }
    entry.recoveryRequested = false;
    entry.view = "recovery";
    authorityState.error = "";
    render();
    return;
  }
  if (action === "entry-restore-session") { if (!authorityState.loading) void loadAuthority(); return; }
  if (action === "entry-login") {entry.view="login";authorityState.error="";render();return;}
  if (action === "entry-request") {entry.view="request";authorityState.error="";render();return;}
  if (action === "entry-accept") {entry.view="accept";authorityState.error="";render();return;}
  if (action === "entry-create" && entry.role==="presidents") {
    if (currentDoc()?.organization?.domainVerified) {
      entry.view="login";
      authorityState.error=t("L’association est déjà configurée sur cet appareil. Connectez-vous avec votre compte.");
      render();
      return;
    }
    setup.active=true; setup.step=0; entry.view="create"; authorityState.error="";render();return;
  }
  if (action === "setup-explore") {
    if (currentDoc()?.organization?.domainVerified) {
      showToast(t("Authentification nécessaire pour retrouver cette association"),true);
      return;
    }
    setup.active = false; entry.view = "inside"; currentView = "dashboard"; render(); return;
  }
  if (action === "setup-resume") { setup.active = true; entry.view = "create"; setup.step = 0; render(); return; }
  if (action === "setup-back") { setup.step = Math.max(0, setup.step - 1); render(); return; }
  if (action === "setup-copy-dns" && setup.challenge) { void copyText(setup.challenge.dnsValue, t("Valeur TXT copiée")); return; }
  if (action === "setup-method" && ["dns", "file"].includes(button.dataset.method)) {
    setup.method = button.dataset.method;
    render();
    return;
  }
  if (action === "setup-download-proof" && setup.challenge) {
    saveDownloadedText(
      setup.challenge.fileName || "verger-verification.txt",
      "text/plain",
      setup.challenge.fileContents || (setup.challenge.dnsValue + "\n"),
    );
    return;
  }
  if (action === "open-view" && viewAllowed(button.dataset.view)) {
    if (button.dataset.view === "chat" && embeddedSimplex) { openEmbeddedChat(); return; }
    currentView = button.dataset.view;
    if (currentView === "admin") checkAccessRequests();
    if (["dashboard","admin","members","more","directory","settings"].includes(currentView)) checkAssociationAccounts();
    if (currentView === "settings") void refreshMessagingMembers().catch(error=>showToast(authorityMessage(error),true));
    render();
    const focusTarget = button.dataset.focus && document.getElementById(button.dataset.focus);
    if (focusTarget) focusTarget.focus();
    else document.getElementById("content")?.focus({ preventScroll: true });
    return;
  }
  if (action === "android-notification-settings" && activityAlerts()) {
    window.VergerNative?.openNotificationSettings?.(button.dataset.category === "messages" ? "messages" : "activity");
    return;
  }
  if (action === "use-local-color" && isAdministrator()) {
    const color = normalizeAssociationColor(button.dataset.color);
    const picker = button.form?.elements.themeColor;
    if (color && picker) {
      picker.value = color;
      picker.focus();
    }
    return;
  }
  if (action === "governance-toggle" && sharedGovernance.available) {
    if (sharedGovernance.selected) {
      resetSharedGovernance();
      sharedGovernance.available = true;
      render();
    } else openSharedGovernance();
    return;
  }
  if (action === "governance-reconnect" && inSharedGovernance()) {
    openSharedGovernance();
    return;
  }
  if (action === "governance-refresh" && inSharedGovernance()) {
    render();
    return;
  }
  if (action === "refresh-member-directory") { if (viewAllowed("directory")) void refreshMemberDirectory(); return; }
  if (action === "refresh-accounts") { void refreshAssociationAccounts(); return; }
  if (action === "refresh-access-requests") { checkAccessRequests(); return; }
  if (action === "refresh-messaging-members") { void refreshMessagingMembers().catch(error=>showToast(authorityMessage(error),true)); return; }
  if (action === "copy-association-code") void copyText(authorityState.organization?.joinCode, t("Code de l’association copié"));
  if (action === "open-embedded-chat" && embeddedSimplex) { openEmbeddedChat(); return; }
  if (action === "copy-simplex-link") void copyText(readSimplexLink(localStorage, handle.url), t("Lien SimpleX copié"));
  if (action === "toggle-volunteer") toggleVolunteer(button);
  if (action === "remove-volunteer") updateParticipants("volunteer", button.dataset.id, button.dataset.memberId, false);
  if (action === "remove-attendance") updateParticipants("event", button.dataset.id, button.dataset.memberId, false);
  if (action === "export-event-ics") exportCalendarEvent(button.dataset.id);
  if (action === "toggle-help") toggleHelp(button);
  if (action === "archive-item") archiveItem(button);
  if (action === "toggle-poll-create") togglePollCreate();
  if (["option-add","option-remove","option-up","option-down"].includes(action)) editPollOptions(button);
  if (action === "open-poll") void openAuthorityPoll(button.dataset.id);
  if (action === "poll-back" && !navigateBack()) { pollRoute = ""; authorityState.selectedPoll = null; authorityState.results = null; authorityState.error = ""; render(); }
  if (action === "close-poll") void closeSelectedPoll(button.dataset.id);
  if (action === "account-logout") void logOutAuthority();
  if (action === "copy-invitation-code") void copyText(button.dataset.code, t("Code d’invitation copié"));
  if (action === "copy-public-poll-link") {
    const link = publicPollLink(button.dataset.id);
    if (!link) showToast(t("Configurez l’URL publique du Verger dans Réglages."), true);
    else void copyText(link, t("Lien public copié"));
  }
  if (action === "export-meeting") downloadMeetingMarkdown(button.dataset.id);
  if (action === "copy-link" && isAdministrator()) copyDocumentLink();
  if (action === "export" && isAdministrator()) downloadExport();
  if (action === "import" && isAdministrator()) document.getElementById("import-file")?.click();
});

document.addEventListener("change", (event) => {
  if (event.target.id === "import-file" && event.target.files?.[0]) {
    importExport(event.target.files[0]);
    event.target.value = "";
  }
});

accessibleButton.addEventListener("click", () => setAccessible(document.documentElement.dataset.accessible !== "true"));
try { setAccessible(localStorage.getItem(STORAGE_KEYS.accessible) === "true"); } catch { setAccessible(false); }

window.addEventListener("beforeinstallprompt", (event) => {
  if (nativePlatform) return;
  event.preventDefault();
  installPrompt = event;
  installButton.hidden = false;
});
installButton.addEventListener("click", async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = null;
  installButton.hidden = true;
});
window.addEventListener("appinstalled", () => { installButton.hidden = true; showToast(t("Verger Associations installé")); });
window.addEventListener("verger-session-invalidated", () => {
  if (!authorityState.account) return;
  resetAuthorityView();
  resetSharedGovernance();
  authorityState.account = null;
  entry.view = "login";
  authorityState.error = t("Session terminée. Reconnectez-vous.");
  currentView = "dashboard";
  render();
});
window.addEventListener("online", () => {
  if (!authorityState.account && nativeChatSessionToken() && !authorityState.loading && !publicPollId) void loadAuthority();
});
window.addEventListener("online", updateConnectionState);
window.addEventListener("offline", updateConnectionState);
window.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", () => renderAssociationPalette());

handle.on("change", render);
render();
void loadAuthority();

if (!nativePlatform && "serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch((error) => console.warn(t("Service worker indisponible"), error)));
}

