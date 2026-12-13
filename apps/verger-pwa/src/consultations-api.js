import { t, html, txt, localizeMarkup, getLocale } from "./i18n.js";
import { getApiBaseUrl, nativePlatform, embeddedSimplex } from "./platform.js";
import { createRememberedSessionStore, validSessionToken } from "./remembered-session.js";

let nativeSessionToken = "";
let nativeSessionBase = "";
let restoreAttempted = false;
const savedSession = createRememberedSessionStore(
  embeddedSimplex ? window.VergerSessionStore : null, getApiBaseUrl);
export function canRememberNativeSession() { return embeddedSimplex && savedSession.supported(); }

async function acceptNativeSession(data, rememberSession = false) {
  if (!nativePlatform) return data;
  restoreAttempted = true;
  nativeSessionToken = validSessionToken(data.sessionToken) ? data.sessionToken : "";
  nativeSessionBase = getApiBaseUrl();
  // A new login replaces the previous saved identity, even when unchecked.
  await savedSession.clear();
  data.sessionRemembered = Boolean(rememberSession && !data.account?.needsPassword &&
    await savedSession.save(nativeSessionToken, data.expiresAt));
  return data;
}
async function forgetNativeSession(expectedToken = nativeSessionToken, notify = false) {
  if (nativeSessionToken !== expectedToken) return;
  nativeSessionToken = "";
  nativeSessionBase = "";
  restoreAttempted = true;
  await savedSession.clear();
  if (notify && typeof window !== "undefined" && !nativeSessionToken)
    window.dispatchEvent(new Event("verger-session-invalidated"));
}

export async function getSession() {
  if (nativePlatform && !nativeSessionToken && !restoreAttempted) {
    restoreAttempted = true;
    const token = await savedSession.read();
    if (token && !nativeSessionToken && savedSession.supported()) {
      nativeSessionToken = token;
      nativeSessionBase = getApiBaseUrl();
    }
  }
  if (nativePlatform && !nativeSessionToken) return { account: null };
  try {
    return await request("/session");
  } catch (error) {
    if (error.status === 401) {
      return { account: null };
    }
    throw error;
  }
}

export async function login({ organizationId, email, password, rememberSession = false }) {
  const path = nativePlatform ? "/native/login" : "/login";
  const data = await request(path, { method: "POST", body: { organizationId, email, password }, authenticated: false });
  return acceptNativeSession(data, rememberSession);
}

export async function logout() {
  const token = nativeSessionToken;
  try {
    // Delete the local copy even if the device has no network connection.
    if (nativePlatform) await savedSession.clear();
    if (nativePlatform && !token) return { ok: true };
    return await request("/logout", { method: "POST", body: {} });
  } finally {
    if (nativePlatform && nativeSessionToken === token) {
      nativeSessionToken = "";
      nativeSessionBase = "";
      restoreAttempted = true;
    }
  }
}

export async function acceptInvitation({ token, organizationId, password, rememberSession = false }) {
  const path = nativePlatform ? "/native/invitations/accept" : "/invitations/accept";
  const data = await request(path, { method: "POST", body: { token, organizationId, password }, authenticated: false });
  return acceptNativeSession(data, rememberSession);
}

export function beginDomainVerification(domain) {
  return request("/organizations/verification/start", {
    method: "POST", body: { domain }, authenticated: false,
  });
}

export async function completeDomainRegistration(payload) {
  const path = nativePlatform ? "/native/organizations/verification/complete" : "/organizations/verification/complete";
  const data = await request(path, { method: "POST", body: payload, authenticated: false });
  return acceptNativeSession(data, false);
}

export function organizationByDomain(domain) {
  return request("/organizations/by-domain/" + encodeURIComponent(domain), { authenticated: false });
}
export function requestAssociationAccess({ domain, joinCode, email, role, message = "" }) {
  return request("/access-requests", {method:"POST",authenticated:false,body:{domain,...(joinCode ? {joinCode} : {}),email,role,message}});
}
export function listAssociationAccessRequests() { return request("/access-requests"); }
export function approveAssociationAccessRequest(id) {
  return request("/access-requests/" + encodeURIComponent(id) + "/approve", {method:"POST",body:{}});
}
export function rejectAssociationAccessRequest(id) {
  return request("/access-requests/" + encodeURIComponent(id) + "/reject", {method:"POST",body:{}});
}

export function createInvitation({ email, role, memberId = null }) {
  return request("/invitations", { method: "POST", body: { email, role, memberId: memberId || null } });
}

export function resendInvitation({ email, role, memberId }) {
  return request("/invitations/resend", {method:"POST",body:{email,role,memberId}});
}

export function listAssociationAccounts() { return request("/accounts"); }
export function getGovernanceTicket() {
  return request("/sync/ticket", { method:"POST", body:{} });
}
export function getSharedGovernance(revision) {
  const query = Number.isSafeInteger(revision) ? "?revision=" + revision : "";
  return request("/sync/governance" + query);
}
export function updateSharedGovernance(command, input, revision) {
  return request("/sync/governance", {method:"POST", body:{command, input, revision}});
}

export function getOrganizationMemberCount() { return request("/organization/member-count"); }
export function getMemberDirectory(includeMembers = false) {
  return request("/organization/member-directory" + (includeMembers ? "?includeMembers=1" : ""));
}
export function updateMemberDirectory(enabled) {
  return request("/organization/member-directory", { method: "PATCH", body: { enabled } });
}

export function getOrganizationTheme() { return request("/organization/theme"); }

export function updateOrganizationTheme(themeColor) {
  return request("/organization/theme", { method: "PATCH", body: { themeColor } });
}
export function deleteAssociationAccount(id, confirmEmail) {
  return request("/accounts/"+encodeURIComponent(id), {method:"DELETE",body:{confirmEmail}});
}
export function deleteAssociationInvitation(id, confirmEmail) {
  return request("/account-invitations/"+encodeURIComponent(id), {method:"DELETE",body:{confirmEmail}});
}
export function changeAssociationAccountRole(id, role, confirmAdministrator = false) {
  return request("/accounts/"+encodeURIComponent(id)+"/role", {method:"PATCH",body:{role,confirmAdministrator}});
}

export function listMessagingMembers() { return request("/messaging/members"); }
export function setMessagingAccess(id, allowed) {
  return request("/messaging/members/" + encodeURIComponent(id), {method:"PATCH",body:{allowed}});
}

export function listPolls() { return request("/polls"); }
export function getPoll(id) { return request(`/polls/${encodeURIComponent(id)}`); }

export function createPoll({ title, question, options, resultsVisibility, deadlineAt = null }) {
  return request("/polls", {
    method: "POST",
    body: { title, question, options, resultsVisibility, deadlineAt: deadlineAt || null },
  });
}

export function updatePoll(id, payload) {
  return request(`/polls/${encodeURIComponent(id)}`, { method: "PATCH", body: payload });
}

export function savePollResponse(id, optionId) {
  return request(`/polls/${encodeURIComponent(id)}/response`, {
    method: "PUT",
    body: { optionId },
  });
}

export function closePoll(id) {
  return request(`/polls/${encodeURIComponent(id)}/close`, { method: "POST", body: {} });
}

export function cancelPoll(id, reason = "") {
  return request(`/polls/${encodeURIComponent(id)}/cancel`, { method: "POST", body: { reason } });
}

export function getPollResults(id) { return request(`/polls/${encodeURIComponent(id)}/results`); }

export function getPublicPollResults(id) {
  return request(`/public/polls/${encodeURIComponent(id)}/results`, {
    credentials: "omit",
    authenticated: false,
  });
}

export function clearNativeSession() { return forgetNativeSession(); }
export function hasNativeSession() { return nativePlatform && Boolean(nativeSessionToken); }
export function nativeChatSessionToken() { return nativePlatform ? nativeSessionToken : ""; }

async function request(path, {
  method = "GET",
  body,
  credentials = nativePlatform ? "omit" : "include",
  authenticated = true,
  noRedirect = false,
} = {}) {
  const base = getApiBaseUrl();
  if (!base) {
    const error = new Error(t("Configurez l’adresse du serveur Verger dans Réglages."));
    error.status = 0;
    error.code = "server_not_configured";
    throw error;
  }

  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const requestToken = nativePlatform && authenticated ? nativeSessionToken : "";
  if (requestToken) {
    if (base !== nativeSessionBase) {
      await forgetNativeSession(requestToken, true);
      throw new Error(t("Serveur modifié : reconnectez-vous."));
    }
    headers.Authorization = `Bearer ${requestToken}`;
  }

  const response = await fetch(`${base}${path}`, {
    method,
    credentials,
    headers,
    cache: "no-store",
    ...((requestToken || noRedirect) ? {redirect:"error"} : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let data = null;
  try { data = await response.json(); }
  catch { data = {}; }

  if (!response.ok) {
    if (requestToken && response.status === 401 && nativeSessionToken === requestToken &&
        (path === "/session" || data?.error === "authentication_required"))
      await forgetNativeSession(requestToken, true);
    const error = new Error(data?.message || txt `Erreur HTTP ${response.status}`);
    error.status = response.status;
    error.code = data?.error || "http_error";
    throw error;
  }
  return data;
}

export function requestPasswordRecovery({ domain, email }) {
  return request("/password-reset/request", { method: "POST", body: { domain, email }, authenticated: false });
}

export function completePasswordRecovery({ code, password }) {
  return request("/password-reset/complete", { method: "POST", body: { code, password }, authenticated: false });
}

export function updateOrganizationProfile({ name, description }) {
  return request("/organization/profile", { method: "PATCH", body: { name, description } });
}

export function updateOrganizationLogo(logoDataUrl, onlyIfMissing = false) {
  return request("/organization/logo", { method: "PATCH", body: { logoDataUrl, onlyIfMissing } });
}

export function updateAccountProfile(values) {
  return request("/account/profile", { method: "PATCH", body: values });
}


export function updateAssociationRegistry(values) {
  return request("/organization/registry", {method:"POST",body:values});
}


export function trustedReviewServer() {
  try {
    const current=new URL(getApiBaseUrl(),location.origin);
    const configured=String(import.meta.env.VITE_VERGER_API_URL || "").trim().replace(/\/$/,"");
    const expected=new URL(configured ? (configured.endsWith("/api/v1")?configured:configured+"/api/v1") : "/api/v1",location.origin);
    return current.protocol==="https:" && current.href===expected.href && !current.username && !current.password;
  } catch {return false;}
}
export function identityReviewAction(action, body) {
  if (!trustedReviewServer()) throw new Error(t("La transmission de justificatifs est réservée au serveur HTTPS préconfiguré."));
  return request("/organization/identity-review/"+action,{method:"POST",body,noRedirect:true});
}
