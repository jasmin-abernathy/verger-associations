# Verger Associations — candidature F-Droid (en préparation)

La version pilote Android 0.4.19 (code 21) utilise les sources Web du commit
`a75dcc52b321d458b0097d0e9325238d6ed91fe8` de verger-associations et les
sources Android du commit `5d127a965b89c60367d393ac4c4a795bacb31e8b` du fork
simplex-chat. Les branches feature/verger-i18n-fdroid de ces dépôts prolongent
ce pilote. Ne pas repartir aveuglément de main, qui ne contient pas tous les
changements du pilote. Cible proposée : 0.4.20, code 22 (à confirmer par build).
Ne pas distribuer un APK tant que la compilation et les tests n'ont pas abouti.

## Préparation

- Nom : Verger Associations ; une application FR/EN, ressources Fastlane pour
  les deux langues.
- Licence du projet Verger : AGPL-3.0-only ; conserver les licences et notices
  du fork SimpleX et de toutes les dépendances.
- Identifiant Android existant : chat.simplex.app.verger, distinct de celui de
  SimpleX. Pas de changement silencieux : le changement d'identifiant implique
  une nouvelle installation et un plan de migration.
- Sources PWA et serveur : https://github.com/jasmin-abernathy/verger-associations
- Sources Android : https://github.com/jasmin-abernathy/simplex-chat
- Le serveur Verger est requis pour les comptes, consultations, accès et
  espaces partagés ; les fonctionnalités locales restent disponibles hors ligne.
  Messagerie via le moteur SimpleX. L'identification via le registre public
  est facultative. Aucun justificatif n'est demandé, aucune preuve de mandat.
- Préférence de langue sur l'appareil : auto (FR/EN selon appareil, EN si aucune
  langue prise en charge), français, anglais. Le changement recharge l'UI ;
  l'utilisateur peut devoir se reconnecter. Les contenus saisis restent inchangés.

## Bloqueurs de compilation F-Droid — ne pas cocher la conformité avant résolution

Le workflow historique réutilise libsimplex.so et libsupport.so extraites
d'un ancien APK signé. Ce n'est PAS la recette F-Droid finale. Il faut produire
ces bibliothèques depuis le code source exact du fork et la chaîne Nix/Haskell,
puis compiler l'interface FOSS (sans dépendance Play Services), intégrer le
bundle PWA construit à partir du SHA épinglé, et vérifier l'APK produit.
Le référentiel SimpleX F-Droid fournit un point de départ :
https://gitlab.com/fdroid/fdroiddata/-/blob/master/metadata/chat.simplex.app.yml
La recette de SimpleX n'est pas automatiquement celle de Verger.

1. Épingler une révision publique native et la révision Web, fournir les sources
   des dépendances natives ; conserver les licences et crédits.
2. Adapter la recette Nix de SimpleX au fork et tester sur arm64. Vérifier les
   autres architectures avant de les revendiquer. Ne pas copier les .so de l'APK.
3. Exécuter npm ci, npm test, npm run build sur apps/verger-pwa, puis intégrer
   dist/ aux assets verger de l'application Android comme le fait le workflow.
   Auditer Automerge WASM et toutes les dépendances transitives ; ne pas ignorer
   les binaires détectés au scanner sans justification.
4. Construire la variante foss de production, non débogable, sans le keystore
   de diffusion actuel. Vérifier assemble, tests, manifeste, permissions,
   dépendances et contrôle fdroid lint/scanner/build sur une machine appropriée.
5. Tester sur deux appareils : choix de langue, invité et président, ouverture
   et retour de SimpleX, invitations, accès, notification, sauvegarde/restauration,
   serveur et registre. Vérifier les textes de service et mails FR/EN restants.
6. Faire un tag correspondant à des sources exactes. Rendre publiques les sources
   complètes des composants nécessaires, documenter l'auto-hébergement.
7. Soumettre via https://gitlab.com/fdroid/rfp/-/issues/new seulement lorsqu'une
   recette et un build vérifiés existent. Aucun APK signé par le développeur
   n'est nécessaire pour une construction et signature par F-Droid. En général,
   la signature F-Droid sera différente et il faudra prévoir une migration
   pour les utilisateurs actuels (sauvegarde préalable). Ne jamais publier
   le keystore ni ses secrets.

Sources : https://f-droid.org/en/docs/Inclusion_Policy/ ;
https://f-droid.org/en/docs/Build_Metadata_Reference/ ;
https://f-droid.org/en/docs/Submitting_to_F-Droid/

## Vérifications pour le serveur

Les nouvelles colonnes registry_* sont additives ; conserver une sauvegarde de
la base avant déploiement, tester sur un serveur de staging, et déployer le
serveur avant l'app. Le contrôle existant de site DNS TXT ou fichier HTTPS
valide un défi d'une heure, unique et non réutilisable ; le contrôle HTTPS
refuse les adresses privées et redirections. Ce n'est pas une preuve de mandat.
Le nouvel endpoint authentifié et réservé à la présidence permet une
identification facultative via l'API Recherche d'Entreprises (SIRENE). Il exige
le numéro exact, le nom officiel normalisé, un enregistrement actif et une
catégorie associative. Il stocke seulement numéro, nom, SIREN public et date.
Les RNA uniquement présents dans le RNA hors Sirene ne sont pas encore couverts,
ainsi que certaines organisations non diffusibles et associations d'Alsace-Moselle
sans SIREN. Le statut expire après 90 jours ; il peut être retiré. Il n'est
jamais donné automatiquement à un collectif sans déclaration. Le contrôle
du domaine reste requis pour un espace connecté ; l'exploration locale reste libre.
Sources du registre : https://recherche-entreprises.api.gouv.fr/openapi.json ;
https://www.data.gouv.fr/datasets/repertoire-national-des-associations/

## Expérience de compilation indépendante

Une recette expérimentale arm64 est disponible dans le fork : https://github.com/jasmin-abernathy/simplex-chat/tree/build/verger-fdroid-source-22 ; elle construit les bibliothèques depuis les cibles Nix du fork, sans ancien APK ni clé, puis assemble la variante FOSS release. La compilation et le contrôle F-Droid restent à valider. Ne pas préinscrire l'application comme conforme.
