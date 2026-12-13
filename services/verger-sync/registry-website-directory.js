import { DatabaseSync } from "node:sqlite";

export const RNA_SOURCE = "https://www.data.gouv.fr/datasets/repertoire-national-des-associations/";
export const WEBSITE_TTL_MS = 120 * 86400000;

// The directory is installed by the server operator, never uploaded by a workspace.
// Fail closed on a missing, ambiguous or stale official website.
export function officialWebsiteMatches(rna, domain, {dbPath=process.env.VERGER_RNA_WEBSITES_DB, now=Date.now()}={}) {
  if (!dbPath || !/^W[0-9]{9}$/.test(rna || "") || !domain) return false;
  let db;
  try {
    db = new DatabaseSync(dbPath, {readOnly:true});
    const metadata=db.prepare("SELECT source,snapshot_date FROM metadata").all();
    if (metadata.length !== 1 || metadata[0].source !== RNA_SOURCE) return false;
    const timestamp=Date.parse(metadata[0].snapshot_date);
    if (!Number.isFinite(timestamp) || timestamp > now || now-timestamp >= WEBSITE_TTL_MS) return false;
    const alias=domain.startsWith("www.") ? domain.slice(4) : "www."+domain;
    const rows=db.prepare("SELECT DISTINCT rna,hostname FROM websites WHERE hostname IN (?,?) OR rna=?").all(domain,alias,rna);
    return rows.length === 1 && rows[0].rna === rna && rows[0].hostname === domain;
  } catch {return false;}
  finally {db?.close();}
}
