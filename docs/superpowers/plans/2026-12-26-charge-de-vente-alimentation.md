# Chargé(e) de vente, validations, alimentation générale — plan de réalisation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Renommer le rôle Caissier, faire valider les ventes et les retours par le Responsable Boutique, et vendre l'alimentation générale à l'unité et au carton.

**Architecture:** Laravel : trois migrations, un service `ReturnRequestService`, des règles ajoutées dans `SaleService`, `ReturnService`, `StockController`, `CatalogController`. React : couche de données (`types`, `api.ts`, `laravelApi.ts`, `demoApi.ts` en parité), puis écrans (Historique, Caisse, Produits, Catégories, Entrée de stock, Tableau de bord). Partie A (tâches 1 à 5) livrable seule, puis partie B (tâches 6 à 9).

**Tech Stack:** Laravel 12 / PHP 8.2, PHPUnit (`php artisan test`), React 18 + TypeScript, Vitest, Playwright pour le contrôle visuel.

**Spec:** `docs/superpowers/specs/2026-12-26-charge-de-vente-alimentation-design.md`

## Global Constraints

- L'identifiant de rôle reste `cashier` ; seul le libellé devient « Chargé(e) de vente ».
- Vente immédiate : aucune attente en caisse ; `review_status` = `pending` si le vendeur n'a pas `sales.validate`.
- Nouveaux droits : `sales.validate` « Ventes : valider et signaler » (`super_admin`, `store_admin`, `store_manager`) ; `returns.request` « Retours : préparer une demande » (`super_admin`, `store_admin`, `store_manager`, `cashier`) ; libellé de `returns.create` : « Retours : valider et rembourser ». `Permissions::DEFAULTS` reste la copie exacte de `frontend/src/lib/permissions.ts`.
- Une demande de retour ne touche ni stock, ni caisse, ni points avant approbation ; une seule en attente par ticket.
- Stock et `sale_items.quantity` toujours **en unités** ; carton : `line_total = pack_price × packs`, `unit_price = round(pack_price / pack_size, 2)`.
- Alimentation : péremption obligatoire, lot facultatif ; cosmétique inchangé.
- Messages exacts (copier tels quels) : « Cette vente n'est plus à valider. » · « Précisez le problème (3 caractères au moins). » · « Une demande de retour est déjà en attente pour ce ticket. » · « Ce produit ne se vend pas au carton. » · « Date de péremption obligatoire pour l'alimentation générale. »
- Mode Supabase : aucun changement. Mode démo : parité complète.
- Chaque commit se termine par les deux lignes `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` et `Claude-Session: https://claude.ai/code/session_01YMGyMshbjyNYrVWmdGn9nP` ; aucune mention de modèle ailleurs.

## Review Focus

1. Approbation d'une demande alors qu'un retour direct a déjà rendu une partie du ticket : l'approbation refait les contrôles et refuse proprement, la demande reste `pending` (test tâche 3).
2. Même produit en ligne « unité » et en ligne « carton » dépassant ensemble le stock : vente refusée, rien n'est sorti (test tâche 7).
3. Validation par lot contenant une vente d'une autre boutique ou déjà validée : ignorée et comptée dans `skipped`, les autres validées (test tâche 2).
4. Code-barres du carton identique au code-barres d'un autre produit (ou au sien) : refus à l'enregistrement (test tâche 6).
5. Retour complet d'un ticket avec lignes carton et unité, en deux fois : la somme remboursée = `total` exact et la vente passe `refunded` (test tâche 7).

---

## Partie A

### Task 1: Rôle renommé, droits, ventes « à valider » (backend)

**Files:**
- Create: `backend/database/migrations/2026_12_26_000100_sales_review.php`
- Modify: `backend/database/seeders/RoleSeeder.php`, `backend/app/Support/Permissions.php`, `frontend/src/lib/permissions.ts`, `backend/app/Services/SaleService.php`, `backend/app/Models/Sale.php`, `backend/app/Support/Present.php`
- Test: `backend/tests/Feature/SalesReviewTest.php` (setUp copié de `ReturnsTest` : admin, respagb, respcac, caisseagb, adminboutique `store_admin` AGB)

**Interfaces:**
- Produces: colonnes `sales.review_status` (`pending|validated|flagged|null`), `reviewed_by`, `reviewed_at`, `review_note` ; `Present::sale()` ajoute `review_status`, `reviewed_by`, `reviewed_at`, `review_note` ; notification type `sale_pending`.

- [ ] **Step 1: Write the failing tests** dans `SalesReviewTest` :
  - `test_vente_du_charge_de_vente_est_a_valider` : vente via `POST /sales` par `caisseagb` → réponse `review_status === 'pending'` ; une ligne `app_notifications` `type='sale_pending'`, `store_id` AGB, `target_roles` contient `store_manager` et `store_admin`, message contient la référence.
  - `test_vente_du_responsable_na_pas_besoin_de_validation` : par `respagb` → `review_status === null`, aucune notification `sale_pending`.
  - `test_libelle_du_role` : `DB::table('roles')->where('id','cashier')->value('name') === 'Chargé(e) de vente'`.
  - `test_droits_par_defaut` : `Permissions::DEFAULTS['sales.validate'] === ['super_admin','store_admin','store_manager']`, `Permissions::DEFAULTS['returns.request'] === ['super_admin','store_admin','store_manager','cashier']`.
- [ ] **Step 2: Run** `cd backend && php artisan test --filter=SalesReviewTest` — Expected: FAIL (colonne/clé absente).
- [ ] **Step 3: Migration** `up()` : colonnes sur `sales` (`review_status` string(10) null, `reviewed_by` uuid null FK users nullOnDelete, `reviewed_at` timestamp null, `review_note` string(255) null, index `[store_id, review_status]`) ; `UPDATE roles SET name='Chargé(e) de vente' WHERE id='cashier'` ; `insertOrIgnore` dans `role_permissions` des nouveaux droits pour `store_admin`, `store_manager` (+ `cashier` pour `returns.request`), selon le motif de `2026_12_24_000200_distributors.php`. `down()` inverse (nom « Caissier »).
- [ ] **Step 4: Code** — `RoleSeeder` « Chargé(e) de vente » ; `Permissions::DEFAULTS`/`LABELS` (groupe « Ventes ») et `permissions.ts` (`ROLE_LABELS.cashier = 'Chargé(e) de vente'`, mêmes droits et libellés) ; `SaleService::create` : `review_status = Permissions::can($cashier,'sales.validate') ? null : 'pending'`, puis `Notify::send('sale_pending','info','Vente à valider', "{$ref} · ".number_format($total,0,',',' ')." XOF · par {$prénom} {$initiale}.", $storeId, ['store_manager','store_admin'], link: '/sales?review=pending')` ; `Sale::$fillable`/casts ; `Present::sale`.
- [ ] **Step 5: Run** `php artisan test --filter=SalesReviewTest` puis `php artisan test` — Expected: PASS, suite verte (corriger `PermissionsTest` seulement si un comptage de droits est figé).
- [ ] **Step 6: Commit** « Chargé(e) de vente et ventes à valider ».

### Task 2: Valider, signaler, filtres et compteur (backend)

**Files:**
- Modify: `backend/app/Http/Controllers/Api/SaleController.php`, `backend/routes/api.php`
- Create: `backend/app/Services/SaleReviewService.php`
- Test: `backend/tests/Feature/SalesReviewTest.php`

**Interfaces:**
- Consumes: Task 1 columns.
- Produces: `POST /sales/validate {ids}` → `{validated:int, skipped:int}` ; `POST /sales/{id}/flag {note}` → sale présentée ; `GET /sales?review=pending|flagged|validated` ; `GET /sales/review-count` → `{pending:int}` ; `SaleReviewService::validate(User, array $ids): array`, `::flag(User, string $id, string $note): Sale`.

- [ ] **Step 1: Write the failing tests** :
  - `test_le_responsable_valide_par_lot` : 2 ventes `pending` AGB + 1 `pending` CAC + 1 AGB déjà `validated` ; `respagb` valide les 4 ids → `{validated:2, skipped:2}` ; les 2 AGB ont `reviewed_by = respagb`, `reviewed_at` non null ; une ligne d'audit `SALE_VALIDATE`.
  - `test_signaler_demande_une_note_et_previent_la_direction` : note « ok » → 422 « Précisez le problème (3 caractères au moins). » ; note « Montant douteux » → `flagged`, `review_note` enregistrée, notification `sale_flagged` (`target_roles` = `store_admin`,`super_admin`) ; second signalement → 422 « Cette vente n'est plus à valider. ».
  - `test_le_charge_de_vente_ne_peut_pas_valider` : `caisseagb` → 403 sur `/sales/validate`.
  - `test_filtre_et_compteur` : `GET /sales?review=pending` (respagb) ne rend que les `pending` AGB ; `GET /sales/review-count` → `{pending:n}` ; pour `caisseagb` → `{pending:0}`.
- [ ] **Step 2: Run** `php artisan test --filter=SalesReviewTest` — Expected: FAIL (404 routes).
- [ ] **Step 3: Implement** `SaleReviewService` (transaction, `lockForUpdate`, périmètre via `Permissions::canStore`, audit `SALE_VALIDATE` « Ventes validées : TK-…, TK-… », `SALE_FLAG`, notification `sale_flagged` warning « Vente signalée », lien `/sales?review=flagged`) ; routes **avant** `/sales/{id}` ; filtre `review` dans `SaleController::index` ; `reviewCount` (0 sans `sales.validate`). Validation `ids` : `required|array|min:1|max:200`, `ids.*` uuid.
- [ ] **Step 4: Run** `php artisan test` — Expected: PASS.
- [ ] **Step 5: Commit** « Validation et signalement des ventes ».

### Task 3: Demandes de retour (backend)

**Files:**
- Create: `backend/database/migrations/2026_12_26_000200_return_requests.php`, `backend/app/Models/ReturnRequest.php`, `backend/app/Services/ReturnRequestService.php`, `backend/app/Http/Controllers/Api/ReturnRequestController.php`
- Modify: `backend/app/Services/ReturnService.php` (extraire `check(Sale, array $items, ?string $reason, ?string $note): array` réutilisé ; paramètre `?string $requestedBy = null` sur `create`), `backend/app/Http/Controllers/Api/ReturnController.php`, `backend/app/Http/Controllers/Api/SaleController.php` (`lookup`), `backend/app/Http/Controllers/Api/SystemController.php` (`return_requests` en tête de la liste vidée), `backend/app/Support/Present.php`, `backend/routes/api.php`
- Test: `backend/tests/Feature/ReturnRequestsTest.php`

**Interfaces:**
- Produces: `POST /sales/{id}/returns` → 201 `{request:{…}}` si le demandeur n'a que `returns.request` ; `GET /sales/lookup?reference=` → vente présentée avec ses `returns` ; `GET /return-requests?status=` ; `POST /return-requests/{id}/approve|reject|cancel` ; `Present::returnRequest(ReturnRequest): array` (`id, sale_id, sale_reference, store_id, requested_by, requester_name, items[{product_id, product_name, quantity, restock}], reason, reason_note, status, decided_by, decided_at, decision_note, sale_return_id, created_at`) ; notifications `return_request`, `return_decided`.

- [ ] **Step 1: Write the failing tests** :
  - `test_le_charge_de_vente_cree_une_demande_sans_effet` : `caisseagb` rend 1 article → 201 avec `request.status='pending'` ; stock, `sale_returns`, points inchangés ; notification `return_request` aux rôles `store_manager`,`store_admin`.
  - `test_une_seule_demande_en_attente` : 2e demande → 422 « Une demande de retour est déjà en attente pour ce ticket. ».
  - `test_ticket_dune_collegue` : vente de `respagb`, `GET /sales/lookup?reference=…` par `caisseagb` → 200 ; vente CAC → 403 ; `GET /sales` de `caisseagb` ne liste toujours pas la vente de `respagb`.
  - `test_le_responsable_approuve` : approbation → retour appliqué (stock +1, `sale_returns.requested_by = caisseagb`, `user_id = respagb`), `status='approved'`, `sale_return_id` rempli, notification `return_decided` au demandeur (`user_id`).
  - `test_approbation_refait_les_controles` (Review Focus 1) : ticket de 1 article, demande en attente, puis retour direct du même article par `respagb` ; approbation → 422 « Quantité rendue trop élevée… », demande toujours `pending`.
  - `test_refus_et_annulation` : refus sans note → 422 ; avec note → `rejected` + notification ; annulation par un autre que le demandeur → 403, par le demandeur → `cancelled`.
  - `test_le_responsable_rend_directement` : `respagb` sur `/sales/{id}/returns` → retour appliqué tout de suite (réponse sans clé `request`).
- [ ] **Step 2: Run** `php artisan test --filter=ReturnRequestsTest` — Expected: FAIL.
- [ ] **Step 3: Implement** migration (spec A3, `sale_returns.requested_by` uuid null FK) ; `ReturnRequestService::request(User, string $saleId, array $items, ?string $reason, ?string $note): ReturnRequest`, `approve(User, string $id): SaleReturn`, `reject(User, string $id, string $note): ReturnRequest`, `cancel(User, string $id): ReturnRequest` (approve dans une transaction qui verrouille la demande puis appelle `ReturnService::create($approver, …, requestedBy: …)` ; un échec laisse la demande `pending`) ; audits `RETURN_REQUEST`, `RETURN_REJECT`, `RETURN_CANCEL` ; `lookup` : droit `returns.request`, référence exacte, `Permissions::requireStore`.
- [ ] **Step 4: Run** `php artisan test` — Expected: PASS.
- [ ] **Step 5: Commit** « Demandes de retour validées par le responsable ».

### Task 4: Couche de données et mode démo (partie A)

**Files:**
- Modify: `frontend/src/types/index.ts`, `frontend/src/data/api.ts`, `frontend/src/data/laravelApi.ts`, `frontend/src/data/demoApi.ts`, `frontend/src/data/seed.ts`, `frontend/src/data/supabaseApi.ts` (méthodes qui lèvent « … n'est disponible qu'avec l'API Laravel. » ou rendent vide, comme la relance)
- Test: `frontend/src/__tests__/sales-review.test.ts`

**Interfaces:**
- Produces (dans `Api`) : `validateSales(ids: string[]): Promise<{validated:number; skipped:number}>`, `flagSale(id: string, note: string): Promise<Sale>`, `salesReviewCount(): Promise<{pending:number}>`, `lookupSale(reference: string): Promise<Sale>`, `listReturnRequests(status?: ReturnRequestStatus): Promise<ReturnRequest[]>`, `approveReturnRequest(id): Promise<SaleReturn>`, `rejectReturnRequest(id, note): Promise<ReturnRequest>`, `cancelReturnRequest(id): Promise<ReturnRequest>` ; `createReturn` rend `SaleReturn | { request: ReturnRequest }` ; `SalesFilter.review?: 'pending'|'flagged'|'validated'` ; types `Sale.review_status`, `ReturnRequest`, `ReturnRequestStatus`.

- [ ] **Step 1: Write the failing tests** (démo, comptes `caisse.agbalepedo@mmcg.tg`, `resp.agbalepedo@mmcg.tg`) : vente du caissier `pending` ; responsable `validateSales` → `{validated:1,skipped:0}` ; `flagSale` note courte → erreur au message exact ; caissier `createReturn` → `{request}` sans effet sur le stock ; 2e demande refusée ; `lookupSale` d'un ticket du responsable par le caissier ; approbation → stock +1 ; `DB_VERSION` = 17.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/__tests__/sales-review.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** mêmes règles et messages que les tâches 1 à 3 ; seed : 2 ventes `pending` à Agbalépédo et 1 demande de retour en attente ; `DB_VERSION = 17`.
- [ ] **Step 4: Run** `npx vitest run && npx tsc -b` — Expected: tout vert.
- [ ] **Step 5: Commit** « Démo et couche de données : validations ».

### Task 5: Écrans de la partie A

**Files:**
- Modify: `frontend/src/pages/Sales.tsx`, `frontend/src/components/sales/ReturnDialog.tsx`, `frontend/src/pages/Dashboard.tsx`, `frontend/src/pages/Reports.tsx`, `frontend/src/lib/receipt.ts`, `frontend/src/components/common/badges.tsx`
- Create: `frontend/src/components/sales/ReviewDialogs.tsx` (Signaler, Refuser une demande), `frontend/src/components/sales/ReturnRequests.tsx` (onglet « Retours à valider »)
- Test: `frontend/src/__tests__/permissions.test.ts` (libellé du rôle)

- [ ] **Step 1:** test `ROLE_LABELS.cashier === 'Chargé(e) de vente'` → FAIL puis PASS après Task 1 déjà faite (vérifier qu'il passe).
- [ ] **Step 2: Implement** : libellés (colonnes « Chargé(e) de vente », rapport « Chargés de vente », ticket « Vendu par ») ; Historique : onglets **Toutes / À valider (N) / Signalées / Retours à valider (N)** (les deux derniers pour qui a `sales.validate` / `returns.create`), cases à cocher + « Valider la sélection », boutons « Valider », « Signaler » ; badges « À valider », « Validée », « Signalée », « Retour demandé » ; lecture de `?review=` et `?returns=` dans l'URL (liens des notifications) ; champ « N° de ticket » (saisie ou scan) qui ouvre la fenêtre de retour via `lookupSale` ; `ReturnDialog` en mode demande (titre « Demander un retour », bouton « Envoyer la demande ») si l'utilisateur n'a pas `returns.create` ; tableau de bord : carte « N ventes à valider ».
- [ ] **Step 3: Verify** `npx vitest run && npx tsc -b && npm run build` ; Playwright en démo (caissier vend → responsable voit l'onglet, valide, signale ; caissier demande un retour → responsable approuve) avec captures relues.
- [ ] **Step 4: Commit** « Écrans : ventes à valider et demandes de retour ».

## Partie B

### Task 6: Famille et carton (backend catalogue)

**Files:**
- Create: `backend/database/migrations/2026_12_26_000300_grocery.php`
- Modify: `backend/app/Http/Controllers/Api/CatalogController.php`, `backend/app/Models/Category.php`, `backend/app/Models/Product.php`, `backend/app/Models/SaleItem.php`, `backend/app/Support/Present.php`
- Test: `backend/tests/Feature/GroceryTest.php`

**Interfaces:**
- Produces: `categories.family` (`cosmetic|grocery`), `products.pack_size|pack_price|pack_barcode`, `sale_items.pack_size` (défaut 1) et `packs` (null) ; `Product::family(): string` ; `Present::product` ajoute `family`, `pack_size`, `pack_price`, `pack_barcode` ; `Present::category` ajoute `family`.

- [ ] **Step 1: Write the failing tests** : catégorie créée avec `family='grocery'` → relue ; produit avec `pack_size=24, pack_price=7000` → relu, `family='grocery'` ; `pack_size` sans `pack_price` → 422 ; `pack_size=1` → 422 ; `pack_barcode` = `barcode` d'un autre produit → 422 ; `barcode` = `pack_barcode` existant → 422 ; produit sans catégorie → `family='cosmetic'`.
- [ ] **Step 2: Run** `php artisan test --filter=GroceryTest` — Expected: FAIL.
- [ ] **Step 3: Implement** migration et validations (`pack_size` `nullable|integer|min:2|max:1000`, `pack_price` `required_with:pack_size|nullable|numeric|gt:0`, `pack_barcode` même règle que `barcode` + unicité croisée).
- [ ] **Step 4: Run** `php artisan test` — Expected: PASS.
- [ ] **Step 5: Commit** « Alimentation générale : famille et carton ».

### Task 7: Vente au carton, retours, livraisons (backend)

**Files:**
- Modify: `backend/app/Services/SaleService.php`, `backend/app/Http/Controllers/Api/SaleController.php` (validation `lines.*.unit` `nullable|in:unit,pack`), `backend/app/Services/ReturnService.php`, `backend/app/Http/Controllers/Api/StockController.php`, `backend/app/Support/Present.php` (lignes : `pack_size`, `packs`)
- Test: `backend/tests/Feature/GroceryTest.php`

**Interfaces:**
- Consumes: Task 6.
- Produces: ligne de vente `{product_id, quantity, unit?:'unit'|'pack'}` ; `sale_items` carton avec `quantity` en unités.

- [ ] **Step 1: Write the failing tests** (Coca 300 l'unité, carton 24 à 7000, stock AGB 50) :
  - `test_vente_dun_carton` : 1 carton + 2 unités → total 7600 ; stock 50 → 24 ; ligne carton `quantity=24, packs=1, pack_size=24, line_total=7000`.
  - `test_unites_et_cartons_au_dela_du_stock` (Review Focus 2) : 2 cartons + 3 unités avec stock 50 → 422, stock inchangé.
  - `test_carton_sur_produit_sans_carton` → 422 « Ce produit ne se vend pas au carton. ».
  - `test_retour_complet_en_deux_fois` (Review Focus 5) : vente 1 carton + 2 unités avec remise ; retours de 10 puis 16 unités → somme `refund_amount` = `total`, vente `refunded`.
  - `test_livraison_alimentation` : sans `expiry_date` → 422 « Date de péremption obligatoire pour l'alimentation générale. » ; avec péremption et sans lot → 201 ; cosmétique sans lot → toujours refusé.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** : `SaleService` calcule par ligne (sous-total = Σ `line_total`), regroupe les unités par produit pour le contrôle et le mouvement de stock ; `ReturnService` : quantités vendues par produit = Σ `quantity`, prix de référence = Σ `line_total` / Σ `quantity` (2 décimales), cumul existant inchangé ; `StockController::entry` : règle lot/péremption selon `Product::family()`.
- [ ] **Step 4: Run** `php artisan test` — Expected: PASS.
- [ ] **Step 5: Commit** « Vente au carton, retours en unités, livraisons d'alimentation ».

### Task 8: Logique partagée et mode démo (partie B)

**Files:**
- Modify: `frontend/src/types/index.ts` (`Category.family`, `Product.family|pack_size|pack_price|pack_barcode`, `CartLine.unit?: 'unit'|'pack'`, `SaleItem.pack_size|packs`), `frontend/src/data/logic.ts`, `frontend/src/lib/utils.ts`, `frontend/src/data/demoApi.ts`, `frontend/src/data/seed.ts`
- Test: `frontend/src/__tests__/grocery.test.ts`

**Interfaces:**
- Produces: `computeSaleTotals` gère `unit:'pack'` ; `formatPackStock(units: number, packSize?: number | null): string` → `'50 (2 cartons + 2)'`, `'48 (2 cartons)'`, `'7'` (sans carton ou moins d'un carton : `'7'`) ; `productFamily(p, categories): 'cosmetic'|'grocery'` si `family` absent.

- [ ] **Step 1: Write the failing tests** : `computeSaleTotals([{product_id:coca, quantity:1, unit:'pack'},{product_id:coca, quantity:2}])` → sous-total 7600, item carton `quantity 24, line_total 7000` ; `formatPackStock` (3 cas ci-dessus) ; démo : vente carton → stock −24, livraison alimentation sans péremption refusée au message exact, seed contient « Coca-Cola 33 cl » (carton 24), « Sprite 33 cl » (carton 24), « Bingo » (carton 30) en famille `grocery` ; `DB_VERSION` = 18.
- [ ] **Step 2: Run** `npx vitest run src/__tests__/grocery.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** parité avec les tâches 6 et 7.
- [ ] **Step 4: Run** `npx vitest run && npx tsc -b` — Expected: vert.
- [ ] **Step 5: Commit** « Démo et logique : alimentation générale ».

### Task 9: Écrans de la partie B

**Files:**
- Modify: `frontend/src/pages/Pos.tsx`, `frontend/src/pages/Products.tsx`, `frontend/src/pages/CatalogSettings.tsx`, `frontend/src/components/stock/StockDialogs.tsx`, `frontend/src/pages/Warehouse.tsx`, `frontend/src/lib/receipt.ts`

- [ ] **Step 1: Implement** : caisse — onglets « Cosmétique » / « Alimentation générale » (si un produit d'alimentation actif existe), boutons « Unité » / « Carton ×N » sur les produits à carton, panier par (produit, unité), limite de stock en unités cumulées, scan de `pack_barcode` → +1 carton ; ticket « 2 cartons ×24 · 7 000 » ; catégories : liste « Famille » ; produit : bloc « Vente au carton » (unités, prix, code-barres, prix unitaire équivalent) ; entrée de stock et stock de départ : choix Cartons/Unités pour un produit à carton, péremption marquée obligatoire pour l'alimentation ; colonnes de stock avec `formatPackStock`.
- [ ] **Step 2: Verify** `npx vitest run && npx tsc -b && npm run build` ; Playwright en démo : vendre 1 carton + 2 Coca, scanner un code-barres carton, onglets, ticket ; captures relues.
- [ ] **Step 3: Commit** « Écrans : alimentation générale et cartons ».

### Task 10: Vérification finale

- [ ] `cd backend && php artisan test` et `cd frontend && npx vitest run && npx tsc -b && npm run build` — Expected : tout vert.
- [ ] Revue de toute la branche (relecteur indépendant), corrections Critical/Important avec test rouge puis vert.
- [ ] La documentation (guides, support, dossier, fiche des rôles, diaporama) se met à jour ensuite, dans une demande séparée.
