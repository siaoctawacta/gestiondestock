# Catalogue réservé au Super Admin — conception courte (validée)

## Intention
Le client veut que **seul le Super Admin** ajoute, modifie et supprime les produits par défaut, et qu'il **donne ce pouvoir à quelques personnes de confiance** de son choix (droits individuels, déjà disponibles dans la fiche utilisateur).

## Décisions (validées par le client : « A, vas-y, commence »)
- `products.edit` (« Catalogue : créer et modifier ») : par défaut **Super Admin seul**. Admin Boutique et Gestionnaire Stock le perdent ; une migration le retire de leurs rôles sur les bases existantes. Le Super Admin le redonne à qui il veut (rôle entier ou personne).
- Nouveau droit `products.delete` (« Catalogue : supprimer ou retirer un produit », groupe Catalogue) : **Super Admin seul**, accordable de la même façon. Il remplace la condition actuelle `products.edit` + `stock.correct` sur la suppression.
- **Un seul bouton « Supprimer »** (option A) :
  - produit jamais utilisé (aucun mouvement, vente, transfert, retour, stock ≠ 0) : **supprimé** définitivement, comme aujourd'hui ;
  - produit avec historique : **retiré du catalogue** (archivé, `is_active = false`) : il disparaît de la caisse, ses ventes, tickets, bilans et rapports passés restent justes ;
  - produit déjà archivé avec historique : refus « Ce produit est déjà retiré du catalogue. » (le réactiver = Modifier → Produit actif, droit `products.edit`).
  - La confirmation dit ce qui va se passer (« Supprimer définitivement » ou « Retirer du catalogue »).
- `catalog.settings` (catégories, fournisseurs) : inchangé (hors demande).

## Écarté
- Option B (effacer aussi ventes et mouvements) : fausserait tickets, bilans, rapports, écarts de caisse.
- Séparer « créer » et « modifier » en deux droits : non demandé ; un droit suffit (choix du réalisateur).

## Contraintes
- API : `DELETE /api/products/{id}` → 200 `{ "result": "deleted" | "archived" }` ; audit `DELETE` ou `ARCHIVE`.
- Migration `2026_12_10_001000_catalogue_super_admin` additive et réversible (down remet `products.edit` aux deux rôles).
- Démo : version 14, même retrait, mêmes règles et messages ; Supabase inchangé (bouton absent).
- Docs : tableau des droits, section catalogue, recette, guide technique, README ; PDF régénérés.
