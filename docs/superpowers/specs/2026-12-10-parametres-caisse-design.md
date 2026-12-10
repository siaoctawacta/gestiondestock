# Paramètres de la caisse (remises et modes de paiement) — conception

Date : 2026-12-10 · Statut : à valider

## Intention

Le Super Admin doit pouvoir paramétrer lui-même le système, sans passer par un développeur. Premier lot, choisi par
l'utilisateur : **le plafond de remise** et **les modes de paiement** de la caisse. Ces réglages sont aujourd'hui figés
dans le code (seuil de 15 %, Espèces / Mobile Money Mixx by Yas et Moov Money / Carte partout).

## Objectifs

1. **Remises, une règle pour tout le réseau** :
   - *seuil superviseur* : au-delà, la remise doit être validée par un compte ayant « Autoriser les remises au-delà du seuil » (aujourd'hui 15 %) ;
   - *plafond absolu* : aucune remise au-delà, même avec un superviseur (aujourd'hui inexistant, soit 100 %).
2. **Modes de paiement du réseau** : activer ou désactiver Espèces et Carte ; gérer les **opérateurs Mobile Money**
   (ajouter avec un nom et une couleur, renommer, changer la couleur, archiver, réactiver, ordonner).
3. **Exception par boutique** : retirer un ou plusieurs modes (Espèces, Carte, un opérateur) dans une boutique précise
   (ex. boutique sans terminal carte).
4. La caisse, l'API et le mode démo appliquent ces réglages ; chaque modification est inscrite au journal d'audit.

## Non-objectifs

- Remise différente par boutique, par rôle ou par personne (choix A de l'utilisateur : une règle réseau).
- Liaison avec les opérateurs (paiement automatique) : inchangé, le caissier valide après confirmation.
- Autres paramètres (ticket, informations client, etc.) : lots suivants, mais le stockage doit pouvoir les accueillir.
- Mode Supabase : réglages non disponibles (valeurs actuelles), page masquée.

## Anti-objectifs

- Une ancienne vente dont l'opérateur a été archivé ou renommé qui s'affiche mal (code brut, vide) ou ne s'imprime plus.
- Une boutique où la caisse ne propose plus aucun mode de paiement.
- Un caissier qui contourne le plafond ou un mode retiré en appelant l'API directement.

## Approches considérées

1. **Table de paramètres généraux (clé/valeur) + table des opérateurs + exclusions par boutique** — retenue : chaque
   besoin a sa structure, l'historique des opérateurs est sûr, et la table de paramètres accueillera les lots suivants.
2. Un seul document JSON de paramètres : simple, mais opérateurs et exclusions sans intégrité, historique fragile.
3. Colonnes sur la table des boutiques : mélange règles réseau et exceptions, ne convient pas aux opérateurs.

## Conception

### Données (Laravel)

- `settings` (`key` PK string, `value` JSON, `updated_at`) : `discount.supervisor_threshold` (défaut 15),
  `discount.max` (défaut 100), `payment.cash_enabled` (true), `payment.card_enabled` (true).
- `payment_providers` (`code` PK string 30, `name` string 50, `color` string 7 `#rrggbb`, `is_active` bool, `sort` int,
  timestamps). Données de départ : `mixx` « Mixx by Yas » actif, `moov` « Moov Money » actif ; `wave`, `orange_money`,
  `mtn` archivés (pour l'affichage des anciennes ventes).
- `store_payment_exclusions` (`store_id` FK, `mode` string 30, PK composite) : `mode` = `cash`, `card` ou un code d'opérateur.
- `payments.provider` : de l'énumération à une chaîne (30) — valeurs existantes conservées.
- Le code d'un nouvel opérateur est dérivé du nom (minuscules, sans accents, `_`), unique, **jamais modifié** ensuite.
  Les mots `cash`, `card` et `mobile_money` sont réservés. Un nom identique à un opérateur archivé (ex. « Wave »)
  propose de **réactiver** l'opérateur existant au lieu d'en créer un second. [choix du concepteur]
  Pas de suppression : on **archive** (retiré de la caisse, conservé pour l'historique et les rapports).

### Règles (serveur, appliquées à chaque vente)

- `0 ≤ seuil ≤ plafond ≤ 100` (sinon 422 au réglage).
- Remise > plafond → 422 « Remise maximale autorisée : X % ».
- Remise > seuil sans droit d'approbation → superviseur requis (comportement actuel, seuil paramétrable).
- Mode `cash`/`card` désactivé au réseau ou exclu pour la boutique → 422. Mobile Money : opérateur obligatoire,
  actif et non exclu pour la boutique → sinon 422.
- Il reste toujours au moins un mode utilisable par boutique : un réglage (réseau ou boutique) qui laisserait une boutique
  active sans aucun mode est refusé (422 avec le nom de la boutique).
- Le droit `discount.approve` est renommé à l'écran « Autoriser les remises au-delà du seuil ».

### Droit

Nouveau droit réservé au Super Admin : `settings.manage` « Paramètres de la caisse » (groupe Administration),
ajouté aux droits réservés (non attribuable à un autre rôle).

### API

- `GET /api/sales-settings` (tout compte connecté — la caisse en a besoin) :
  `{discount: {supervisor_threshold, max}, methods: {cash, card}, providers: [{code, name, color, is_active, sort}],
  exclusions: {store_id: [mode…]}}`.
- `PUT /api/sales-settings` (`settings.manage`) : remises et Espèces/Carte.
- `POST /api/payment-providers` (nom, couleur) ; `PUT /api/payment-providers/{code}` (nom, couleur, actif, ordre).
- `PUT /api/stores/{id}/payment-exclusions` (`{modes: […]}`), droit `settings.manage` comme le reste de la page
  (le Super Admin seul règle les exceptions). [choix du concepteur]
- Audit : « Paramètres de la caisse : seuil 15 % → 10 %, plafond 100 % → 30 % », « Opérateur ajouté : … »,
  « Boutique X : Carte retirée », etc.

### Écrans

- Nouvelle page **Administration → Caisse et paiements** (`/sales-settings`, droit `settings.manage`) :
  1. *Remises* : deux champs (seuil superviseur, plafond) avec un exemple lisible (« jusqu'à 10 % : libre ;
     de 10 à 30 % : superviseur ; au-delà : interdit »).
  2. *Modes de paiement* : interrupteurs Espèces et Carte ; liste des opérateurs (pastille de couleur, nom, actif,
     flèches d'ordre, renommer), bouton « Ajouter un opérateur », section « Archivés ».
  3. *Par boutique* : tableau boutiques × modes, cases cochées = proposé ; un mode désactivé au réseau apparaît grisé.
  Bouton Enregistrer par section ; utilisable à 390 px.
- **Caisse** : ne propose que les modes permis pour la boutique ; opérateurs dans l'ordre et les couleurs réglés ;
  remise au-delà du plafond refusée avec le message ; libellés du seuil dynamiques.
- **Historique, ticket, rapports** : libellé de l'opérateur pris dans la liste (archivés compris), code brut en dernier recours.
- Mode démo : mêmes règles et écrans (données locales). Mode Supabase : page masquée, valeurs actuelles.

### Documentation

Guide utilisateur (nouvelle section Caisse et paiements), Guide technique (tables, API, droit), support de formation
(démo et exercice), dossier de livraison (cas de recette, notes de version). PDF régénérés.

## Tests

- Feature : réglages par défaut identiques au comportement actuel ; seuil 10 → remise 12 % demande un superviseur ;
  plafond 30 → 35 % refusé même par le Super Admin ; validation seuil ≤ plafond ; Carte retirée au réseau ou pour une
  boutique → vente carte refusée dans cette boutique seulement ; opérateur ajouté → vente acceptée, archivé → refusée,
  ancienne vente toujours lue avec son code ; impossible de laisser une boutique sans mode ; droits (non Super Admin → 403) ;
  migration de `payments.provider` sur MySQL conservant les valeurs.
- Frontend (démo) : mêmes règles ; Playwright : page à 1366 et 390 px, caisse sans Carte dans la boutique exclue,
  opérateur ajouté visible en caisse, 0 erreur console.

## Laissé au constructeur

Noms internes, découpage des composants, libellés exacts, palette de couleurs proposée.
