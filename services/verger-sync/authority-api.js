import {identityReviewConfig, reviewerAuthenticated, purgeIdentityReviews, reviewForAccount, beginIdentityReview, uploadIdentityReview, cancelIdentityReview, listIdentityReviews, readIdentityReview, decideIdentityReview} from "./identity-review.js";
import {reviewPortal} from "./identity-review-portal.js";
import { registryStatus, verifyAssociationRegistry, establishRegistryLink } from "./association-registry.js";
import { randomUUID } from "node:crypto";
import { ACCOUNT_ROLES, transaction } from "./authority-db.js";
import express from "express";
import { startDomainVerification, completeDomainVerification, startRegistryDomainVerification, proveRegistryDomain, consumeRegistryDomainProof } from "./organization-registration.js";
import {
  acceptInvitation,
  AuthorityError,
  updateAccountProfile,
  accountFromSessionToken,
  authenticateAccount,
  cancelPoll,
  closePoll,
  createInvitation,
  createPoll,
  createSession,
  getPoll,
  listPolls,
  memberResults,
  publicResults,
  revokeSession,
  saveResponse,
  updatePollBeforeResponses,
} from "./consultations-service.js";
import { parseCookies } from "./authority-security.js";
import { publicOrganization, requestAccess, listAccessRequests, decideAccessRequest } from "./access-requests.js";

import { requestPasswordReset, resetPassword, discardUndeliveredReset } from "./password-reset.js";

// Registered active accounts, regardless of permission role. A local member
// record and its account must not be counted twice, nor should an invitation
// without an account or a disabled/deleted account increase this total.
function organizationMemberCount(db, organizationId) {
  return db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE organization_id=? AND active=1 AND deleted_at IS NULL").get(organizationId).n;
}

// "members" was enabled by default for local administration. A public-to-the-
// association directory is enabled only by a separate server-side choice.
const MEMBER_DIRECTORY = "member-directory";

function organizationModules(db, organizationId) {
  try {
    const modules = JSON.parse(db.prepare("SELECT modules_json FROM organizations WHERE id = ?").get(organizationId)?.modules_json);
    return Array.isArray(modules) ? modules.filter(module => typeof module === "string") : [];
  } catch { return []; }
}

function organizationProfile(db, account) {
  const profile = db.prepare(`SELECT id, name, domain, COALESCE(description, '') AS description,
    theme_color AS themeColor, logo_data_url AS logoDataUrl, join_code AS joinCode, domain_verified_at AS domainVerifiedAt FROM organizations WHERE id = ?`).get(account.organizationId);
  if (account.role !== "administrator") delete profile.joinCode;
  profile.registry = registryStatus(db.prepare("SELECT * FROM organizations WHERE id=?").get(account.organizationId));
  profile.memberCount = organizationMemberCount(db, account.organizationId);
  profile.memberDirectoryEnabled = organizationModules(db, account.organizationId).includes(MEMBER_DIRECTORY);
  return profile;
}

// Invitation links are capabilities: only an authenticated organization member may retrieve them.
// Never put a group link in a public organization lookup or logs.
function validMessagingLink(value) {
  if (typeof value !== "string" || !value || value.length > 16384 || /[\s\x00-\x1f]/.test(value)) return false;
  try {
    const url = new URL(value);
    const trusted = url.protocol === "https:" && !url.port &&
      (url.hostname === "simplex.chat" || /^smp[0-9]+\.(simplex\.im|simplexonflux\.com)$/.test(url.hostname));
    if (!(trusted || (url.protocol === "simplex:" && !url.hostname && !url.port)) ||
      url.username || url.password || url.hash.length <= 1) return false;
    if (["/g","/g/"].includes(url.pathname)) return true;
    // Earlier SimpleX group invitations were contact links carrying group metadata.
    // Do not accept an ordinary personal contact link.
    if (!["/contact","/contact/"].includes(url.pathname)) return false;
    const fragment = url.hash.slice(1);
    const query = fragment.startsWith("/?") ? fragment.slice(2) : fragment.startsWith("?") ? fragment.slice(1) : fragment;
    const params = new URLSearchParams(query);
    if (params.getAll("data").length !== 1 || !params.get("smp") || !params.get("v")) return false;
    const data = JSON.parse(params.get("data"));
    return typeof data?.groupLinkId === "string" && /^[A-Za-z0-9_=-]{8,256}$/.test(data.groupLinkId);
  } catch { return false; }
}

const COOKIE = "verger_session";

export function mountAuthorityApi(app, { db, cookieSecure = true, allowedOrigins = [], nativeOrigins = [], dnsResolver, fileReader, deliverPasswordReset, deliverMail, issueTransportTicket, governanceHttps }) {
  let reviewConfig = null;
  try { if(cookieSecure)reviewConfig = identityReviewConfig(); }
  catch { console.error("Identity review disabled: private storage configuration invalid."); }
  if (reviewConfig) {
    const purge = () => { try { purgeIdentityReviews(db,reviewConfig); } catch { console.error("Identity review purge failed; check private storage."); } };
    purge();
    const timer=setInterval(purge,15*60*1000); timer.unref();
  }
  function organizationFor(account) {
    const profile = organizationProfile(db, account);
    if(account.role === "administrator" && account.active && !account.needsPassword) {
      try { profile.identityReview=reviewForAccount(db,reviewConfig,account); } catch { profile.identityReview={available:false,review:null}; }
    }
    if (issueTransportTicket || governanceHttps) profile.sharedGovernance = true;
    if (governanceHttps) profile.sharedGovernanceTransport = "https";
    return profile;
  }

  async function sendMail(delivery) {
    if (!deliverMail) return false;
    try { await deliverMail(delivery); return true; }
    catch { console.error("Verger transactional email delivery failed"); return false; }
  }

  async function deliverInvitation(invitation, email) {
    return sendMail({ email, subject: "Votre code d'invitation", text:
      "Dans Verger Associations, sélectionnez « J’ai reçu un code d’invitation » ou « J’ai un code d’invitation ». Sur certains écrans, ce bouton s’intitule « J’ai reçu un code de connexion ». Collez le code ci-dessous et choisissez votre mot de passe personnel (12 caractères minimum) avant de valider :\r\n\r\n" +
      invitation.token + "\r\n\r\nIl est valable 7 jours et utilisable une seule fois. Pour les connexions suivantes, utilisez votre adresse e-mail et votre mot de passe. Si votre code a déjà été utilisé, choisissez Mot de passe oublié." });
  }

  const mutationOrigins = [...new Set([...allowedOrigins, ...nativeOrigins])];
  // Limitation par IP plutôt que par domaine : un tiers ne doit pas pouvoir
  // saturer les défis d'une association et bloquer le propriétaire du DNS.
  const domainChallengeRates = new Map();
  function challengeRateLimited(request, scope = 'domain') {
    const key = scope + ":" + String(request.ip || request.socket?.remoteAddress || "");
    const nowMs = Date.now();
    const previous = domainChallengeRates.get(key);
    const current = !previous || previous.until < nowMs ? { count: 0, until: nowMs + 3600000 } : previous;
    current.count++;
    domainChallengeRates.set(key, current);
    if (domainChallengeRates.size > 10000) {
      for (const [ip, entry] of domainChallengeRates) {
        if (entry.until < nowMs) domainChallengeRates.delete(ip);
      }
    }
    return current.count > 20;
  }


  app.use("/api/v1", (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    const origin = normalizedOrigin(request.headers.origin);
    if (origin && mutationOrigins.includes(origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.vary("Origin");
      if (allowedOrigins.includes(origin)) response.setHeader("Access-Control-Allow-Credentials", "true");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      response.setHeader("Access-Control-Max-Age", "600");
      if (request.method === "OPTIONS") {
        response.status(204).end();
        return;
      }
    }

    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && !sameOrigin(request, mutationOrigins)) {
      response.status(403).json({ error: "origin_rejected", message: "Origine de requête refusée" });
      return;
    }
    next();
  });
  app.patch("/api/v1/organization/logo", withSession(db), express.json({ limit: "340kb" }), (request, response, next) => {
    try {
      if (request.account.role !== "administrator") throw new AuthorityError(403, "forbidden", "Modification réservée à la présidence.");
      const { logoDataUrl, onlyIfMissing } = request.body || {};
      if (typeof logoDataUrl !== "string" || logoDataUrl.length > 320000 ||
          (logoDataUrl && !/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(logoDataUrl))) {
        throw new AuthorityError(400, "invalid_logo", "Logo WebP invalide ou trop volumineux.");
      }
      db.prepare("UPDATE organizations SET logo_data_url = ? WHERE id = ? AND (? = 0 OR logo_data_url IS NULL)")
        .run(logoDataUrl, request.account.organizationId, onlyIfMissing === true ? 1 : 0);
      response.json({ organization: organizationFor(request.account) });
    } catch (error) { next(error); }
  });

  // Private documents are accepted only on the dedicated authenticated route.
  app.post("/api/v1/organization/identity-review/upload", withSession(db), (request,response,next)=>{
    if (!reviewConfig?.intakeEnabled || !request.secure) return response.status(503).json({error:"review_disabled",message:"La validation humaine est momentanément indisponible. Aucun document n’a été collecté."});
    if (request.account.role !== "administrator" || request.account.needsPassword) return response.status(403).json({error:"forbidden",message:"Accès réservé à la présidence."});
    if (challengeRateLimited(request,"review-upload")) return response.status(429).json({error:"rate_limited",message:"Trop de demandes. Réessayez plus tard."});
    next();
  }, express.json({limit:"3mb"}), (request,response,next)=>{
    try{
      const {id,document,acknowledged}=request.body||{};
      const review=uploadIdentityReview(db,reviewConfig,request.account,id,document,acknowledged);
      response.json({review});
    }catch(error){next(error);}
  });
  app.get("/identity-review", (request,response)=>{
    if(!reviewConfig || !request.secure)return response.sendStatus(404);
    const nonce=randomUUID();
    response.set({"Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'; script-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
    response.type("html").send(reviewPortal(nonce));
  });
  function reviewerOnly(request,response,next){
    if(!request.secure || !reviewerAuthenticated(reviewConfig,request.headers.authorization)){
      if(challengeRateLimited(request,"reviewer-auth"))return response.sendStatus(429);
      return response.status(401).json({error:"reviewer_required",message:"Accès de validation refusé."});
    }
    next();
  }
  app.get("/api/v1/identity-review/queue",reviewerOnly,(request,response,next)=>{
    try{response.json({reviews:listIdentityReviews(db,reviewConfig)});}catch(error){next(error);}
  });
  app.get("/api/v1/identity-review/:id/document",reviewerOnly,(request,response,next)=>{
    try{
      const document=readIdentityReview(db,reviewConfig,request.params.id);
      response.set({"X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox","Content-Disposition":"attachment; filename=justificatif.pdf"});
      response.type("application/pdf").send(document);
    }catch(error){next(error);}
  });
  app.post("/api/v1/identity-review/:id/decision",reviewerOnly,express.json({limit:"4kb"}),(request,response,next)=>{
    try{response.json({review:decideIdentityReview(db,reviewConfig,request.params.id,request.body)});}catch(error){next(error);}
  });
  app.use("/api/v1", express.json({ limit: "64kb" }));

  app.post("/api/v1/organizations/verification/start", (request, response, next) => {
    try {
      if (challengeRateLimited(request)) {
        response.status(429).json({ error: "too_many_challenges", message: "Trop de demandes depuis cette connexion. Réessayez plus tard." });
        return;
      }
      const challenge = startDomainVerification(db, request.body?.domain);
      response.status(201).json(challenge);
    } catch (error) { next(error); }
  });

  // Public identity lookup never discloses accounts or an unverified organization.
  app.get("/api/v1/organizations/by-domain/:domain", (request, response, next) => {
    try { response.json({ organization: publicOrganization(db, request.params.domain) }); }
    catch (error) { next(error); }
  });
  const requestLimits = new Map();
  app.post("/api/v1/access-requests", (request, response, next) => {
    try {
      const ip = String(request.ip || request.socket?.remoteAddress || "");
      const time = Date.now();
      const last = requestLimits.get(ip);
      const entry = !last || last.until < time ? { count: 0, until: time + 3600000 } : last;
      if (++entry.count > 10) {
        response.status(429).json({error:"rate_limited",message:"Trop de demandes depuis cet appareil"});
        return;
      }
      requestLimits.set(ip, entry);
      if(requestLimits.size>10000)for(const [key,value] of requestLimits)if(value.until < time)requestLimits.delete(key);
      const { administrators } = requestAccess(db, request.body || {});
      response.status(202).json({ accepted: true });
      for (const { email } of administrators || []) {
        void sendMail({ email, subject: "Nouvelle demande d'acces",
          text: "Une personne a demandé à rejoindre votre espace. Pour consulter la demande, ouvrez Administration → Demandes d’accès dans Verger Associations." });
      }
    } catch (error) { next(error); }
  });
  app.get("/api/v1/access-requests", withSession(db), (request, response, next) => {
    try { response.json({requests:listAccessRequests(db,request.account)}); }
    catch (error) { next(error); }
  });
  app.post("/api/v1/access-requests/:id/approve", withSession(db), async (request, response, next) => {
    try {
      const approval = decideAccessRequest(db, request.account, request.params.id, true);
      const emailed = approval.invitation ? await deliverInvitation(approval.invitation, approval.email) : await sendMail({email:approval.email,subject:"Retrouver votre espace",text:"Votre compte Verger Associations est déjà activé. Connectez-vous avec votre adresse e-mail et votre mot de passe, ou utilisez Mot de passe oublié. Vos droits existants sont inchangés."});
      response.json({ ...approval, emailed });
    }
    catch(error){next(error);}
  });
  app.post("/api/v1/access-requests/:id/reject", withSession(db), (request, response, next) => {
    try { response.json(decideAccessRequest(db,request.account,request.params.id,false)); }
    catch(error){next(error);}
  });

  // Only the server's DNS resolver can confirm domain control. The client
  // never sets a "verified" flag by itself.
  async function finishDomainRegistration(request, response, next, native) {
    try {
      const { account, organization, session } = await completeDomainVerification(db, request.body || {}, { dnsResolver, fileReader });
      if (!native) setSessionCookie(response, session.token, session.expiresAt, cookieSecure);
      response.status(201).json({
        account, organization,
        ...(native ? { sessionToken: session.token, expiresAt: session.expiresAt } : {}),
      });
    } catch (error) { next(error); }
  }

  app.post("/api/v1/organizations/verification/complete", (request, response, next) =>
    void finishDomainRegistration(request, response, next, false));

  app.post("/api/v1/native/organizations/verification/complete", requireNativeOrigin(nativeOrigins), (request, response, next) =>
    void finishDomainRegistration(request, response, next, true));

  app.post("/api/v1/login", (request, response, next) => {
    try {
      const account = authenticateAccount(db, request.body || {});
      const session = createSession(db, account);
      setSessionCookie(response, session.token, session.expiresAt, cookieSecure);
      response.json({ account, organization: organizationFor(account) });
    } catch (error) { next(error); }
  });

  app.post("/api/v1/native/login", requireNativeOrigin(nativeOrigins), (request, response, next) => {
    try {
      const account = authenticateAccount(db, request.body || {});
      const session = createSession(db, account);
      response.json({ account, organization: organizationFor(account), sessionToken: session.token, expiresAt: session.expiresAt });
    } catch (error) { next(error); }
  });

  app.post("/api/v1/password-reset/request", (request, response, next) => {
    try {
      if (!deliverPasswordReset) return response.status(503).json({ error: "recovery_unavailable", message: "La récupération par e-mail n’est pas configurée sur ce serveur." });
      if (challengeRateLimited(request, "reset-request")) return response.status(429).json({ error: "rate_limited", message: "Trop de demandes. Réessayez plus tard." });
      const delivery = requestPasswordReset(db, request.body || {});
      response.status(202).json({ accepted: true });
      if (delivery) Promise.resolve().then(() => deliverPasswordReset(delivery)).catch(() => {
        discardUndeliveredReset(db, delivery.code);
        console.error("Verger password reset email delivery failed");
      });
    } catch (error) { next(error); }
  });

  app.post("/api/v1/password-reset/complete", (request, response, next) => {
    try {
      if (challengeRateLimited(request, "reset-complete")) return response.status(429).json({ error: "rate_limited", message: "Trop de tentatives. Réessayez plus tard." });
      resetPassword(db, request.body || {});
      response.json({ ok: true });
    } catch (error) { next(error); }
  });

  // Optional identification, separate from the existing domain challenge.
  // A match never establishes legal authority or changes account permissions.
  app.post("/api/v1/organization/identity-review/start",withSession(db),(request,response,next)=>{
    try{
      if(!request.secure)throw new AuthorityError(403,"review_https_required","La transmission de justificatifs nécessite HTTPS.");
      if(challengeRateLimited(request,"review-start"))throw new AuthorityError(429,"rate_limited","Trop de demandes. Réessayez plus tard.");
      response.json({review:beginIdentityReview(db,reviewConfig,request.account,request.body?.identifier)});
    }catch(error){next(error);}
  });
  app.post("/api/v1/organization/identity-review/cancel",withSession(db),(request,response,next)=>{
    try{cancelIdentityReview(db,reviewConfig,request.account,request.body?.id);response.json({ok:true});}catch(error){next(error);}
  });
  app.post("/api/v1/organization/registry", withSession(db), async (request, response, next) => {
    try {
      const account = request.account;
      if (account.role !== "administrator" || account.needsPassword)
        throw new AuthorityError(403,"forbidden","Modification réservée à la présidence.");
      if (challengeRateLimited(request,"registry"))
        throw new AuthorityError(429,"registry_rate_limit","Trop de demandes depuis cette connexion. Réessayez plus tard.");
      const initial = db.prepare("SELECT * FROM organizations WHERE id=?").get(account.organizationId);
      if (!initial?.domain_verified_at) throw new AuthorityError(409,"domain_not_verified","Vérifiez d’abord le domaine de votre organisation.");
      if (request.body?.start === true) {
        return response.json({challenge:startRegistryDomainVerification(db,account)});
      } else if (request.body?.clear === true) {
        db.prepare("UPDATE organizations SET registry_identifier=NULL, registry_name=NULL, registry_siren=NULL, registry_verified_at=NULL, registry_rna=NULL, registry_link_domain=NULL, registry_linked_at=NULL, registry_mode=NULL WHERE id=?").run(account.organizationId);
      } else {
        // Verify an account-specific, one-use challenge against the already verified site.
        const proof = await proveRegistryDomain(db,account,request.body);
        const result = await verifyAssociationRegistry(request.body?.identifier, initial.name);
        transaction(db, () => {
          const current = accountFromSessionToken(db, request.sessionToken);
          if (!current || !current.active || current.id !== account.id || current.role !== "administrator" || current.needsPassword || current.organizationId !== account.organizationId)
            throw new AuthorityError(403,"forbidden","Modification réservée à la présidence.");
          const latest = db.prepare("SELECT * FROM organizations WHERE id=?").get(account.organizationId);
          if (!latest || latest.name !== initial.name || latest.domain !== initial.domain)
            throw new AuthorityError(409,"registry_name_changed","Le nom ou le domaine de l’association a changé. Réessayez.");
          consumeRegistryDomainProof(db,current,proof);
          establishRegistryLink(db,latest,result,proof);
        });
      }
      response.json({ organization:organizationFor(account) });
    } catch (error) { next(error); }
  });

  app.patch("/api/v1/organization/profile", withSession(db), (request, response, next) => {
    try {
      if (request.account.role !== "administrator") {
        return response.status(403).json({ error: "forbidden", message: "Modification réservée à la présidence." });
      }
      const { name, description } = request.body || {};
      if (typeof name !== "string" || !name.trim() || name.trim().length > 180 ||
          typeof description !== "string" || description.trim().length > 1000) {
        return response.status(400).json({ error: "invalid_profile", message: "Renseignez un nom valide et une description de 1 000 caractères maximum." });
      }
      db.prepare("UPDATE organizations SET registry_verified_at = CASE WHEN name = ? THEN registry_verified_at ELSE NULL END, name = ?, description = ? WHERE id = ?")
        .run(name.trim(), name.trim(), description.trim(), request.account.organizationId);
      response.json({ organization: organizationFor(request.account) });
    } catch (error) { next(error); }
  });

  app.post("/api/v1/logout", withSession(db), (request, response, next) => {
    try {
      revokeSession(db, request.sessionToken);
      if (request.sessionKind === "cookie") clearSessionCookie(response, cookieSecure);
      response.json({ ok: true });
    } catch (error) { next(error); }
  });

  if (issueTransportTicket) {
    app.post("/api/v1/sync/ticket", withSession(db), (request, response, next) => {
      try {
        response.json(issueTransportTicket(request.sessionToken));
      } catch (error) { next(error); }
    });
  }

  if (governanceHttps) {
    function governanceAccount(request) {
      if (request.account.needsPassword) throw new AuthorityError(403, "forbidden", "Choisissez votre mot de passe avant d’accéder aux dossiers.");
      return request.account;
    }

    app.get("/api/v1/sync/governance", withSession(db), (request, response, next) => {
      try {
        const state = governanceHttps.read(governanceAccount(request));
        response.json(request.query.revision === String(state.revision) ? {revision:state.revision} : state);
      } catch (error) { next(error); }
    });

    app.post("/api/v1/sync/governance", withSession(db), express.json({limit:"32kb"}), (request, response, next) => {
      try {
        response.json(governanceHttps.apply(governanceAccount(request), request.body));
      } catch (error) { next(error); }
    });
  }

  app.get("/api/v1/session", withSession(db), (request, response) => {
    response.json({ account: request.account, organization: organizationFor(request.account) });
  });

  app.get("/api/v1/organization/theme", withSession(db), (request, response, next) => {
    try {
      const { organizationId } = request.account;
      const { themeColor } = db.prepare("SELECT theme_color AS themeColor FROM organizations WHERE id = ?").get(organizationId);
      response.json({ organizationId, themeColor });
    } catch (error) { next(error); }
  });

  app.patch("/api/v1/organization/theme", withSession(db), (request, response, next) => {
    try {
      const { organizationId, role, needsPassword } = request.account;
      if (role !== "administrator" || needsPassword) {
        throw new AuthorityError(403, "forbidden", "La couleur est réservée à l’administration de l’association.");
      }
      const { themeColor } = request.body || {};
      if (typeof themeColor !== "string" || !/^#[a-f0-9]{6}$/i.test(themeColor)) {
        throw new AuthorityError(400, "invalid_theme_color", "Choisissez une couleur au format #RRGGBB.");
      }
      const color = themeColor.toLowerCase();
      db.prepare("UPDATE organizations SET theme_color = ? WHERE id = ?").run(color, organizationId);
      response.json({ organizationId, themeColor: color });
    } catch (error) { next(error); }
  });

  // All signed-in roles can read the aggregate for their own association.
  // Never expose the private account directory to non-administrators.
  app.get("/api/v1/organization/member-count", withSession(db), (request, response, next) => {
    try {
      const account = request.account;
      if (account.needsPassword) throw new AuthorityError(403,"password_required","Définissez d’abord votre mot de passe.");
      response.json({organizationId:account.organizationId,memberCount:organizationMemberCount(db,account.organizationId)});
    } catch (error) { next(error); }
  });

  // Opt-in directory, separate from the private administrative account registry.
  app.get("/api/v1/organization/member-directory", withSession(db), (request, response, next) => {
    try {
      const account = request.account;
      if (!account.active || account.needsPassword) throw new AuthorityError(403, "forbidden", "Accès réservé aux comptes actifs.");
      const organizationId = account.organizationId;
      const enabled = organizationModules(db, organizationId).includes(MEMBER_DIRECTORY);
      const result = { organizationId, enabled };
      if (enabled && request.query.includeMembers === "1") {
        result.members = db.prepare(`SELECT display_name AS displayName, role FROM accounts
          WHERE organization_id = ? AND active = 1 AND deleted_at IS NULL
          ORDER BY display_name COLLATE NOCASE, role`).all(organizationId);
      }
      response.set("Cache-Control", "no-store").json(result);
    } catch (error) { next(error); }
  });

  app.patch("/api/v1/organization/member-directory", withSession(db), (request, response, next) => {
    try {
      const { organizationId, role, needsPassword, active } = request.account;
      if (!active || role !== "administrator" || needsPassword) throw new AuthorityError(403, "forbidden", "Réglages réservés à l’administration.");
      const { enabled } = request.body || {};
      if (typeof enabled !== "boolean") throw new AuthorityError(400, "invalid_module", "Choisissez un état valide pour l’annuaire.");
      const modules = organizationModules(db, organizationId).filter(module => module !== MEMBER_DIRECTORY);
      if (enabled) modules.push(MEMBER_DIRECTORY);
      db.prepare("UPDATE organizations SET modules_json = ? WHERE id = ?").run(JSON.stringify(modules), organizationId);
      response.set("Cache-Control", "no-store").json({ organizationId, enabled });
    } catch (error) { next(error); }
  });

  // Authoritative account directory, independent of local Automerge member records.
  app.get("/api/v1/accounts", withSession(db), (request, response, next) => {
    try {
      const actor = request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Accès réservé à la présidence.");
      const accounts = db.prepare(`SELECT id,email,display_name AS displayName,role,member_id AS memberId,active,
        password_hash = 'invitation-only' AS needsPassword,created_at AS createdAt
        FROM accounts WHERE organization_id = ? AND deleted_at IS NULL ORDER BY email`).all(actor.organizationId)
        .map(row=>({...row,active:Boolean(row.active),needsPassword:Boolean(row.needsPassword)}));
      const invitations = db.prepare(`SELECT i.id,i.email,i.role,i.expires_at AS expiresAt,i.member_id AS memberId
        FROM invitations i LEFT JOIN accounts a ON a.organization_id=i.organization_id AND a.email=i.email
        WHERE i.organization_id=? AND i.used_at IS NULL AND i.expires_at > ? AND a.id IS NULL
        ORDER BY i.created_at DESC`).all(actor.organizationId,new Date().toISOString());
      const messaging = db.prepare("SELECT CASE WHEN group_link IS NULL THEN 'reserved' ELSE 'ready' END AS state,sync_stage AS stage,sync_at AS updatedAt FROM messaging_groups WHERE organization_id=?").get(actor.organizationId) || {state:"missing"};
      response.json({accounts,invitations,messaging});
    } catch (error) { next(error); }
  });

  app.patch("/api/v1/accounts/:id/role", withSession(db), (request, response, next) => {
    try {
      const actor = request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Accès réservé à la présidence.");
      const role = request.body?.role;
      if (!ACCOUNT_ROLES.includes(role)) throw new AuthorityError(400,"invalid_role","Rôle de compte invalide.");
      transaction(db, () => {
        const target = db.prepare("SELECT id,role,active FROM accounts WHERE id=? AND organization_id=? AND deleted_at IS NULL").get(request.params.id,actor.organizationId);
        if (!target) throw new AuthorityError(404,"account_not_found","Compte introuvable.");
        if (!target.active) throw new AuthorityError(409,"account_disabled","Ce compte est désactivé.");
        if (target.role === role) return;
        if (target.id === actor.id) throw new AuthorityError(409,"self_role_change","Un autre administrateur doit modifier votre propre rôle.");
        if (role === "administrator" && request.body?.confirmAdministrator !== true) throw new AuthorityError(400,"confirmation_required","Confirmez explicitement l’attribution des droits de présidence.");
        const stamp = new Date().toISOString();
        db.prepare("UPDATE accounts SET role=? WHERE id=? AND organization_id=?").run(role,target.id,actor.organizationId);
        db.prepare("DELETE FROM sessions WHERE account_id=?").run(target.id);
        db.prepare(`INSERT INTO audit_log(organization_id,account_id,action,entity_type,entity_id,details_json,created_at)
          VALUES (?,?, 'account.role_changed','account',?,?,?)`).run(actor.organizationId,actor.id,target.id,JSON.stringify({from:target.role,to:role}),stamp);
      });
      response.json({ok:true});
    } catch (error) { next(error); }
  });

  // Delete an account without touching the association, its local documents or its chat registry.
  // Keep anonymized references only when historical polls/votes or issued invitations need them.
  app.delete("/api/v1/accounts/:id", withSession(db), (request, response, next) => {
    try {
      const actor = request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Accès réservé à la présidence.");
      const result = transaction(db, () => {
        const target = db.prepare("SELECT id,email,role,active FROM accounts WHERE id=? AND organization_id=? AND deleted_at IS NULL").get(request.params.id,actor.organizationId);
        if (!target) throw new AuthorityError(404,"account_not_found","Compte introuvable.");
        if (target.id === actor.id) throw new AuthorityError(409,"self_deletion","Vous ne pouvez pas supprimer votre propre compte. Un autre responsable habilité doit intervenir.");
        if (request.body?.confirmEmail !== target.email) throw new AuthorityError(400,"confirmation_required","Confirmez l’adresse e-mail du compte à supprimer.");
        // Do not permit a deletion/recreation to create two votes in an ongoing consultation.
        const openPoll = db.prepare(`SELECT 1 FROM polls p WHERE p.organization_id=? AND p.status='open'
          AND (p.created_by_account_id=? OR EXISTS(SELECT 1 FROM poll_responses r WHERE r.poll_id=p.id AND r.account_id=?)) LIMIT 1`).get(actor.organizationId,target.id,target.id);
        if (openPoll) throw new AuthorityError(409,"open_consultation","Ce compte participe à une consultation ouverte. Clôturez ou annulez cette consultation avant de le supprimer.");
        const stamp = new Date().toISOString();
        db.prepare("DELETE FROM sessions WHERE account_id=?").run(target.id);
        db.prepare("DELETE FROM password_resets WHERE account_id=?").run(target.id);
        db.prepare("DELETE FROM invitations WHERE organization_id=? AND email=?").run(actor.organizationId,target.email);
        db.prepare("DELETE FROM access_requests WHERE organization_id=? AND email=?").run(actor.organizationId,target.email);
        const hasHistory = Boolean(db.prepare(`SELECT 1 AS found WHERE
          EXISTS(SELECT 1 FROM polls WHERE created_by_account_id=?) OR
          EXISTS(SELECT 1 FROM poll_responses WHERE account_id=?) OR
          EXISTS(SELECT 1 FROM invitations WHERE created_by_account_id=?)`).get(target.id,target.id,target.id));
        if (hasHistory) {
          db.prepare(`UPDATE accounts SET email=?,password_hash='deleted-account',display_name='',member_id=NULL,
            active=0,messaging_allowed=0,deleted_at=? WHERE id=?`).run("deleted-"+randomUUID()+"@invalid.invalid",stamp,target.id);
        } else {
          db.prepare("DELETE FROM accounts WHERE id=?").run(target.id);
        }
        db.prepare(`INSERT INTO audit_log(organization_id,account_id,action,entity_type,entity_id,details_json,created_at)
          VALUES (?,?,'account.deleted','account',?,?,?)`).run(actor.organizationId,actor.id,target.id,JSON.stringify({role:target.role,historyRetained:hasHistory}),stamp);
        return {ok:true,historyRetained:hasHistory};
      });
      response.json(result);
    } catch (error) { next(error); }
  });

  // Cancel an unaccepted invitation without deleting an account that has since been activated.
  app.delete("/api/v1/account-invitations/:id", withSession(db), (request,response,next) => {
    try {
      const actor=request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Accès réservé à la présidence.");
      transaction(db,()=>{
        const invitation=db.prepare("SELECT email FROM invitations WHERE id=? AND organization_id=? AND used_at IS NULL").get(request.params.id,actor.organizationId);
        if (!invitation) throw new AuthorityError(404,"invitation_not_found","Invitation introuvable.");
        if (request.body?.confirmEmail !== invitation.email) throw new AuthorityError(400,"confirmation_required","Confirmez l’adresse de l’invitation.");
        if (db.prepare("SELECT 1 FROM accounts WHERE organization_id=? AND email=?").get(actor.organizationId,invitation.email)) throw new AuthorityError(409,"account_exists","Le compte est désormais inscrit. Actualisez le registre.");
        db.prepare("DELETE FROM invitations WHERE organization_id=? AND email=?").run(actor.organizationId,invitation.email);
        db.prepare("DELETE FROM access_requests WHERE organization_id=? AND email=?").run(actor.organizationId,invitation.email);
        db.prepare(`INSERT INTO audit_log(organization_id,account_id,action,entity_type,entity_id,created_at)
          VALUES (?,?,'invitation.deleted','invitation',?,?)`).run(actor.organizationId,actor.id,request.params.id,new Date().toISOString());
      });
      response.json({ok:true});
    } catch(error) { next(error); }
  });

  // One canonical group per verified association. A reservation is durable across crashes:
  // another device cannot silently create a replacement while the owner is recovering.
  function requireMessagingAccess(actor) {
    if (actor.needsPassword) throw new AuthorityError(403,"activation_required","Activez d’abord votre compte.");
    const row = db.prepare("SELECT messaging_allowed FROM accounts WHERE id = ? AND organization_id = ? AND active = 1").get(actor.id,actor.organizationId);
    if (!row?.messaging_allowed) throw new AuthorityError(403,"messaging_excluded","Votre accès à la messagerie a été désactivé par l’association.");
  }
  app.get("/api/v1/messaging/members", withSession(db), (request, response, next) => {
    try {
      const actor = request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Réglages réservés à la présidence.");
      const members = db.prepare("SELECT id,email,display_name AS displayName,role,messaging_allowed AS allowed FROM accounts WHERE organization_id = ? AND active = 1 ORDER BY email").all(actor.organizationId);
      response.json({members:members.map(member=>({...member,allowed:Boolean(member.allowed)}))});
    } catch (error) { next(error); }
  });
  app.patch("/api/v1/messaging/members/:id", withSession(db), (request, response, next) => {
    try {
      const actor = request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Réglages réservés à la présidence.");
      const { allowed } = request.body || {};
      if (typeof allowed !== "boolean") throw new AuthorityError(400,"invalid_access","Choisissez un accès valide.");
      if (request.params.id === actor.id && !allowed) throw new AuthorityError(409,"self_exclusion","Vous ne pouvez pas exclure votre propre compte de la messagerie.");
      const result = db.prepare("UPDATE accounts SET messaging_allowed = ? WHERE id = ? AND organization_id = ? AND active = 1").run(allowed ? 1 : 0,request.params.id,actor.organizationId);
      if (!result.changes) throw new AuthorityError(404,"account_not_found","Compte introuvable.");
      response.json({ok:true});
    } catch (error) { next(error); }
  });
  app.get("/api/v1/messaging/group", withSession(db), (request, response, next) => {
    try {
      requireMessagingAccess(request.account);
      const row = db.prepare("SELECT group_link,sync_stage,sync_at FROM messaging_groups WHERE organization_id = ?").get(request.account.organizationId);
      const admin = request.account.role === "administrator";
      response.json({state: row?.group_link ? "ready" : row ? "reserved" : "missing", link:row?.group_link || null,
        ...(admin ? {stage:row?.sync_stage || null,updatedAt:row?.sync_at || null} : {})});
    } catch (error) { next(error); }
  });

  app.post("/api/v1/messaging/group/reserve", withSession(db), (request, response, next) => {
    try {
      const actor = request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Création réservée à la présidence.");
      requireMessagingAccess(actor);
      const device = String(request.body?.device || "");
      if (!/^[a-f0-9-]{36}$/i.test(device)) throw new AuthorityError(400,"invalid_device","Identifiant d’appareil invalide.");
      const result = transaction(db, () => {
        db.prepare("INSERT OR IGNORE INTO messaging_groups (organization_id, creation_device, created_at) VALUES (?, ?, ?)").run(actor.organizationId, device, new Date().toISOString());
        const row = db.prepare("SELECT * FROM messaging_groups WHERE organization_id = ?").get(actor.organizationId);
        return {state:row.group_link ? "ready" : "reserved", canCreate:!row.group_link && row.creation_device === device, link:row.group_link || null};
      });
      response.json(result);
    } catch (error) { next(error); }
  });

  // Only an authenticated administrator with a recovered local owner group reports progress.
  // Never send or store a raw SimpleX URL or error body in diagnostic fields.
  app.post("/api/v1/messaging/group/report", withSession(db), (request,response,next)=>{
    try {
      const actor=request.account;
      if(actor.role!=="administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Action réservée à la présidence.");
      requireMessagingAccess(actor);
      const {device,stage,recoverExisting}=request.body||{};
      if(typeof device!=="string" || !/^[a-f0-9-]{36}$/i.test(device) || !["local_group_found","reading_link","creating_link","invalid_link","publishing","link_unavailable","server_rejected","network_error"].includes(stage)) throw new AuthorityError(400,"invalid_stage","État de synchronisation invalide.");
      const row=db.prepare("SELECT creation_device,group_link FROM messaging_groups WHERE organization_id=?").get(actor.organizationId);
      if(!row || (row.creation_device!==device && recoverExisting!==true)) throw new AuthorityError(409,"group_reserved","Réservation non accessible.");
      if(!row.group_link) db.prepare("UPDATE messaging_groups SET sync_stage=?,sync_at=? WHERE organization_id=? AND group_link IS NULL").run(stage,new Date().toISOString(),actor.organizationId);
      response.json({ok:true});
    } catch(error){ next(error); }
  });

  app.put("/api/v1/messaging/group", withSession(db), (request, response, next) => {
    try {
      const actor = request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403,"forbidden","Publication réservée à la présidence.");
      requireMessagingAccess(actor);
      const device = String(request.body?.device || "");
      const link = request.body?.link;
      if (!/^[a-f0-9-]{36}$/i.test(device) || !validMessagingLink(link)) throw new AuthorityError(400,"invalid_group","Invitation de groupe invalide.");
      transaction(db, () => {
        const row = db.prepare("SELECT * FROM messaging_groups WHERE organization_id = ?").get(actor.organizationId);
        if (!row) throw new AuthorityError(409,"group_reserved","Réservez d’abord le groupe.");
        if (row.group_link) {
          if (row.group_link !== link) throw new AuthorityError(409,"group_exists","Un groupe est déjà associé. Aucun remplacement automatique.");
          return; // A retry never changes the existing canonical link.
        }
        // A second administrator may recover a PRE-EXISTING group when the
        // original reservation has no published invitation. Creation stays reserved
        // to the original device; the client must identify the local owner group.
        if (row.creation_device !== device && request.body?.recoverExisting !== true) throw new AuthorityError(409,"group_reserved","Retrouvez le groupe existant sur son appareil d’origine.");
        db.prepare("UPDATE messaging_groups SET group_link = ?,sync_stage='ready',sync_at=? WHERE organization_id = ? AND group_link IS NULL").run(link,new Date().toISOString(), actor.organizationId);
      });
      response.json({state:"ready",link});
    } catch (error) { next(error); }
  });

  app.patch("/api/v1/account/profile", withSession(db), (request, response, next) => {
    try { response.json({ account: updateAccountProfile(db, request.account, request.body || {}) }); }
    catch (error) { next(error); }
  });

  app.post("/api/v1/invitations", withSession(db), async (request, response, next) => {
    try {
      const { email, role, memberId } = request.body || {};
      const invitation = transaction(db, () => createInvitation(db, request.account, { email, role, memberId }));
      const emailed = await deliverInvitation(invitation, String(email).trim().toLowerCase());
      response.status(201).json({ ...invitation, emailed });
    } catch (error) { next(error); }
  });

  // Resend an invitation for a saved member, without duplicating an account or changing its role.
  app.post("/api/v1/invitations/resend", withSession(db), async (request, response, next) => {
    try {
      const actor = request.account;
      if (actor.role !== "administrator" || actor.needsPassword) throw new AuthorityError(403, "forbidden", "Action réservée à la présidence.");
      if (challengeRateLimited(request, "invitation-resend")) throw new AuthorityError(429, "rate_limited", "Trop de renvois. Réessayez plus tard.");
      const email = String(request.body?.email || "").trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AuthorityError(400, "invalid_email", "Adresse e-mail invalide.");
      const existing = db.prepare("SELECT id, email, active, password_hash FROM accounts WHERE organization_id = ? AND email = ?").get(actor.organizationId, email);
      const org = organizationFor(actor);
      if (existing) {
        if (!existing.active) throw new AuthorityError(409, "account_disabled", "Ce compte est désactivé.");
        if (existing.password_hash === "invitation-only") {
          const invitation = transaction(db, () => createInvitation(db, actor, {email:existing.email,role:"member",memberId:request.body?.memberId || null}));
          const emailed = await deliverInvitation(invitation, existing.email);
          return response.json({kind:"invitation", emailed, ...(emailed ? {} : {token:invitation.token}), role:invitation.role});
        }
        const emailed = await sendMail({email:existing.email,subject:"Retrouver votre espace",text:
          "Votre compte Verger Associations est déjà activé pour " + org.name + " (" + (org.domain || "") + "). Connectez-vous avec cette adresse et votre mot de passe. Si vous l’avez oublié, utilisez « Mot de passe oublié » dans l’application."});
        return response.json({kind:"active", emailed});
      }
      const previous = db.prepare("SELECT role, member_id FROM invitations WHERE organization_id = ? AND email = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(actor.organizationId, email);
      const role = previous?.role || request.body?.role || "member";
      const memberId = previous?.member_id || request.body?.memberId || null;
      const invitation = transaction(db, () => createInvitation(db, actor, {email,role,memberId}));
      const emailed = await deliverInvitation(invitation, email);
      response.json({kind:"invitation", emailed, ...(emailed ? {} : {token:invitation.token}), role:invitation.role});
    } catch (error) { next(error); }
  });

  app.post("/api/v1/invitations/accept", (request, response, next) => {
    try {
      if (challengeRateLimited(request, "invitation")) {
        return response.status(429).json({ error: "rate_limited", message: "Trop de tentatives. Réessayez plus tard." });
      }
      const { account, session } = acceptInvitation(db, { ...request.body, createLoginSession: true });
      setSessionCookie(response, session.token, session.expiresAt, cookieSecure);
      const organization = organizationFor(account);
      response.status(201).json({ account, organization });
    } catch (error) { next(error); }
  });

  app.post("/api/v1/native/invitations/accept", requireNativeOrigin(nativeOrigins), (request, response, next) => {
    try {
      if (challengeRateLimited(request, "invitation")) {
        return response.status(429).json({ error: "rate_limited", message: "Trop de tentatives. Réessayez plus tard." });
      }
      const { account, session } = acceptInvitation(db, { ...request.body, createLoginSession: true });
      const organization = organizationFor(account);
      response.status(201).json({ account, organization, sessionToken: session.token, expiresAt: session.expiresAt });
    } catch (error) { next(error); }
  });

  app.get("/api/v1/polls", withSession(db), (request, response, next) => {
    try { response.json({ polls: listPolls(db, request.account) }); }
    catch (error) { next(error); }
  });

  app.post("/api/v1/polls", withSession(db), (request, response, next) => {
    try { response.status(201).json({ poll: createPoll(db, request.account, request.body || {}) }); }
    catch (error) { next(error); }
  });

  app.get("/api/v1/polls/:pollId", withSession(db), (request, response, next) => {
    try { response.json({ poll: getPoll(db, request.account, request.params.pollId) }); }
    catch (error) { next(error); }
  });

  app.patch("/api/v1/polls/:pollId", withSession(db), (request, response, next) => {
    try {
      response.json({ poll: updatePollBeforeResponses(db, request.account, request.params.pollId, request.body || {}) });
    } catch (error) { next(error); }
  });

  app.put("/api/v1/polls/:pollId/response", withSession(db), (request, response, next) => {
    try {
      response.json(saveResponse(db, request.account, request.params.pollId, request.body?.optionId));
    } catch (error) { next(error); }
  });

  app.post("/api/v1/polls/:pollId/close", withSession(db), (request, response, next) => {
    try { response.json({ results: closePoll(db, request.account, request.params.pollId) }); }
    catch (error) { next(error); }
  });

  app.post("/api/v1/polls/:pollId/cancel", withSession(db), (request, response, next) => {
    try { response.json(cancelPoll(db, request.account, request.params.pollId, request.body?.reason)); }
    catch (error) { next(error); }
  });

  app.get("/api/v1/polls/:pollId/results", withSession(db), (request, response, next) => {
    try { response.json({ results: memberResults(db, request.account, request.params.pollId) }); }
    catch (error) { next(error); }
  });

  app.get("/api/v1/public/polls/:pollId/results", (request, response, next) => {
    try {
      response.set("Cache-Control", "public, max-age=60");
      response.json({ results: publicResults(db, request.params.pollId) });
    } catch (error) { next(error); }
  });

  app.use("/api/v1", (_request, response) => {
    response.status(404).json({ error: "route_not_found", message: "Service demandé introuvable" });
  });

  app.use("/api/v1", (error, _request, response, _next) => {
    if (error.type === "entity.parse.failed") {
      response.status(400).json({ error: "invalid_json", message: "Requête JSON invalide" });
      return;
    }
    const status = Number(error?.status) || 500;
    if (status >= 500) { if (_request.path.includes("identity-review")) console.error("Identity review request failed."); else console.error(error); }
    response.status(status).json({
      error: error?.code || "internal_error",
      message: status >= 500 ? "Erreur interne" : error.message,
    });
  });
}

function withSession(db) {
  return (request, response, next) => {
    const session = sessionTokenFromRequest(request);
    const account = accountFromSessionToken(db, session.token);
    if (!account) {
      response.status(401).json({ error: "authentication_required", message: "Authentification requise" });
      return;
    }
    request.account = account;
    request.sessionToken = session.token;
    request.sessionKind = session.kind;
    next();
  };
}

export function sessionTokenFromRequest(request) {
  const authorization = String(request?.headers?.authorization || "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (match?.[1]) return { token: match[1].trim(), kind: "bearer" };
  return {
    token: parseCookies(request?.headers?.cookie)[COOKIE] || "",
    kind: "cookie",
  };
}

function setSessionCookie(response, token, expiresAt, secure) {
  const parts = [
    `${COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Expires=${new Date(expiresAt).toUTCString()}`,
  ];
  if (secure) parts.push("Secure");
  response.setHeader("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(response, secure) {
  const parts = [
    `${COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ];
  if (secure) parts.push("Secure");
  response.setHeader("Set-Cookie", parts.join("; "));
}

function sameOrigin(request, allowedOrigins = []) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    if (allowedOrigins.includes(originUrl.origin)) return true;
    const forwardedHost = String(request.headers["x-forwarded-host"] || "").split(",")[0].trim();
    const host = forwardedHost || String(request.headers.host || "").trim();
    if (!host || originUrl.host !== host) return false;

    const forwardedProto = String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim();
    if (forwardedProto) return originUrl.protocol === `${forwardedProto}:`;
    if (request.socket?.encrypted) return originUrl.protocol === "https:";

    // A local development/reverse proxy may terminate HTTPS before forwarding
    // the request over plain HTTP while preserving the original Host header.
    return true;
  } catch {
    return false;
  }
}


function requireNativeOrigin(nativeOrigins) {
  return (request, response, next) => {
    const origin = normalizedOrigin(request.headers.origin);
    if (!origin || !nativeOrigins.includes(origin)) {
      response.status(403).json({ error: "native_origin_rejected", message: "Origine native refusée" });
      return;
    }
    next();
  };
}

function normalizedOrigin(value) {
  if (!value) return "";
  try { return new URL(String(value)).origin; }
  catch { return ""; }
}

