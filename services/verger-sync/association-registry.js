import { AuthorityError } from "./consultations-service.js";

const ENDPOINT = "https://recherche-entreprises.api.gouv.fr/search";
const ASSOCIATION_CATEGORIES = new Set(["5195","9210","9220","9221","9222","9223","9224","9230","9240","9260"]);
export const REGISTRY_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const fail = (status, code, message) => { throw new AuthorityError(status, code, message); };
const normalizeName = name => String(name || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function registryStatus(row, now = Date.now()) {
  if (!row?.registry_identifier || !row.registry_name || !row.registry_verified_at)
    return { status:"unidentified" };
  const checkedAt = Date.parse(row.registry_verified_at);
  const status = !Number.isFinite(checkedAt) || checkedAt > now || now - checkedAt >= REGISTRY_TTL_MS ||
    normalizeName(row.name) !== normalizeName(row.registry_name) ? "expired" : "identified";
  return { status, identifier:row.registry_identifier, officialName:row.registry_name,
    checkedAt:row.registry_verified_at, source:"FR_SIRENE", siren:row.registry_siren };
}

export async function verifyAssociationRegistry(identifier, declaredName, { fetcher = fetch, now = Date.now() } = {}) {
  const id = String(identifier ?? "").trim().toUpperCase().replace(/\s+/g, "");
  const isRna = /^W[0-9]{9}$/.test(id);
  if (!isRna && !/^[0-9]{9}$/.test(id)) fail(400,"registry_invalid_identifier","Indiquez un SIREN (9 chiffres) ou un numéro RNA (W suivi de 9 chiffres).");
  if (!normalizeName(declaredName)) fail(400,"registry_invalid_name","Renseignez le nom officiel de l’association.");
  // SIREN search is exact. RNA search uses the existing declared name, then
  // requires exact equality of the RNA present in the public SIRENE response.
  // It intentionally does not claim coverage of RNA-only associations.
  const url = new URL(ENDPOINT);
  url.searchParams.set("q", isRna ? declaredName : id);
  if (isRna) url.searchParams.set("est_association", "true");
  url.searchParams.set("per_page", "25");
  let payload;
  try {
    const response = await fetcher(url, { method:"GET", redirect:"error",
      signal:AbortSignal.timeout(7000), headers:{ Accept:"application/json", "User-Agent":"VergerAssociations/0.4 (public registry verification)" } });
    if (!response.ok) throw new Error("registry_http");
    // Bound the response before JSON parsing.
    const reader = response.body?.getReader();
    if (!reader) throw new Error("registry_body");
    const chunks = []; let size = 0;
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) { await reader.cancel(); throw new Error("registry_size"); }
      chunks.push(Buffer.from(value));
    }
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!Array.isArray(payload.results)) throw new Error("registry_format");
  } catch {
    fail(503,"registry_unavailable","Le registre public est momentanément indisponible. Réessayez plus tard.");
  }
  const matches = payload.results.filter(x => {
    if (!x || !/^[0-9]{9}$/.test(String(x.siren)) || x.etat_administratif !== "A") return false;
    const rna = String(x.complements?.identifiant_association || "").toUpperCase();
    if (!(ASSOCIATION_CATEGORIES.has(String(x.nature_juridique)) || /^W[0-9]{9}$/.test(rna))) return false;
    return (isRna ? rna === id : x.siren === id) && normalizeName(x.nom_complet) === normalizeName(declaredName);
  });
  if (matches.length !== 1) fail(409,"registry_no_match","Aucune correspondance exacte et active dans les données publiques accessibles. Vérifiez le nom officiel et le numéro, ou continuez sans identification.");
  const record = matches[0];
  if (typeof record.nom_complet !== "string" || record.nom_complet.length > 500) fail(503,"registry_unavailable","Le registre public est momentanément indisponible. Réessayez plus tard.");
  // Only persist the public organization's identity; never collect directors,
  // addresses, or unrelated results from the public API.
  return { identifier:id, officialName:record.nom_complet, siren:record.siren, checkedAt:new Date(now).toISOString() };
}
