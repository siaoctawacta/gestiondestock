# Produits + stock, remise à zéro, bip — plan

> Exécution : superpowers:executing-plans (native). **Spec :** docs/superpowers/specs/2026-12-10-produits-stock-bip-design.md

**Goal:** écran Produits unique (stock intégré), bouton Repartir à zéro (Super Admin), bip à chaque entrée/sortie.
**Architecture:** API `GET /api/stock-events` (curseur created_at+id, périmètre de la personne) ; `POST /api/system/reset` (droit réservé `system.reset`, mot de passe + phrase) ; démo v16 à l'identique ; front : page Products enrichie (cartes, filtres, stock, actions), Inventory retiré du menu (redirection), hook de bip (Web Audio) monté dans la mise en page.
**Tech Stack:** Laravel 12 / PHPUnit ; React + TS / Vitest ; Playwright.

## Global Constraints
- Phrase de confirmation exacte : `REPARTIR A ZERO`. Droit `system.reset` : « Système : repartir à zéro », groupe Administration, réservé (jamais accordable).
- Remise à zéro garde boutiques, utilisateurs, droits, catégories, fournisseurs, clients (points 0), réglages de caisse, audit ; audit `RESET`.
- Événements : 50 au plus par appel ; premier appel sans curseur = curseur seul, aucun événement.
- Pas de bip pour ses propres opérations ; réglage personnel « Son des opérations » (localStorage, activé par défaut).

## Review Focus
- Remise à zéro sur MariaDB : ordre des suppressions compatible avec les clés étrangères.
- Deux événements dans la même seconde : aucun perdu ni répété (curseur created_at + id).
- Caissier (sans inventory.view) : reçoit les événements de sa boutique, ne voit pas les autres boutiques.
- Anciens liens `/inventory?filter=out` → Produits filtré.
- Remise à zéro avec mauvais mot de passe ou phrase : rien n'est effacé.

### Task 1: Serveur — événements de stock et remise à zéro
Files: `backend/app/Http/Controllers/Api/SystemController.php` (create), `StockController::events`, `Permissions.php`, `routes/api.php`, `backend/tests/Feature/StockEventsResetTest.php`.
- [ ] Tests RED : premier appel → curseur seul ; nouveaux mouvements → événements (type, quantité, produit, boutique, auteur) dans l'ordre, sans doublon ; périmètre (caissier : sa boutique) ; reset refusé (non Super Admin 403, mot de passe faux 422, phrase fausse 422, rien effacé) ; reset OK (tables vidées, gardées, points 0, audit RESET, ventes possibles ensuite, numéros repartent).
- [ ] Implémenter ; GREEN SQLite + MariaDB ; Pint ; commit.

### Task 2: Données front + démo v16
Files: `api.ts`, `laravelApi.ts`, `supabaseApi.ts`, `demoApi.ts`, `seed.ts`, `permissions.ts`, `types`, `__tests__/produits-stock-bip.test.ts`.
- [ ] `listStockEvents(cursor?) → { cursor, events }`, `resetSystem(password, confirm)`. Tests démo identiques au serveur. GREEN ; commit.

### Task 3: Écran Produits + redirection Stocks
- [ ] Page Produits : cartes, filtres Tous/Faible/Ruptures, colonne stock (boutique active ou total), actions Modifier/Entrée/Ajuster/Supprimer, stock de départ dans Ajouter. Menu sans Stocks ; `/inventory` → `/products` (filtre gardé). Liens Topbar. tsc + vitest ; commit.

### Task 4: Bip + réglage, Repartir à zéro (écran)
- [ ] Hook `useStockBeep` (15 s), sons entrée/sortie, toast ; réglage dans Paramètres ; zone dangereuse Repartir à zéro (Super Admin). commit.

### Task 5: Docs, E2E (démo + Laravel), revue finale, push
