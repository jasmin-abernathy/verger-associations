import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyAssociationRegistry, registryStatus, REGISTRY_TTL_MS, establishRegistryLink, assertOfficialWebsite } from "./association-registry.js";
const today = Date.parse("2026-12-13T00:00:00Z");
const association = {siren:"123456789", nom_complet:"ASSOCIATION ÉCOLOGIQUE", nature_juridique:"9220", etat_administratif:"A", complements:{identifiant_association:"W123456789"}, dirigeants:[{nom:"not stored"}]};
function from(results) { return async (url, opts) => { assert.equal(url.hostname,"recherche-entreprises.api.gouv.fr"); assert.equal(opts.redirect,"error"); return new Response(JSON.stringify({results})); }; }
test("exact active organisation identity, without collecting names of directors", async () => {
  const result = await verifyAssociationRegistry("123456789", "Association écologique", {fetcher:from([association]), now:today});
  assert.deepEqual(result,{identifier:"123456789",officialName:"ASSOCIATION ÉCOLOGIQUE",siren:"123456789",rna:"W123456789",checkedAt:new Date(today).toISOString()});
  assert.equal((await verifyAssociationRegistry("W123456789","Association écologique",{fetcher:from([association]),now:today})).identifier,"W123456789");
});
test("no invented status: wrong identifiers, names, dissolved entities and companies fail", async () => {
  for (const [id,name,record] of [
    ["987654321","Association écologique",association],
    ["W987654321","Association écologique",association],
    ["123456789","Association différente",association],
    ["123456789","Association écologique",{...association,etat_administratif:"C"}],
    ["123456789","Association écologique",{...association,nature_juridique:"5499",complements:{}}],
  ]) await assert.rejects(verifyAssociationRegistry(id,name,{fetcher:from([record])}),error=>error.code==="registry_no_match");
  await assert.rejects(verifyAssociationRegistry("https://evil.example","Association écologique",{fetcher:from([])}),error=>error.code==="registry_invalid_identifier");
  await assert.rejects(verifyAssociationRegistry("123456789","Association écologique",{fetcher:async()=>new Response("",{status:429})}),error=>error.code==="registry_unavailable");
});
test("unregistered groups are supported and stale or renamed records are not identified", () => {
  const row={name:"Association écologique",registry_identifier:"123456789",registry_name:"ASSOCIATION ÉCOLOGIQUE",registry_siren:"123456789",registry_verified_at:new Date(today).toISOString()};
  assert.equal(registryStatus({}).status,"unidentified");
  // Previously identified rows do not gain official status from public data alone.
  assert.equal(registryStatus(row,today).status,"unidentified");
  const linked={...row,domain:"association.fr",domain_verified_at:new Date(today).toISOString(),registry_linked_at:new Date(today).toISOString(),registry_link_domain:"association.fr",registry_rna:"W123456789"};
  const siteMatches=(rna,domain)=>rna==="W123456789"&&domain==="association.fr";
  assert.equal(registryStatus(linked,today,siteMatches).status,"identified");
  assert.equal(registryStatus({...linked,name:"Other association"},today,siteMatches).status,"expired");
  assert.equal(registryStatus(linked,today+REGISTRY_TTL_MS,siteMatches).status,"expired");
  assert.equal(registryStatus({...linked,domain:"lookalike.fr"},today,siteMatches).status,"expired");
  assert.equal(registryStatus(linked,today,()=>false).status,"expired");
});


test("public data with unrelated domain do not reserve identity; duplicate links fail",async()=>{
  const {openAuthorityDatabase,transaction}=await import("./authority-db.js");
  const {createOrganization}=await import("./consultations-service.js");
  const db=openAuthorityDatabase(":memory:");
  try{
    const ids=[createOrganization(db,{name:"Association écologique"}),createOrganization(db,{name:"Association écologique"})];
    db.prepare("UPDATE organizations SET domain=?,domain_verified_at=? WHERE id=?").run("lookalike.fr",new Date(today).toISOString(),ids[0]);
    db.prepare("UPDATE organizations SET domain=?,domain_verified_at=? WHERE id=?").run("association.fr",new Date(today).toISOString(),ids[1]);
    const row=id=>db.prepare("SELECT * FROM organizations WHERE id=?").get(id);
    const result=await verifyAssociationRegistry("123456789","Association écologique",{fetcher:from([association]),now:today});
    const siteMatches=(rna,domain)=>rna==="W123456789"&&domain==="association.fr";
    assert.throws(()=>transaction(db,()=>establishRegistryLink(db,row(ids[0]),result,{domain:"lookalike.fr"},siteMatches)),e=>e.code==="registry_site_not_confirmed");
    assert.equal(row(ids[0]).registry_linked_at,null);
    transaction(db,()=>establishRegistryLink(db,row(ids[1]),result,{domain:"association.fr"},siteMatches));
    assert.equal(row(ids[1]).registry_siren,"123456789");
    assert.throws(()=>transaction(db,()=>establishRegistryLink(db,row(ids[0]),result,{domain:"lookalike.fr"},()=>true)),e=>e.code==="registry_claimed");
    assert.throws(()=>assertOfficialWebsite(result,"association.fr",()=>false),e=>e.code==="registry_site_not_confirmed");
  }finally{db.close();}
});

test("trusted directory refuses missing, ambiguous and stale mappings",async()=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {mkdtempSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {officialWebsiteMatches,RNA_SOURCE,WEBSITE_TTL_MS}=await import("./registry-website-directory.js");
  const dir=mkdtempSync(join(tmpdir(),"rna-test-")); const dbPath=join(dir,"rna.db");
  const db=new DatabaseSync(dbPath);
  try{
    db.exec("CREATE TABLE metadata(source,snapshot_date); CREATE TABLE websites(rna,hostname)");
    db.prepare("INSERT INTO metadata VALUES (?,?)").run(RNA_SOURCE,new Date(today).toISOString());
    db.prepare("INSERT INTO websites VALUES (?,?)").run("W123456789","association.fr");
    assert.equal(officialWebsiteMatches("W123456789","association.fr",{dbPath,now:today}),true);
    assert.equal(officialWebsiteMatches("W123456789","association.fr.evil.fr",{dbPath,now:today}),false);
    assert.equal(officialWebsiteMatches("W123456789","association.fr",{dbPath,now:today+WEBSITE_TTL_MS}),false);
    db.prepare("INSERT INTO websites VALUES (?,?)").run("W987654321","association.fr");
    assert.equal(officialWebsiteMatches("W123456789","association.fr",{dbPath,now:today}),false);
    assert.equal(officialWebsiteMatches("W123456789","association.fr",{dbPath:join(dir,"missing"),now:today}),false);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
