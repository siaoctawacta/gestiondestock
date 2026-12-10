# Notifications WhatsApp — conception

Date : 2026-12-10 · Statut : à valider

## Intention

Le patron veut recevoir le **bilan de fin de journée** (aujourd'hui : notification dans l'application + email à 21:00)
directement **sur son WhatsApp**, et être prévenu sur WhatsApp des **ruptures de stock**. L'application part en
production : le canal doit être fiable (pas de risque de blocage du numéro) et ne jamais gêner une vente.

## Objectifs

1. Bilan de fin de journée envoyé par WhatsApp, en plus de l'email, aux personnes qui ont activé WhatsApp,
   **avec le fichier Excel du bilan en pièce jointe** (`Bilan-AAAA-MM-JJ.xlsx`). Le même fichier est **joint à l'email** du bilan.
2. Alerte « Rupture de stock » envoyée par WhatsApp aux mêmes personnes (si la boutique est dans leur périmètre).
3. Case **« Recevoir sur WhatsApp »** dans la fiche utilisateur : le Super Admin l'active pour qui il veut.
4. Bouton **« Envoyer un message WhatsApp de test »** dans Paramètres (Super Admin) pour vérifier l'installation.
5. Guide pas à pas : compte Meta Business, numéro, modèles de message, réglages `.env` sur LWS.

## Non-objectifs

- Stock faible, arrivages, transferts, déclarations : restent dans l'application et par email (pas de WhatsApp).
- Pas de réception de messages WhatsApp (pas de webhook entrant, pas de conversation).
- Pas de file d'attente ni de relance automatique (LWS mutualisé : pas de processus permanent).
- Pas de WhatsApp en mode démo ni en mode Supabase : la case existe en démo, l'envoi de test y est refusé avec un message clair.

## Anti-objectifs (échec même si « ça marche »)

- Une panne de WhatsApp/Meta qui bloque ou ralentit fortement une vente, une réception ou le bilan.
- Le jeton Meta visible dans l'application, les journaux, l'API ou le dépôt.
- Un patron qui reçoit des dizaines de messages pour une seule opération.

## Contraintes

- Voie officielle : **API WhatsApp Cloud de Meta**, appelée en HTTPS directement (pas de Twilio, pas de passerelle non officielle).
- Un message envoyé à l'initiative de l'entreprise doit utiliser un **modèle (template) validé par Meta**, catégorie « Utilitaire »,
  langue `fr`. Les variables ne peuvent contenir ni retour à la ligne ni tabulation, ni plus de 4 espaces consécutifs.
- Numéro destinataire au format international en chiffres (ex. `22890123456`), sans `+` ni espace.
- Hébergement LWS mutualisé : pas de worker. Envoi après validation de la transaction ; pour les alertes, **après l'envoi de la
  réponse au navigateur** (`defer()` de Laravel) pour ne jamais retarder une vente. Délai d'attente court : connexion 3 s,
  total 5 s. *Disjoncteur* par requête/commande : après un premier échec réseau ou 5xx, les envois suivants de la même
  requête sont abandonnés (journalisés). [choix du concepteur]
- Aucune nouvelle dépendance Composer/npm.

## Approches considérées

1. **Canal WhatsApp maison dans Laravel** (retenue par l'utilisateur) : une classe qui appelle l'API de Meta via le client HTTP
   de Laravel, branchée aux mêmes endroits que les emails, avec la même tolérance aux pannes. Pas de dépendance, compatible LWS.
2. Extension Laravel tierce : moins de code, mais dépendance peu maintenue et superflue.
3. File d'attente avec relances : plus robuste, mais exige un worker permanent, difficile sur LWS mutualisé.

## Conception

### Réglages (`.env`, section `mm.whatsapp` de `config/mm.php`)

| Variable | Rôle | Défaut |
|---|---|---|
| `WHATSAPP_TOKEN` | Jeton permanent (utilisateur système Meta) | vide = WhatsApp désactivé |
| `WHATSAPP_PHONE_NUMBER_ID` | Identifiant du numéro expéditeur | vide = désactivé |
| `WHATSAPP_API_VERSION` | Version de l'API Graph | `v21.0` |
| `WHATSAPP_TEMPLATE_SUMMARY` | Nom du modèle « bilan » | `mm_bilan_jour` |
| `WHATSAPP_TEMPLATE_OUT_OF_STOCK` | Nom du modèle « rupture » | `mm_rupture_stock` |
| `WHATSAPP_TEMPLATE_TEST` | Modèle de test | `hello_world` (fourni par Meta, langue `en_US`) |
| `WHATSAPP_LANG` | Langue des modèles mm_* | `fr` |
| `WHATSAPP_DEFAULT_COUNTRY` | Indicatif ajouté aux numéros locaux | `228` (Togo) |

WhatsApp est **actif** seulement si le jeton et l'identifiant du numéro sont renseignés.

### Modèles à faire valider par Meta (texte fourni dans le guide)

- `mm_bilan_jour` — **en-tête « Document »** (le fichier Excel), puis le corps : « Bilan MM Cosmétiques du {{1}} ({{2}}) : chiffre d'affaires {{3}}, {{4}} vente(s), marge {{5}},
  {{6}} rupture(s), {{7}} produit(s) à réapprovisionner. Détail : {{8}} »
  — {{1}} date jj/mm/aaaa, {{2}} « réseau » ou nom(s) de boutique, {{8}} lien complet vers `/daily-summary?date=…`.
- `mm_rupture_stock` : « Rupture de stock : {{1}} est épuisé à {{2}}. Voir les stocks : {{3}} »

Toutes les variables passent par un nettoyage (retours à la ligne et tabulations → espace, espaces multiples réduits,
longueur bornée).

### Fichier Excel du bilan

- Onglets (mêmes colonnes que l'export de la page Bilan du jour) : **Résumé** (période/périmètre, CA TTC, ventes, articles,
  marge HT, panier moyen, évolution vs veille et vs même jour la semaine précédente, ruptures, stocks faibles),
  **Par boutique**, **Meilleures ventes**, **À réapprovisionner**, **Ruptures et stocks faibles**.
- Généré côté serveur par un petit écrivain XLSX maison (`ZipArchive` + XML SpreadsheetML, nombres en cellules numériques,
  première ligne en gras, largeurs de colonnes) : aucune dépendance. [choix du concepteur]
- Un fichier par périmètre (réseau, ou boutiques d'une personne), réutilisé pour l'email et WhatsApp de ce périmètre.
- WhatsApp : le fichier est d'abord téléversé (`POST /{phone_number_id}/media`, multipart, type
  `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`), puis son identifiant est placé dans le paramètre
  d'en-tête `{"type":"document","document":{"id":…,"filename":…}}`. Si le téléversement échoue, rien n'est envoyé à ce
  périmètre (journalisé) ; l'email part quand même.
- Fichier temporaire supprimé après l'envoi.

### Données

- Colonne `users.whatsapp_notifications` (booléen, défaut `false`). La migration la met à `true` pour les Super Admin
  existants ayant un téléphone (le patron reçoit dès que `.env` est configuré).
- `Present::user()` expose `whatsapp_notifications`. Seul le Super Admin peut la modifier (même règle que la gestion des comptes).
- Le champ `phone` existant sert de numéro WhatsApp. Normalisation à l'envoi : on garde les chiffres ; `00` en tête retiré ;
  un numéro de 8 chiffres reçoit l'indicatif par défaut. Un numéro invalide (moins de 8 chiffres) est ignoré et journalisé.

### Envoi

- `App\Support\WhatsApp` : `enabled(): bool`, `normalize(?string): ?string`, `sendTemplate(string $to, string $template, array $params, ?string $lang = null): bool`.
  Appel `POST https://graph.facebook.com/{version}/{phone_number_id}/messages`, jeton en en-tête Bearer, délai 10 s.
  Toute erreur (réseau, HTTP ≠ 2xx) : journalisée (sans le jeton), retourne `false`, ne lève jamais d'exception.
- **Qui reçoit** : la case suffit, quel que soit le rôle (c'est le Super Admin qui la coche ; c'est le sens du réglage
  « par personne » validé). Elle vaut pour les deux messages. Elle est indépendante des réglages email
  (`MM_ALERT_MAIL_TYPES`, `MM_DAILY_SUMMARY_MAIL`, `MM_DAILY_SUMMARY_ROLES`) : on peut couper l'email sans couper WhatsApp. [choix du concepteur]
- **Rupture** : dans `Notify::send`, pour le type `out_of_stock` uniquement, crochet propre (séparé de celui des emails),
  après commit puis après la réponse : destinataires = comptes actifs avec `whatsapp_notifications`, un téléphone valide,
  et la boutique dans leur périmètre (`Permissions::inScope`).
- **Bilan** : dans `mm:daily-summary`, **après** les emails ; destinataires = comptes actifs avec la case cochée,
  regroupés par périmètre (`Permissions::storeScope`) comme les emails : chacun reçoit les chiffres de ses boutiques
  ({{2}} = « réseau » si périmètre complet, sinon noms des boutiques). Option `--no-whatsapp`.
  Le récapitulatif de la commande indique le nombre de messages WhatsApp envoyés.
- Plusieurs ruptures dans une même opération = un message par produit (cas rare ; accepté).

### API et écrans

- `POST /api/whatsapp/test` (Super Admin) : envoie le modèle de test au téléphone du Super Admin connecté.
  Réponses : 422 « WhatsApp n'est pas configuré » / « Votre fiche n'a pas de numéro valide » ; 502 « Meta a refusé l'envoi » ; 200 sinon.
  `GET /api/auth/me` ou les paramètres indiquent `whatsapp_enabled` pour l'affichage.
- Fiche utilisateur : case « Recevoir sur WhatsApp (bilan du soir, ruptures) », visible du Super Admin ; avertissement si pas de téléphone.
- Paramètres : carte « WhatsApp » (Super Admin) — état (configuré ou non), bouton de test.
- Mode démo : case enregistrée localement ; test → message « Non disponible en mode démo ».
- Mode Supabase : case et carte WhatsApp masquées (aucune migration Supabase). [choix du concepteur]

### Documentation

Guide technique (nouveau chapitre WhatsApp : création Meta Business, numéro, utilisateur système et jeton permanent,
modèles, `.env`, test), guide utilisateur (case et bouton), dossier de livraison (cas de recette), README backend. PDF régénérés.

## Tests

- Excel : le fichier produit s'ouvre (ZIP valide, 5 feuilles nommées, valeurs et nombres attendus, caractères spéciaux échappés) ; l'email du bilan a la pièce jointe ; WhatsApp téléverse puis envoie l'identifiant du média.
- Unitaires : normalisation des numéros, nettoyage des variables, `enabled()`.
- Feature (`Http::fake`) : rupture → requête Meta au bon numéro avec le bon modèle ; pas d'envoi si case décochée, hors périmètre,
  WhatsApp non configuré ou type ≠ rupture ; panne Meta (500, timeout) → la vente réussit et le disjoncteur évite les envois suivants ; bilan : emails envoyés même si WhatsApp échoue ; bilan → un message par destinataire,
  `--no-whatsapp` ; route de test (403 non-Super Admin, 422, 502, 200) ; seul le Super Admin modifie la case ; le jeton n'apparaît pas dans les logs.

## Laissé au constructeur

Noms internes, découpage des classes, libellés précis à l'écran.
