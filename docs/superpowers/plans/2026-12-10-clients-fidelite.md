# Clients, fidélité et informations de caisse — plan d'implémentation

> **Pour les agents :** sous-skill requis : superpowers:subagent-driven-development (recommandé) ou superpowers:executing-plans, pour exécuter ce plan tâche par tâche. Les étapes sont des cases à cocher (`- [ ]`).

**But :** à la caisse, saisir le téléphone et le nom du client ainsi que la référence Mobile Money, chacun réglé par le Super Admin. Ajouter un fichier clients, des points de fidélité convertis en réduction (avec validation d'un responsable au-delà d'un seuil) et une page Clients.

**Architecture :**
- **Serveur.**
  - Tables `customers` et `customer_points`. Colonnes ajoutées à `sales` et `payments`. Nouvelles clés dans `settings`, lues par `SalesSettings`.
  - `SaleService` gère, dans la transaction, le client (le retrouver ou le créer), les points (verrou sur la ligne du client) et la référence Mobile Money.
  - `CustomerController` sert la page Clients.
- **Application.** `computeSaleTotals` reçoit la réduction par points. La caisse a un bloc Client. Nouvelle page `/customers`. La page « Caisse et paiements » a deux sections de plus. Le mode démo fait tout.

**Technologies :** Laravel 12, PHPUnit, React + TS, TanStack Query, vitest, Playwright.

**Spec :** `docs/superpowers/specs/2026-12-10-clients-fidelite-design.md`

## Contraintes globales

- **Défauts.**
  - Champs : `fields.customer_phone`, `fields.customer_name` et `fields.mobile_money_reference` valent tous `optional` (valeurs possibles : `hidden`, `optional`, `required`).
  - Fidélité : `loyalty.enabled` false, `loyalty.xof_per_point` 1000, `loyalty.point_value` 10, `loyalty.min_redeem` 100, `loyalty.supervisor_points` 500 (`null` = jamais, 0 = toujours).
- **Cohérence des réglages.**
  - Nom obligatoire ⇒ téléphone obligatoire.
  - Téléphone masqué ⇒ nom masqué.
  - Fidélité active ⇒ téléphone non masqué.
  - `xof_per_point` ≥ 1, `point_value` ≥ 1, `min_redeem` ≥ 0, `supervisor_points` ≥ 0 ou null.
- **Téléphone.** Normalisé comme `WhatsApp::normalize` (8 chiffres → indicatif 228 ajouté) ; refus sinon avec « Numéro de téléphone invalide ».
- **Référence Mobile Money.**
  - Format : `^[A-Za-z0-9.\-]{4,40}$` une fois les espaces retirés, enregistrée en majuscules.
  - Doublon refusé pour le même opérateur : « Référence déjà utilisée sur le ticket TK-… ».
- **Messages 422.**
  - « Téléphone du client obligatoire »
  - « Nom du client obligatoire »
  - « Référence Mobile Money obligatoire »
  - « Solde de points insuffisant »
  - « Minimum N points pour les utiliser »
  - « Plus de N points : validation d'un responsable requise »
  - « La réduction par points dépasse le montant à payer »
  - « Programme de fidélité inactif »
  - « Ce numéro appartient déjà à un client »
- **Droits.**
  - `customers.view` « Clients : consulter » : super_admin, store_admin, store_manager, pole_chief.
  - `customers.edit` « Clients : modifier » : super_admin, store_admin.
  - Ces deux droits sont dans le groupe « Ventes », et non réservés.
  - Ajustement des points et effacement des données : `settings.manage`.
- **Réduction par points.** Elle n'est pas une remise : ni seuil, ni plafond de remise. La TVA et la marge sont calculées sur `sous-total − remise − réduction par points`.
- Pas de dépendance nouvelle. En mode Supabase : rien de nouveau (valeurs par défaut, page Clients masquée).

## Points de vigilance pour la revue

1. **Deux caisses utilisent les points du même client en même temps.** Une seule réussit ; le solde n'est jamais négatif.
2. **Réglages changés entre l'ouverture de la caisse et la vente** (fidélité désactivée, champ devenu obligatoire). Le serveur refuse avec un message clair, et la caisse relit les réglages (mécanisme du lot précédent).
3. **Client effacé (données personnelles), puis le même numéro saisi à nouveau.** Un nouveau client est créé ; les anciennes ventes restent anonymes.
4. **Ancienne vente sans client ni points.** L'historique, le ticket, les rapports et le bilan du jour s'affichent comme avant.
5. **Caissier sans `customers.view`.** Il ne voit jamais un téléphone en clair, ni une liste ou un historique de client, même en appelant l'API directement.

---

### Task 1 : schéma, réglages et droits (serveur)

**Fichiers :**
- Créer : `backend/database/migrations/2026_12_10_000500_customers_loyalty.php`, `backend/app/Models/Customer.php`
- Modifier :
  - `backend/app/Support/SalesSettings.php` : getters `field(string): string` et `loyalty(): array{enabled:bool,xof_per_point:int,point_value:int,min_redeem:int,supervisor_points:?int}`, et `DEFAULTS` ;
  - `backend/app/Support/Permissions.php` : deux droits, libellés ;
  - `backend/app/Http/Controllers/Api/SalesSettingsController.php` : `PUT /sales-settings` accepte `fields` et `loyalty` (facultatifs), avec les règles de cohérence ; `payload()` ajoute `fields` et `loyalty` ;
  - `backend/app/Models/Sale.php` : fillable et relation `customer`.
- Test : `backend/tests/Feature/CustomersTest.php`

**Interfaces :**
- Produit :
  - `GET /sales-settings` → en plus `{fields:{customer_phone,customer_name,mobile_money_reference}, loyalty:{enabled,xof_per_point,point_value,min_redeem,supervisor_points}}` ;
  - `SalesSettings::field('customer_phone')` ;
  - `SalesSettings::loyalty()`.

- [ ] Tests :
  - `test_settings_defaults_and_coherence` : défauts lus ; nom required avec téléphone optional → 422 ; téléphone hidden avec nom optional → 422 ; fidélité active avec téléphone hidden → 422 ; enregistrement valide → relu ; audit.
  - `test_customer_permissions_in_catalog` : les deux droits existent, avec leurs défauts.
- [ ] Les lancer → échec.
- [ ] Implémenter :
  - la migration crée les tables de la spec ;
  - elle ajoute à `sales` : `customer_id`, `points_used`, `points_discount`, `points_earned` ;
  - elle ajoute à `payments` : `reference` ;
  - elle ajoute l'index (provider, reference) ;
  - elle insère les clés de réglages.
- [ ] `php artisan test` → succès ; pint ; commit `feat(clients): schéma, réglages et droits`.

### Task 2 : la vente avec client, référence et points (serveur)

**Fichiers :**
- Créer : `backend/app/Support/Phone.php` (`Phone::normalize(?string): ?string`, utilisé aussi par `WhatsApp::normalize`).
- Modifier :
  - `backend/app/Services/SaleService.php` : `create(..., ?array $customer = null, int $pointsUsed = 0)` ;
  - `backend/app/Http/Controllers/Api/SaleController.php` : validation de `customer.phone|name|contact_consent`, `points_used`, `payments.*.reference` ; `payments` peut être vide si le total vaut 0 ;
  - `backend/app/Support/Present.php` : `sale()` ajoute `customer` {id, name, phone} (téléphone masqué `90 •• •• 12` sans `customers.view`), `points_used`, `points_discount`, `points_earned`, `payments.*.reference` ;
  - `backend/app/Services/DailySummaryService.php` : ratio et marge sur `discount + points_discount`, et total de la réduction par points.
- Test : `backend/tests/Feature/CustomersTest.php`

**Interfaces :**
- Produit, pour `POST /sales` : `customer?: {phone, name?, contact_consent?}`, `points_used?: int`, `payments[].reference?`.
- Une vente renvoie `customer`, `points_used`, `points_discount`, `points_earned`.

- [ ] Tests :
  - `test_required_fields_enforced` :
    - téléphone required → vente sans client 422 « Téléphone du client obligatoire » ;
    - référence required → Mobile Money sans référence 422, espèces OK.
  - `test_customer_created_then_found_without_overwrite` :
    - 1re vente avec « 90 11 22 33 » et nom → client 22890112233 créé ;
    - 2e vente avec un autre nom et l'accord décoché → nom et accord inchangés ;
    - 3e vente avec l'accord coché → accord donné.
  - `test_reference_saved_and_duplicates_refused` :
    - « mp 2611-ab » enregistrée sous « MP2611-AB » ;
    - la même chez le même opérateur → 422 avec le numéro de ticket ;
    - chez l'autre opérateur → OK.
  - `test_points_earned_and_redeemed` (fidélité active, 1000 / 10 / 100 / seuil 500) :
    - vente de 15 500 → 15 points ;
    - solde mis à 300 ;
    - utiliser 50 → 422 minimum ;
    - utiliser 200 → réduction de 2 000 ; total = prix − 2 000 ; points gagnés calculés sur le payé ; solde = 300 − 200 + gagnés ;
    - lignes `customer_points` créées.
  - `test_points_supervisor_threshold` : 600 points par le caissier → 422 ; avec superviseur → OK ; audit.
  - `test_points_cover_whole_total` : réduction = total → vente sans paiement, total 0.
  - `test_points_disabled_or_insufficient` : programme inactif → 422 ; plus que le solde → 422.
  - `test_cashier_sees_masked_phone` : `GET /sales` en caissier → téléphone masqué ; en admin → en clair.
  - `test_concurrent_redeem_never_negative` : deux ventes successives qui demandent chacune tout le solde → la 2e en 422.
- [ ] Les lancer → échec.
- [ ] Implémenter : tout dans la transaction existante. Le client est retrouvé avec `lockForUpdate`. Le contrôle des points se fait après ce verrou.
- [ ] `php artisan test` (SQLite, puis MariaDB `mmstock_test`) → succès ; commit `feat(clients): vente avec client, référence Mobile Money et points`.

### Task 3 : API Clients (serveur)

**Fichiers :**
- Créer : `backend/app/Http/Controllers/Api/CustomerController.php`
- Modifier : `backend/routes/api.php`, `backend/app/Support/Present.php` (`customer()`).
- Test : `backend/tests/Feature/CustomersTest.php`

**Interfaces :**
- `GET /customers?q=&consent=1&store_id=` → `[{id,name,phone,contact_consent,consent_at,points,purchases,total_spent,last_purchase_at,created_at}]`, limité au périmètre.
- `GET /customers/{id}` → `{...customer, sales:[Present::sale], points_history:[{delta,balance_after,reason,note,sale_reference,user_name,created_at}]}`.
- `GET /customers/lookup?phone=` (`pos`) → `{found:bool, name?, points?, contact_consent?}`.
- `POST /customers`, `PUT /customers/{id}` (`customers.edit`).
- `POST /customers/{id}/points {delta, note}` (`settings.manage`).
- `POST /customers/{id}/erase` (`settings.manage`).

- [ ] Tests :
  - `test_customer_list_scope_and_aggregates` :
    - le Responsable AGB voit les clients qui ont acheté ou ont été créés à AGB, pas un client de CAC uniquement ;
    - les agrégats sont justes.
  - `test_cashier_only_gets_lookup` : caissier → 403 sur la liste et la fiche ; lookup OK et réduit.
  - `test_edit_and_duplicates` :
    - Admin Boutique corrige le nom ;
    - un numéro déjà pris → 422 « Ce numéro appartient déjà à un client » ;
    - Responsable → 403.
  - `test_points_adjustment` :
    - Super Admin +100 avec motif → solde et historique ;
    - −1000 sur un solde de 100 → 422 ;
    - sans motif → 422 ;
    - Admin Boutique → 403.
  - `test_erase_personal_data` :
    - nom null, téléphone anonymisé, accord et points remis à zéro, `erased_at` renseigné, ventes conservées ;
    - nouvelle vente avec l'ancien numéro → nouveau client.
- [ ] Les lancer → échec.
- [ ] Implémenter. Puis `php artisan test` → succès ; commit `feat(clients): API Clients`.

### Task 4 : application — données, calculs, démo

**Fichiers :**
- Modifier :
  - `frontend/src/types/index.ts` : `Customer`, `CustomerDetail`, `FieldLevel`, `LoyaltySettings` ; `Sale` et `Payment` étendus ; `SalesSettings.fields` et `.loyalty` ; `CreateSaleInput.customer` et `.points_used`.
  - `frontend/src/data/logic.ts` : `computeSaleTotals(lines, products, discount, pointsDiscount = 0)`.
  - `frontend/src/lib/salesSettings.ts` : défauts, `fieldLevel`, `pointsFor(amount, loyalty)`, `normalizePhone`, `maskPhone`, `normalizeReference`.
  - `frontend/src/lib/analytics.ts` et `frontend/src/lib/dailySummary.ts` : marge et ratio avec `points_discount`.
  - `frontend/src/lib/permissions.ts` : deux droits.
  - `frontend/src/data/api.ts`, `laravelApi.ts`, `supabaseApi.ts`, `demoApi.ts`, `seed.ts` (`customers`, `customer_points` ; DB_VERSION 10 avec migration en place depuis la version 9 ; 6 clients fictifs, avec des ventes reliées et des points).
- Test : `frontend/src/__tests__/customers.test.ts`

**Interfaces :** méthodes de `DataApi` :
- `listCustomers(filter)`
- `getCustomer(id)`
- `lookupCustomer(phone)`
- `saveCustomer(input)`
- `adjustCustomerPoints(id, delta, note)`
- `eraseCustomer(id)`

Leurs formes reprennent la Task 3.

- [ ] Tests : les mêmes scénarios que les Tasks 2 et 3, en démo. Plus `computeSaleTotals` avec réduction par points (TVA sur le net), `maskPhone('22890112233')` = `90 •• •• 33`, `normalizePhone('90 11 22 33')` = `22890112233`, et la migration de la démo de la version 9 vers la 10 sans perte de données.
- [ ] Les lancer → échec. Implémenter. `npx vitest run`, `npx tsc -b --noEmit` → succès ; commit `feat(clients): données, calculs et démo`.

### Task 5 : écrans — caisse, ventes, ticket, Clients, réglages

**Fichiers :**
- Créer : `frontend/src/pages/Customers.tsx`
- Modifier :
  - `frontend/src/pages/Pos.tsx` : bloc Client (téléphone avec recherche après 300 ms, nom, accord, solde), « Utiliser des points », validation superviseur commune, référence envoyée, « Valider (réglé en points) » quand le total vaut 0.
  - `frontend/src/pages/Sales.tsx` : colonne Client, recherche par référence (et par téléphone si `customers.view`), détail.
  - `frontend/src/lib/receipt.ts`.
  - `frontend/src/pages/SalesSettings.tsx` : sections « Informations saisies à la caisse » et « Fidélité ».
  - `frontend/src/components/layout/nav.ts` (Ventes → Clients, `customers.view`, `hiddenIn: 'supabase'`), `frontend/src/App.tsx`.
- Test : `scratchpad/e2e-clients.cjs` (Playwright, démo).

- [ ] Playwright en échec d'abord (`/customers` absent).
- [ ] Implémenter.
- [ ] Playwright au vert :
  - le Super Admin rend le téléphone obligatoire et active la fidélité ;
  - le caissier encaisse avec un nouveau numéro → client créé, points affichés sur le ticket ;
  - la 2e vente avec le même numéro affiche le nom et le solde ;
  - 600 points → validation demandée ;
  - Mobile Money avec référence, puis la même référence → refus ;
  - la page Clients : fiche, Appeler et WhatsApp visibles seulement avec l'accord, export ;
  - le caissier n'a pas le menu Clients ;
  - à 1366 px et à 390 px, pas de défilement horizontal ; aucune erreur dans la console.
- [ ] Build ; commit `feat(clients): caisse, page Clients et réglages`.

### Task 6 : documentation, test de bout en bout sur Laravel, push

- [ ] Guide utilisateur, Guide technique, formation (exercices 3.x caissier et 7.5 Super Admin), dossier de livraison (cas de recette 59 à 63, limites, notes de version), README ; PDF.
- [ ] E2E Laravel + MariaDB :
  - la migration conserve les ventes ;
  - vente avec client et points ;
  - doublon de référence refusé ;
  - parcours navigateur sur l'API réelle.
- [ ] Suites complètes ; commit `docs: clients et fidélité` ; push.
