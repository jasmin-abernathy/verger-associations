import { governanceSocketUrl } from "../src/shared-governance.js";
import { createActivityAlerts } from "../src/activity-alerts.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createInitialState } from "../src/domain.js";
import { DEFAULT_MODULES, renderSetupWizard } from "../src/setup.js";
import { renderView } from "../src/views.js";
import { renderRoleEntry, ENTRY_ROLES, roleForAccount } from "../src/role-entry.js";
import { associationPalette, contrastRatio } from "../src/theme-palette.js";
import { createRememberedSessionStore, SESSION_ORIGIN } from "../src/remembered-session.js";

const s = {
  name: "Les <Amis> du Verger", description: "Accueil & entraide",
  step: 0, modules: [...DEFAULT_MODULES], themeColor: "#315f3a",
  email: "", domain: "", challenge: null, logoDataUrl: "",
};

test("assistant de configuration : nom échappé, modules, contact et code DNS", () => {
  const first = renderSetupWizard(s, "");
  assert.match(first, /data-form="setup-identity"/);
  assert.match(first, /Les &lt;Amis&gt; du Verger/);
  assert.doesNotMatch(first, /value="Les <Amis>/);
  const second = renderSetupWizard({ ...s, step: 1 }, "");
  assert.match(second, /name="module" value="chat"/);
  assert.match(second, /name="logo" type="file"/);
  const owner = renderSetupWizard({ ...s, step: 2 }, "");
  assert.match(owner, /name="domain"/);
  assert.match(owner, /name="password"/);
  const verify = renderSetupWizard({ ...s, step: 3, challenge: {
    domain: "asso.fr", dnsName: "_verger.asso.fr",
    dnsValue: "verger-domain-verification=test-string", expiresAt: "2026-11-06T18:00:00Z",
  } }, "");
  assert.match(verify, /_verger\.asso\.fr/);
  assert.match(verify, /verger-domain-verification=test-string/);
  assert.doesNotMatch(verify, /name="password"/);
});

test("deux méthodes de validation disponibles avec le même défi", () => {
  const challenge = {
    domain: "asso.fr", dnsName: "_verger.asso.fr",
    dnsValue: "verger-domain-verification=test-code",
    fileName: "verger-verification.txt",
    fileUrl: "https://asso.fr/verger-verification.txt",
    fileContents: "verger-domain-verification=test-code\n",
    expiresAt: "2026-11-06T22:00:00Z",
  };
  const original = renderSetupWizard({ ...s, step: 3, method: "dns", challenge }, "");
  assert.match(original, /data-action="setup-method" data-method="dns"/);
  assert.match(original, /data-action="setup-method" data-method="file"/);
  assert.match(original, /TXT/);
  assert.match(original, /Vérifier le DNS et créer mon espace/);
  const alternate = renderSetupWizard({ ...s, step: 3, method: "file", challenge }, "");
  assert.match(alternate, /Télécharger verger-verification\.txt/);
  assert.match(alternate, /https:\/\/asso\.fr\/verger-verification\.txt/);
  assert.match(alternate, /Vérifier le fichier et créer mon espace/);
  assert.doesNotMatch(alternate, /name="password"/);
});

test("les outils sensibles sont absents des écrans membre et accessibles à l'admin", () => {
  const state = createInitialState("Association pilote");
  const regular = { authority: { account: { role: "member", organizationId: state.organization.id } } };
  const admin = { authority: { account: { role: "administrator", organizationId: state.organization.id } } };
  assert.match(renderView("settings", state, regular), /Accès réservé/);
  assert.doesNotMatch(renderView("settings", state, regular), /Jeton Sync/);
  assert.match(renderView("members", state, regular), /Accès réservé/);
  assert.match(renderView("settings", state, admin), /Jeton Sync/);
  assert.match(renderView("admin", state, admin), /Gérer les membres/);
  assert.equal(renderView("admin", state, regular), "");
  assert.doesNotMatch(renderView("more", state, regular), /Administration|Espace responsable|data-view="admin"/);
  assert.match(renderView("more", state, admin), /data-view="admin"/);
  for (const role of ["reader", "facilitator"]) {
    const other = {authority:{account:{role,organizationId:state.organization.id}}};
    assert.doesNotMatch(renderView("more",state,other), /Administration|data-view="admin"/);
    assert.equal(renderView("admin",state,other), "");
  }
  assert.doesNotMatch(renderView("admin", state, regular), /Jeton Sync/);
});

test("accueil : Bénévoles, Bureau / fondateurs puis Présidence / coprésidence, sans privilège implicite", () => {
  assert.deepEqual(ENTRY_ROLES.map(x => x.key), ["volunteer","founders","presidents"]);
  const home = renderRoleEntry({view:"choices"});
  const locations = ["Bénévoles","Bureau / fondateurs","Présidence / coprésidence"].map(label=>home.indexOf(label));
  assert.ok(locations.every(n=>n>0) && locations[0]<locations[1] && locations[1]<locations[2]);
  assert.match(renderRoleEntry({view:"login",role:"volunteer"}), /data-form="entry-login"/);
  assert.match(renderRoleEntry({view:"login",role:"founders"}), /data-action="entry-request"/);
  assert.match(renderRoleEntry({view:"login",role:"presidents"}), /data-action="entry-request"/);
  assert.match(renderRoleEntry({view:"request",role:"presidents"}), /name="requestRole"/);
  assert.match(renderRoleEntry({view:"request",role:"presidents"}), /name="joinCode" maxlength/);
  assert.match(renderRoleEntry({view:"request",role:"volunteer"}), /data-form="entry-request"/);
  const accept = renderRoleEntry({view:"accept",role:"founders"});
  assert.match(accept, /data-form="entry-accept"/);
  assert.match(accept, /name="password" type="password" required/);
  assert.match(accept, /name="passwordConfirm"/);
  const known = renderRoleEntry({view:"login",role:"volunteer",domain:"b.example",associations:[{name:"A",domain:"a.example"},{name:"B",domain:"b.example"}]});
  assert.match(known, /<option value="b.example" selected>B/);
  assert.match(known, /Autre association/);
  assert.doesNotMatch(known, /name="newDomain"/);
  assert.equal(roleForAccount({role:"administrator"}),"presidents");
  assert.equal(roleForAccount({role:"facilitator"}),"founders");
  assert.equal(roleForAccount({role:"member"}),"volunteer");
  assert.equal(roleForAccount({role:"reader"}),"volunteer");
  assert.doesNotMatch(home, /<script/i);
});

test("palette déclinée automatiquement, contraste sur toutes les couleurs de base", () => {
  for (const color of ["#eddd53","#dd668a","#186bd5","#111111","#eeeeee","#315f3a","#684887"]) {
    for (const dark of [false,true]) {
      const p=associationPalette(color,dark);
      for (const key of ["--bg","--surface","--surface-2","--border","--green","--green-strong","--green-soft","--button-text"]) assert.match(p[key],/^#[a-f0-9]{6}$/i);
      assert.ok(contrastRatio(p["--green"],p["--button-text"])>=4.5,color+" button "+dark);
      assert.ok(contrastRatio(p["--green-strong"],p["--surface-2"])>=4.5,color+" link "+dark);
    }
  }
  assert.notEqual(associationPalette("#df647a")["--bg"],associationPalette("#4473c4")["--bg"]);
  assert.notEqual(associationPalette("#df647a")["--surface-2"],associationPalette("#4473c4")["--surface-2"]);
  assert.equal(associationPalette("red")["--bg"],associationPalette("#315f3a")["--bg"]);
});

test("messagerie : présidence invitée à créer le groupe sans code, bénévoles invités à le rejoindre", () => {
  const state=createInitialState("ALDEBARAN");
  const admin=renderView("chat",state,{embeddedSimplex:true,authority:{account:{role:"administrator",organizationId:state.organization.id}}});
  const volunteer=renderView("chat",state,{embeddedSimplex:true,authority:{account:{role:"member",organizationId:state.organization.id}}});
  assert.match(admin,/Créer ou ouvrir le groupe/);
  assert.match(admin,/invitation sera mise à disposition/);
  assert.match(volunteer,/Aucun lien à saisir/);
  assert.match(volunteer,/Ouvrir la messagerie/);
  assert.doesNotMatch(volunteer,/Créer ou ouvrir le groupe/);
});


test("member role selectors preserve old labels and administration shows activation requests", () => {
  const state=createInitialState("ALDEBARAN");
  state.members.one={id:"one",name:"Test",role:"Ancien rôle",contact:"test@example.org"};
  const context={authority:{account:{role:"administrator",organizationId:state.organization.id},accessRequests:[{id:"request",email:"test@example.org",role:"administrator",existingRole:"facilitator",accountState:"activation"}]}};
  const members=renderView("members",state,context);
  assert.match(members, /<select name="role">/);
  assert.doesNotMatch(members, /<input name="role"/);
  assert.match(members, /value="Ancien rôle" selected/);
  const admin=renderView("admin",state,context);
  assert.match(admin, /Renvoyer le code d’activation/);
  assert.match(admin, /Actualiser les demandes/);
  assert.match(admin, /Rôle actuel : Bureau/);
});


test("Password recovery is reachable from every sign-in screen and confirms the new password",()=>{
  for(const view of ["choices","presidents","login","accept"]){
    assert.match(renderRoleEntry({view,role:"presidents"}),/data-action="entry-recovery"/);
  }
  const start=renderRoleEntry({view:"recovery",role:"volunteer",domain:"association-test.fr"});
  assert.match(start,/sans passer par l’administration/);
  assert.match(start,/name="email"/);
  const finish=renderRoleEntry({view:"recovery",role:"volunteer",recoveryRequested:true});
  assert.match(finish,/name="passwordConfirm"/);
  assert.match(finish,/Recevoir un nouveau code/);
});


test("Co-presidents can activate an invitation and administrators see accounts without local records",()=>{
  assert.match(renderRoleEntry({view:"presidents",role:"presidents"}),/data-action="entry-accept"/);
  const state=createInitialState("ALDEBARAN");
  const directory=[{id:"owner",email:"presidence@example.org",role:"administrator",active:true,needsPassword:false},{id:"member",email:"bureau@example.org",role:"facilitator",active:true,needsPassword:false,memberId:null}];
  const authority={account:{id:"owner",role:"administrator",organizationId:state.organization.id},associationAccounts:directory,associationInvitations:[{id:"invite",email:"invited@example.org",role:"member"}]};
  const rendered = renderView("members", state, {authority});
  assert.match(rendered, /Comptes de l’association \(2\)/);
  assert.match(rendered, /bureau@example.org/);
  assert.match(rendered, /sans fiche locale/);
  assert.match(rendered, /data-form="account-role" data-id="member"/);
  assert.doesNotMatch(rendered, /data-form="account-role" data-id="owner"/);
  assert.match(rendered, /invited@example.org/);
  assert.match(rendered, /data-action="refresh-accounts"/);
  assert.match(renderView("admin", state, {authority}), /data-view="members">Gérer les membres/);
  const regular={...authority,account:{id:"member",role:"facilitator",organizationId:state.organization.id}};
  assert.doesNotMatch(renderView("admin",state,{authority:regular}),/bureau@example.org|Comptes de l’association/);
  assert.doesNotMatch(renderView("members",state,{authority:regular}),/bureau@example.org|Comptes de l’association/);
});


test("Administrators can delete accounts or invitations and see the actual group registration state",()=>{
  const state=createInitialState("ALDEBARAN");
  const account={id:"owner",role:"administrator",organizationId:state.organization.id};
  const authority={account,associationAccounts:[{id:"owner",email:"owner@example.test",role:"administrator",active:true},{id:"other",email:"other@example.test",role:"member",active:true}],associationInvitations:[{id:"invite",email:"pending@example.test",role:"member"}],messagingRegistry:{state:"reserved",stage:"reading_link"}};
  const html=renderView("members",state,{authority,embeddedSimplex:true});
  assert.match(html,/data-form="account-delete" data-id="other"/);
  assert.doesNotMatch(html,/data-form="account-delete" data-id="owner"/);
  assert.match(html,/data-form="account-invitation-delete" data-id="invite"/);
  assert.match(html,/name="confirmEmail"/);
  const admin = renderView("admin", state, {authority, embeddedSimplex:true});
  assert.match(admin,/rattachement au serveur en attente/);
  assert.match(admin,/Lecture du lien existant/);
  assert.match(admin,/Ouvrir \/ synchroniser la discussion/);
});

test("Dashboard counts all registered active roles, without adding local duplicate records",()=>{
  const state=createInitialState("Association");
  state.members.local={id:"local",name:"Fiche locale",role:"Membre"};
  assert.match(renderView("dashboard",state,{authority:{}}),/<strong>1<\/strong><span>membres<\/span>/);
  for(const role of ["administrator","facilitator","member","reader"]){
    const account={id:"test",active:true,role,organizationId:state.organization.id};
    assert.match(renderView("dashboard",state,{authority:{account,memberCount:4}}),/<strong>4<\/strong><span>membres<\/span>/);
    assert.match(renderView("dashboard",state,{authority:{account,memberCount:0}}),/<strong>0<\/strong><span>membres<\/span>/);
    assert.match(renderView("dashboard",state,{authority:{account}}),/<strong>—<\/strong><span>membres<\/span>/);
    assert.match(renderView("dashboard",state,{authority:{account:{...account,organizationId:"another"},memberCount:4}}),/<strong>1<\/strong><span>membres<\/span>/);
  }
});

test("Remember session is opt-in and available for login and invitation activation",()=>{
  for (const view of ["login","accept"]) {
    assert.match(renderRoleEntry({view,role:"presidents"},{rememberSessionAvailable:true}),/name="rememberSession" value="yes">/);
    assert.doesNotMatch(renderRoleEntry({view,role:"presidents"}),/name="rememberSession"/);
    assert.match(renderRoleEntry({view,role:"presidents",rememberSession:true},{rememberSessionAvailable:true}),/name="rememberSession" value="yes" checked/);
  }
  assert.doesNotMatch(renderRoleEntry({view:"login"},{restoringSession:true}),/name="password"/);
});
test("Remembered session uses only the native bridge and the pinned API base",async()=>{
  let base=SESSION_ORIGIN, record="", operations=[];
  const bridge={postMessage(raw){
    const req=JSON.parse(raw);operations.push(req.operation);
    if(req.operation==="save") record=req.token;
    if(req.operation==="clear") record="";
    queueMicrotask(()=>this.onmessage({data:JSON.stringify({id:req.id,ok:true,token:req.operation==="read"?record:""})}));
  }};
  const store=createRememberedSessionStore(bridge,()=>base);
  const token="A".repeat(43);
  assert.equal(await store.read(),"");
  assert.equal(await store.save(token,new Date(Date.now()+60000).toISOString()),true);
  assert.equal(await store.read(),token);
  assert.equal(await store.save(token,new Date(Date.now()-1000).toISOString()),false);
  base="https://other.example/api/v1";
  assert.equal(store.supported(),false);
  assert.equal(await store.read(),"");
  assert.equal(await store.save(token,new Date(Date.now()+60000).toISOString()),false);
  assert.equal(await store.clear(),true);
  base=SESSION_ORIGIN;
  assert.equal(await store.read(),"");
  assert.deepEqual(operations,["read","save","read","clear","read"]);
});

test("The admin's shared color takes precedence over a local color and is absent from member settings", () => {
  const state = createInitialState("Association");
  state.organization.themeColor = "#223344";
  const account = {id:"admin", organizationId:state.organization.id, role:"administrator"};
  const settings = renderView("settings", state, {authority:{account}, themeColor:"#834581"});
  assert.match(settings, /name="themeColor" type="color" value="#834581"/);
  assert.match(settings, /Télécharger une sauvegarde/);
  const member = { ...account, role:"member" };
  assert.doesNotMatch(renderView("settings", state, {authority:{account:member}}), /name="themeColor"/);
  const activity = {consultations:{enabled:true}, accessRequests:{enabled:false}};
  assert.doesNotMatch(renderView("profile", state, {authority:{account:member}, activity}), /name="themeColor"|name="accessRequests"/);
  assert.match(renderView("profile", state, {authority:{account}, activity}), /name="accessRequests"/);
});

test("Optional alerts are scoped and persist without replaying older items", () => {
  const contents = new Map();
  const storage = { getItem: key => contents.get(key), setItem: (key, value) => contents.set(key, value) };
  const account = { id:"member", organizationId:"jardins" };
  let alerts = createActivityAlerts(storage, "/api/v1", account);
  assert.equal(alerts.observe("consultations", [{id:"old"}], false), 0);
  alerts.toggle("consultations", true);
  assert.equal(alerts.observe("consultations", [{id:"old"}], false), 0);
  assert.equal(alerts.observe("consultations", [{id:"old"}, {id:"new"}], false), 1);
  alerts = createActivityAlerts(storage, "/api/v1", account);
  assert.deepEqual(alerts.state.consultations.unseen, ["new"]);
  assert.equal(alerts.observe("consultations", [{id:"new"}], false), 0);
  alerts.markSeen("consultations");
  assert.deepEqual(alerts.state.consultations.unseen, []);
  assert.equal(alerts.observe("consultations", [{id:"new"}, {id:"seen"}], true), 0);
  assert.equal(createActivityAlerts(storage, "/api/v1", {...account, organizationId:"rives"}).state.consultations.enabled, false);
  assert.equal(createActivityAlerts(storage, "/api/v1", {...account, id:"admin"}).state.consultations.enabled, false);
  alerts.toggle("consultations", false);
  assert.equal(alerts.observe("consultations", [{id:"later"}], false), 0);
});

test("The module tabs show the association name and restrict administration to admins", () => {
  const state = createInitialState("Les Jardins du Canal");
  const account = {id:"test", role:"administrator", organizationId:state.organization.id};
  const admin = renderView("more", state, {authority:{account}});
  assert.match(admin, /class="eyebrow">Les Jardins du Canal/);
  assert.match(admin, /id="modules-tab-admin"[^>]+aria-selected="true"/);
  assert.ok(admin.indexOf('id="modules-tab-admin"') < admin.indexOf('id="modules-tab-organization"'));
  assert.match(admin, /id="modules-panel-community"[^>]+ hidden>/);
  assert.match(admin, /data-view="settings">.*aria-hidden="true".*<span>Réglages de l’association<\/span>/);
  const member = renderView("more", state, {authority:{account:{...account,role:"member"}}, moreTab:"admin"});
  assert.match(member, /id="modules-tab-organization"[^>]+aria-selected="true"/);
  assert.doesNotMatch(member, /modules-tab-admin|data-view="settings"/);
  assert.doesNotMatch(member, /data-view="chat"/);
});


test("Member directory appears only when enabled and is read-only for every active role", () => {
  const state = createInitialState("Association");
  const account = {id:"test", active:true, role:"member", organizationId:state.organization.id};
  const authority = {account, memberDirectoryEnabled:true, memberDirectory:[{displayName:"A <B>", role:"administrator", email:"private@example.test"}]};
  for (const role of ["administrator","facilitator","member","reader"]) {
    const context = {authority:{...authority,account:{...account,role}},moreTab:"community"};
    const more = renderView("more", state, context);
    assert.match(more, /data-view="directory">.*<span>Annuaire des membres<\/span>/);
    assert.doesNotMatch(more, /data-view="chat"/);
    const directory = renderView("directory", state, context);
    assert.match(directory, /A &lt;B&gt;/);
    assert.match(directory, /Administrateur/);
    assert.doesNotMatch(directory, /private@example.test|data-form=|account-delete/);
  }
  for (const denied of [
    {...authority,memberDirectoryEnabled:false},
    {...authority,account:{...account,organizationId:"other"}},
    {...authority,account:{...account,active:false}},
    {...authority,account:{...account,needsPassword:true}},
    {...authority,account:null},
  ]) {
    assert.doesNotMatch(renderView("more",state,{authority:denied}), /data-view="directory"/);
    assert.doesNotMatch(renderView("directory",state,{authority:denied}), /A &lt;B&gt;/);
  }
});


test("Header prioritizes the association name over the application name", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const css = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(html, /<strong id="org-name-header">[^<]*<\/strong>\s*<span class="brand-app-name">Verger Associations<\/span>/);
  assert.equal((html.match(/id="org-name-header"/g) || []).length, 1);
  assert.match(css, /\.brand \.brand-app-name\s*\{[^}]*font-weight:\s*400/);
});

test("Shared dossiers preserve the local view and expose forms according to role", () => {
  const local = createInitialState("Association");
  const shared = createInitialState("Association");
  shared.meetings.meeting = {
    id:"meeting", title:"Réunion partagée", agenda:{ point:{id:"point", text:"Ordre du jour"} },
    proposals:{ proposal:{id:"proposal", title:"Proposition", status:"draft", contributions:{}} },
  };
  shared.actions.action = {id:"action", text:"Action partagée"};
  const snapshot = {meetings:shared.meetings, actions:shared.actions};
  const context = (role, selected = true) => ({
    sharedGovernance:{available:true, selected, connected:true, snapshot},
    authority:{account:{role}},
  });
  const member = renderView("meetings", local, context("member"));
  const reader = renderView("meetings", local, context("reader"));
  const bureau = renderView("meetings", local, context("facilitator"));
  assert.match(member, /Réunion partagée/);
  assert.match(member, /data-form="contribution"/);
  assert.doesNotMatch(member, /name="author"|data-form="decision"|data-form="meeting"/);
  assert.doesNotMatch(reader, /data-form="contribution"/);
  assert.match(bureau, /data-form="decision"/);
  assert.doesNotMatch(renderView("actions", local, context("member")), /data-form="action/);
  const localView = renderView("meetings", local, context("member", false));
  assert.doesNotMatch(localView, /Réunion partagée/);
  assert.match(localView, /data-form="meeting"/);
  assert.equal(governanceSocketUrl("https://example.fr/verger-api/api/v1", "https://example.fr"),"wss://example.fr/verger-api/sync");
  assert.throws(() => governanceSocketUrl("http://example.fr/api/v1", "https://example.fr"));
});


test("Returning from native messaging goes directly home without resetting the authenticated workspace", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runInNewContext } = await import("node:vm");
  const main = await readFile(new URL("../src/main.js", import.meta.url), "utf8");
  const hook = main.match(/window\.VergerReturnHome = \(\) => \{[\s\S]*?\n\};/)[0];
  const account = {id:"member", organizationId:"org", active:true, needsPassword:false};
  const calls = [];
  const ctx = {
    embeddedSimplex:true,
    authorityState:{account,publicMode:false},
    currentView:"settings",
    isCurrentAssociation:(a, id)=>a === account && id === "org",
    render:()=>calls.push("render"),
    checkAssociationAccounts:()=>calls.push("refresh"),
    document:{getElementById:()=>({focus:()=>calls.push("focus")})},
    window:{scrollTo:(x,y)=>calls.push("scroll:"+x+","+y)},
  };
  runInNewContext(hook, ctx);
  assert.equal(ctx.window.VergerReturnHome(), true);
  assert.equal(ctx.currentView,"dashboard");
  assert.deepEqual(calls,["render","refresh","focus","scroll:0,0"]);
  assert.equal(ctx.authorityState.account,account);
  ctx.currentView="settings";
  calls.length=0;
  ctx.authorityState.account=null;
  assert.equal(ctx.window.VergerReturnHome(), false);
  assert.equal(ctx.currentView,"settings");
  assert.deepEqual(calls,[]);
  ctx.authorityState.account=account;
  account.needsPassword=true;
  assert.equal(ctx.window.VergerReturnHome(),false);
  account.needsPassword=false;
  ctx.authorityState.publicMode=true;
  assert.equal(ctx.window.VergerReturnHome(),false);
  ctx.authorityState.publicMode=false;
  ctx.embeddedSimplex=false;
  assert.equal(ctx.window.VergerReturnHome(),false);
  ctx.embeddedSimplex=true;
  ctx.isCurrentAssociation=()=>false;
  assert.equal(ctx.window.VergerReturnHome(),false);
  assert.equal(ctx.currentView,"settings");
  assert.deepEqual(calls,[]);
});
