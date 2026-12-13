import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync,unlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes,createHash} from "node:crypto";
import {openAuthorityDatabase} from "./authority-db.js";
import {createOrganization,createAccount} from "./consultations-service.js";
import {registryStatus} from "./association-registry.js";
import {identityReviewConfig,reviewerAuthenticated,beginIdentityReview,uploadIdentityReview,readIdentityReview,listIdentityReviews,decideIdentityReview,cancelIdentityReview,purgeIdentityReviews,reviewForAccount} from "./identity-review.js";

const pdf=Buffer.from("%PDF-1.7\nprivate case authorization fixture");
const data=pdf.toString("base64");
function fixture(){
  const db=openAuthorityDatabase(":memory:");
  const dir=mkdtempSync(join(tmpdir(),"verger-review-"));
  const key=randomBytes(32).toString("hex"),token=randomBytes(32).toString("hex");
  const config=identityReviewConfig({VERGER_REVIEW_DIRECTORY:dir,VERGER_REVIEW_KEY:key,VERGER_REVIEW_TOKEN:token});
  function account(domain,role="administrator"){
    const organizationId=createOrganization(db,{name:"Association Example"});
    db.prepare("UPDATE organizations SET domain=?,domain_verified_at=? WHERE id=?").run(domain,new Date().toISOString(),organizationId);
    return createAccount(db,{organizationId,email:"admin@"+domain,password:"test-very-long-password",role});
  }
  const row=id=>db.prepare("SELECT * FROM organizations WHERE id=?").get(id);
  return {db,dir,config,token,account,row,close(){db.close();rmSync(dir,{recursive:true,force:true});}};
}
test("review disabled by default; a public identifier only opens a non-binding draft",()=>{
  const f=fixture();
  try{
    assert.equal(identityReviewConfig({}),null);
    const admin=f.account("association.fr"),member=f.account("other.fr","member");
    assert.throws(()=>beginIdentityReview(f.db,null,admin,"123456789"),e=>e.code==="review_disabled");
    assert.throws(()=>beginIdentityReview(f.db,f.config,member,"123456789"),e=>e.status===403);
    const draft=beginIdentityReview(f.db,f.config,admin,"123456789");
    assert.equal(draft.status,"draft");assert.equal(draft.canUpload,true);
    assert.equal(registryStatus(f.row(admin.organizationId)).status,"unidentified");
    assert.equal(listIdentityReviews(f.db,f.config).length,0);assert.deepEqual(readdirSync(f.dir),[]);
    assert.equal(reviewerAuthenticated(f.config,"Bearer "+f.token),true);
    assert.equal(reviewerAuthenticated(f.config,"Bearer "+randomBytes(32).toString("hex")),false);
  }finally{f.close();}
});
test("documents are account-scoped, encrypted, require acknowledgement, and are erased at decision",()=>{
  const f=fixture();
  try{
    const admin=f.account("association.fr"),other=f.account("other.fr");
    const draft=beginIdentityReview(f.db,f.config,admin,"123456789");
    assert.throws(()=>uploadIdentityReview(f.db,f.config,other,draft.id,data,true),e=>e.status===404);
    assert.throws(()=>uploadIdentityReview(f.db,f.config,admin,draft.id,data,false),e=>e.code==="review_notice_required");
    assert.throws(()=>uploadIdentityReview(f.db,f.config,admin,draft.id,Buffer.from("not PDF").toString("base64"),true),e=>e.code==="review_invalid_pdf");
    assert.equal(uploadIdentityReview(f.db,f.config,admin,draft.id,data,true).status,"pending");
    assert.equal(listIdentityReviews(f.db,f.config).length,1);
    assert.equal(readFileSync(join(f.dir,draft.id+".enc")).includes(pdf),false);
    assert.deepEqual(readIdentityReview(f.db,f.config,draft.id),pdf);
    assert.throws(()=>decideIdentityReview(f.db,f.config,draft.id,{decision:"approved",verifiedSiren:"123456789"}),e=>e.code==="review_confirmation_required");
    assert.throws(()=>decideIdentityReview(f.db,f.config,draft.id,{decision:"approved",verifiedSiren:"999999999",independentConfirmation:true}),e=>e.code==="registry_invalid_identifier");
    assert.equal(decideIdentityReview(f.db,f.config,draft.id,{decision:"approved",verifiedSiren:"123456789",verifiedRna:"W123456789",independentConfirmation:true}).status,"approved");
    assert.deepEqual(readdirSync(f.dir),[]);
    assert.equal(registryStatus(f.row(admin.organizationId)).source,"FR_MANUAL_REVIEW");
    assert.throws(()=>readIdentityReview(f.db,f.config,draft.id),e=>e.status===404);
    const duplicate=beginIdentityReview(f.db,f.config,other,"W123456789");
    uploadIdentityReview(f.db,f.config,other,duplicate.id,data,true);
    assert.throws(()=>decideIdentityReview(f.db,f.config,duplicate.id,{decision:"approved",verifiedRna:"W123456789",independentConfirmation:true}),e=>e.code==="registry_claimed");
    decideIdentityReview(f.db,f.config,duplicate.id,{decision:"rejected"});
    assert.deepEqual(readdirSync(f.dir),[]);
  }finally{f.close();}
});
test("cancellation, expiration and changed applicant never grant a badge",()=>{
  const f=fixture();
  try{
    const admin=f.account("association.fr");
    let draft=beginIdentityReview(f.db,f.config,admin,"W123456789");
    uploadIdentityReview(f.db,f.config,admin,draft.id,data,true);
    cancelIdentityReview(f.db,f.config,admin,draft.id);
    assert.deepEqual(readdirSync(f.dir),[]);
    draft=beginIdentityReview(f.db,f.config,admin,"W123456789");
    uploadIdentityReview(f.db,f.config,admin,draft.id,data,true);
    // New cases can share a millisecond timestamp with cancelled cases.
    f.db.prepare("UPDATE identity_reviews SET created_at=? WHERE organization_id=?").run(new Date().toISOString(),admin.organizationId);
    f.db.prepare("UPDATE identity_reviews SET expires_at=? WHERE id=?").run(new Date(Date.now()-1000).toISOString(),draft.id);
    purgeIdentityReviews(f.db,f.config);
    assert.deepEqual(readdirSync(f.dir),[]);
    assert.equal(reviewForAccount(f.db,f.config,admin).review.status,"expired");
    draft=beginIdentityReview(f.db,f.config,admin,"W123456789");
    uploadIdentityReview(f.db,f.config,admin,draft.id,data,true);
    f.db.prepare("UPDATE organizations SET name='Changed name' WHERE id=?").run(admin.organizationId);
    assert.throws(()=>decideIdentityReview(f.db,f.config,draft.id,{decision:"approved",verifiedRna:"W123456789",independentConfirmation:true}),e=>e.code==="review_changed");
    assert.equal(registryStatus(f.row(admin.organizationId)).status,"unidentified");
  }finally{f.close();}
});

test("private file configuration supports a reviewer-only setup and missing volatile files expire",()=>{
  const f=fixture();
  const configPath=join(f.dir,"identity-review-config.json");
  try{
    const token=randomBytes(32).toString("hex");
    const configFile={directory:f.dir,encryptionKey:randomBytes(32).toString("hex"),reviewerTokenHash:createHash("sha256").update(token).digest("hex"),intakeEnabled:false};
    writeFileSync(configPath,JSON.stringify(configFile),{mode:0o600});
    const config=identityReviewConfig({VERGER_REVIEW_CONFIG_FILE:configPath});
    const admin=f.account("association.fr");
    assert.equal(reviewerAuthenticated(config,"Bearer "+token),true);
    assert.equal(reviewForAccount(f.db,config,admin).available,false);
    assert.throws(()=>beginIdentityReview(f.db,config,admin,"123456789"),e=>e.code==="review_disabled");
    const draft=beginIdentityReview(f.db,f.config,admin,"123456789");
    uploadIdentityReview(f.db,f.config,admin,draft.id,data,true);
    unlinkSync(join(f.dir,draft.id+".enc"));
    purgeIdentityReviews(f.db,f.config);
    assert.equal(reviewForAccount(f.db,f.config,admin).review.status,"expired");
    assert.equal(beginIdentityReview(f.db,f.config,admin,"123456789").status,"draft");
  }finally{f.close();}
});

test("review portal script parses and respects a deployed subpath",async()=>{
  const {reviewPortal}=await import("./identity-review-portal.js");
  const html=reviewPortal("synthetic-nonce");
  const script=html.split('<script nonce="synthetic-nonce">')[1].split("</script>")[0];
  assert.doesNotThrow(()=>new Function(script));
  assert.ok(script.includes('location.pathname.lastIndexOf("/identity-review")'));
  assert.ok(!script.includes('fetch("/api/v1/identity-review/'));
});
