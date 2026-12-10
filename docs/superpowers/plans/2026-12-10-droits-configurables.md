# Droits configurables — plan de réalisation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** le Super Admin règle les droits de chaque rôle et ajoute ou retire des droits à une personne ; l'API et l'application appliquent les droits effectifs.

**Architecture:** deux tables (`role_permissions`, `user_permissions`) lues par `App\Support\Permissions::effective()` ; l'API renvoie les droits effectifs dans le profil (`permissions`) et l'application les utilise via `can(user, perm)`. Le mode démo reproduit le même modèle dans localStorage.

**Tech Stack:** Laravel 12 / PHPUnit, React 18 + TypeScript / Vitest, React Query, Zustand.

**Spec:** `docs/superpowers/specs/2026-12-10-droits-configurables-design.md`

## Global Constraints

- Droits existants (22) inchangés par défaut ; nouveau droit `roles.manage` (Super Admin seul) → 23.
- Réservés au Super Admin, jamais accordables : `users.manage`, `stores.edit`, `audit`, `roles.manage`.
- Toujours accordés à tous, non décochables : `dashboard`, `products.view`.
- `super_admin` : tous les droits, colonne non modifiable, overrides interdits.
- Overrides = différences avec le rôle seulement (`granted=1` si le rôle ne l'a pas, `0` s'il l'a) ; normalisés à l'écriture.
- Changement de rôle : overrides effacés sauf `keep_permissions=true` ; passage en Super Admin : toujours effacés ; audit.
- Lecture `GET /inventory` : `inventory.view` OU `pos` ; `GET /movements` : `inventory.view`.
- Messages d'erreur en français ; 403 pour un droit manquant, 422 pour une règle métier.
- Toute modification de droits → `Audit::log`.
- Version des données démo : 7 → 8.
- Pas de modification de `backend-supabase`.

## Review Focus

1. Un droit retiré à une personne puis le même droit retiré au rôle : la personne ne doit pas conserver un override `granted=0` incohérent → normalisation (Task 2 test `test_overrides_are_normalised_against_role`).
2. Super Admin qui tente de se modifier lui-même ou un autre Super Admin → refus 422 (Task 2 test `test_super_admin_overrides_rejected`).
3. Caissier sans `inventory.view` : la caisse charge toujours le stock (Task 2 test `test_cashier_inventory_read_through_pos`).
4. Droits changés pendant qu'un utilisateur est connecté : l'API refuse immédiatement, l'interface suit au prochain `me` (Task 2 test `test_revoked_right_applies_immediately`, Task 5 refetch 5 min).
5. Un caissier avec `inventory.move` ajouté ne peut pas entrer du stock dans l'autre boutique (Task 2 test `test_granted_right_stays_in_store_scope`).

---

### Task 1: Modèle de droits côté API

**Files:**
- Create: `backend/database/migrations/2026_12_10_000100_create_permission_tables.php`
- Modify: `backend/app/Support/Permissions.php`, `backend/app/Support/Present.php`, `backend/app/Models/User.php`
- Test: `backend/tests/Feature/PermissionsTest.php`

**Interfaces — Produces:**
- `Permissions::DEFAULTS` (array perm => roles, ex-MATRIX + `'roles.manage' => ['super_admin']`), `Permissions::LABELS` (perm => [libellé, groupe]), `Permissions::RESERVED`, `Permissions::ALWAYS`.
- `Permissions::roleMatrix(): array<string role, list<string perm>>` (depuis la table, cache `mm:role-permissions`).
- `Permissions::effective(User $u): list<string>` ; `Permissions::can()` s'appuie dessus (mémo par id utilisateur pour la requête).
- `Permissions::overrides(User $u): array<string, bool>` ; `Permissions::flush(): void` vide les caches.
- `Present::user()` ajoute `permissions` (effectifs) et `permission_overrides` (objet, `{}` si aucun).
- Tables : `role_permissions(role_id, permission)` PK composite ; `user_permissions(user_id, permission, granted)` PK composite, FK cascade. La migration insère `DEFAULTS` (hors `super_admin`).

- [ ] Step 1: test `test_default_rights_match_previous_matrix` — pour chaque rôle de `ROLES`, `effective()` = liste dérivée de `DEFAULTS` ; `test_me_returns_effective_permissions` — `GET /api/auth/me` en caissier contient `pos` et pas `inventory.view`, `permission_overrides` = `{}`.
- [ ] Step 2: `php artisan test --filter=PermissionsTest` → FAIL.
- [ ] Step 3: migration, constantes, `effective/roleMatrix/overrides/flush`, relation `User::permissionOverrides()`, `Present::user`.
- [ ] Step 4: `php artisan test` → tous verts (27 existants + nouveaux).
- [ ] Step 5: commit.

### Task 2: Écriture des droits et contrôles de lecture

**Files:**
- Create: `backend/app/Http/Controllers/Api/PermissionController.php`
- Modify: `backend/routes/api.php`, `backend/app/Http/Controllers/Api/UserController.php` (update : `keep_permissions`), `backend/app/Http/Controllers/Api/StockController.php` (inventory, movements)
- Test: `backend/tests/Feature/PermissionsTest.php`

**Interfaces — Produces (routes, toutes `roles.manage`):**
- `GET /api/permissions` → `{catalog: [{key,label,group,reserved,always}], matrix: {role: [perm]}, defaults: {role: [perm]}}`
- `PUT /api/roles/{role}/permissions` body `{permissions: string[]}` → matrice du rôle ; 422 si `super_admin`, rôle inconnu, droit réservé ou retrait de `dashboard`/`products.view` ; normalise les overrides des utilisateurs du rôle.
- `POST /api/roles/{role}/permissions/reset` → matrice par défaut du rôle.
- `PUT /api/users/{id}/permissions` body `{overrides: {perm: bool}}` → `Present::user` ; 422 si cible Super Admin ou droit réservé ; ne stocke que les différences.
- `PUT /api/users/{id}` accepte `keep_permissions` (bool).

- [ ] Step 1: tests —
  `test_only_super_admin_manages_rights` (storeadmin → 403 sur les 4 routes) ;
  `test_role_matrix_update_applies_immediately` (retirer `pos` au rôle cashier → caisseagb `POST /api/sales` 403) ;
  `test_reserved_and_locked_rights_rejected` (ajouter `audit` au rôle cashier → 422 ; retirer `dashboard` → 422 ; modifier `super_admin` → 422) ;
  `test_user_grant_gives_access` (ajouter `inventory.view`,`inventory.move` à caisseagb → `GET /api/movements` 200, `POST /api/stock/entries` agb 201) ;
  `test_granted_right_stays_in_store_scope` (même caissier, entrée sur cac → 403) ;
  `test_user_revoke_removes_access` (retirer `discount.approve` à respagb → `POST /api/auth/verify-supervisor` avec ses identifiants refusé) ;
  `test_overrides_are_normalised_against_role` (ajouter à caisseagb `pos` déjà hérité → non stocké ; retirer `transfers.view` à respagb puis le retirer au rôle store_manager → override supprimé) ;
  `test_super_admin_overrides_rejected` ;
  `test_role_change_clears_overrides_unless_kept` (avec et sans `keep_permissions`) ;
  `test_cashier_inventory_read_through_pos` (rôle cashier : `GET /api/inventory` 200, `GET /api/movements` 403) ;
  `test_revoked_right_applies_immediately` ;
  `test_rights_changes_are_audited` (ligne `audit_logs` table `role_permissions` / `user_permissions`).
- [ ] Step 2: run → FAIL.
- [ ] Step 3: contrôleur, routes, règles, `Permissions::flush()` après écriture, audit (« Droits du rôle Caissier : + Stock : consulter, − Remises »).
- [ ] Step 4: `php artisan test` → vert.
- [ ] Step 5: commit.

### Task 3: Droits effectifs dans l'application

**Files:**
- Modify: `frontend/src/lib/permissions.ts`, `frontend/src/types/index.ts`, `frontend/src/data/api.ts`, `frontend/src/data/laravelApi.ts`, `frontend/src/data/supabaseApi.ts` (méthodes non disponibles → erreur claire), tous les appels `can(role|user.role, …)` (Sidebar, AppLayout, queries, DailySummary, Users, Inventory, Pos, Settings, Transfers, DailyReports, Products, Stores)
- Test: `frontend/src/__tests__/permissions.test.ts`

**Interfaces — Produces:**
- `Permission` inclut `'roles.manage'` ; `PERMISSION_CATALOG: {key, label, group, reserved, always}[]` (mêmes libellés que `LABELS` PHP) ; `DEFAULT_MATRIX: Record<Permission, Role[]>` ; `RESERVED`, `ALWAYS`.
- `Profile.permissions?: Permission[]`, `Profile.permission_overrides?: Partial<Record<Permission, boolean>>`.
- `effectivePermissions(role: Role, roleMatrix: Record<Role, Permission[]>, overrides?): Permission[]`.
- `can(user: Pick<Profile,'role'|'permissions'> | null | undefined, p: Permission): boolean` — `user.permissions` si présent, sinon `DEFAULT_MATRIX`.
- `normalizeOverrides(role, roleMatrix, overrides)` (mêmes règles que l'API).
- `PermissionMatrix = { catalog, matrix: Record<Role, Permission[]>, defaults: Record<Role, Permission[]> }`.
- `DataApi` : `getPermissions(): Promise<PermissionMatrix>`, `saveRolePermissions(role, perms): Promise<void>`, `resetRolePermissions(role): Promise<void>`, `saveUserPermissions(id, overrides): Promise<Profile>` ; `UserInput.keep_permissions?: boolean`.
- `useInventory()` activé si `can(user,'inventory.view') || can(user,'pos')` ; `useMovements()` si `inventory.view`.

- [ ] Step 1: tests `can` (avec/sans `permissions`), `effectivePermissions` (super_admin = tout, réservés jamais accordés, ajout/retrait), `normalizeOverrides`.
- [ ] Step 2: `npm test` → FAIL. Step 3: implémenter + remplacer les appels. Step 4: `npm test && npm run typecheck` → vert. Step 5: commit.

### Task 4: Mode démo

**Files:** Modify `frontend/src/data/seed.ts` (DB_VERSION 8, `role_permissions` = DEFAULT_MATRIX hors super_admin, `user_permissions: []`), `frontend/src/data/demoApi.ts` (`guard(user, perm)` sur droits effectifs, profils avec `permissions`/`permission_overrides`, 4 nouvelles méthodes avec les mêmes refus que l'API, effacement des overrides au changement de rôle, audit) ; Test : `frontend/src/__tests__/permissions.test.ts`.

- [ ] Step 1: tests démo — mêmes scénarios que Task 2 : retrait de `pos` au rôle → vente refusée ; ajout `inventory.move` à un caissier → entrée dans sa boutique OK, autre boutique refusée ; réservé → erreur ; non Super Admin → erreur.
- [ ] Step 2–4: FAIL → implémenter → `npm test` vert. Step 5: commit.

### Task 5: Écrans

**Files:**
- Create: `frontend/src/pages/Roles.tsx`, `frontend/src/components/users/UserPermissions.tsx`
- Modify: `frontend/src/App.tsx` (`['/roles','roles.manage',Roles]`), `frontend/src/components/layout/nav.ts` (Administration → « Rôles et droits », icône `KeyRound`), `frontend/src/pages/Users.tsx` (section Droits individuels dans le formulaire pour un compte existant non Super Admin ; case « Conserver les droits individuels » quand le rôle change et qu'il y a des overrides ; pastille « droits personnalisés »), `frontend/src/pages/Settings.tsx` (Mes habilitations : tous les droits du catalogue, badge Autorisé / —, origine « ajouté » / « retiré »), `frontend/src/store/auth.ts` + `AppLayout.tsx` (relire `currentUser()` toutes les 5 min et au retour sur l'onglet).

- [ ] Step 1: Playwright (démo, bureau et 390 px) : Super Admin retire « Caisse » au rôle Caissier → le caissier ne voit plus le menu Caisse ; ajout « Stock : consulter » à un caissier → menu Stocks visible pour lui seul ; aucun défilement horizontal ; aucune erreur console.
- [ ] Step 2: implémenter. Step 3: `npm test && npm run typecheck && npm run build` vert ; Playwright OK. Step 4: commit.

### Task 6: Documentation, essai complet, livraison

**Files:** `docs/src/guide-utilisateur.html` (Administration : Rôles et droits, droits individuels), `docs/src/guide-technique.html` (tables, routes, `migrate --force` à la mise à jour), `docs/src/support-formation.html` (M7 + fiche A5), `docs/src/dossier-livraison.html` (cas de recette 50–52, compteurs), PDF via `cd docs && node src/build-pdf.cjs`, `README.md`, `backend/README.md`.

- [ ] Step 1: essai Laravel + MariaDB local (Apache 8080) : `migrate`, écran Rôles et droits, override caissier, vente/entrée de stock.
- [ ] Step 2: docs + PDF. Step 3: `php artisan test`, `npm test`, typecheck, build. Step 4: commit, push sur `claude/gracious-pasteur-s77vn8` (fusionner `origin/main` d'abord).
