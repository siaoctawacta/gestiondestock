# Magasin central, distributeurs et message de relance — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Message de relance prérempli, magasin central (seul point d'entrée des livraisons, jamais point de vente) et distributeurs en dépôt-vente avec solde exact.

**Architecture:** Le magasin est une ligne `stores` avec `kind = 'warehouse'` : inventaire, mouvements, transferts, ajustements, corrections et périmètres existants fonctionnent tels quels ; on ajoute des refus côté vente et on réserve les entrées au magasin. Les distributeurs ont leurs tables (fiche, stock en main par magasin et produit avec prix net moyen, journal d'opérations + lignes) ; le stock du magasin bouge via `StockService::apply` avec deux nouveaux types de mouvement. Chaque règle serveur Laravel a son jumeau dans `demoApi` (site de formation).

**Tech Stack:** Laravel 12 / PHPUnit (SQLite mémoire), React 18 + TS / Vitest (jsdom), Tailwind, TanStack Query.

**Spec:** `docs/superpowers/specs/2026-12-24-magasin-distributeurs-relance-design.md`

## Global Constraints

- Textes en français ; montants FCFA arrondis au franc (`round()` sur le total).
- `frontend/src/lib/permissions.ts` (`DEFAULT_MATRIX`, `PERMISSION_CATALOG`) et `backend/app/Support/Permissions.php` (`DEFAULTS`, `LABELS`) restent des copies exactes.
- Supabase : `supabaseApi` lève `Non disponible en mode Supabase.` pour toute méthode distributeur ; `Store.kind` absent = `'shop'`.
- Migrations : changements d'enum par `->change()` comme `2026_12_10_000900_stock_corrections.php` ; `down()` réversible.
- Une mise à jour LWS = `php artisan migrate --force` ; aucun stock existant ne bouge.
- Messages d'erreur exacts :
  - `Les livraisons se réceptionnent au magasin central.`
  - `Créez d'abord le magasin central (Administration → Boutiques).`
  - `Le magasin central ne fait pas de ventes.`
- CI : `cd backend && php artisan test`, `cd frontend && npm run typecheck && npm test && npm run build`.

## Review Focus

1. Un magasin désactivé ou supprimé : plus d'entrée possible, message « Créez d'abord le magasin central… » s'il n'en reste aucun actif.
2. Deux opérations distributeur simultanées sur le même produit : le stock en main ne doit jamais passer sous 0 (verrou `lockForUpdate` sur `distributor_stock`).
3. Versement sans produit et sans montant, ou montant négatif : refusé.
4. Annulation en chaîne : annuler deux fois de suite remonte l'historique ; une opération déjà annulée n'est jamais rejouée.
5. Une personne dont le périmètre n'inclut pas le magasin (Admin Boutique, caissier) : 403 sur `/api/distributors*`, menu Magasin absent.

Chacune a son test dans la tâche indiquée (T2 : 1 ; T6 : 2 à 5).

---

### Task 1: Message de relance

**Files:**
- Create: `frontend/src/lib/relanceMessage.ts`, `frontend/src/__tests__/relance-message.test.ts`
- Modify: `backend/app/Support/SalesSettings.php`, `backend/app/Http/Controllers/Api/SalesSettingsController.php`, `backend/tests/Feature/SalesSettingsTest.php`, `frontend/src/types/index.ts` (`SalesSettings.relance`, `SalesSettingsInput.relance`), `frontend/src/lib/salesSettings.ts` (défaut), `frontend/src/data/demoApi.ts` (`saveSalesSettings`), `frontend/src/pages/SalesSettings.tsx` (carte Relance), `frontend/src/components/customers/ToCallTab.tsx`, `frontend/src/pages/Customers.tsx` (fiche client)

**Interfaces:**
- Produces: `SalesSettings.relance = { inactive_days: number; message: string }` ; `SalesSettingsInput.relance?: { inactive_days: number; message?: string }` ; `DEFAULT_RELANCE_MESSAGE: string` et `relanceMessage(template: string, d: { name: string | null; days: number; store: string | null; points: number }): string` exportés de `frontend/src/lib/relanceMessage.ts` ; `relanceLinks(phone: string, text: string): { whatsapp: string; sms: string }`.
- Backend : clé `customers.relance_message`, `SalesSettings::relanceMessage(): string`, constante `SalesSettings::DEFAULT_RELANCE_MESSAGE`.

- [ ] **Step 1: Tests frontend (lib + démo)**

```ts
it('remplit les variables', () => {
  expect(relanceMessage('Bonjour {nom}, {jours} jours, {boutique}, {points} pts', { name: 'Afi', days: 72, store: 'Agbalépédo', points: 40 }))
    .toBe('Bonjour Afi, 72 jours, Agbalépédo, 40 pts')
})
it('sans nom : « Bonjour, »', () => {
  expect(relanceMessage('Bonjour {nom}, revenez', { name: null, days: 1, store: null, points: 0 })).toBe('Bonjour, revenez')
})
it('variable inconnue laissée telle quelle', () => {
  expect(relanceMessage('{inconnu} {jours}', { name: 'A', days: 3, store: null, points: 0 })).toBe('{inconnu} 3')
})
it('liens WhatsApp et SMS encodés', () => {
  expect(relanceLinks('22890112233', 'Salut & à bientôt')).toEqual({
    whatsapp: 'https://wa.me/22890112233?text=Salut%20%26%20%C3%A0%20bient%C3%B4t',
    sms: 'sms:+22890112233?body=Salut%20%26%20%C3%A0%20bient%C3%B4t',
  })
})
it('démo : le Super Admin enregistre le message, tout le monde le lit', async () => {
  await as(ADMIN); const s = await demoApi.getSalesSettings()
  expect(s.relance.message).toBe(DEFAULT_RELANCE_MESSAGE)
  await demoApi.saveSalesSettings({ ...inputOf(s), relance: { inactive_days: 60, message: 'Bonjour {nom} !!' } })
  await as(CAISSIER); expect((await demoApi.getSalesSettings()).relance.message).toBe('Bonjour {nom} !!')
})
it('démo : message de moins de 10 ou plus de 500 caractères refusé', ...) // rejects.toThrow('Le message de relance doit faire entre 10 et 500 caractères.')
```

`DEFAULT_RELANCE_MESSAGE` = texte exact de la spec. « Bonjour {nom}, » sans nom → « Bonjour, » (remplacer `' {nom}'` par `''` quand le nom est vide, puis `{nom}` restant par `''`).

- [ ] **Step 2: `cd frontend && npx vitest run src/__tests__/relance-message.test.ts`** — Expected: FAIL (module introuvable).
- [ ] **Step 3: Implémenter lib, type, défaut, démo** (validation 10–500 après `trim`, audit « Relance des clients : message modifié »).
- [ ] **Step 4: Test backend** dans `SalesSettingsTest` : `test_relance_message_saved_and_readable_by_cashier` (PUT par super_admin avec `relance.message`, GET par caissier renvoie le texte) et `test_relance_message_length_checked` (9 caractères → 422 avec le message exact ci-dessus). Lancer `cd backend && php artisan test --filter=SalesSettingsTest` → FAIL, implémenter (`relance.message` → `nullable|string`), → PASS.
- [ ] **Step 5: Écrans.** `ToCallTab` et fiche client (quand `contact_consent`) : boutons **WhatsApp** (remplace le lien vide de la fiche) et **SMS** (`<a href>`), **Copier le message** (`navigator.clipboard.writeText`, toast « Message copié »). `{boutique}` = boutique de rattachement (`store_id` de la ligne / `CustomerDetail`) via `useStores`. Carte Relance de `SalesSettings.tsx` : `<textarea>` (500 max, compteur), liste des variables, aperçu avec `{ name: 'Afiwa', days: 72, store: <1re boutique>, points: 40 }`, bouton « Rétablir le message par défaut ».
- [ ] **Step 6: `cd frontend && npm run typecheck && npm test`** → PASS ; **commit** « Relance : message prérempli WhatsApp et SMS ».

### Task 2: Magasin — serveur

**Files:**
- Create: `backend/database/migrations/2026_12_24_000100_warehouse.php`, `backend/tests/Feature/WarehouseTest.php`
- Modify: `backend/app/Models/Store.php` (`kind` fillable, `KIND_SHOP`, `KIND_WAREHOUSE`, `scopeShops`, `scopeWarehouses`, `isWarehouse()`), `StoreController` (validation `kind` in shop,warehouse ; renvoyé), `StockController::entry`, `SaleService`, `ReturnService`, `DailyReportService`, `CustomerController` (store de rattachement), `Support/Present.php` (store : `kind`), `Notify.php` (WhatsApp rupture seulement si boutique), `database/seeders/DemoCatalogSeeder.php` (crée « Magasin central » `MAG` et met le stock initial dedans en plus des boutiques), tests existants utilisant `/api/stock/entries` sur une boutique (CatalogueRights, Notifications, Permissions, ProductPurge, StockCorrections, StockEventsReset, StockPro) : faire l'entrée au magasin.

**Interfaces:**
- Produces: colonne `stores.kind` (`string(10)`, défaut `'shop'`) ; `Store::query()->shops()` / `->warehouses()` ; magasin créé par la migration : code `MAG`, nom `Magasin central`. JSON store : `kind`.

- [ ] **Step 1: Tests** (`WarehouseTest`, setUp = DemoCatalogSeeder + `$mag = Store::where('code','MAG')`) :
  - `test_migration_creates_central_warehouse` : un seul `kind='warehouse'`, code `MAG`.
  - `test_entry_refused_in_shop` : POST `/api/stock/entries` boutique AGB → 422, message exact.
  - `test_entry_accepted_in_warehouse` : 201, inventaire MAG +q.
  - `test_entry_refused_without_active_warehouse` (Review Focus 1) : MAG `is_active=false` → 422 « Créez d'abord le magasin central (Administration → Boutiques). »
  - `test_sale_refused_in_warehouse`, `test_daily_report_refused_in_warehouse` : 422 « Le magasin central ne fait pas de ventes. »
  - `test_transfer_warehouse_to_shop_and_back` : expédition MAG→AGB, réception, puis AGB→MAG : stocks corrects.
  - `test_store_kind_editable_by_super_admin` : PUT `/api/stores/{id}` `kind=warehouse` → renvoyé.
- [ ] **Step 2: `php artisan test --filter=WarehouseTest`** → FAIL.
- [ ] **Step 3: Implémenter.** Migration `up` : ajoute la colonne, puis `if (! DB::table('stores')->where('kind','warehouse')->exists())` insère `MAG`. `down` : supprime la ligne `MAG` sans inventaire ni mouvement, puis la colonne. Contrôle vente/retour/déclaration : `Store::whereKey($id)->value('kind') === 'warehouse'` → `BusinessException`. Retour : refusé si la vente d'origine est au magasin (impossible en pratique, garde la règle). Client : `store_id` de rattachement magasin → 422 même message.
- [ ] **Step 4: Adapter les tests existants** (entrées → MAG puis transfert si le test a besoin de stock en boutique ; ou `StockService::apply` direct en setUp). `php artisan test` → tout PASS.
- [ ] **Step 5: Commit** « Magasin central : livraisons au magasin, jamais de vente ».

### Task 3: Magasin — bilan du soir

**Files:** Modify `backend/app/Services/DailySummaryService.php`, `DailySummaryExcel.php`, la vue email du bilan (`resources/views/...daily-summary...`) ; Test `WarehouseTest`.

**Interfaces:**
- Produces: `build()` n'utilise que `Store::shops()` pour ventes, `stores`, déclarations, ruptures et `reorder` ; nouvelle clé `warehouse: null | { value: float, out_count: int, low_count: int, arrivals_units: int, arrivals_lines: int }` (null si aucun magasin dans `$storeIds` ; `$storeIds === null` → tous les magasins). `arrivals` (boutiques) ne compte plus que les entrées en boutique (en pratique 0) ; les arrivages vont dans `warehouse`.

- [ ] **Step 1: Tests** : `test_summary_excludes_warehouse_from_sales_and_stores` (aucune ligne `stores` pour MAG ; `stock.out_count` ignore une rupture du magasin) ; `test_summary_warehouse_block` (valeur = Σ qté × prix d'achat au MAG ; `arrivals_units` = entrée du jour) ; `test_summary_without_warehouse_in_scope_has_null_block` (`build($d, [$agb->id])['warehouse'] === null`).
- [ ] **Step 2:** FAIL → implémenter (Excel : section « Magasin central » ; email : bloc sous Stock) → PASS ; `whatsappParams` inchangé. **Commit** « Bilan : magasin central à part ».

### Task 4: Magasin — démo et données

**Files:** Modify `frontend/src/types/index.ts` (`Store.kind?: 'shop' | 'warehouse'`), `frontend/src/data/seed.ts` (`DB_VERSION = 16`, magasin `MAG` « Magasin central » avec stock et les arrivages dedans), `frontend/src/data/demoApi.ts` (migration v15 → 16 : ajoute le magasin s'il manque ; mêmes refus que T2 ; `saveStore` accepte `kind`), `frontend/src/lib/dailySummary.ts` (mêmes règles que T3, clé `warehouse`), `frontend/src/data/laravelApi.ts` (rien de nouveau si `kind` passe tel quel), tests existants qui font `stockEntry` en boutique ; Create `frontend/src/__tests__/warehouse.test.ts`.

**Interfaces:**
- Produces: `isWarehouse(s: Pick<Store,'kind'>): boolean` et `shopsOnly<T extends Pick<Store,'kind'>>(list: T[]): T[]` dans `frontend/src/lib/utils.ts`. `DailySummary.warehouse` (même forme que T3).

- [ ] **Step 1: Tests** (`warehouse.test.ts`) — jumeaux de T2/T3 : magasin présent après `resetDemoData()` ; entrée en boutique refusée (message exact) ; entrée au magasin OK ; vente refusée au magasin ; une base v15 en localStorage est migrée (magasin ajouté, stock des boutiques inchangé) ; `buildDailySummary` n'a pas le magasin dans `stores` et remplit `warehouse`.
- [ ] **Step 2:** `npx vitest run src/__tests__/warehouse.test.ts` → FAIL → implémenter → PASS ; adapter les tests existants ; `npm test` tout PASS. **Commit** « Démo : magasin central ».

### Task 5: Magasin — écrans

**Files:** Create `frontend/src/pages/Warehouse.tsx` (onglets Stock, Mouvements, Transferts, Distributeurs [ajouté en T8]) ; Modify `App.tsx` (route `/warehouse`), `components/layout/nav.ts` (entrée « Magasin », icône `Warehouse`, groupe Stock, `permission: 'inventory.view'`, masquée si aucun magasin dans le périmètre : ajouter `NavItem.needsWarehouse?: true` géré dans `Sidebar.tsx`), `Pos.tsx`, `Topbar.tsx`, `DailyReports.tsx`, `Sales.tsx`/`Reports.tsx` filtres boutique, `components/stock/StockDialogs.tsx` (entrée : magasins seulement, repli sur boutiques si aucun magasin ; ajustement/transfert : tous lieux), `Stores.tsx` (champ Type, badge « Magasin »), `components/common/badges.tsx` (libellés `consign_out` « Sortie distributeur », `consign_return` « Retour distributeur » — ajoutés à `MovementType` ici).

- [ ] **Step 1:** Implémenter ; l'onglet Stock réutilise les composants de `Inventory.tsx` filtrés sur le magasin (sélecteur si plusieurs) ; Mouvements = `listMovements` filtré `store_id` magasin ; Transferts = `listTransfers` où source ou destination = magasin, bouton « Expédier vers une boutique » (dialogue de transfert existant, source préremplie).
- [ ] **Step 2:** `npm run typecheck && npm test && npm run build` → PASS ; contrôle visuel (Playwright, démo, compte Super Admin puis Gestionnaire Stock) : menu Magasin, 3 onglets, caisse sans magasin. **Commit** « Écran Magasin ».

### Task 6: Distributeurs — serveur

**Files:**
- Create: migration `2026_12_24_000200_distributors.php` ; modèles `Distributor`, `DistributorStock`, `DistributorOperation`, `DistributorOperationItem` ; `app/Services/DistributorService.php` ; `app/Http/Controllers/Api/DistributorController.php` ; `tests/Feature/DistributorsTest.php`
- Modify: `routes/api.php`, `Support/Permissions.php` (droits + libellé `catalog.settings`), `Support/Present.php`, `SystemController` (« Repartir à zéro » vide aussi les tables distributeurs), enum `stock_movements.type` (+ `consign_out`, `consign_return`).

**Interfaces:**
- Routes (auth) : `GET /distributors` (`distributors.view` ou `catalog.settings`) ; `POST /distributors`, `PUT /distributors/{id}`, `DELETE /distributors/{id}` → `{ result: 'deleted'|'archived' }` (`catalog.settings`) ; `GET /distributors/{id}` → `{ distributor, stock: [], operations: [] }` ; `POST /distributors/{id}/consign`, `/returns`, `/settlements` ; `POST /distributor-operations/{id}/cancel` (droit `distributors.manage` **et** rôle `super_admin`, sinon 403).
- Corps d'opération : `{ warehouse_id: uuid, items: [{product_id, quantity}], notes?: string, amount_paid?: number, payment_method?: 'cash'|'mobile_money', payment_provider?: string }`.
- JSON distributeur : `id, name, contact_name, phone, address, discount_rate, is_active, created_at, balance, held_units, held_value, held_cost`. Opération : `id, reference, distributor_id, warehouse_id, type, amount_due, amount_paid, payment_method, payment_provider, notes, created_by_name, created_at, cancelled_at, cancelled_by_name, items: [{product_id, product_name, quantity, unit_price, discount_rate, unit_net_price}]`. Stock : `warehouse_id, product_id, product_name, quantity, unit_net_price`.
- Droits : `distributors.view` « Distributeurs : consulter » [super_admin, stock_manager] ; `distributors.manage` « Distributeurs : confier, retours et versements » [super_admin, stock_manager] ; groupe « Distributeurs ». `catalog.settings` libellé « Catégories, fournisseurs et distributeurs : créer, modifier, supprimer ».
- Visibilité : `GET /distributors` renvoie les distributeurs sans opération + ceux ayant au moins une opération sur un magasin du périmètre ; solde et en main calculés sur ces magasins seulement (Super Admin : tout).

- [ ] **Step 1: Tests** (`DistributorsTest`, setUp : seeder, MAG avec 50 u. de P1 à 1 000 FCFA, distributeur remise 20 %, comptes admin / stock (rattaché à MAG) / admin boutique AGB / caissier) :
  - `test_consign_moves_stock_and_fixes_net_price` : confier 10 → MAG −10 (mouvement `consign_out`, réf. `DST-000001`), en main 10 à 800.
  - `test_weighted_net_price` : prix catalogue passe à 1 500, confier 10 de plus → en main 20 à 1 000 (= (10×800+10×1200)/20).
  - `test_settlement_computes_due_and_balance` : vendus 5, versé 3 000 espèces → `amount_due` 5 000 (avec prix 1 000) , solde 2 000, en main 15 ; aucun mouvement de stock.
  - `test_return_goes_back_to_origin_warehouse` : retour 3 → MAG +3 (`consign_return`), en main −3 ; retour vers un autre magasin → 422.
  - `test_cannot_return_or_declare_more_than_held` : 422 « Le distributeur n'a que N unité(s) de « P ». »
  - `test_settlement_requires_items_or_amount` (Review Focus 3) : ni produits ni montant → 422 ; montant < 0 → 422 ; montant > 0 sans mode → 422.
  - `test_concurrent_safety_lock` (Review Focus 2) : deux règlements successifs de 10 sur 10 en main → le 2e 422 (pas de stock négatif).
  - `test_cancel_last_then_previous` (Review Focus 4) : annuler le versement puis le dépôt → stocks et solde revenus à l'état initial, deux opérations marquées annulées ; ré-annuler une opération annulée → 422 ; annuler une opération qui n'est pas la dernière non annulée → 422 ; non-super-admin → 403.
  - `test_scope_and_rights` (Review Focus 5) : Admin Boutique AGB et caissier → 403 sur `GET /distributors/{id}` et les opérations ; gestionnaire stock MAG → 200.
  - `test_delete_archives_when_used` : sans opération → `deleted` ; avec → `archived` ; opération sur archivé → 422 « Distributeur archivé. »
  - `test_discount_rate_bounds` : 95 → 422.
- [ ] **Step 2:** `php artisan test --filter=DistributorsTest` → FAIL.
- [ ] **Step 3: Implémenter `DistributorService`** : `consign(User, Distributor, string $warehouseId, array $items, ?string $notes): DistributorOperation`, `returnGoods(...)`, `settle(User, Distributor, string $warehouseId, array $items, float $paid, ?string $method, ?string $provider, ?string $notes)`, `cancel(User, DistributorOperation)`, `balance(Distributor, ?array $warehouseIds): float`. Tout dans `DB::transaction`, `distributor_stock` verrouillé `lockForUpdate`, disponible du magasin = stock − réservé en transit (même calcul que `TransferService::create`), `Counter::next('distributor')`, `Audit::log`, `Notify::send('distributor', 'info', …, $warehouseId, Notify::STOCK_ROLES)`. Moyenne pondérée : `new = (q_old×p_old + q×p) / (q_old+q)`, arrondie à 2 décimales.
- [ ] **Step 4:** `php artisan test` → tout PASS. **Commit** « Distributeurs : dépôt-vente côté serveur ».

### Task 7: Distributeurs — bilan

**Files:** Modify `DailySummaryService`, `DailySummaryExcel`, email ; Test `DistributorsTest`.

**Interfaces:** clé `distributors: null | { paid: float, paid_count: int, by_method: {cash: float, mobile_money: float}, by_user: [{name, amount}], declared_due: float, total_balance: float, held_value: float }` (null si aucun magasin dans le périmètre). Opérations annulées exclues.

- [ ] **Step 1:** `test_summary_distributors_block` (versement du jour 3 000 → `paid` 3 000, `total.revenue` inchangé) ; FAIL → implémenter → PASS. **Commit** « Bilan : rubrique Distributeurs ».

### Task 8: Distributeurs — démo, API et écrans

**Files:**
- Modify: `frontend/src/types/index.ts` (types ci-dessous), `data/api.ts`, `data/laravelApi.ts`, `data/supabaseApi.ts` (lève `CORRECTIONS_LARAVEL_ONLY`-like `Non disponible en mode Supabase.`), `data/demoApi.ts` + `data/seed.ts` (2 distributeurs fictifs : « Distribution Kara » 15 %, « Afi Commerce » 20 %, quelques dépôts / versements ; tables dans `DemoDb`), `lib/permissions.ts`, `lib/dailySummary.ts` (bloc `distributors`), `pages/CatalogSettings.tsx` (3e carte), `pages/Warehouse.tsx` (onglet Distributeurs), `pages/DailySummary.tsx` (sections Magasin central et Distributeurs), `hooks/queries.ts` (`useDistributors`, `useDistributor(id)`, table `'distributors'`).
- Create: `components/distributors/DistributorDialogs.tsx` (Confier, Retour, Versement, Fiche), `lib/distributorReceipt.ts` (reçu imprimable, mention « ANNULÉ »), `__tests__/distributors.test.ts`.

**Interfaces:**
- Types : `Distributor`, `DistributorStockLine`, `DistributorOperation`, `DistributorDetail { distributor: Distributor; stock: DistributorStockLine[]; operations: DistributorOperation[] }`, `DistributorOperationInput { warehouse_id: string; items: { product_id: string; quantity: number }[]; notes?: string | null; amount_paid?: number; payment_method?: 'cash' | 'mobile_money' | null; payment_provider?: string | null }` — champs identiques au JSON de T6.
- `DataApi` : `listDistributors(): Promise<Distributor[]>`, `saveDistributor(input: Partial<Distributor>): Promise<Distributor>`, `deleteDistributor(id): Promise<'deleted'|'archived'>`, `getDistributor(id): Promise<DistributorDetail>`, `consignToDistributor(id, input)`, `returnFromDistributor(id, input)`, `settleDistributor(id, input)` → `Promise<DistributorOperation>`, `cancelDistributorOperation(operationId): Promise<void>`.

- [ ] **Step 1: Tests démo** (`distributors.test.ts`) : jumeaux de T6 (prix fixé au dépôt et moyenne, versement et solde, retour au magasin d'origine, plafonds, versement vide refusé, annulation en chaîne, droits Admin Boutique refusés, archivage) + copie exacte des droits (`permissions.test.ts` existant le vérifie déjà via `DEFAULT_MATRIX`).
- [ ] **Step 2:** FAIL → implémenter démo + types + API → PASS.
- [ ] **Step 3: Écrans** : carte Distributeurs (nom, contact, téléphone, adresse, remise %) ; onglet Distributeurs (tableau distributeur / remise / en main u. et valeur / doit-avance, filtre archivés) ; fiche avec Confier, Retour d'invendus, Versement (produits en main avec quantité vendue, montant, mode espèces ou opérateur actif, « Imprimer le reçu » après enregistrement), en main par produit, historique avec « Annuler » sur la dernière opération non annulée (Super Admin) ; Bilan du jour : sections Magasin central et Distributeurs.
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build` → PASS ; contrôle visuel démo (Gestionnaire Stock : confier, versement, reçu). **Commit** « Distributeurs : écrans et démo ».

### Task 9: Vérification finale

- [ ] `cd backend && php artisan test` et `cd frontend && npm run typecheck && npm test && npm run build` → tout PASS ; `php artisan migrate:fresh --seed` puis `migrate:rollback --step=2` et `migrate` (aller-retour sans erreur, SQLite) ; revue de la branche ; push.
