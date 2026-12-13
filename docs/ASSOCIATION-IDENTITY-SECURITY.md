# Identité et prévention des usurpations / Identity and impersonation protection

- Les espaces synchronisés sont rattachés à un nom de domaine exact; le premier compte ne peut être créé qu'après publication d'un défi aléatoire et temporaire sur ce domaine (DNS TXT ou HTTPS). Le domaine ne peut pas être revendiqué deux fois, y compris via l'alias www. Un nom, un SIREN, un RNA ou un logo ne confère aucun accès.
- L'administration d'un espace existant repose exclusivement sur les comptes, invitations validées et récupération du compte par e-mail. Aucun transfert automatique par DNS ni par registre. En cas de litige, le support doit traiter le cas indépendamment, sans accorder l'accès sur la seule base de données publiques.
- L'identification officielle facultative nécessite un compte administrateur actif, une correspondance exacte du nom et identifiant dans le registre public, un rattachement indépendant du domaine au RNA dans la source officielle et une nouvelle preuve de contrôle DNS/HTTPS, valable une heure, liée au compte et à l'espace, consommée atomiquement. Un même SIREN ou RNA ne peut être lié à deux espaces. Une identification expirée ne libère pas l'identifiant.
- Les anciens statuts basés uniquement sur nom/numéro ne sont plus reconnus. Les membres et données existants restent en place.
- Les collectifs informels et associations sans site renseigné dans le registre peuvent toujours utiliser l'espace sans identification officielle. Ne jamais délivrer le statut sur présentation d'un site déclaré par le demandeur. Le registre et le contrôle technique n'établissent pas de mandat légal. Les homonymes et logos copiés restent possibles; toujours vérifier le domaine indépendamment.
- Cette version dépend du RNA Waldec et de l'API publique Recherche d'entreprises. Certaines associations sans SIREN, sans site déclaré, avec une URL de plateforme partagée, utilisant une variante de domaine non identique ou en Alsace-Moselle ne peuvent pas obtenir l'identification automatique. Pas de contournement.

## Server deployment (required before enabling official identification)

The Ministry of the Interior publishes the RNA Waldec snapshot at
https://www.data.gouv.fr/datasets/repertoire-national-des-associations/
(Open Licence). Download the current official national `rna_waldec_*.zip` resource from this page, verify its provenance and use its **source publication date**, not the download date. Do not accept user uploads or unofficial mirrored databases. From the server's trusted maintenance account:

```sh
python3 services/verger-sync/scripts/import-rna-websites.py /secure/path/rna_waldec.zip \
  --snapshot-date YYYY-MM-DD --output /secure/path/rna-websites.sqlite
```

Ensure the runtime account has read-only access, set `VERGER_RNA_WEBSITES_DB=/secure/path/rna-websites.sqlite` and restart the service on the new commit. Never place the directory database inside the web root, publish the large source archive, or grant runtime clients write access. Refresh regularly from the official source. Absence, schema change, ambiguous domain, or snapshot age >=120 days fails closed. The importer stores only public RNA/hostname pairs and source metadata, discarding addresses and all other information. A registry match is valid for at most 90 days; renew with fresh proof.

Run the backend tests before deployment. Existing pilot workspaces should retain accounts and data. Back up the authority database first; the migration is additive. Updating the APK alone cannot enforce the server-side checks.

## Validation humaine facultative / Optional human review

If the registry's website is missing or cannot be independently matched, an authorized workspace administrator may request a review. The form explains the purpose (prevent impersonation using public data), limited access, encryption and automatic deletion **before requesting any document**, in French and English. Informal organizations remain usable without submitting anything.

1. Create a case; it generates a unique case reference. A public registration number alone neither reserves an association identity nor changes permissions.
2. Submit one redacted PDF (2 MiB max), containing evidence of the representative's appointment or signed delegation specific to the applicant, domain and unique case reference. Do not submit identity cards, member lists, private addresses, banking details or unnecessary sensitive data.
3. An independent reviewer verifies the official registry, cross-checks both SIREN/RNA where assigned, and confirms the authorization using an independently sourced contact. Never accept a public document alone, an applicant-provided phone number alone, a screenshot or an unsupported attestation. If confirmation fails, reject. Never grant access to an existing workspace; disputes require separate investigation.
4. Approval changes only the official identification status of the already authenticated workspace; automatic domain-only status and manual authorization reviewed status are distinct. Pending cases have no official status. Rejection/cancellation/expiry gives no privileges.
5. The PDF is AES-256-GCM encrypted at rest (per-file nonce and authenticated case ID), in a dedicated private filesystem directory, never included in Automerge data, backups, email or public files. Files are unlinked immediately on decision/cancellation, and a fifteen-minute purge expires cases just before 30 days and removes orphaned files. The purge must remain operational even if submissions are paused. The reviewer must delete any downloaded copy immediately after reviewing it. Case metadata is pruned 90 days after decision; the approved registry binding persists until removed or disputed, with its badge expiring after 90 days.

### Deployment gate (disabled by default)

Set these **server-side only** (generate separate random 32-byte hexadecimal secrets on the server, never commit/share them):
- `VERGER_REVIEW_DIRECTORY`: absolute dedicated directory with mode 0700, outside web root, excluded from snapshots/backups and access logs;
- `VERGER_REVIEW_KEY`: 64 hexadecimal characters;
- `VERGER_REVIEW_TOKEN`: separate 64–128 hexadecimal characters, only known to authorized reviewer.

The reviewer interface is served on the same HTTPS API origin at `/identity-review`; it requires the separate token, never an association account. Token is held only in memory and transmitted in Authorization headers; hide that header from logs. HTTPS is mandatory. The service must sit behind the trusted HTTPS proxy; prevent direct access to the backend port and sanitize forwarded headers. Restrict reviewer routes further with an administrative VPN or gateway where practical. Do not open untrusted PDF files outside an isolated viewer and malware scanning workflow; do not preserve reviewer downloads. The app refuses document transfer to custom API URLs or redirects. 

Before enabling on production, confirm the data controller's identity/contact, lawful basis, information notice, rights request channel, special-category data handling (avoid collecting such data), retention procedure and reviewer access procedures; test end-to-end on the deployed HTTPS server, including backups, time-based purge and rejection. No real documents should be collected before these controls are confirmed. The normal service remains functional without enabling review. This feature does not itself establish legal authority after the date of review.

### Shared hosting: reviewer-first setup

For a dedicated administration workspace, a private `identity-review-config.json` (0600, owned by the service account) may be installed next to the authority database, outside the web root. It contains `directory`, `encryptionKey` (64 hex characters), `reviewerTokenHash` (SHA-256 of a separate random 64-hex-character token), `intakeEnabled` (initially false), and optionally `volatile` (true requires Linux tmpfs). Do not store the raw token in the repository, scenario runs or logs. The reviewer portal can be tested before intake is enabled. If volatile storage is selected, a host restart may erase outstanding documents; their cases expire and a new submission is possible. No PDF is included in home-directory backups. Use an independent scheduled purge (even when Passenger is idle): `node scripts/purge-identity-reviews.mjs /absolute/private/authority.sqlite` every 10 minutes. Preserve automatic cleanup if intake is paused. Configure the data controller's privacy notice and test end-to-end with synthetic evidence before allowing real submissions.


### Maintenance RNA automatique

Le script `services/verger-sync/scripts/refresh-rna-websites.py` vérifie les métadonnées officielles, le producteur, l'URL HTTPS, la taille et l'empreinte fournie par le ministère, ignore un instantané déjà installé et remplace la base atomiquement après vérification SQLite. Il est exécuté chaque lundi sur l'hébergement de production avec verrouillage, dans l'espace privé. L'archive complète est temporaire et supprimée après import ; seules les associations actives (position A, date de dissolution absente ou conventionnelle) et leurs hôtes publics sont conservés. Si la source ne se renouvelle pas pendant 120 jours, l'identification automatique échoue fermée. Le service et les espaces informels restent utilisables. Format officiel : https://media.interieur.gouv.fr/rna/RNA_Liste_donnees_diffusees-V2.pdf .
