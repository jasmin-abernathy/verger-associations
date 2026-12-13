import {randomUUID, randomBytes, createCipheriv, createDecipheriv, timingSafeEqual} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {transaction} from "./authority-db.js";
import {AuthorityError} from "./consultations-service.js";
const DAY=86400000, maxBytes=2*1024*1024;
const fail=(status,code,message)=>{throw new AuthorityError(status,code,message);};
const now=()=>new Date().toISOString();
const validIdentifier=id=>/^W[0-9]{9}$|^[0-9]{9}$/.test(id);
const cleanId=value=>String(value||"").trim().toUpperCase().replace(/\s+/g,"");
const fileFor=(config,id)=>path.join(config.directory,id+".enc");
function activeAdmin(account){if(!account?.active || account.role!=="administrator" || account.needsPassword) fail(403,"forbidden","Modification réservée à la présidence.");}
export function identityReviewConfig(env=process.env){
  if(!/^[a-fA-F0-9]{64}$/.test(env.VERGER_REVIEW_KEY||"") || !/^[a-fA-F0-9]{64,128}$/.test(env.VERGER_REVIEW_TOKEN||"") || !path.isAbsolute(env.VERGER_REVIEW_DIRECTORY||"")) return null;
  const directory=env.VERGER_REVIEW_DIRECTORY;
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const st=fs.lstatSync(directory);
  if(!st.isDirectory() || st.isSymbolicLink() || (st.mode & 0o077)) throw Error("Review directory must be private (0700)");
  return {directory,key:Buffer.from(env.VERGER_REVIEW_KEY,"hex"),token:env.VERGER_REVIEW_TOKEN};
}
function enabled(config){if(!config)fail(503,"review_disabled","La validation humaine est momentanément indisponible. Aucun document n’a été collecté.");}
export function reviewerAuthenticated(config,header){
  if(!config || typeof header!=="string" || !header.startsWith("Bearer "))return false;
  const candidate=Buffer.from(header.slice(7)),actual=Buffer.from(config.token);
  return candidate.length===actual.length && timingSafeEqual(candidate,actual);
}
function removeFile(config,id){try {fs.unlinkSync(fileFor(config,id));} catch(e){if(e.code!=="ENOENT")throw e;}}
export function purgeIdentityReviews(db,config){
  if(!config)return;
  const cutoff=now();
  db.prepare("UPDATE identity_reviews SET status='expired',decided_at=? WHERE status IN ('draft','pending') AND expires_at<=?").run(cutoff,cutoff);
  for(const name of fs.readdirSync(config.directory)){
    if(!/^[a-f0-9-]{36}\.enc$/.test(name))continue;
    const id=name.slice(0,-4);
    if(!db.prepare("SELECT id FROM identity_reviews WHERE id=? AND status='pending' AND expires_at>?").get(id,cutoff)) removeFile(config,id);
  }
  db.prepare("DELETE FROM identity_reviews WHERE decided_at IS NOT NULL AND decided_at<?").run(new Date(Date.now()-90*DAY).toISOString());
}
function publicReview(row,actor){
  return row ? {id:row.id,identifier:row.identifier,status:row.status,expiresAt:row.expires_at,decidedAt:row.decided_at,canUpload:row.account_id===actor?.id}:null;
}
export function reviewForAccount(db,config,actor){
  activeAdmin(actor); if(!config)return {available:false,review:null};
  purgeIdentityReviews(db,config);
  return {available:true,review:publicReview(db.prepare("SELECT * FROM identity_reviews WHERE organization_id=? ORDER BY created_at DESC LIMIT 1").get(actor.organizationId),actor)};
}
export function beginIdentityReview(db,config,actor,rawId){
  enabled(config);activeAdmin(actor);purgeIdentityReviews(db,config);
  const identifier=cleanId(rawId);
  if(!validIdentifier(identifier))fail(400,"registry_invalid_identifier","Indiquez un SIREN (9 chiffres) ou un numéro RNA (W suivi de 9 chiffres).");
  const org=db.prepare("SELECT * FROM organizations WHERE id=?").get(actor.organizationId);
  if(!org?.domain_verified_at || !org.domain)fail(409,"domain_not_verified","Vérifiez d’abord le domaine de votre organisation.");
  if(org.registry_linked_at && identifier!==org.registry_identifier && identifier!==org.registry_rna && identifier!==org.registry_siren)fail(409,"registry_already_linked","Retirez explicitement l’identification existante avant de la remplacer.");
  return transaction(db,()=>{
    if(db.prepare("SELECT id FROM identity_reviews WHERE organization_id=? AND status IN ('draft','pending')").get(org.id))fail(409,"review_exists","Une demande est déjà en cours.");
    // Bound storage abuse: one unresolved request per workspace plus a global queue limit.
    if(db.prepare("SELECT COUNT(*) AS count FROM identity_reviews WHERE status IN ('draft','pending')").get().count>=200)fail(429,"review_queue_full","La file de validation est pleine. Réessayez plus tard.");
    const id=randomUUID(), expiresAt=new Date(Date.now()+30*DAY-15*60*1000).toISOString();
    db.prepare("INSERT INTO identity_reviews(id,organization_id,account_id,declared_name,domain,identifier,status,created_at,expires_at) VALUES(?,?,?,?,?,?,'draft',?,?)").run(id,org.id,actor.id,org.name,org.domain,identifier,now(),expiresAt);
    return publicReview(db.prepare("SELECT * FROM identity_reviews WHERE id=?").get(id),actor);
  });
}
function decodePdf(data){
  if(typeof data!=="string" || data.length>Math.ceil(maxBytes/3)*4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))fail(400,"review_invalid_pdf","Choisissez un PDF de 2 Mo maximum.");
  const bytes=Buffer.from(data,"base64");
  if(bytes.length>maxBytes || bytes.length<8 || bytes.subarray(0,5).toString()!=="%PDF-" || bytes.toString("base64")!==data)fail(400,"review_invalid_pdf","Choisissez un PDF de 2 Mo maximum.");
  return bytes;
}
export function uploadIdentityReview(db,config,actor,id,document,acknowledged){
  enabled(config);activeAdmin(actor);purgeIdentityReviews(db,config);
  if(acknowledged!==true)fail(400,"review_notice_required","Confirmez les consignes de confidentialité.");
  const row=db.prepare("SELECT * FROM identity_reviews WHERE id=? AND organization_id=? AND account_id=? AND status='draft' AND expires_at>?").get(id,actor.organizationId,actor.id,now());
  if(!row)fail(404,"review_not_found","Demande introuvable ou expirée.");
  const bytes=decodePdf(document);
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",config.key,iv);
  cipher.setAAD(Buffer.from(row.id));
  const encrypted=Buffer.concat([cipher.update(bytes),cipher.final()]);
  bytes.fill(0);
  const dest=fileFor(config,row.id);
  // No original filename or plaintext is written to disk. File id is server-generated.
  fs.writeFileSync(dest,Buffer.concat([iv,cipher.getAuthTag(),encrypted]),{flag:"wx",mode:0o600});
  try {
    const updated=db.prepare("UPDATE identity_reviews SET status='pending' WHERE id=? AND status='draft'").run(row.id);
    if(updated.changes!==1)fail(409,"review_exists","Une demande est déjà en cours.");
  } catch(e){removeFile(config,row.id);throw e;}
  return publicReview({...row,status:"pending"},actor);
}
export function cancelIdentityReview(db,config,actor,id){
  enabled(config);activeAdmin(actor);purgeIdentityReviews(db,config);
  const row=db.prepare("SELECT id FROM identity_reviews WHERE id=? AND organization_id=? AND status IN ('draft','pending')").get(id,actor.organizationId);
  if(!row)fail(404,"review_not_found","Demande introuvable ou expirée.");
  db.prepare("UPDATE identity_reviews SET status='cancelled',decided_at=? WHERE id=?").run(now(),row.id);
  removeFile(config,row.id);
}
export function listIdentityReviews(db,config){
  enabled(config);purgeIdentityReviews(db,config);
  return db.prepare("SELECT r.id,r.declared_name AS name,r.domain,r.identifier,r.created_at AS createdAt,r.expires_at AS expiresAt,a.email AS applicantEmail FROM identity_reviews r JOIN accounts a ON a.id=r.account_id WHERE r.status='pending' ORDER BY r.created_at").all();
}
export function readIdentityReview(db,config,id){
  enabled(config);purgeIdentityReviews(db,config);
  const row=db.prepare("SELECT id FROM identity_reviews WHERE id=? AND status='pending' AND expires_at>?").get(id,now());
  if(!row)fail(404,"review_not_found","Demande introuvable ou expirée.");
  const data=fs.readFileSync(fileFor(config,row.id));
  const decipher=createDecipheriv("aes-256-gcm",config.key,data.subarray(0,12));
  decipher.setAAD(Buffer.from(row.id));decipher.setAuthTag(data.subarray(12,28));
  return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]);
}
export function decideIdentityReview(db,config,id,{decision,independentConfirmation,verifiedSiren,verifiedRna}={}){
  enabled(config);purgeIdentityReviews(db,config);
  if(!["approved","rejected"].includes(decision))fail(400,"review_invalid_decision","Décision invalide.");
  const result=transaction(db,()=>{
    const review=db.prepare("SELECT * FROM identity_reviews WHERE id=? AND status='pending' AND expires_at>?").get(id,now());
    if(!review)fail(404,"review_not_found","Demande introuvable ou expirée.");
    if(decision==="approved"){
      if(independentConfirmation!==true)fail(400,"review_confirmation_required","Confirmez la vérification indépendante du registre et du mandat.");
      const siren=cleanId(verifiedSiren),rna=cleanId(verifiedRna);
      if((siren && !/^[0-9]{9}$/.test(siren)) || (rna && !/^W[0-9]{9}$/.test(rna)) || ![siren,rna].includes(review.identifier))fail(400,"registry_invalid_identifier","Le numéro vérifié doit correspondre à la demande.");
      const org=db.prepare("SELECT * FROM organizations WHERE id=?").get(review.organization_id);
      const applicant=db.prepare("SELECT active,role,password_hash FROM accounts WHERE id=? AND organization_id=? AND deleted_at IS NULL").get(review.account_id,review.organization_id);
      if(!org?.domain_verified_at || org.name!==review.declared_name || org.domain!==review.domain || !applicant?.active || applicant.role!=="administrator" || applicant.password_hash==="invitation-only")
        fail(409,"review_changed","La demande a changé : refusez-la et demandez un nouveau dossier.");
      if(org.registry_linked_at && ((org.registry_siren && org.registry_siren!==siren) || (org.registry_rna && org.registry_rna!==rna)))
        fail(409,"registry_already_linked","Retirez explicitement l’identification existante avant de la remplacer.");
      const taken=db.prepare("SELECT id FROM organizations WHERE id<>? AND registry_linked_at IS NOT NULL AND (registry_siren=? OR registry_rna=?)").get(org.id,siren||null,rna||null);
      if(taken)fail(409,"registry_claimed","Cette association est déjà rattachée à un espace. Aucun transfert automatique.");
      db.prepare("UPDATE organizations SET registry_identifier=?,registry_name=?,registry_siren=?,registry_rna=?,registry_verified_at=?,registry_link_domain=?,registry_linked_at=?,registry_mode='manual' WHERE id=?").run(review.identifier,review.declared_name,siren||null,rna||null,now(),org.domain,now(),org.id);
    }
    db.prepare("UPDATE identity_reviews SET status=?,decided_at=? WHERE id=?").run(decision,now(),review.id);
    return {id:review.id,status:decision};
  });
  removeFile(config,id);
  return result;
}
