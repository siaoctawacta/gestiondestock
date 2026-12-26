# Chargé(e) de vente, validation des ventes et des retours, alimentation générale — conception

Date : 26 décembre 2026 · Application 1.1 → 1.2 · Validée par le client (« Oui, c'est bon, vas-y »).

## Intention

MM Cosmétiques ouvre ses boutiques à l'**alimentation générale** (boissons, biscuits… vendus à l'unité et au carton) et veut **contrôler la caisse** : les ventes saisies par le personnel de vente sont revues par le Responsable Boutique, et un retour de produit ne se rembourse qu'avec son accord. Le rôle « Caissier » est renommé **Chargé(e) de vente**.

Succès : demain, une vendeuse encaisse sans attendre ; le responsable voit chaque vente arriver et la valide ; un retour demandé par la vendeuse ne bouge ni la caisse ni le stock avant son accord ; la caisse a deux onglets et vend un carton de Coca-Cola comme 24 bouteilles.

## Décisions du client (à ne pas rediscuter)

1. Vente **immédiate** : ticket, encaissement et sortie de stock comme aujourd'hui ; la validation du responsable vient **après**.
2. Retour : **demande** du Chargé(e) de vente, **validation** du Responsable Boutique ; rien ne bouge avant.
3. Alimentation : **stock en unités** ; le carton = nombre fixe d'unités avec son propre prix.
4. Livraison d'alimentation : **péremption obligatoire, lot facultatif**.
5. Livraison en deux temps : **A** (rôle, validation des ventes, retours), puis **B** (alimentation, cartons).

## Objectifs / non-objectifs / anti-objectifs

- Objectifs : ci-dessus, en API Laravel **et** en mode démo (site de formation), avec tests.
- Non-objectifs : mode Supabase (rien, comme pour le magasin central) ; cartons dans les transferts et les distributeurs (unités) ; blocage de la déclaration de fin de journée par des ventes non validées ; validation des ventes faites par un responsable.
- Anti-objectifs : ralentir la caisse (aucune attente du client) ; perdre l'exactitude des totaux (un ticket rendu en entier rend exactement ce qui a été payé) ; casser les rapports existants (les quantités restent en unités).

## Approches considérées

- Validation **avant** la vente (vente en attente) : rejetée par le client, bloque la caisse.
- Carton = **produit séparé** : rejeté, deux stocks à réconcilier à chaque carton ouvert.
- Retours en attente **dans `sale_returns`** (colonne statut) : écarté, chaque calcul existant (bilan, rapports, déclaration, cumul des retours) devrait filtrer le statut. Retenu : une table **`return_requests`** distincte ; `sale_returns` ne contient que des retours appliqués.

## Partie A

### A1. Rôle « Chargé(e) de vente »
- L'identifiant reste `cashier` (aucun changement de données ni de droits). Migration : `roles.name` = « Chargé(e) de vente » ; `RoleSeeder` aussi.
- Libellés : `ROLE_LABELS.cashier`, colonnes « Caissier » → « Chargé(e) de vente » (historique, exports, tableau de bord), rapport « Caissiers » → « Chargés de vente », ticket « Caissier » → « Vendu par ».

### A2. Validation des ventes
- Nouveau droit `sales.validate` « Ventes : valider et signaler », par défaut `super_admin`, `store_admin`, `store_manager`.
- `sales` : `review_status` (null | `pending` | `validated` | `flagged`), `reviewed_by` (uuid null), `reviewed_at`, `review_note` (255 null). Index (`store_id`, `review_status`).
- À la création : `pending` si le vendeur **n'a pas** `sales.validate`, sinon null. Ventes antérieures : null.
- Notification `sale_pending` (info) aux rôles `store_manager` et `store_admin` de la boutique : titre « Vente à valider », message « TK-AGB-000123 · 12 500 XOF · par Prénom N. », lien `/sales?review=pending`. Pas d'email ni de WhatsApp.
- `POST /sales/validate` `{ ids: uuid[] (1..200) }` : chaque vente doit être dans le périmètre et `pending` (sinon ignorée et comptée) ; réponse `{ validated: n, skipped: m }` ; audit `SALE_VALIDATE` (une ligne par lot, références listées).
- `POST /sales/{id}/flag` `{ note: 3..255 }` : vente `pending` du périmètre → `flagged` ; notification `sale_flagged` (warning) à `store_admin` et `super_admin` ; audit `SALE_FLAG`. Messages : « Cette vente n'est plus à valider. », « Précisez le problème (3 caractères au moins). ».
- États finals : `validated` et `flagged` ne changent plus. Une vente remboursée reste validable.
- `GET /sales` accepte `review=pending|flagged|validated` ; `GET /sales/review-count` → `{ pending: n }` (périmètre ; 0 sans le droit).
- Écran : Historique → onglets **Toutes / À valider (N) / Signalées** ; cases à cocher + **Valider la sélection**, bouton **Valider** et **Signaler** par ligne ; badge « À valider », « Validée », « Signalée » (avec la note). Tableau de bord : carte **N ventes à valider** pour qui a le droit.

### A3. Demandes de retour
- Droits : nouveau `returns.request` « Retours : préparer une demande », par défaut `super_admin`, `store_admin`, `store_manager`, `cashier`. `returns.create` devient « Retours : valider et rembourser » (inchangé : `super_admin`, `store_admin`, `store_manager`).
- Table `return_requests` : `id` uuid, `sale_id`, `store_id`, `requested_by`, `items` json `[{product_id, quantity, restock}]`, `reason`, `reason_note`, `status` (`pending`|`approved`|`rejected`|`cancelled`), `decided_by` null, `decided_at` null, `decision_note` null, `sale_return_id` null, `created_at`. `sale_returns.requested_by` (uuid null) ajouté.
- `POST /sales/{id}/returns` : avec `returns.create` → retour appliqué tout de suite (inchangé). Sinon avec `returns.request` → demande créée, réponse 201 `{ request: … }`. Contrôles identiques à `ReturnService` (motif, « autre » précisé, quantités ≤ vendu − déjà rendu), plus : **une seule demande en attente par ticket** (« Une demande de retour est déjà en attente pour ce ticket. »).
- **Ticket d'une collègue** (réponse du client) : un Chargé(e) de vente peut demander un retour sur **n'importe quel ticket de sa boutique**. `GET /sales/lookup?reference=TK-…` (droit `returns.request`, périmètre boutique) rend la vente (lignes et retours déjà faits) même si elle a été vendue par quelqu'un d'autre ; l'historique reste limité à ses propres ventes. La fenêtre « Demander un retour » s'ouvre aussi depuis un champ « N° de ticket » (saisi ou scanné) en haut de l'historique.
- Notification `return_request` (info) à `store_manager` et `store_admin` : « Demande de retour », « TK-… · 2 article(s) · par Prénom N. », lien `/sales?returns=pending`.
- `GET /return-requests?status=pending` (périmètre ; un Chargé(e) de vente ne voit que les demandes **qu'il/elle a faites**).
- `POST /return-requests/{id}/approve` (droit `returns.create`) : relit la demande sous verrou, appelle `ReturnService::create(approbateur, …)` avec ses lignes (les contrôles de quantité refont foi), renseigne `requested_by`, `sale_return_id`, `status=approved` ; notification `return_decided` au demandeur. Le retour compte le jour de la validation.
- `POST /return-requests/{id}/reject` `{ note: 3..255 }` → `rejected` + notification au demandeur. `POST /return-requests/{id}/cancel` : le demandeur annule sa demande en attente.
- Audit : `RETURN_REQUEST`, `RETURN_REJECT`, `RETURN_CANCEL` ; l'approbation garde l'audit `RETURN` existant (« demandé par … »).
- Écran : la fenêtre de retour du Chargé(e) de vente s'intitule « Demander un retour » et finit par « Envoyer la demande » ; badge « Retour demandé » sur la vente. Historique → onglet **Retours à valider (N)** pour le responsable : détail, **Valider et rembourser** (imprime le ticket de retour), **Refuser** avec motif.

## Partie B

### B1. Famille de produits
- `categories.family` : `cosmetic` (défaut) | `grocery`. Le produit suit sa catégorie ; sans catégorie : `cosmetic`. Présenté dans les produits (`family`). Formulaire des catégories : liste « Famille ».

### B2. Carton
- `products` : `pack_size` (2..1000, null), `pack_price` (> 0, obligatoire si `pack_size`), `pack_barcode` (100, null, unique, différent de tout `barcode` et inversement ; même contrôle EAN13 que le code-barres).
- Formulaire produit : bloc « Vente au carton » (unités par carton, prix du carton, code-barres du carton), affichage du prix unitaire équivalent.
- Affichage du stock d'un produit à carton : « 50 (2 cartons + 2) » (helper partagé).

### B3. Caisse
- Onglets **Cosmétique** / **Alimentation générale** au-dessus de la grille (visibles seulement s'il existe un produit actif d'alimentation) ; la recherche filtre dans l'onglet ; le **scan** trouve tout produit (code-barres → unité, code-barres du carton → 1 carton).
- Produit à carton : deux boutons **Unité** et **Carton ×24** ; le panier a une ligne par (produit, unité) ; la quantité totale en unités du produit ne dépasse pas le stock.
- Vente : ligne `{ product_id, quantity, unit: 'unit'|'pack' }` (défaut `unit`). `sale_items` gagne `pack_size` (défaut 1) et `packs` (null) ; `quantity` reste **en unités** ; ligne carton : `line_total = pack_price × packs`, `unit_price = round(pack_price / pack_size, 2)`. Sous-total = Σ `line_total`. Stock contrôlé et sorti par produit sur le total d'unités. Refus si le produit n'a pas de carton : « Ce produit ne se vend pas au carton. ».
- Ticket : « Coca-Cola 33 cl — 2 cartons ×24 · 7 000 = 14 000 ».
- Retours : par produit et **en unités** ; prix de référence d'un produit = Σ `line_total` / Σ `quantity` de ses lignes ; le cumul existant garde l'exactitude d'un ticket rendu en entier.

### B4. Livraisons
- `POST /stock/entries` : produit d'alimentation → `expiry_date` obligatoire (« Date de péremption obligatoire pour l'alimentation générale. »), lot facultatif ; cosmétique inchangé (lot obligatoire). Idem stock de départ.
- Fenêtre d'entrée (et stock de départ) : pour un produit à carton, saisie en **cartons** ou en **unités** ; l'API reçoit des unités.

## Commun
- Migrations : `2026_12_26_000100_sales_review.php` (A1, A2, droits), `2026_12_26_000200_return_requests.php` (A3), `2026_12_26_000300_grocery.php` (B1, B2, `sale_items`). `down()` réversibles. Remise à zéro : vider `return_requests`.
- Mode démo (`demoApi.ts`, `seed.ts`) : mêmes règles ; jeu de données avec une catégorie « Boissons » et une « Épicerie » (famille alimentation), Coca-Cola 33 cl, Sprite 33 cl (cartons de 24), Bingo (carton de 30), quelques ventes à valider et une demande de retour ; `DB_VERSION` incrémenté.
- Tests : PHP `SalesReviewTest`, `ReturnRequestsTest`, `GroceryTest` ; frontend : helpers (prix panier, affichage cartons), parité démo.
- Documentation (après le code) : guides, support de formation, dossier de livraison, fiche des rôles, diaporama.

## Choix du rédacteur (relecture)
- Nouveaux droits ajoutés aux installations existantes par `insertOrIgnore` dans `role_permissions` (comme `2026_12_24_000200_distributors.php`).
- `return_decided` va au demandeur seulement.
- Retour complet d'un ticket mêlant cartons et unités : le dernier retour rend le reste exact (cumul existant).

## Laissé au constructeur
Placement exact des composants, découpage des fichiers, textes secondaires des boutons, style des badges, ordre des colonnes ajoutées.
