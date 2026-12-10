# Catalogue réservé au Super Admin — plan

> Exécution : superpowers:executing-plans (native). Cases à cocher `- [ ]`.

**Goal:** Ajouter / modifier / supprimer un produit = Super Admin par défaut, accordable à la personne ; un seul bouton Supprimer (supprime ou retire du catalogue).
**Architecture:** DEFAULTS `products.edit` → super_admin ; nouveau droit `products.delete` ; migration 001000 retire `products.edit` des rôles store_admin / stock_manager ; `DELETE /api/products/{id}` supprime ou archive. Démo v14 à l'identique.
**Tech Stack:** Laravel 12 / PHPUnit ; React + TS / Vitest ; Playwright (E2E).
**Spec:** docs/superpowers/specs/2026-12-10-catalogue-super-admin-design.md

## Global Constraints
- Libellé `products.delete` : « Catalogue : supprimer ou retirer un produit », groupe « Catalogue ».
- Réponse API : 200 `{ "result": "deleted" | "archived" }` ; audit `DELETE` / `ARCHIVE`.
- Refus déjà archivé : « Ce produit est déjà retiré du catalogue. » (422).
- Matrice front `DEFAULT_MATRIX` = `Permissions::DEFAULTS` à l'identique.

## Review Focus
- Personne avec override `products.edit` accordé avant migration : la migration ne touche pas `user_permissions` → garde son droit.
- Produit archivé avec stock > 0 : pas de suppression physique (historique) → reste archivé, refus explicite à la 2e demande.
- Produit sans historique mais déjà archivé : suppression définitive autorisée.
- Rôle store_admin ré-accordé par le Super Admin via Rôles et droits : la migration ne repasse pas (une seule fois).
- Écran : bouton visible pour `products.delete` sans `products.edit` (et inversement Modifier masqué).

### Task 1: Serveur — droits, migration, Supprimer/Retirer
**Files:** Modify `backend/app/Support/Permissions.php`, `backend/app/Http/Controllers/Api/CatalogController.php`; Create `backend/database/migrations/2026_12_10_001000_catalogue_super_admin.php`, `backend/tests/Feature/CatalogueRightsTest.php`; Modify `backend/tests/Feature/StockCorrectionsTest.php` (2 tests suppression → nouveau contrat).
**Produces:** droit `products.delete` ; `DELETE /api/products/{id}` → `{result}`.
- [ ] Tests : `test_only_super_admin_edits_products_by_default` (store_admin et stock_manager → 403 sur POST /api/products), `test_migration_removes_product_rights_from_roles` (rows absents après migrate ; down() les remet), `test_granted_person_can_edit_and_delete`, `test_delete_without_history_deletes`, `test_delete_with_history_archives` (200 archived, is_active false, ventes intactes, audit ARCHIVE), `test_delete_archived_with_history_refused`, `test_delete_archived_without_history_deletes`, `test_delete_does_not_require_stock_correct`.
- [ ] RED : `php artisan test --filter CatalogueRightsTest`.
- [ ] Implémenter ; GREEN ; suite complète SQLite + MariaDB ; Pint ; commit.

### Task 2: Écran et démo
**Files:** `frontend/src/lib/permissions.ts`, `frontend/src/lib/api.ts`, `laravelApi.ts`, `supabaseApi.ts`, `frontend/src/lib/demo/seed.ts` (DB_VERSION 14), `demoApi.ts`, `frontend/src/pages/Products.tsx`, `frontend/src/__tests__/catalogue-rights.test.ts`.
**Consumes:** `{result}` de Task 1. **Produces:** `api.deleteProduct(id): Promise<'deleted'|'archived'>`.
- [ ] Tests démo : matrice = serveur ; migration v13→v14 retire products.edit des rôles ; suppression/retrait ; refus déjà retiré ; droit products.delete requis.
- [ ] RED ; implémenter ; GREEN ; tsc ; commit.

### Task 3: Docs, E2E, revue
- [ ] Guide utilisateur (tableau des droits, catalogue), formation, recette (cas 76–78), guide technique, README (lot « 6 sexies » + migrate) ; PDF.
- [ ] E2E démo + Laravel local ; revue finale (opus) ; push.
