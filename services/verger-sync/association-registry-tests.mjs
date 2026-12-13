import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyAssociationRegistry, registryStatus, REGISTRY_TTL_MS } from "./association-registry.js";
const today = Date.parse("2026-12-13T00:00:00Z");
const association = {siren:"123456789", nom_complet:"ASSOCIATION ÉCOLOGIQUE", nature_juridique:"9220", etat_administratif:"A", complements:{identifiant_association:"W123456789"}, dirigeants:[{nom:"not stored"}]};
function from(results) { return async (url, opts) => { assert.equal(url.hostname,"recherche-entreprises.api.gouv.fr"); assert.equal(opts.redirect,"error"); return new Response(JSON.stringify({results})); }; }
test("exact active organisation identity, without collecting names of directors", async () => {
  const result = await verifyAssociationRegistry("123456789", "Association écologique", {fetcher:from([association]), now:today});
  assert.deepEqual(result,{identifier:"123456789",officialName:"ASSOCIATION ÉCOLOGIQUE",siren:"123456789",checkedAt:new Date(today).toISOString()});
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
  assert.equal(registryStatus(row,today).status,"identified");
  assert.equal(registryStatus({...row,name:"Other association"},today).status,"expired");
  assert.equal(registryStatus(row,today+REGISTRY_TTL_MS).status,"expired");
});
