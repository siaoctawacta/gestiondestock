# Retours de produits et reprise des points — conception

Date : 2026-12-10. Suite du lot « Clients et fidélité » (PR #14).

## Pourquoi

Aujourd'hui, quand une cliente rapporte un produit, le responsable la rembourse en espèces et note le retour sur un cahier. L'application n'en sait rien. Conséquences :
- le stock est faux ;
- la caisse du jour ne correspond plus aux ventes ;
- les points de fidélité gagnés sur un produit rendu restent acquis.

La direction veut que **le cahier soit remplacé par un retour enregistré dans l'application**, sur le ticket d'origine. Ce retour doit sortir l'argent de la caisse du jour, remettre ou non le produit en stock, apparaître dans le bilan et les rapports, et reprendre les points.

## Objectifs

1. Enregistrer un retour, total ou partiel, à partir du ticket d'origine.
2. Pour chaque produit rendu, le responsable choisit **remis en vente** (retour en stock) ou **non revendable** (perte, sans retour en stock).
3. Calculer le montant à rendre (toujours en espèces) et imprimer un ticket de retour.
4. Reprendre les points gagnés sur les produits rendus et rendre au client les points qu'il avait utilisés pour eux.
5. Montrer les retours dans l'historique, le bilan du jour, le tableau de bord et les rapports, à part des ventes.

## Non-objectifs

- Pas d'échange direct. Un échange se fait en deux temps : un retour, puis une nouvelle vente.
- Pas de remboursement en Mobile Money ni par carte : **toujours en espèces**, même si la vente a été payée autrement (choix du client).
- **Pas de délai** : un retour est accepté quelle que soit la date de la vente (choix du client).
- Pas d'avoir (bon d'achat).
- Pas d'annulation d'un retour enregistré. Une erreur se corrige par un ajustement de stock et un ajustement de points, qui existent déjà.
- Le recontact des clients (lot suivant, séparé).
- Mode Supabase : aucune nouveauté. Le bouton « Retour » n'apparaît pas.

## Anti-objectifs (échec même si « ça marche »)

- Rendre plus que ce qui a été payé, ou rendre deux fois le même produit. Cela inclut deux retours enregistrés en même temps sur le même ticket.
- Un caissier qui enregistre un retour sans que le Super Admin le lui ait permis.
- Un bilan déjà envoyé (jours passés) qui change après coup.
- Un solde de points qui devient négatif.
- Un retour sans motif ou sans trace : qui, quand, quoi, combien.

## Approches considérées

- **A. Le retour est un document à part, lié au ticket d'origine** ← **choisie par le client.**
  - Une fiche « Retour » numérotée : produits, quantités, remis en vente ou non revendable, motif, montant rendu.
  - La vente d'origine ne change pas. Elle affiche « retour partiel » ou « remboursée ».
  - Le retour compte le jour où il est fait.
- **B. Vente « en négatif ».** Écartée : les tickets, les marges, le nombre de ventes et les points deviennent faux ou trompeurs.
- **C. Modifier la vente d'origine.** Écartée : l'historique est réécrit et les bilans déjà envoyés sont faussés.

Pour le stock, trois options ont été présentées : toujours remis en stock, jamais remis en stock, ou un choix par produit. Le client a choisi **le choix par produit**.

## Ce qui est décidé

### Qui

- Nouveau droit **`returns.create`**, « Faire un retour », groupe « Ventes ».
  - Par défaut : super_admin, store_admin, store_manager. Le caissier ne l'a pas par défaut.
  - Réglable dans « Rôles et droits », comme les autres droits. Le Super Admin **peut** le donner au caissier, par exemple dans une petite boutique sans responsable (choix du client). Aucune interdiction technique par rôle.
- La vente doit appartenir au périmètre de boutiques de la personne. Le retour est fait dans **la boutique de la vente**, et l'argent sort de la caisse de cette boutique.

### Comment (écran)

- Dans l'historique des ventes, le détail d'un ticket a un bouton **« Retour »**. Il n'apparaît qu'avec le droit, sur une vente qui n'est pas entièrement remboursée.
- La fenêtre de retour affiche chaque ligne du ticket avec :
  - la quantité vendue ;
  - la quantité déjà rendue ;
  - un champ « quantité rendue », de 0 au reste ;
  - pour chaque ligne rendue, un choix « Remis en vente » (par défaut) ou « Non revendable ».
- **Motif** obligatoire pour le retour : « Produit défectueux », « Erreur de produit », « Allergie / réaction », « Autre ». « Autre » demande une précision de 3 caractères au moins.
- Avant validation, la fenêtre montre le montant à rendre en espèces et les points repris ou rendus.
- Après validation, un **ticket de retour** s'imprime au format des tickets de vente. Il porte :
  - le numéro RT-… et le ticket d'origine TK-… ;
  - les produits rendus et le montant rendu ;
  - les points ;
  - le nom de la personne qui a fait le retour.
- Un retour se réimprime depuis le détail du ticket d'origine.

### Le calcul (serveur, et miroir en démo)

Les prix sont TTC. Une vente a `subtotal` (somme des lignes), `discount_amount`, `points_discount` et `total = subtotal − discount_amount − points_discount`.

**Valeur rendue cumulée.** On appelle `G` la somme `unit_price × quantité rendue` de **tous** les retours du ticket, celui-ci compris. On en tire trois cumuls :
- **montant rendu cumulé** = `round(total × G / subtotal)` ;
- **points utilisés rendus cumulés** = `round(points_used × G / subtotal)` ;
- **points gagnés repris cumulés** = `round(points_earned × G / subtotal)`.

Ce retour prend chacune de ces valeurs moins ce que les retours précédents ont déjà pris. Calculer en cumul évite les écarts d'arrondi : un ticket rendu en entier rend exactement `total`, `points_used` et `points_earned`.

**Points**, seulement si la vente a un client. Ordre : d'abord le crédit, puis le débit, pour que les points rendus puissent couvrir la reprise [choix du concepteur] :
- le client **récupère** les points utilisés rendus (mouvement `return_credit`) ;
- le client **perd** les points gagnés repris (mouvement `return_debit`), **sans descendre sous 0** ;
- si son solde ne suffit pas, on reprend ce qui est possible et l'écart est noté sur le mouvement (« 40 points non repris, déjà utilisés ») ;
- les deux mouvements portent le numéro du retour ;
- un client effacé n'a plus de points : rien n'est crédité ni repris.

**Stock** :
- **remis en vente** : la quantité revient dans le stock de la boutique (nouveau type de mouvement `return`, quantité positive, référence RT-…) ;
- **non revendable** : le stock ne bouge pas ; la quantité et la valeur d'achat (`purchase_price × quantité`) sont comptées comme **perte**.

**Contrôles**, tous dans une transaction avec la vente verrouillée (`lockForUpdate`) :
- au moins une ligne avec une quantité > 0 ;
- quantité rendue ≤ vendue − déjà rendue, ligne par ligne ;
- ces contrôles se refont sous verrou, ce qui empêche deux retours simultanés de dépasser.

Messages (422) :
- « Choisissez au moins un produit à rendre »
- « Quantité rendue trop élevée pour <produit> : <reste> au plus »
- « Motif du retour obligatoire »
- « Vente déjà entièrement remboursée »

**Statut de la vente** : `completed` ; « retour partiel » dès qu'il existe un retour (indicateur calculé `returned_amount > 0`) ; `refunded` quand toutes les quantités sont rendues.

**Numérotation** : `RT-<code boutique>-<6 chiffres>`, avec un compteur séparé des ventes (`Counter::next('return')`).

**Audit** : action `RETURN` sur l'entité `sale`, avec le ticket, le montant rendu et les points.

### Données

- Table `sale_returns` : id (uuid), reference (unique), sale_id, store_id, user_id, reason (code), reason_note, refund_amount, points_credited, points_debited, points_not_debited, created_at.
- Table `sale_return_items` : id, sale_return_id, product_id, product_name, quantity, unit_price, purchase_price, restock (booléen), refund_share (montant de la ligne au prorata, pour les rapports).
- `stock_movements.type` : on ajoute `return`. La colonne est un `enum` sur MySQL, donc la migration le modifie, et le `down()` le remet.
- `customer_points.reason` : on ajoute `return_credit` et `return_debit`. Le champ fait 10 caractères : la migration l'élargit à 15.
- La vente présentée (`Present::sale`) gagne :
  - `returned_amount` (somme rendue) ;
  - `returns` : liste courte avec référence, date, montant, nom de la personne ;
  - `items[].returned_quantity`.

### Les chiffres

Le retour compte **le jour où il est fait**. Les jours passés ne changent pas.

- **Une vente remboursée reste une vente de son jour.** Tous les calculs qui filtrent `status = completed` (côté serveur et côté écran) prennent aussi `refunded` : chiffre d'affaires, nombre de ventes, marge, produits vendus, réapprovisionnement, montant attendu. Seuls les chiffres « Retours » reflètent les retours, le jour du retour. [choix du concepteur]
- Fiche et liste des clients : le nombre d'achats compte les tickets ; le **total dépensé est net des retours**. [choix du concepteur]
- Les retours d'un jour se lisent par leur date de retour (liste des retours filtrée par date), pas seulement à travers les ventes du jour. [choix du concepteur]

- **Bilan du jour et tableau de bord** :
  - nouvelles lignes « Retours » (nombre, montant rendu) et « Pertes (non revendable) » (valeur d'achat) ;
  - **espèces du jour = espèces encaissées − retours** ;
  - le chiffre d'affaires affiché reste celui des ventes, avec en plus un « CA net des retours » ;
  - la « Marge brute (HT) » actuelle reste celle des ventes. À côté, une **« Marge nette des retours » (HT)** retire, pour chaque ligne rendue, sa part rendue convertie en HT avec le taux de TVA de la ligne. On retire aussi le coût d'achat pour un produit remis en vente (il revient en stock), mais pas pour un produit non revendable (la perte). [choix du concepteur]
- **Rapport journalier déclaré (pôle)** : le montant attendu (`SaleService::dayTotal`) retire les retours du jour.
  - **Retour fait après l'envoi du rapport du jour** : le retour est **accepté** et compté sur le jour même (choix du client). Le rapport envoyé garde son montant attendu figé, mais il affiche un avertissement « Retour après envoi : −X F (RT-…) », calculé à partir des retours de la boutique de ce jour créés après l'envoi du rapport. Le contrôleur le voit avant de valider. Le message de confirmation du retour prévient aussi : « Le rapport de caisse du jour est déjà envoyé : ce retour y sera signalé ».
- **Rapports (analyse)** : une colonne « Retours » à part. Les quantités vendues par produit restent celles des ventes, avec une colonne « Rendus ».
- **Historique des ventes** :
  - badge « Retour partiel » / « Remboursée » ;
  - filtre « avec retour » ;
  - export Excel avec la colonne « Montant rendu ».
- **Fiche client** : le retour apparaît dans l'historique des points.
- **Mouvements de stock** : les retours apparaissent avec le libellé « Retour client ».

### Mode démo

Il reproduit les mêmes règles :
- le droit, le calcul en cumul, le stock, les points et les messages ;
- la graine ajoute un retour partiel sur une vente avec client ;
- la base de démo passe à la version 11, avec une migration sans perte depuis la 10.

## Ce qui est laissé au constructeur

- La disposition exacte de la fenêtre de retour, dans le style des fenêtres de la caisse, utilisable à 390 px.
- Le nom des classes, des routes et des méthodes. Proposition : `POST /sales/{id}/returns`, `ReturnService`.
- Le libellé exact des colonnes de rapports, du moment qu'il dit « Retours » et « Pertes ».

## Documentation et recette

- Guide utilisateur : chapitre 4 « Faire un retour », droits, bilan.
- Guide technique : tables, route, calcul.
- Formation : un exercice pour le responsable.
- Dossier de livraison : cas de recette, notes de version, limites (pas d'échange direct, remboursement en espèces seulement, pas d'annulation d'un retour).
- Remplacer, dans les docs et le dossier de livraison, la limite « pas de reversement de points faute de retours ».
