# Droits ouverts au Super Admin — plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Le Super Admin peut donner ou retirer tous les droits sauf « Rôles et droits » ; une personne qui reçoit « Utilisateurs : créer, modifier, supprimer » gère les comptes existants de son périmètre sans créer de compte, sans changer de rôle et sans toucher un Super Admin.

**Architecture:** On garde le modèle (matrice par rôle + ajouts/retraits par personne). `RESERVED` passe à `['roles.manage']`, `ALWAYS` devient vide, côté Laravel et côté front (la démo lit le front). Les garde-fous de délégation vivent dans `UserController` (serveur) et `demoApi.saveUser/setUserActive/deleteUser` (démo). L'accueil `/` redirige vers la première page permise quand le Tableau de bord est retiré.

**Tech Stack:** Laravel 12 (PHPUnit, SQLite + MariaDB), React + TS (Vite, vitest), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-10-droits-ouverts-design.md`

## Global Constraints

- Seul `roles.manage` reste réservé au Super Admin ; aucun droit « toujours accordé ».
- Messages exacts : « Seul le Super Admin crée des comptes » ; « Seul le Super Admin attribue les rôles » ; « Seul le Super Admin modifie un compte Super Admin » ; « Cet utilisateur est hors de votre périmètre » ; « Aucune page ne vous est ouverte : contactez le Super Admin ».
- Le Super Admin garde tous les droits ; protections « dernier Super Admin » inchangées.
- Droits déjà enregistrés inchangés ; aucune migration de données ; `DB_VERSION` démo inchangé.
- Mode Supabase inchangé.
- Le serveur ne contrôle pas `products.view` en lecture (inchangé).
- Textes en français ; pas de secret commité ; commits avec les lignes d'attribution de session.

## Review Focus

1. Admin boutique délégué qui ouvre la fiche d'un compte de sa boutique : le formulaire renvoie `role` inchangé et ses `store_ids` existants → l'enregistrement doit passer (rôle identique accepté, boutiques supplémentaires conservées telles quelles). Test : `test_delegate_edits_account_in_scope_keeping_role_and_extra_stores`.
2. Délégué qui déplace un compte vers une boutique hors périmètre via `store_id` → 403 « Cet utilisateur est hors de votre périmètre ». Test : `test_delegate_cannot_move_account_out_of_scope`.
3. Délégué sur un compte réseau (Gestionnaire Stock, `store_id` null) → hors périmètre pour un délégué limité ; autorisé pour un Gestionnaire Stock délégué (périmètre réseau). Test : `test_delegate_scope_follows_store_scope`.
4. Caissier sans Tableau de bord ni caisse, avec seulement Historique ventes → arrive sur `/sales`, pas sur une page « interdit ». Test vitest `homePath`.
5. Retirer le Tableau de bord ne masque plus Notifications ni Paramètres personnels. Test vitest sur `NAV`.

---

### Task 1: Serveur — droits ouverts

**Files:**
- Modify: `backend/app/Support/Permissions.php:86-90` (et commentaires de `effective`/`normalize`)
- Modify: `backend/app/Http/Controllers/Api/PermissionController.php` (messages restent, ils ne se déclenchent plus que pour `roles.manage`)
- Test: `backend/tests/Feature/PermissionsTest.php`

**Interfaces:**
- Produces: `Permissions::RESERVED === ['roles.manage']`, `Permissions::ALWAYS === []`; `GET /api/permissions` catalog `reserved` true seulement pour `roles.manage`, `always` toujours false.

- [ ] **Step 1: Tests (remplacer `test_reserved_and_locked_rights_rejected` et les 2 assertions de `test_only_super_admin_manages_rights` lignes 121-122)**

```php
// dans test_only_super_admin_manages_rights
$this->assertTrue(collect($res['catalog'])->firstWhere('key', 'roles.manage')['reserved']);
$this->assertFalse(collect($res['catalog'])->firstWhere('key', 'audit')['reserved']);
$this->assertFalse(collect($res['catalog'])->firstWhere('key', 'dashboard')['always']);

public function test_only_roles_manage_stays_reserved(): void
{
    $this->setRole('cashier', [...Permissions::roleMatrix()['cashier'], 'roles.manage'])->assertStatus(422);
    $this->setRole('super_admin', ['dashboard'])->assertStatus(422);
    $this->setRole('inconnu', ['dashboard'])->assertStatus(422);
    $this->setRole('cashier', [...Permissions::roleMatrix()['cashier'], 'nimporte.quoi'])->assertStatus(422);
    $id = $this->u['caisseagb']->id;
    $this->as('admin')->putJson("/api/users/{$id}/permissions", ['overrides' => ['roles.manage' => true]])->assertStatus(422);
}

public function test_former_reserved_rights_can_be_granted(): void
{
    // au rôle
    $this->setRole('store_admin', [...Permissions::roleMatrix()['store_admin'], 'audit', 'stores.edit'])->assertOk();
    $this->as('storeadmin')->getJson('/api/audit-logs')->assertOk();   // route du journal : reprendre celle d'AuditController
    // à une personne
    $res = $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", ['overrides' => ['settings.manage' => true, 'users.manage' => true]])->assertOk()->json();
    $this->assertContains('settings.manage', $res['permissions']);
    $this->assertContains('users.manage', $res['permissions']);
}

public function test_dashboard_and_catalogue_can_be_removed(): void
{
    $this->setRole('cashier', array_values(array_diff(Permissions::roleMatrix()['cashier'], ['dashboard', 'products.view'])))->assertOk();
    $perms = $this->as('caisseagb')->getJson('/api/auth/me')->assertOk()->json('permissions');
    $this->assertNotContains('dashboard', $perms);
    $this->assertNotContains('products.view', $perms);
    $this->as('caisseagb')->getJson('/api/products')->assertOk(); // la caisse lit toujours les produits
    $res = $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", ['overrides' => ['dashboard' => false]])->assertOk()->json();
    $this->assertNotContains('dashboard', $res['permissions']);
}
```

Vérifier les chemins `/api/audit-logs`, `/api/auth/me`, `/api/products` dans `routes/api.php` et les corriger dans le test si différents.

- [ ] **Step 2: Lancer, voir échouer** — `cd backend && php artisan test --filter=PermissionsTest` → FAIL sur les 3 nouveaux tests (422 « réservé » / « accordé à tous »).
- [ ] **Step 3: Implémenter** — `RESERVED = ['roles.manage']`, `ALWAYS = []`, docblocks mis à jour (« Droit réservé au Super Admin : Rôles et droits »). Rien d'autre : les boucles sur `ALWAYS` deviennent sans effet.
- [ ] **Step 4: Suite complète** — `php artisan test` → tout vert (adapter les assertions existantes qui supposaient `dashboard` toujours présent, en les remplaçant par l'état réel de la matrice).
- [ ] **Step 5: Commit** — `feat(droits): tous les droits sont donnables sauf Rôles et droits`.

### Task 2: Serveur — gestion des comptes déléguée

**Files:**
- Modify: `backend/app/Http/Controllers/Api/UserController.php` (`store`, `update`, `setActive`, `destroy`, nouvelle méthode privée)
- Create: `backend/tests/Feature/DelegatedUsersTest.php` (même `setUp` que `PermissionsTest` : boutiques AGB/CAC, comptes `admin`, `storeadmin` [AGB+CAC], `respagb`, `respcac` [store_manager CAC], `caisseagb`, `stock`, `ext` [store_manager d'une 3e boutique créée dans le test]) ; dans `setUp`, le Super Admin donne `users.manage` au rôle `store_admin` via `PUT /api/roles/store_admin/permissions`.

**Interfaces:**
- Consumes: Task 1 (`users.manage` donnable).
- Produces: règles de délégation ; un détenteur non Super Admin qui envoie `role` identique au rôle actuel passe ; `store_ids` ignoré pour lui (boutiques supplémentaires conservées).

- [ ] **Step 1: Tests**

```php
test_delegate_cannot_create_account()                    // storeadmin POST /api/users → 403, message « Seul le Super Admin crée des comptes »
test_delegate_cannot_change_role()                        // PUT caisseagb role=store_manager → 403 « Seul le Super Admin attribue les rôles » ; rôle inchangé en base
test_delegate_edits_account_in_scope_keeping_role_and_extra_stores()
    // PUT caisseagb {first_name:'Nouveau', role:'cashier', store_id: cac, store_ids:[]} → 200 ; store_id = cac
    // PUT pole (pole_chief AGB, extra AGB+CAC) {phone:'+228 90', role:'pole_chief', store_id: agb, store_ids:[]} → 200 ; extraStores toujours [AGB, CAC]
test_delegate_cannot_touch_super_admin()                  // PUT/PATCH active/DELETE sur admin2 → 403 « Seul le Super Admin modifie un compte Super Admin »
test_delegate_cannot_move_account_out_of_scope()          // PUT caisseagb store_id = boutique ext → 403 « Cet utilisateur est hors de votre périmètre »
test_delegate_scope_follows_store_scope()
    // storeadmin sur ext → 403 hors périmètre (PUT, active, DELETE) ; storeadmin sur stock (store_id null) → 403
    // donner users.manage à stock_manager ; stock sur ext → 200 ; stock sur admin → 403 Super Admin
test_delegate_activates_deactivates_and_deletes_in_scope() // PATCH active false/true puis DELETE respcac → 204
test_super_admin_unchanged()                              // admin crée un compte, change un rôle, modifie admin2 → 201/200
```

Les 403 sont des `AuthorizationException` (rendues 403 avec le message) ; vérifier avec `->assertForbidden()->assertJsonPath('message', '…')`.

- [ ] **Step 2: Lancer, voir échouer** — `php artisan test --filter=DelegatedUsersTest` → FAIL (création 201, changement de rôle 200…).
- [ ] **Step 3: Implémenter** dans `UserController` :
  - `store` : après `require`, si `$me->role_id !== 'super_admin'` → `throw new AuthorizationException('Seul le Super Admin crée des comptes')`.
  - `private function assertDelegateMayTouch(User $me, User $target, ?string $newStoreId = null): void` — sans effet pour un Super Admin ; sinon : cible Super Admin → « Seul le Super Admin modifie un compte Super Admin » ; `! Permissions::inScope($me, $target->store_id)` ou (`$newStoreId` non null et hors périmètre) → « Cet utilisateur est hors de votre périmètre ».
  - `update` : appel de `assertDelegateMayTouch($me, $user, $data['store_id'] ?? null)` ; si non Super Admin et `isset($data['role']) && $data['role'] !== $user->role_id` → « Seul le Super Admin attribue les rôles » ; si non Super Admin : `unset($data['store_ids'])` et, si `store_id` est envoyé sans `role`, poser `$data['role'] = $user->role_id` (pour que la boutique soit appliquée) ; la synchro des `extraStores` ne se fait que si `array_key_exists('store_ids', $data)` ou Super Admin.
  - `setActive`, `destroy` : `assertDelegateMayTouch($me, $user)` avant les autres contrôles.
  - Docblock de classe : « écriture : Super Admin, ou délégué (comptes existants de son périmètre) ».
- [ ] **Step 4: Suite complète SQLite puis MariaDB** — `php artisan test` puis la commande MariaDB du projet → vert ; `vendor/bin/pint --test` → OK.
- [ ] **Step 5: Commit** — `feat(comptes): gestion déléguée des comptes existants sans création ni rôle`.

### Task 3: Front — règles et démo

**Files:**
- Modify: `frontend/src/lib/permissions.ts:95-98` (`RESERVED = ['roles.manage']`, `ALWAYS = []`, commentaires)
- Modify: `frontend/src/components/layout/nav.ts` (Notifications/Paramètres sans droit ; `homePath`)
- Modify: `frontend/src/data/demoApi.ts` (`saveUser`, `setUserActive`, `deleteUser`)
- Test: `frontend/src/__tests__/permissions.test.ts` (adapter « réservés… » ligne 105) ; Create `frontend/src/__tests__/delegation.test.ts`

**Interfaces:**
- Produces:
  - `NavItem.permission?: Permission` (absent = toujours visible) ; Sidebar filtre `!i.permission || can(user, i.permission)`.
  - `homePath(user: { role: Role; permissions?: Permission[] }, mode: string): string | null` dans `nav.ts` : `'/'` si `can(user,'dashboard')`, sinon le `to` du premier item de `NAV` (hors `/`, hors section Compte) permis et non `hiddenIn === mode`, sinon `null`.

- [ ] **Step 1: Tests**

```ts
// permissions.test.ts — remplace « réservés, Super Admin et non Super Admin refusés »
it('seul Rôles et droits reste réservé ; tableau de bord et catalogue se retirent', async () => {
  expect(RESERVED).toEqual(['roles.manage']); expect(ALWAYS).toEqual([])
  await login('admin@mmcg.tg')
  const m = await demoApi.getPermissions()
  await expect(demoApi.saveRolePermissions('cashier', [...m.matrix.cashier, 'roles.manage'])).rejects.toThrow(/réservé/)
  await demoApi.saveRolePermissions('cashier', [...m.matrix.cashier.filter((p) => p !== 'dashboard'), 'audit'])
  const id = await userId('caisse.agbalepedo@mmcg.tg')
  const u = await demoApi.saveUserPermissions(id, { 'users.manage': true, 'products.view': false })
  expect(u.permissions).toContain('users.manage'); expect(u.permissions).not.toContain('products.view')
  await expect(demoApi.saveUserPermissions(id, { 'roles.manage': true })).rejects.toThrow(/réservé/)
})

// delegation.test.ts (jsdom, mêmes helpers login/userId ; beforeEach : reset + admin donne users.manage à store_admin)
it('le délégué ne crée pas de compte')                   // admin.boutique@mmcg.tg saveUser sans id → /Seul le Super Admin crée des comptes/
it('le délégué ne change pas de rôle')                   // saveUser({...caisseAgb, role:'store_manager'}) → /attribue les rôles/
it('le délégué modifie un compte de son périmètre')      // saveUser({...caisseAgb, first_name:'Nouveau'}) → first_name mis à jour, store_ids inchangés
it('le délégué ne touche pas un Super Admin')            // saveUser / setUserActive / deleteUser sur admin@mmcg.tg → /compte Super Admin/
it('hors périmètre refusé')                              // stock@mmcg.tg (store_id null) → /hors de votre périmètre/ ; déplacer caisse vers une boutique hors périmètre → idem
it('homePath : tableau de bord, sinon première page permise, sinon null', () => {
  expect(homePath({ role: 'cashier', permissions: ['dashboard', 'pos'] }, 'demo')).toBe('/')
  expect(homePath({ role: 'cashier', permissions: ['sales.view'] }, 'demo')).toBe('/sales')
  expect(homePath({ role: 'cashier', permissions: ['customers.view'] }, 'supabase')).toBeNull()
  expect(homePath({ role: 'cashier', permissions: [] }, 'demo')).toBeNull()
})
it('Notifications et Paramètres ne dépendent d’aucun droit', () => {
  const compte = NAV.find((g) => g.title === 'Compte')!.items
  expect(compte.every((i) => i.permission === undefined)).toBe(true)
})
```

Le seed démo n'a qu'AGB et CAC : pour « hors périmètre », connecter `resp.agbalepedo@mmcg.tg` après lui avoir donné `users.manage` (périmètre AGB seul) et viser `caisse.cacaveli@mmcg.tg`.

- [ ] **Step 2: Lancer, voir échouer** — `cd frontend && npx vitest run src/__tests__/permissions.test.ts src/__tests__/delegation.test.ts` → FAIL.
- [ ] **Step 3: Implémenter** — constantes ; `nav.ts` (`permission` optionnel, `homePath`) ; Sidebar ; démo : mêmes règles et messages que Task 2 (`if (user.role !== 'super_admin')` : création refusée ; `rest.role && rest.role !== u.role` refusé ; cible Super Admin refusée ; `!inScope(user, u.store_id)` ou `input.store_id` hors périmètre refusé ; `store_ids` ignoré). Les erreurs démo sont des `Error` (comme le reste de la démo).
- [ ] **Step 4: Suite front** — `npx vitest run` → vert ; `npx tsc -b --noEmit` → OK.
- [ ] **Step 5: Commit** — `feat(droits): règles ouvertes et délégation des comptes en démo`.

### Task 4: Front — écrans

**Files:**
- Modify: `frontend/src/App.tsx:84` (route index), `frontend/src/pages/Login.tsx:45`
- Modify: `frontend/src/pages/Users.tsx`, `frontend/src/pages/Roles.tsx:60-61,86-93,137,181`, `frontend/src/components/users/UserPermissions.tsx:100-108`

**Interfaces:**
- Consumes: `homePath`, `NavItem.permission?` (Task 3).

- [ ] **Step 1: Accueil** — composant `Home` dans `App.tsx` : `can(user,'dashboard')` → `<Dashboard/>` ; sinon `homePath(user, api.mode)` → `<Navigate replace to=…/>` ; sinon carte « Aucune page ne vous est ouverte : contactez le Super Admin ». `Login.tsx` garde `landingPath` (caissier → caisse) ; `/` fait le reste.
- [ ] **Step 2: Utilisateurs** — `isSuper = me.role === 'super_admin'` : bouton « Nouvel utilisateur » seulement si `isSuper` ; actions masquées sur les lignes Super Admin si `!isSuper` ; champ Rôle en lecture seule (`<Input value={ROLE_LABELS[u.role]} disabled/>`) si `!isSuper` ; case WhatsApp visible pour `can(me,'users.manage')` hors Supabase.
- [ ] **Step 3: Rôles et droits** — `locked = r === 'super_admin' || p.reserved` ; `checked` sans `always` ; cadenas sur `p.reserved` seulement ; texte d'aide : « Le Super Admin a toujours tous les droits. Seul « Rôles et droits » lui est réservé (cadenas). Tous les autres droits se donnent ou se retirent, par rôle ou par personne. Qui reçoit « Utilisateurs : créer, modifier, supprimer » modifie les comptes de son périmètre sans en créer ni changer les rôles. Chaque modification est inscrite au journal d’audit et s’applique immédiatement. » ; `UserPermissions` : `fixed = p.reserved`, libellé « Super Admin seul ».
- [ ] **Step 4: Vérifier** — `npx tsc -b --noEmit`, `npx vitest run`, `npx vite build` → OK ; E2E démo (script scratchpad `e2e-droits.cjs`) : admin donne `users.manage` à Admin boutique et retire Tableau de bord au Caissier ; `admin.boutique@mmcg.tg` ne voit pas « Nouvel utilisateur », champ Rôle désactivé, pas d'action sur la ligne Super Admin, modifie le téléphone d'un caissier ; `caisse.agbalepedo@mmcg.tg` arrive sur `/pos` et `/` le renvoie sur `/pos`.
- [ ] **Step 5: Commit** — `feat(écrans): accueil sans tableau de bord, délégation des comptes, aide Rôles et droits`.

### Task 5: Docs, Laravel de bout en bout, revue finale

**Files:**
- Modify: `docs/src/*.html` concernés (guide admin / droits), `README.md`, PDF régénérés comme aux lots précédents.

- [ ] **Step 1: Docs** — section « Rôles et droits » : seul Rôles et droits réservé ; délégation des comptes (règles et messages) ; accueil sans tableau de bord ; « aucune migration à lancer » pour ce lot.
- [ ] **Step 2: Laravel local** — rsync vers `/var/www/mm-stockpro`, build front avec `VITE_API_URL=http://localhost:8080`, lancer `e2e-droits.cjs` en mode Laravel (`PW=…`) avec les comptes de test → tout ✔ ; curl : POST /api/users par l'admin boutique délégué → 403 message exact.
- [ ] **Step 3: Revue finale** (opus) puis corrections, push sur `claude/gracious-pasteur-s77vn8`.
- [ ] **Step 4: Commit** — `docs(droits): guides et PDF`.
