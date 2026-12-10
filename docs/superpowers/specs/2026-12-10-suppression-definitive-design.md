# Suppression définitive d'un produit archivé — design court

**Demande** : « Ajoute une icône de suppression définitive des produits ou catalogue » (capture : écran Produits, tous les produits « Archivé »).
**Choix du client** : garder les ventes (Recommandé) ; icône sur chaque ligne (Recommandé).

## Approches
- **A. Effacer le produit, garder les ventes (retenue)** : produit, stock, mouvements, lignes de transfert supprimés ; les lignes de vente et de retour gardent le nom du produit, sans lien (product_id vide). Tickets, CA et rapports passés restent justes.
- B. Tout effacer, ventes comprises : tickets et totaux passés faux. Écartée.
- C. « Vider les archivés » d'un coup : non retenue par le client.

## Design
- Droit : `products.delete` (Super Admin par défaut, accordable) — le même que Supprimer.
- Seulement pour un produit **archivé** (sinon 422 « Retirez d'abord le produit du catalogue (Supprimer) »). Un produit jamais utilisé se supprime déjà avec Supprimer.
- Confirmation : taper le **nom du produit** (casse et espaces ignorés), sinon 422 et rien n'est effacé.
- `DELETE /api/products/{id}/purge` `{confirm}` → `{"result":"purged"}`. Transaction : corrections liées aux mouvements du produit, lignes de transfert, transferts devenus vides (et leurs corrections), mouvements, `sale_items`/`sale_return_items.product_id` → NULL, stock (cascade), produit. Audit `PURGE` avec les nombres.
- Migration `2026_12_10_001200_product_purge` : `sale_items.product_id` et `sale_return_items.product_id` deviennent facultatifs.
- Écran : sur une ligne archivée, l'icône corbeille devient rouge « Supprimer définitivement » ; aussi dans la fiche. Fenêtre : ce qui part / ce qui reste, champ « Tapez le nom du produit ». Démo : même règle.
- Un retour sur une ligne de vente d'un produit effacé est refusé (produit introuvable).
