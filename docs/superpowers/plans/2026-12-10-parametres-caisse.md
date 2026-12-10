# Paramètres de la caisse Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Le Super Admin règle le seuil et le plafond de remise, les modes de paiement et les opérateurs Mobile Money, avec des exceptions par boutique ; caisse, API et démo les appliquent.

**Architecture:** Tables `settings` (clé/valeur JSON), `payment_providers`, `store_payment_exclusions` ; classe `App\Support\SalesSettings` (lecture mémorisée par requête, règles) utilisée par `SaleService` ; contrôleur `SalesSettingsController` ; page React `/sales-settings` ; `useSalesSettings()` alimente la caisse et les libellés.

**Tech Stack:** Laravel 12, PHPUnit, React + TS, TanStack Query, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-10-parametres-caisse-design.md`

## Global Constraints

- Défauts = comportement actuel : seuil 15, plafond 100, Espèces et Carte actifs, `mixx` « Mixx by Yas » et `moov` « Moov Money » actifs ; `wave` « Wave », `orange_money` « Orange Money », `mtn` « MTN MoMo » archivés.
- `0 ≤ seuil ≤ plafond ≤ 100`. Couleur `#rrggbb`. Nom d'opérateur 2–50 caractères. Codes réservés : `cash`, `card`, `mobile_money`.
- Droit réservé `settings.manage` « Paramètres de la caisse » (groupe Administration). Libellé de `discount.approve` : « Autoriser les remises au-delà du seuil ».
- Messages 422 : « Remise maximale autorisée : X % », « Mode de paiement non proposé dans cette boutique », « Opérateur Mobile Money inconnu ou archivé », « La boutique {nom} n'aurait plus aucun mode de paiement ».
- Pas de dépendance nouvelle ; Supabase : page masquée, valeurs par défaut côté client.

## Review Focus

1. Ancienne vente avec opérateur archivé ou inconnu : historique, ticket et rapports affichent un libellé lisible.
2. Une boutique sans aucun mode utilisable, par réglage réseau ou par exception : refusé.
3. Vente par appel direct à l'API avec un mode exclu, un opérateur archivé ou une remise au-delà du plafond : 422.
4. Le Super Admin lui-même ne dépasse pas le plafond.
5. Réglages changés pendant qu'une caisse est ouverte : la vente suivante applique les nouvelles règles côté serveur ; la caisse se met à jour au prochain chargement des réglages.

---

### Task 1: Données et règles serveur

**Files:**
- Create: `backend/database/migrations/2026_12_10_000400_create_sales_settings.php`, `backend/app/Support/SalesSettings.php`, `backend/app/Models/PaymentProvider.php`
- Modify: `backend/app/Support/Permissions.php` (droit, libellé, `RESERVED`), `backend/app/Services/SaleService.php`, `backend/app/Http/Controllers/Api/SaleController.php` (provider : `string max:30`)
- Test: `backend/tests/Feature/SalesSettingsTest.php`

**Interfaces:**
- Produces: `SalesSettings::threshold(): float`, `max(): float`, `cashEnabled(): bool`, `cardEnabled(): bool`, `providers(bool $activeOnly = false): Collection`, `exclusions(): array<string, string[]>`, `allowedModes(string $storeId): string[]` (codes parmi `cash`, `card`, opérateurs actifs), `assertPayment(string $storeId, array $payment): void`, `set(string $key, mixed $value): void`, `flush(): void`.

- [ ] **Step 1: tests** — `test_defaults_match_previous_behaviour` (vente 15 % sans superviseur OK, 16 % → superviseur requis, mixx/moov OK, wave 422) ; `test_threshold_and_max_apply_to_everyone` (seuil 10 : 12 % sans superviseur 422 ; plafond 30 : 35 % refusé au Super Admin avec « Remise maximale autorisée : 30 % ») ; `test_card_disabled_network_or_store` (Carte désactivée réseau → 422 partout ; exclue à AGB → 422 à AGB, 201 à CAC) ; `test_provider_must_be_active_and_allowed` (opérateur archivé → 422 ; exclu pour la boutique → 422) ; `test_old_sales_keep_their_provider` (vente insérée avec `wave` relue par `GET /api/sales` avec `provider: wave`).
- [ ] **Step 2:** `php artisan test --filter=SalesSettingsTest` → FAIL.
- [ ] **Step 3:** migration (3 tables + données de départ ; `payments.provider` → `string(30)->nullable()->change()`), modèle, `SalesSettings` (mémo `app()->instance`), branchement dans `SaleService` (remplace `DISCOUNT_SUPERVISOR_THRESHOLD`).
- [ ] **Step 4:** `php artisan test` → PASS ; pint.
- [ ] **Step 5:** commit `feat(caisse): paramètres de remise et de paiement (serveur)`.

### Task 2: API des réglages

**Files:**
- Create: `backend/app/Http/Controllers/Api/SalesSettingsController.php`
- Modify: `backend/routes/api.php`
- Test: `backend/tests/Feature/SalesSettingsTest.php`

**Interfaces:**
- Produces: `GET /api/sales-settings` → `{discount:{supervisor_threshold,max}, methods:{cash,card}, providers:[{code,name,color,is_active,sort}], exclusions:{[store_id]: string[]}}` ; `PUT /api/sales-settings` `{supervisor_threshold,max,cash,card}` ; `POST /api/payment-providers` `{name,color}` → 201 provider (ou 422 avec `archived_code` si un archivé porte ce nom) ; `PUT /api/payment-providers/{code}` `{name?,color?,is_active?,sort?}` ; `PUT /api/stores/{id}/payment-exclusions` `{modes: string[]}`. Écritures : `settings.manage`, audit.

- [ ] **Step 1: tests** — `test_everyone_reads_settings` (caissier 200) ; `test_only_super_admin_writes` (storeadmin 403 sur les 4 écritures) ; `test_validation` (seuil > plafond 422 ; couleur invalide 422 ; nom réservé 422 ; nom d'un archivé « Wave » → 422 avec `archived_code: wave`) ; `test_provider_lifecycle` (ajout « Flooz » → code `flooz`, vente OK ; renommage conserve le code ; archivage → retiré de la caisse) ; `test_never_leave_a_store_without_mode` (Espèces et Carte désactivées + tous opérateurs exclus d'AGB → 422 nommant la boutique) ; `test_changes_are_audited`.
- [ ] **Step 2:** FAIL. **Step 3:** implémenter. **Step 4:** `php artisan test` PASS ; pint.
- [ ] **Step 5:** commit `feat(caisse): API des paramètres de la caisse`.

### Task 3: Frontend — données, caisse, libellés, démo

**Files:**
- Modify: `frontend/src/types/index.ts` (`SalesSettings`, `PaymentProviderInfo`, `MobileProvider = string`), `frontend/src/data/api.ts` (`getSalesSettings`, `saveSalesSettings`, `addPaymentProvider`, `updatePaymentProvider`, `saveStoreExclusions`), `laravelApi.ts`, `supabaseApi.ts` (lecture = défauts, écritures refusées), `demoApi.ts` + `seed.ts` (`sales_settings` dans DemoDb, DB_VERSION 9 avec migration douce des données existantes), `frontend/src/lib/permissions.ts` (droit, libellé, `RESERVED`), `frontend/src/hooks/queries.ts` (`useSalesSettings`, `providerLabel(code, settings)`), `frontend/src/pages/Pos.tsx`, `frontend/src/pages/Sales.tsx`, `frontend/src/lib/receipt.ts`, `frontend/src/components/common/badges.tsx`
- Test: `frontend/src/__tests__/salesSettings.test.ts`

- [ ] **Step 1: tests (démo)** — mêmes règles que Task 1/2 : seuil/plafond, Carte exclue d'une boutique, opérateur ajouté puis archivé, boutique sans mode refusée, caissier ne peut pas écrire, libellé d'un code archivé.
- [ ] **Step 2:** FAIL. **Step 3:** implémenter ; la caisse lit `useSalesSettings()` (modes permis pour la boutique, opérateurs triés/colorés, plafond bloquant avec message).
- [ ] **Step 4:** `npx vitest run`, `npx tsc -b --noEmit` PASS.
- [ ] **Step 5:** commit `feat(caisse): la caisse applique les paramètres`.

### Task 4: Page Caisse et paiements

**Files:**
- Create: `frontend/src/pages/SalesSettings.tsx`
- Modify: `frontend/src/components/layout/nav.ts`, `frontend/src/App.tsx`

- [ ] **Step 1:** Playwright (démo) RED : `/sales-settings` existe pour le Super Admin.
- [ ] **Step 2:** implémenter (3 cartes : Remises, Modes de paiement avec opérateurs et archivés, Par boutique ; réactivation proposée sur 422 `archived_code`).
- [ ] **Step 3:** Playwright GREEN : seuil 10 / plafond 30 enregistrés ; ajout « Flooz » visible en caisse ; Carte retirée d'AGB absente en caisse AGB ; 1366 et 390 px sans défilement horizontal ; 0 erreur ; caissier → menu absent.
- [ ] **Step 4:** build ; commit `feat(caisse): page Caisse et paiements`.

### Task 5: Documentation, E2E Laravel, push

- [ ] Guide utilisateur (section Caisse et paiements), Guide technique (tables, API, droit), support de formation (démo M7 + exercice), dossier de livraison (cas 56–58, notes de version, limites), README ; PDF.
- [ ] E2E Laravel + MariaDB : migration (provider conservé), réglages via l'API, vente refusée/acceptée.
- [ ] Suites complètes ; commit `docs: paramètres de la caisse` ; push.
