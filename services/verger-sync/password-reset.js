import { execFile } from "node:child_process";
import { transaction } from "./authority-db.js";
import { hashPassword, hashSecret, randomSecret } from "./authority-security.js";
import { AuthorityError } from "./consultations-service.js";
import { normalizeDomain } from "./organization-registration.js";

const lifetime = 30 * 60 * 1000;
const resendDelay = 60 * 1000;
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const invalidReset = () => new AuthorityError(400, "invalid_reset", "Code invalide ou expiré");

export function sendResetEmail(from, { email, code }) {
  return sendVergerEmail(from, { email, subject: "Recuperer votre acces", text:
    "Dans Verger Associations, choisissez « Mot de passe oublié / premier mot de passe », puis « J’ai déjà reçu un code ». Saisissez ce code personnel pour définir votre nouveau mot de passe :\r\n\r\n" + code + "\r\n\r\nCe code expire dans 30 minutes et ne peut servir qu’une fois. Utilisez le dernier code reçu. Aucune intervention de la présidence n’est nécessaire. Si vous n’avez pas demandé ce code, ignorez cet e-mail." });
}

export function sendVergerEmail(from, { email, subject, text }) {
  const sender = String(from || "").trim();
  if (![sender, email].every(address => emailPattern.test(address))) {
    throw new Error("Adresse de récupération invalide");
  }
  return new Promise((resolve, reject) => {
    const child = execFile("/usr/sbin/sendmail", ["-oi", "-t"], { timeout: 10000 }, error => {
      if (error) reject(error);
      else resolve();
    });
    child.stdin.on("error", reject);
    child.stdin.end([
      "From: " + sender, "To: " + email, "Subject: Verger Associations - " + subject,
      "Content-Type: text/plain; charset=UTF-8", "",
      text, "",
    ].join("\r\n"));
  });
}

export function requestPasswordReset(db, { domain, email }, now = Date.now(), { replaceExisting = false } = {}) {
  const address = String(email || "").trim().toLowerCase();
  if (address.length > 254 || !emailPattern.test(address)) return null;
  const code = randomSecret(24);
  return transaction(db, () => {
    const account = db.prepare(`SELECT a.id, a.email FROM accounts a JOIN organizations o ON o.id = a.organization_id
      WHERE o.domain = ? AND o.domain_verified_at IS NOT NULL AND a.email = ? AND a.active = 1`)
      .get(normalizeDomain(domain), address);
    if (!account) return null;
    // Suppress rapid repeats but allow a replacement after one minute even if the old code
    // has not expired. Otherwise a lost email blocks recovery for the full thirty minutes.
    const result = db.prepare(`INSERT INTO password_resets (account_id, token_hash, expires_at)
      VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE
      SET token_hash = excluded.token_hash, expires_at = excluded.expires_at
      WHERE password_resets.expires_at <= ? OR ? = 1`).run(account.id, hashSecret(code), now + lifetime, now + lifetime - resendDelay, replaceExisting ? 1 : 0);
    return result.changes ? { email: account.email, code } : null;
  });
}

export function discardUndeliveredReset(db, code) {
  db.prepare("DELETE FROM password_resets WHERE token_hash = ?").run(hashSecret(code));
}

export function resetPassword(db, { code, password }, now = Date.now()) {
  const token = String(code || "").trim();
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) throw invalidReset();
  if (typeof password !== "string" || password.length < 12 || password.length > 1024) {
    throw new AuthorityError(400, "invalid_password", "Le mot de passe doit contenir entre 12 et 1 024 caractères");
  }
  transaction(db, () => {
    const row = db.prepare(`SELECT r.account_id, a.organization_id, a.email FROM password_resets r JOIN accounts a ON a.id = r.account_id
      WHERE r.token_hash = ? AND r.expires_at > ? AND a.active = 1`).get(hashSecret(token), now);
    if (!row) throw invalidReset();
    db.prepare("UPDATE accounts SET password_hash = ? WHERE id = ?").run(hashPassword(password), row.account_id);
    db.prepare("DELETE FROM password_resets WHERE account_id = ?").run(row.account_id);
    db.prepare("DELETE FROM sessions WHERE account_id = ?").run(row.account_id);
    db.prepare("UPDATE invitations SET used_at = ? WHERE organization_id = ? AND email = ? AND used_at IS NULL").run(new Date(now).toISOString(), row.organization_id, row.email);
  });
}
