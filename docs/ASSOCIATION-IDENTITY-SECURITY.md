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
