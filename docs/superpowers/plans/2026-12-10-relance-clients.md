# Meilleurs clients et relance des clients — plan d'implémentation

> **Pour les agents :** sous-skill requis : superpowers:subagent-driven-development (recommandé) ou superpowers:executing-plans, pour exécuter ce plan tâche par tâche. Les étapes sont des cases à cocher (`- [ ]`).

**But :** dans la page Clients, deux onglets « Meilleurs clients » et « À rappeler (N) ». Chaque responsable appelle les clients rattachés à sa boutique (boutique du dernier achat), note le résultat en un clic, et voit combien de clients appelés sont revenus. Un refus d'être appelé est définitif tant qu'un admin ne le lève pas.

**Architecture :**
- **Serveur.** Table `customer_contacts`, colonnes de refus sur `customers`, droit `customers.contact`, réglage `customers.inactive_days`. Un service `CustomerInsights` calcule rattachement, classement, liste à rappeler et chiffres en requêtes groupées. Routes `GET /customers/top`, `GET /customers/to-call`, `POST /customers/{id}/contacts`, `POST /customers/{id}/allow-contact`.
- **Application.** Fonction pure `classifyToCall` (même règle que le serveur), adaptateurs Laravel / démo / Supabase, onglets, fenêtre « Noter l'appel », section « Appels » de la fiche, carte du tableau de bord, case bloquée en caisse, réglage du délai. Base de démo version 12.

**Technologies :** Laravel 12, PHPUnit, React + TS, TanStack Query, vitest, Playwright.

**Spec :** `docs/superpowers/specs/2026-12-10-relance-clients-design.md`

## Contraintes globales

- **Droit `customers.contact`** : « Clients : appeler », groupe « Ventes ». Par défaut super_admin, store_admin, store_manager. Noter un appel exige aussi `customers.view` et que la **boutique de rattachement** du client soit dans `Permissions::storeScope`.
- **Ventes comptées** : `Sale::COUNTED` / `isCounted` partout (une vente remboursée reste un achat).
- **Boutique de rattachement** : `store_id` de la dernière vente comptée du client, toutes boutiques. Sans vente : aucune.
- **Périmètre des deux onglets** : clients dont la boutique de rattachement est dans le périmètre (super_admin : toutes). Filtre `store_id` facultatif = rattachés à cette boutique (`requireStore`).
- **Montants** : Σ `total` des ventes comptées du client **dans le périmètre de l'utilisateur** − Σ `refund_amount` de leurs retours.
- **Meilleurs clients** : `period` ∈ `3m`, `6m`, `12m` (défaut), `all` ; ventes de la période seulement. Tri par montant décroissant, puis nom. Clients effacés exclus. L'API renvoie au plus 1000 lignes ; l'écran en montre 100.
- **À rappeler** (toutes conditions) : ≥ 2 achats comptés (toutes boutiques) ; dernier achat il y a plus de `inactive_days` jours (défaut **60**, de **15 à 365**) ; `contact_consent` vrai ; ni effacé ni `do_not_call_at` ; pas en pause.
- **Pause** (dernier appel postérieur au dernier achat seulement) : `reached` → 30 jours après l'appel ; `call_back` avec `call_back_on` → jusqu'à cette date (exclue). Un achat après l'appel annule tout effet de cet appel.
- **Perdus sans accord** : ≥ 2 achats et inactif, non effacé, mais sans accord ou avec refus. Seulement comptés.
- **Ordre** : groupe 1 = dernier appel `call_back` échu ou sans date ; groupe 2 = dernier appel `no_answer` ; groupe 3 = le reste. Dans un groupe : montant décroissant, puis dernier achat le plus ancien.
- **Résultats** : `reached` « Joint », `no_answer` « Pas de réponse », `call_back` « À rappeler », `do_not_call` « Ne souhaite plus être appelé ». `do_not_call` pose `contact_consent=false`, `consent_at=null`, `do_not_call_at=now`, `do_not_call_by=user`.
- **Chiffres de l'onglet** (appels des 30 derniers jours dont la boutique enregistrée est dans le périmètre / le filtre) : `calls`, `reached` (clients distincts avec un `reached`), `returned` (clients distincts avec un achat compté après un appel `reached` ou `call_back` et au plus 30 jours après), `returned_amount` (net des retours, achats entre le premier appel concerné et 30 jours après), `callable`, `lost_without_consent`.
- **Refus** : en caisse, `SaleService` n'active jamais l'accord d'un client avec `do_not_call_at`. `PUT /customers/{id}` refuse `contact_consent=true` dans ce cas. `POST /customers/{id}/allow-contact` (droit `customers.edit`) remet `do_not_call_*` à null et l'accord à vrai.
- **Audit** : `CUSTOMER_CONTACT` (chaque appel), `CUSTOMER_DO_NOT_CALL` (refus), `CUSTOMER_ALLOW_CONTACT` (levée), entité `customers`.
- **Messages 422** :
  - « Résultat de l'appel obligatoire »
  - « Ce client n'est pas rattaché à vos boutiques »
  - « Date de rappel invalide » (`call_back_on` seulement avec `call_back`, strictement après aujourd'hui)
  - « Ce client a demandé à ne plus être appelé »
  - « Délai avant relance : entre 15 et 365 jours »
- **Mode Supabase** : `listTopCustomers` / `listCustomersToCall` renvoient des listes vides, `addCustomerContact` et `allowCustomerContact` lèvent « La relance des clients n’est disponible qu’avec l’API Laravel. ».
- Pas de dépendance nouvelle. Écrans lisibles à 390 px sans défilement horizontal.

## Points de vigilance pour la revue

1. **Client qui change de boutique** : son dernier achat passe d'Agbalépédo à Cacavéli ; il quitte la liste du responsable d'Agbalépédo et entre dans celle de Cacavéli, jamais les deux.
2. **Client joint qui rachète puis redevient inactif** : l'ancien appel ne le met plus en pause ; il revient dans le groupe 3.
3. **Ticket remboursé par un retour** : il compte toujours comme achat pour le rattachement, le nombre d'achats et l'inactivité ; le montant est net du retour.
4. **Client effacé ou qui a refusé** : jamais dans « À rappeler », même si la caisse renvoie l'accord coché.
5. **Le mode Supabase et l'écran étroit** : onglets vides sans erreur ; 390 px sans défilement horizontal.

---

### Task 1 : schéma, droit, réglage et refus d'être appelé (serveur)

**Fichiers :**
- Créer : `backend/database/migrations/2026_12_10_000700_customer_contacts.php`, `backend/app/Models/CustomerContact.php`, `backend/tests/Feature/CustomerContactsTest.php`.
- Modifier : `app/Support/Permissions.php` (droit, libellé `['Clients : appeler','Ventes']`), `app/Support/SalesSettings.php` (`customers.inactive_days` → 60, méthode `inactiveDays(): int`), contrôleur/validation des réglages (`relance.inactive_days`), `app/Services/SaleService.php` (accord en caisse), `app/Http/Controllers/Api/CustomerController.php` (`lookup`, `update`, `allowContact`, `present`), `app/Models/Customer.php` (`contacts()`, casts), `routes/api.php`.

**Interfaces :**
- Produit : table `customer_contacts(id, customer_id cascade, store_id, user_id null, result string(15), call_back_on date null, note string(255) null, created_at)` + index `(customer_id, created_at)`, `(store_id, created_at)` ; `customers.do_not_call_at` (timestamp null), `customers.do_not_call_by` (uuid null) ; ligne `role_permissions` `customers.contact` pour store_admin et store_manager.
- Réglages : réponse `relance: {inactive_days: int}` ; entrée `relance.inactive_days`.
- `lookup` renvoie aussi `do_not_call: bool` ; `present()` ajoute `do_not_call_at`.
- `POST /customers/{id}/allow-contact` → client présenté.

- [ ] Tests (rouges d'abord) dans `CustomerContactsTest` :
  - `test_contact_permission_in_catalog` : `customers.contact` présent, rôles par défaut exacts ;
  - `test_inactive_days_setting` : défaut 60 ; 90 enregistré ; 14 et 366 → 422 « Délai avant relance : entre 15 et 365 jours » ;
  - `test_refused_customer_never_gets_consent_back_at_till` : client avec `do_not_call_at`, vente avec `contact_consent: true` → accord toujours faux ; `lookup` → `do_not_call: true` ;
  - `test_update_cannot_tick_consent_while_refused` : `PUT` avec accord → 422 « Ce client a demandé à ne plus être appelé » ;
  - `test_allow_contact_lifts_refusal` : responsable → 403 ; admin → accord vrai, `do_not_call_at` null, audit `CUSTOMER_ALLOW_CONTACT` ;
  - `test_migration_rolls_back` couvert par migrate:fresh / rollback sur MariaDB (étape manuelle).
- [ ] Implémenter ; `php artisan test` (SQLite) puis MariaDB → tout passe ; rollback `--step=1` puis migrate OK ; Pint.
- [ ] Commit `feat(relance): schéma, droit, délai et refus d'être appelé`.

### Task 2 : classement, liste à rappeler, appels (serveur)

**Fichiers :**
- Créer : `backend/app/Services/CustomerInsights.php`.
- Modifier : `CustomerController.php` (`top`, `toCall`, `addContact`, `show` + `contacts`), `routes/api.php` (routes **avant** `/customers/{id}`), `app/Support/Present.php` (`customerContact`).

**Interfaces :**
- `CustomerInsights::attachedStores(array $customerIds): array<string,string>` (id client → boutique de la dernière vente comptée).
- `GET /customers/top?period=&store_id=` → `[{...client, rank, store_id, period_purchases, period_amount, basket, last_purchase_at}]`.
- `GET /customers/to-call?store_id=` → `{customers: [{...client, store_id, total_spent, last_purchase_at, days_since, group: 1|2|3, last_contact: Contact|null}], stats: {calls, reached, returned, returned_amount, callable, lost_without_consent}}`.
- `POST /customers/{id}/contacts {result, note?, call_back_on?}` → `Contact {id, customer_id, store_id, user_id, user_name, result, call_back_on, note, created_at}` (201).
- `GET /customers/{id}` ajoute `contacts: Contact[]` (plus récent d'abord) et `do_not_call_by_name`.

- [ ] Tests (rouges d'abord), avec des ventes datées par `travelTo` :
  - `test_top_customers_by_net_amount_and_period` : 3 clients, un retour sur un ticket ; ordre et montants exacts ; `period=3m` exclut une vente de 5 mois ; effacé exclu ;
  - `test_to_call_rules` : 1 achat → absent ; 2 achats il y a 61 jours → présent ; il y a 59 jours → absent ; sans accord → compté dans `lost_without_consent` ;
  - `test_attached_store_follows_last_purchase` (point 1) : responsable AGB puis CAC ;
  - `test_refunded_sale_still_counts` (point 3) ;
  - `test_contact_results_and_pause` : `reached` → absent 30 jours puis présent au 31e ; `call_back` avec date → absent jusqu'à la date ; `no_answer` → groupe 2 ; `call_back` sans date → groupe 1 ; `do_not_call` → accord faux, refus posé, audit `CUSTOMER_DO_NOT_CALL` ;
  - `test_purchase_after_call_cancels_pause` (point 2) ;
  - `test_contact_permissions_and_scope` : pôle → 403 ; responsable CAC sur client AGB → 422 « Ce client n'est pas rattaché à vos boutiques » ; résultat inconnu → « Résultat de l'appel obligatoire » ; `call_back_on` passé ou sans `call_back` → « Date de rappel invalide » ; audit `CUSTOMER_CONTACT` ;
  - `test_returned_after_call_stats` : appel `reached`, achat 10 jours après → `returned` 1 et son montant net ; achat 40 jours après → non compté ;
  - `test_show_lists_contacts`.
- [ ] Implémenter en requêtes groupées (dernier achat par client via sous-requête `max(created_at)`, montants via `sum`, dernier appel via `max(id)` par client) ; tests SQLite et MariaDB ; Pint.
- [ ] Commit `feat(relance): meilleurs clients, liste à rappeler et appels`.

### Task 3 : données, règle partagée et démo (application)

**Fichiers :**
- Créer : `frontend/src/lib/customerInsights.ts`, `frontend/src/__tests__/relance.test.ts`.
- Modifier : `types/index.ts`, `lib/permissions.ts`, `data/api.ts`, `laravelApi.ts`, `supabaseApi.ts`, `data/seed.ts` (DB_VERSION 12), `data/demoApi.ts`, `hooks/queries.ts`.

**Interfaces :**
- Types : `ContactResult`, `CONTACT_RESULT_LABEL`, `CustomerContact`, `TopCustomer`, `CustomerToCall`, `ToCallStats`, `ToCallList {customers, stats}`, `TopPeriod = '3m'|'6m'|'12m'|'all'` ; `Customer.do_not_call_at?` ; `CustomerDetail.contacts`, `do_not_call_by_name` ; `CustomerLookup.do_not_call?` ; `SalesSettings.relance {inactive_days}` et `SalesSettingsInput.relance?`.
- `classifyToCall(c: {purchases, last_purchase_at, contact_consent, do_not_call_at, erased: boolean, last_contact: Pick<CustomerContact,'result'|'created_at'|'call_back_on'>|null}, inactiveDays: number, now: Date): {state: 'callable'|'lost'|'paused'|'active'|'ineligible', group?: 1|2|3}`.
- API : `listTopCustomers({period, store_id})`, `listCustomersToCall({store_id})`, `addCustomerContact(id, {result, note, call_back_on})`, `allowCustomerContact(id)`.
- Hooks : `qk.topCustomers(f)`, `qk.toCall(f)`, `useTopCustomers`, `useCustomersToCall` ; `TABLE_KEYS.customer_contacts` invalide `['customers']`.

- [ ] Tests (rouges d'abord) :
  - pur : `classifyToCall` couvre chaque règle et chaque groupe, et la limite 60/61 jours ;
  - démo : classement net d'un retour ; liste du responsable AGB, client passé à CAC ; appel `reached` puis pause ; achat après appel ; refus puis vente avec accord coché → accord faux, `lookupCustomer` → `do_not_call` ; levée du refus par l'admin, refusée au responsable ; chiffres « revenus » ; caissier et pôle → refus d'appel ; graine : au moins 3 clients à rappeler à AGB et un appel ; migration 11 → 12 sans perte, droit ajouté aux responsables.
- [ ] Implémenter ; `npx vitest run`, `npx tsc --noEmit` → succès.
- [ ] Commit `feat(relance): données, règle et démo`.

### Task 4 : écrans

**Fichiers :**
- Créer : `frontend/src/components/customers/ContactDialog.tsx`, `TopCustomersTab.tsx`, `ToCallTab.tsx`.
- Modifier : `pages/Customers.tsx` (onglets, section « Appels », bouton « Lever le refus »), `pages/Pos.tsx` (case bloquée + message), `pages/Dashboard.tsx` (carte), `pages/SalesSettings.tsx` (champ « Délai avant relance (jours) »), `components/users/UserPermissions.tsx` ou `pages/Roles.tsx` (mention « nécessite Clients : consulter » si besoin).

**Interfaces :**
- `ContactDialog {customer: {id, name, phone}, open, onOpenChange}` : résultat (4 boutons radio), date « Rappeler le » si `call_back`, note ; bouton « Enregistrer l'appel ».
- Onglet « À rappeler » : bandeau des 6 chiffres ; lignes avec téléphone en lien `tel:`, « il y a N jours », montant, dernier appel (badge, date, auteur), bouton « Noter l'appel » si `customers.contact`.
- Export de chaque onglet (mêmes colonnes que l'écran).

- [ ] Playwright démo `$SP/e2e-relance.cjs` (RED d'abord) :
  - responsable AGB : carte « N clients à rappeler » au tableau de bord → onglet ; « Noter l'appel » Joint → le client sort de la liste, le compteur baisse ;
  - « Ne souhaite plus être appelé » sur un autre client → en caisse, son numéro bloque la case avec le message ;
  - admin : « Lever le refus » dans la fiche ; « Meilleurs clients » avec période 3 mois ;
  - pôle : onglets visibles, pas de bouton « Noter l'appel » ;
  - réglage du délai à 90 jours → la liste change ;
  - 390 px sans défilement horizontal sur les deux onglets et la fenêtre.
- [ ] Implémenter ; le script passe ; `npx vitest run`, `npx tsc --noEmit`, `npx vite build` → succès.
- [ ] Commit `feat(relance): onglets, appel, caisse et tableau de bord`.

### Task 5 : documentation, test sur Laravel, push

- [ ] Docs et PDF (`npm --prefix docs run build`) : guide utilisateur (« Meilleurs clients », « Rappeler les clients », refus), guide technique (migration 000700, routes, règles), formation (exercice responsable), dossier de livraison (cas de recette, notes de version, limites : pas d'envoi de SMS, pas de notification quotidienne), README.
- [ ] Déploiement de type LWS en local (rsync, `migrate --force` sur la base existante) ; parcours par curl et Playwright sur l'API Laravel.
- [ ] Commit `docs: meilleurs clients et relance`, push, revue finale de la branche.
