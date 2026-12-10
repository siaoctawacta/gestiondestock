# Corriger les entrées et les transferts — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Le Super Admin (droit `stock.correct`) corrige une entrée de marchandise, modifie un transfert en route, corrige un transfert reçu et supprime un produit créé par erreur, en gardant la trace.

**Architecture:** Une table `stock_corrections` garde chaque correction (avant/après en JSON, raison, auteur). Un service `CorrectionService` calcule les écarts par (boutique, article) entre l'avant et l'après et les applique via `StockService::apply` avec le nouveau type de mouvement `correction` (retraits d'abord, contrôlés contre le disponible = stock − réservé en transit). La démo reproduit les mêmes règles ; le bilan du jour gagne une ligne « Corrections de stock ».

**Tech Stack:** Laravel 12 (PHPUnit, SQLite + MariaDB), React + TS (vitest), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-10-corrections-stock-design.md`

## Global Constraints

- Droit `stock.correct`, libellé « Stock : corriger les entrées et transferts », groupe « Stock », par défaut Super Admin seul ; donnable.
- Raison obligatoire, 3 à 255 caractères, pour toute correction ou modification.
- Messages exacts : « Stock insuffisant pour corriger « {article} » : {N} disponible(s) dans {boutique} » ; « Ce produit a déjà un historique : archivez-le » ; « Cette boutique est hors de votre périmètre » (existant).
- Une correction compte le jour où elle est faite ; bilans/déclarations passés inchangés. Pas de notification « Nouvel arrivage » pour une correction.
- Migration additive `2026_12_10_000900_stock_corrections` (`php artisan migrate --force`), `down()` réversible ; démo DB_VERSION 12 → 13 sans perte ; Supabase inchangé (boutons masqués, adaptateur refuse).
- Bilan : ligne « Corrections de stock : N (+X / −Y unités) » à l'écran, dans l'e-mail et l'Excel ; pas dans WhatsApp.
- Français partout ; commits avec les lignes d'attribution de session.

## Review Focus

1. Entrée déjà en partie vendue, corrigée à la baisse sous le restant → refus avec le disponible. Test `test_entry_correction_refused_below_remaining_stock`.
2. Stock réservé par un transfert en route compté comme indisponible pour une correction. Test `test_reserved_stock_counts_as_unavailable`.
3. Deuxième correction de la même entrée : part de la dernière version, pas de l'originale. Test `test_second_correction_starts_from_last_version`.
4. Transfert reçu dont la boutique d'arrivée change alors que l'ancienne a déjà vendu une partie → refus nommant cette boutique. Test `test_received_transfer_dest_change_refused_when_old_dest_sold`.
5. Une correction positive n'envoie pas de notification « Nouvel arrivage ». Test `test_correction_sends_no_arrival_notification`.

---

### Task 1: Serveur — schéma, droit, correction d'une entrée

**Files:**
- Create: `backend/database/migrations/2026_12_10_000900_stock_corrections.php`
- Create: `backend/app/Models/StockCorrection.php`, `backend/app/Services/CorrectionService.php`
- Modify: `backend/app/Support/Permissions.php` (DEFAULTS + LABELS), `backend/app/Models/StockMovement.php`, `backend/app/Support/Present.php` (`movement`), `backend/app/Http/Controllers/Api/StockController.php`, `backend/routes/api.php`
- Test: `backend/tests/Feature/StockCorrectionsTest.php`

**Interfaces:**
- Produces:
  - Table `stock_corrections` : `id` uuid, `kind` string(10) (`entry`|`transfer`), `movement_id` uuid null, `transfer_id` uuid null, `user_id` uuid, `reason` string(255), `before` json, `after` json, `created_at`.
  - `stock_movements` : type `correction` ajouté à l'enum (même technique que 000600, `TYPES` incluant `return`) ; colonnes `correction_id` uuid null (index), `corrected_at` timestamp null, `corrected_by` uuid null.
  - `stock_transfers` : `edited_at`, `corrected_at` timestamps null, `corrected_by` uuid null (utilisés en Task 2).
  - `CorrectionService::applyDeltas(array $old, array $new, string $correctionId, string $reason, ?string $lot, ?string $expiry, ?string $reference): void` — `$old`/`$new` : `["storeId|productId" => int]` ; applique `new − old` par clé, retraits d'abord (contrôle disponible = `inventory.quantity − réservé in_transit depuis cette boutique`, en excluant un transfert passé en option `?string $ignoreTransferId` 8e paramètre), puis ajouts ; type `correction`, `correction_id` renseigné.
  - `CorrectionService::correctEntry(User $user, string $movementId, array $data): StockMovement` (renvoie l'entrée d'origine rafraîchie).
  - `POST /api/stock/entries/{id}/correct` : `product_id`, `store_id`, `quantity` (int ≥ 0), `lot_number` (requis), `expiry_date`?, `reference`?, `reason` → 200 `Present::movement` de l'entrée.
  - `Present::movement` ajoute `correction_id`, `corrected_at`, `corrected_by`, et pour une entrée corrigée `current` = valeurs « après » de la dernière correction (`product_id`, `store_id`, `quantity`, `lot_number`, `expiry_date`, `reference`) ou null.
  - `StockService::apply` accepte un 9e paramètre `?string $correctionId = null` écrit sur le mouvement.

- [ ] **Step 1: Tests** (`StockCorrectionsTest`, même `setUp` que `PermissionsTest` ; entrée créée par `POST /api/stock/entries` en Super Admin)

```php
test_stock_correct_right_defaults_to_super_admin_only()   // Permissions::defaultMatrix() : 'stock.correct' seulement chez super_admin ; respagb → 403 sur /correct
test_entry_quantity_correction_applies_delta()            // entrée 12 → corrigée 21 : stock +9 ; 1 mouvement type correction quantity 9 reason « 12 saisi au lieu de 21 » ; entrée corrected_at non null, current.quantity 21 ; audit CORRECT
test_entry_product_and_store_change_moves_stock()         // entrée P1@AGB 10 → P2@CAC 10 : P1@AGB −10, P2@CAC +10
test_entry_correction_refused_below_remaining_stock()     // entrée 10, vente de 8, corriger à 0 → 422 « Stock insuffisant pour corriger « P1 » : 2 disponible(s) dans MM Cosmétiques Agbalépédo » (nom réel de la boutique)
test_reserved_stock_counts_as_unavailable()               // entrée 10, transfert en route de 6 depuis AGB, corriger à 2 → 422 (disponible 4)
test_second_correction_starts_from_last_version()         // 12 → 21 → 15 : stock final = base + 15 ; deux lignes stock_corrections
test_correction_sends_no_arrival_notification()           // aucune notification type stock_in créée par la correction
test_reason_required_and_only_entries_correctable()       // raison « ab » → 422 ; mouvement type adjustment → 422 « Seules les entrées de marchandise se corrigent ici. »
test_delegate_correction_stays_in_scope()                 // stock.correct donné à respagb : corriger vers CAC → 403 périmètre ; dans AGB → 200
```

- [ ] **Step 2: Lancer, voir échouer** — `cd backend && php artisan test --filter=StockCorrectionsTest` → FAIL (route absente).
- [ ] **Step 3: Implémenter** migration, modèle, droit (`'stock.correct' => ['super_admin']`, libellé), service, route, contrôleur (`correctEntry` : `Permissions::require($user,'stock.correct')`, `requireStore` sur ancienne et nouvelle boutique), Present. Audit : `Audit::log('CORRECT', 'stock_movements', $id, "Correction de l'entrée : {avant} → {après} — {raison}")`.
- [ ] **Step 4: Suite** — `php artisan test` vert, puis MariaDB (`DB_CONNECTION=mysql … mmstock_test`) vert, `vendor/bin/pint --test`.
- [ ] **Step 5: Commit** — `feat(stock): corriger une entrée de marchandise en gardant la trace`.

### Task 2: Serveur — transferts et suppression de produit

**Files:**
- Modify: `backend/app/Services/CorrectionService.php`, `backend/app/Http/Controllers/Api/TransferController.php`, `backend/app/Http/Controllers/Api/CatalogController.php`, `backend/app/Support/Present.php` (`transfer`, `product`), `backend/routes/api.php`
- Test: `backend/tests/Feature/StockCorrectionsTest.php`

**Interfaces:**
- Consumes: `applyDeltas`, table `stock_corrections` (Task 1).
- Produces:
  - `PUT /api/transfers/{id}` (en route) : `dest_store_id`, `items[{product_id, quantity ≥ 1}]` (min 1 article), `reason` → 200 `Present::transfer`. Aucun mouvement ; `edited_at` posé ; ligne `stock_corrections` kind `transfer`.
  - `POST /api/transfers/{id}/correct` (reçu) : `dest_store_id`, `items[{product_id, quantity ≥ 0}]`, `reason` → 200. Ancien = `{S|p: −o, D0|p: +o}`, nouveau = `{S|p: −n, D1|p: +n}` ; `applyDeltas` ; quantités du transfert remplacées (lignes à 0 gardées) ; `dest_store_id` mis à jour ; `corrected_at/by`.
  - `Present::transfer` ajoute `edited_at`, `corrected_at`, `corrected_by`.
  - `DELETE /api/products/{id}` : droits `products.edit` **et** `stock.correct` ; refus 422 « Ce produit a déjà un historique : archivez-le » s'il existe un mouvement, une ligne de vente ou de transfert, ou un stock > 0 ; supprime les lignes d'inventaire puis le produit ; audit DELETE. `Present::product` ajoute `deletable: bool` (via `withExists`).
  - Périmètre : départ, ancienne et nouvelle arrivée dans le périmètre (`requireStore`).

- [ ] **Step 1: Tests**

```php
test_in_transit_transfer_edit_changes_items_and_dest()        // 5 → 3, ajout P2 ×1, arrivée CAC → EXT : aucun mouvement ; disponible contrôlé hors ce transfert (5 → 9 accepté si stock 9)
test_in_transit_edit_checks_available_excluding_itself()     // stock 10, ce transfert 6, autre transfert 3 : modifier à 8 → 422 ; à 7 → 200
test_received_transfer_quantity_correction_moves_both_stores() // reçu 10, corrigé 8 : départ +2, arrivée −2
test_received_transfer_dest_change_moves_three_stores()     // reçu 10 AGB→CAC, corrigé arrivée EXT : CAC −10, EXT +10, AGB inchangé
test_received_transfer_dest_change_refused_when_old_dest_sold() // CAC a vendu 4 : 422 « … : 6 disponible(s) dans {nom CAC} »
test_received_transfer_can_go_to_zero()                      // tout à 0 : départ +10, arrivée −10 ; statut reste received ; corrected_at non null
test_cancelled_transfer_not_correctable()                    // 422 « Seuls les transferts reçus se corrigent. » ; PUT sur reçu → 422 « Seuls les transferts en transit se modifient. »
test_product_without_history_can_be_deleted()                // produit neuf : deletable true ; DELETE 204 ; produit et inventaire absents
test_product_with_history_cannot_be_deleted()                // après une entrée : deletable false ; DELETE 422 message exact ; respagb (sans stock.correct) → 403
```

- [ ] **Step 2: Lancer, voir échouer** — `php artisan test --filter=StockCorrectionsTest` → FAIL sur les nouveaux.
- [ ] **Step 3: Implémenter** `editTransfer(User, string, array): StockTransfer`, `correctTransfer(User, string, array): StockTransfer` dans `CorrectionService` ; contrôleurs ; `CatalogController::deleteProduct`.
- [ ] **Step 4: Suite** SQLite + MariaDB + Pint → vert.
- [ ] **Step 5: Commit** — `feat(stock): modifier un transfert en route, corriger un transfert reçu, supprimer un produit sans historique`.

### Task 3: Serveur — bilan du jour

**Files:**
- Modify: `backend/app/Services/DailySummaryService.php` (`build`), `backend/resources/views/mail/daily-summary.blade.php`, `backend/app/Services/DailySummaryExcel.php`
- Test: test existant du bilan (`grep -l DailySummary backend/tests/Feature`) — ajouter un test

**Interfaces:**
- Produces: `build()['corrections'] = ['count' => int (corrections distinctes du jour touchant les boutiques), 'plus' => int, 'minus' => int (valeur absolue)]`.

- [ ] **Step 1: Test** `test_daily_summary_counts_corrections` : entrée 12 corrigée 21 et transfert reçu corrigé de 10 à 8 le même jour → `corrections` = `['count' => 2, 'plus' => 11, 'minus' => 2]` pour tout le réseau ; `arrivals.units` reste 12 ; e-mail rendu contient « Corrections de stock : 2 (+11 / −2 unités) » ; feuille Excel contient la même ligne ; `whatsappParams` inchangé.
- [ ] **Step 2: Voir échouer** → FAIL.
- [ ] **Step 3: Implémenter** (ligne mail et Excel seulement si `count > 0`).
- [ ] **Step 4: Suite** verte.
- [ ] **Step 5: Commit** — `feat(bilan): ligne Corrections de stock`.

### Task 4: Front — données, démo, règles

**Files:**
- Modify: `frontend/src/types/index.ts`, `frontend/src/lib/permissions.ts`, `frontend/src/data/api.ts`, `frontend/src/data/laravelApi.ts`, `frontend/src/data/supabaseApi.ts`, `frontend/src/data/seed.ts` (DB_VERSION 13), `frontend/src/data/demoApi.ts`, `frontend/src/lib/dailySummary.ts`
- Test: Create `frontend/src/__tests__/corrections.test.ts`

**Interfaces:**
- Produces:
  - `MovementType` + `'correction'`, libellé « Correction » ; `StockMovement` + `correction_id: string | null`, `corrected_at: string | null`, `corrected_by: string | null`, `current: EntryVersion | null`.
  - `EntryVersion = { product_id; store_id; quantity: number; lot_number: string; expiry_date: string | null; reference: string | null }` ; `EntryCorrectionInput = EntryVersion & { reason: string }`.
  - `TransferCorrectionInput = { dest_store_id: string; items: { product_id: string; quantity: number }[]; reason: string }` ; `StockTransfer` + `edited_at`, `corrected_at`, `corrected_by` ; `Product` + `deletable?: boolean`.
  - `DataApi` : `correctEntry(id, input): Promise<StockMovement>`, `editTransfer(id, input): Promise<StockTransfer>`, `correctTransfer(id, input): Promise<StockTransfer>`, `deleteProduct(id): Promise<void>` ; Supabase : `throw new Error('Non disponible en mode Supabase.')`.
  - `Permission` + `'stock.correct'` (DEFAULT_MATRIX super_admin seul, libellé et groupe comme le serveur).
  - `DailySummary.corrections: { count: number; plus: number; minus: number }`.
  - Démo : mêmes règles et messages que Tasks 1–3 ; données migrées 12 → 13 (champs ajoutés à null, `stock_corrections: []`).

- [ ] **Step 1: Tests** (`corrections.test.ts`, jsdom, connexion `admin@mmcg.tg`) — un test par comportement des Tasks 1–3 côté démo : delta d'entrée, changement article/boutique, refus sous le restant (message exact), réservé compté, deuxième correction, pas d'arrivage, transfert en route modifié, reçu corrigé (2 et 3 boutiques), retour à 0, refus statut, produit supprimable / non, droit absent pour `resp.agbalepedo@mmcg.tg` ; `buildDailySummary` renvoie `corrections` ; migration v12 → v13 conserve les données.
- [ ] **Step 2: Voir échouer** — `cd frontend && npx vitest run src/__tests__/corrections.test.ts` → FAIL.
- [ ] **Step 3: Implémenter.**
- [ ] **Step 4: Suite** — `npx vitest run` et `npx tsc -b --noEmit` → vert.
- [ ] **Step 5: Commit** — `feat(stock): corrections en démo et adaptateurs`.

### Task 5: Front — écrans

**Files:**
- Create: `frontend/src/components/stock/EntryCorrectionDialog.tsx`, `frontend/src/components/stock/TransferCorrectionDialog.tsx`
- Modify: `frontend/src/pages/Movements.tsx`, `frontend/src/pages/Transfers.tsx`, `frontend/src/pages/Products.tsx`, `frontend/src/pages/DailySummary.tsx`, `frontend/src/hooks/queries.ts` (invalidations)

**Interfaces:**
- Consumes: Task 4.

- [ ] **Step 1: Mouvements** — `can(me,'stock.correct') && api.mode !== 'supabase'` : bouton « Corriger » sur les lignes `entry` → `EntryCorrectionDialog` prérempli avec `current ?? ligne` ; ligne corrigée barrée + « corrigée par {nom} le {date} » ; type `correction` libellé « Correction » avec la raison ; filtre par type inclut « Correction ».
- [ ] **Step 2: Transferts** — en route : « Modifier » ; reçu : « Corriger » → `TransferCorrectionDialog` (arrivée, articles et quantités, ajout d'article, raison ; pour un reçu, bouton « Tout à 0 »). Après un enregistrement tout à 0, proposer « Refaire un transfert » qui ouvre la création avec la note « Remplace {référence} ». Badge « modifié » / « corrigé ».
- [ ] **Step 3: Catalogue** — bouton « Supprimer » dans la fiche produit si `deletable && can(products.edit) && can(stock.correct)`, confirmation.
- [ ] **Step 4: Bilan** — ligne « Corrections de stock : N (+X / −Y unités) » si `count > 0`.
- [ ] **Step 5: Vérifier** — tsc, vitest, build ; E2E démo `e2e-corrections.cjs` (scratchpad) : corriger une entrée 12 → 21 (stock +9, ligne barrée), modifier un transfert en route, corriger un transfert reçu, supprimer un produit neuf, ligne au bilan, pas de défilement horizontal à 390 px.
- [ ] **Step 6: Commit** — `feat(écrans): corriger entrées et transferts, supprimer un produit neuf`.

### Task 6: Docs, Laravel, revue finale

- [ ] **Step 1:** guides (utilisateur : nouvelle section « Corriger une erreur de saisie » ; technique : encadré migration 000900 ; formation ; dossier de livraison : cas de recette), README (ligne du lot, migration), PDF régénérés.
- [ ] **Step 2:** déploiement local façon LWS (`migrate --force` passe 000900 sur la base existante), E2E Laravel `e2e-corrections.cjs`, curl des refus.
- [ ] **Step 3:** revue finale (opus), corrections, push.
- [ ] **Step 4: Commit** — `docs(corrections): guides et PDF`.
