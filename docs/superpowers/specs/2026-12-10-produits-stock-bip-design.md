# Produits + stock, remise à zéro, bip des opérations — conception

## Intention
Le client veut un seul endroit pour les produits et leur stock, pouvoir **repartir à zéro** (catalogue, stock, ventes de test) avant le vrai démarrage, et **entendre un bip** à chaque entrée ou sortie de stock.

## Décisions du client
- Suppression définitive → **bouton « Repartir à zéro »** (Super Admin) ; « Supprimer » d'un produit reste : effacé s'il n'a jamais servi, sinon retiré du catalogue.
- Écran → **un seul écran « Produits »** ; l'écran « Stocks » disparaît du menu.
- Bip → **toute entrée et sortie**, pour l'équipe de la boutique concernée et la direction (Super Admin, Admin Boutique).

## 1. Écran « Produits » (ex-Catalogue + Stocks)
- Menu : « Produits » à la place de « Catalogue » et « Stocks » (Mouvements reste).
- En haut : cartes Valeur du stock, Unités, Stocks faibles, Ruptures (si droit « Stock : consulter ») ; boutons **Ajouter un produit**, **Entrée de stock**, **Ajustement**, Exporter.
- Filtres : catégorie ; Tous / Stock faible / Ruptures ; recherche.
- Chaque ligne : produit, catégorie, prix, **stock** (boutique choisie en haut, sinon total du réseau), état (Normal / Faible / Rupture / Archivé) ; actions : **Modifier** (crayon), **Entrée** et **Ajuster** (si droits), **Supprimer** (corbeille).
- Fiche produit : stock par boutique avec seuil propre à la boutique (modifiable comme aujourd'hui), QR code, Modifier / Supprimer.
- Ajouter un produit : formulaire actuel + **stock de départ facultatif** (boutique, quantité, lot) → crée le produit puis l'entrée de stock.
- Anciens liens `/inventory?filter=…` (tableau de bord, notifications) redirigés vers Produits avec le même filtre.
- Le Caissier (sans « Stock : consulter ») voit les produits sans stock ni cartes, comme aujourd'hui.

## 2. « Repartir à zéro » (Super Admin seul)
- Administration → Paramètres (zone dangereuse) : bouton **Repartir à zéro**.
- Efface : produits, stock, mouvements, corrections, ventes (articles, paiements), retours, transferts, déclarations de caisse, points de fidélité, notifications ; remet les compteurs de tickets/transferts à 0.
- Garde : boutiques, utilisateurs et droits, catégories, fournisseurs, clients (points remis à 0), paramètres de caisse, journal d'audit (ligne `RESET` avec le nom de l'auteur).
- Garde-fous : mot de passe du Super Admin + taper `REPARTIR A ZERO` ; message conseillant une sauvegarde de la base (cPanel) avant ; droit réservé `system.reset` (ne s'accorde à personne d'autre).
- Démo : même bouton, même effet.

## 3. Bip des opérations
- Toute opération qui fait bouger le stock (entrée, vente, ajustement, transfert envoyé ou reçu, retour, correction) devient un **événement de stock**.
- L'application de chaque personne connectée vérifie toutes les **15 secondes** les nouveaux événements des boutiques de son périmètre (direction : toutes ses boutiques) et, s'il y en a :
  - **bip** : deux notes montantes pour une entrée, une note descendante pour une sortie ;
  - petit message : « Entrée : +12 Sérum Éclat — Agbalépédo (par Yao) » / « Sortie : −2 … vente TK-… ».
- Pas de bip pour sa propre opération (on vient de la faire).
- Réglage personnel dans Paramètres : **Son des opérations** (activé par défaut), et volume.
- Les navigateurs n'autorisent le son qu'après un premier clic dans la page : le bip démarre après la première action de la personne.
- API : `GET /api/stock-events?after=<id>` (périmètre de la personne, 50 au plus), accessible à tous les rôles (même sans « Stock : consulter », champ réduit : type, produit, quantité, boutique, auteur, heure).
- Les notifications existantes (cloche) ne changent pas ; pas de notification enregistrée en plus (évite des centaines de lignes par jour).

## Écarté
- Effacer les ventes d'un produit en le supprimant : fausse tickets et bilans (refusé par le client).
- Notification enregistrée à chaque vente : trop de volume ; l'événement de stock suffit pour le bip.

## Laissé au réalisateur
- Sons générés par le navigateur (Web Audio), pas de fichier audio.
- Libellés exacts, ordre des colonnes, présentation téléphone.

## Mise en ligne
Migration pour le droit `system.reset` ; `php artisan migrate --force` puis `optimize`. Démo version 16.
