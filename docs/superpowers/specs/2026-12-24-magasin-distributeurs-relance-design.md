# Magasin central, distributeurs et message de relance — conception

Date : 24/12/2026. Validé par le client : « oui, toutes les livraisons passent par le magasin, vas-y » puis « Remise par distributeur, vas-y ».

## Pourquoi

MM Cosmétiques reçoit toute sa marchandise dans un **grand magasin** (entrepôt) ; c'est de là qu'elle part vers les boutiques. Une partie est aussi **confiée à des distributeurs** qui la vendent eux-mêmes et rapportent l'argent. Aujourd'hui l'application ne connaît que des boutiques de vente : le stock réel du magasin, ce que détient chaque distributeur et ce qu'il doit ne sont suivis nulle part.

Enfin, la relance des clients inactifs existe (liste « À rappeler »), mais le bouton WhatsApp ouvre une conversation vide : chacun improvise son message. Le client veut un message prêt, au nom du client, rappelant depuis combien de jours il n'a pas acheté, pour l'inciter à revenir.

## Les trois chantiers (dans cet ordre)

1. **Message de relance** (petit, indépendant).
2. **Magasin central** (stock, mouvements, transferts du magasin ; toutes les livraisons y arrivent).
3. **Distributeurs** (dépôt-vente depuis le magasin ; dépend du 2).

Chaque chantier est livrable seul ; une seule pull request à la fin, sur demande du client.

## Objectifs

- Le stock du magasin est visible et suivi comme celui d'une boutique (quantités, valeur, seuils, mouvements, corrections).
- **Toute entrée de marchandise fournisseur se fait au magasin** ; les boutiques sont alimentées par transferts.
- Le magasin n'est jamais un point de vente : il n'apparaît ni en caisse, ni dans les ventes, retours, déclarations de fin de journée, clients, classements de ventes.
- Pour chaque distributeur : ce qu'il a en main (quantités et valeur), ce qu'il a vendu, ce qu'il a versé, ce qu'il doit encore.
- Un message de relance personnalisé, modifiable par le Super Admin, prérempli dans WhatsApp ou SMS.

## Non-objectifs

- Pas de caisse pour les distributeurs, pas de tickets ni de points de fidélité sur leurs ventes ; leurs clients ne sont pas suivis.
- Pas de facturation, d'échéancier ou de relance automatique des distributeurs.
- Aucun message envoyé automatiquement aux clients : la relance reste une action du vendeur (loi 2019-014, accord du client requis comme aujourd'hui).
- Pas de nouveau modèle WhatsApp Meta : le bilan WhatsApp du soir garde ses 8 variables (les chiffres distributeurs vont dans l'email, l'Excel et la page Bilan du jour).
- Mode Supabase : magasin et distributeurs non pris en charge (« Non disponible en mode Supabase. »), comme les corrections de stock.
- Les PDF de documentation (guides, support, diaporama) seront mis à jour après validation des écrans par le client, dans un second temps.

## Anti-objectifs (échec même si « ça marche »)

- Une vente encaissée, un retour ou une déclaration rattaché au magasin.
- Une quantité de stock qui change sans mouvement tracé (magasin, boutique ou distributeur).
- Un distributeur dont le solde ne se recalcule pas exactement depuis ses opérations.
- Le chiffre d'affaires des boutiques gonflé par les versements des distributeurs.
- Une mise à jour LWS (`php artisan migrate`) qui perd ou déplace du stock existant.

## Approches envisagées

**Magasin.**
- A. *(retenue)* Le magasin est une ligne de `stores` avec un type `kind = 'warehouse'` (les autres `'shop'`). Tout l'existant — inventaire par lieu, `StockService::apply`, mouvements, transferts, ajustements, corrections, droits par périmètre (`Permissions::storeScope`) — fonctionne tel quel ; il suffit d'exclure le magasin des écrans et services de vente, et de réserver les entrées au magasin.
- B. Tables séparées pour l'entrepôt (stock, mouvements, transferts dédiés). Rejetée : duplique `StockService`, les corrections, les alertes et les transferts, pour le même résultat.
- C. Un simple drapeau « magasin » côté écran. Rejetée : le serveur doit refuser une vente au magasin et une entrée en boutique.

**Distributeurs.**
- A. *(retenue)* Tables propres : `distributors`, leur stock en main (`distributor_stock`) et un journal d'opérations (`distributor_operations` + lignes). Le stock du magasin bouge via `StockService::apply` (nouveaux types de mouvement), le stock du distributeur et son solde se déduisent des opérations.
- B. Le distributeur comme une « boutique » de plus. Rejetée : il n'a ni caisse, ni utilisateurs, ni déclarations, et sa dette n'a pas d'équivalent ; il faudrait l'exclure de partout.

**Relance.** Une seule voie raisonnable : un modèle de texte dans les paramètres de la caisse (table `settings` déjà utilisée par `SalesSettings`), rempli côté écran avec les données déjà renvoyées, ouvert via `https://wa.me/<tel>?text=…` ou `sms:+<tel>?body=…`.

## 1. Message de relance

- **Modèle** : paramètre `customers.relance_message` (lu avec les paramètres de la caisse, déjà lisibles par tous) (texte, 10 à 500 caractères), renvoyé dans `SalesSettings.relance.message`. Valeur par défaut :
  « Bonjour {nom}, cela fait {jours} jours que nous ne vous avons pas vu chez MM Cosmétiques {boutique}. Nos nouveautés vous attendent, et vos {points} points de fidélité aussi. À très bientôt ! »
- **Variables** : `{nom}` (nom du client ; s'il est vide, « Bonjour {nom}, » devient « Bonjour, »), `{jours}` (jours depuis le dernier achat), `{boutique}` (nom de la boutique de rattachement, sinon de la boutique du dernier achat, sinon vide), `{points}` (solde de points). Variable inconnue : laissée telle quelle. Une fonction pure `relanceMessage(template, data)` dans `frontend/src/lib/` produit le texte (testée).
- **Où** : dans l'onglet **À rappeler** (chaque ligne) et sur la **fiche client** : boutons **WhatsApp** (prérempli) et **SMS** (prérempli), plus **Copier le message**. Uniquement si le client a donné son accord (règle actuelle : sinon aucun bouton). Sur la fiche client, `{jours}` se calcule depuis `last_purchase_at` ; sans achat, la phrase garde « 0 ».
- **Réglage** : Paramètres → Caisse et paiements → carte « Relance des clients » (qui contient déjà le nombre de jours) : zone de texte, liste des variables, aperçu avec un client fictif, bouton « Rétablir le message par défaut ». Droit `settings.manage` (Super Admin). Journal d'audit à la modification.
- Ouvrir WhatsApp ne note pas l'appel : le bouton « Noter l'appel » reste l'action de suivi.

## 2. Magasin central

**Données.**
- Migration : colonne `stores.kind` (`'shop'` | `'warehouse'`, défaut `'shop'`). Si aucun magasin n'existe, la migration crée **« Magasin central »** (code `MAG`, actif). Le stock existant des boutiques ne bouge pas.
- Plusieurs magasins sont permis (champ « Type » dans la fiche boutique, Super Admin) ; l'écran parle « du magasin » et propose un sélecteur s'il y en a plusieurs.
- `Store` côté écran : `kind: 'shop' | 'warehouse'` (absent = `'shop'`, pour Supabase).

**Règles serveur.**
- **Entrées de marchandise** (`StockController::entry`) : refusées hors magasin — « Les livraisons se réceptionnent au magasin central. » Sans magasin actif : « Créez d'abord le magasin central (Administration → Boutiques). »
- **Ventes, retours, déclarations, rattachement client** : refusés au magasin (« Le magasin central ne fait pas de ventes. »). `SaleService`, `ReturnService`, `DailyReportService`, `CustomerController` (store_id de rattachement).
- **Transferts** : magasin → boutique, boutique → magasin (retour de marchandise) et boutique → boutique restent permis ; même circuit expédition / réception.
- **Ajustements, seuils, corrections d'entrée et de transfert** : permis au magasin comme en boutique.
- **Bilan du soir / rapports de ventes** : le magasin n'apparaît dans aucun tableau de ventes ni de déclarations. Le bilan ajoute une ligne **« Magasin central »** dans la rubrique Stock : valeur du stock du magasin (prix d'achat), ruptures et stocks faibles du magasin, arrivages du jour. Les ruptures du magasin ne comptent pas dans les « ruptures » des boutiques.
- **Alertes** : rupture / stock faible / arrivage au magasin notifient les rôles stock du magasin (règle `Notify` existante par lieu). L'alerte WhatsApp de rupture n'est envoyée que pour les boutiques.
- **Utilisateurs** : on peut rattacher une personne au magasin (typiquement Gestionnaire Stock) ; son périmètre est le magasin. Le magasin n'est jamais proposé pour la caisse.

**Écrans.**
- Nouveau menu **Magasin** (`/warehouse`), groupe Stock, visible avec `inventory.view` et un magasin dans le périmètre. Onglets :
  - **Stock** : produits du magasin, quantité, réservé en transit, disponible, seuil, valeur au prix d'achat ; filtres rupture / alerte ; actions **Réceptionner une livraison**, **Ajustement**, **Expédier vers une boutique**.
  - **Mouvements** : mouvements du magasin (entrées, sorties vers boutiques, retours, ajustements, corrections, sorties et retours distributeurs).
  - **Transferts** : transferts partis du magasin ou arrivés au magasin, avec statut ; réception des retours de boutiques.
  - **Distributeurs** (chantier 3).
- Le choix du lieu dans « Réceptionner une livraison » (partout dans l'application) ne propose que les magasins ; si la liste ne contient aucun magasin (mode Supabase), il propose les boutiques comme aujourd'hui. La règle est garantie par le serveur Laravel. *(choix du concepteur)*
- La caisse, le sélecteur de boutique de la barre du haut pour la vente, les déclarations et les filtres de ventes ne proposent pas le magasin. La page Stock existante continue d'afficher tous les lieux, magasin compris (badge « Magasin »).
- Administration → Boutiques : colonne/badge « Magasin » ; champ Type dans la fiche.

## 3. Distributeurs (dépôt-vente)

**Données.**
- `distributors` : id, name, contact_name, phone, address, `discount_rate` (0 à 90 %, décimal 2), is_active, timestamps.
- `distributor_stock` : distributor_id, warehouse_id, product_id, quantity (≥ 0), `unit_net_price` (prix net convenu, moyenne pondérée), unique (distributor, warehouse, product). Le stock d'un distributeur est rattaché au magasin d'où il est parti : les retours reviennent dans ce magasin. *(choix du concepteur)*
- `distributor_operations` : id, reference (`DST-000001`, compteur `Counter`), distributor_id, warehouse_id (le magasin concerné), `type` (`consign` | `return` | `settlement`), `amount_due` (décimal, part des ventes déclarées), `amount_paid` (décimal), `payment_method` (`cash` | `mobile_money` | null), `payment_provider` (code opérateur, nullable), notes, created_by, created_at.
- `distributor_operation_items` : operation_id, product_id, quantity, `unit_price` (prix de vente du produit au moment de l'opération), `discount_rate` (remise du distributeur au moment de l'opération).
- `stock_movements.type` : nouveaux types `consign_out` (sortie vers distributeur, quantité négative) et `consign_return` (retour d'invendus, positive), référence = `DST-…`.

**Opérations** (toutes dans une transaction, avec audit et notification « info » aux rôles stock du magasin) :
- **Confier** : produits et quantités ; vérifie le disponible du magasin (stock − réservé en transit) ; `StockService::apply(magasin, −q, 'consign_out')` ; `distributor_stock += q`. **Le prix est fixé au dépôt** *(choix du concepteur)* : prix net = prix de vente × (1 − remise du distributeur à ce moment) ; s'il a déjà ce produit en main à un autre prix net, `unit_net_price` devient la moyenne pondérée par les quantités. Un changement ultérieur du prix catalogue ou de la remise ne modifie pas ce qu'il doit pour la marchandise déjà confiée.
- **Retour d'invendus** : quantités ≤ ce que le distributeur a en main ; `apply(magasin, +q, 'consign_return')` ; `distributor_stock −= q`.
- **Versement** : produits vendus déclarés (facultatif, quantités ≤ en main) et montant versé (facultatif, ≥ 0) ; au moins l'un des deux. `amount_due = arrondi_FCFA(Σ q × unit_net_price)` (arrondi au franc sur le total) ; `distributor_stock −= q` (aucun mouvement de stock du magasin : la marchandise était déjà sortie). Mode de paiement requis si montant > 0 (espèces ou un opérateur Mobile Money actif).
- **Solde** = Σ `amount_due` − Σ `amount_paid`. Positif : « doit » ; négatif : « avance ».
- **Valeur en main** : Σ quantité × `unit_net_price` (« à encaisser si tout est vendu »), et au prix d'achat.
- **Qui a reçu l'argent** : la personne connectée (`created_by`), affichée sur l'opération, le reçu et dans le bilan (versements par personne). Pas de déclaration de caisse séparée. *(choix du concepteur)*
- Un distributeur avec des opérations ne se supprime pas : il s'archive (`is_active = false`, plus d'opération possible, reste visible avec le filtre « archivés », solde compris) ; sans opération, il se supprime.
- Une opération enregistrée ne se modifie pas. Le **Super Admin** peut **annuler la dernière opération non annulée** d'un distributeur, et ainsi de suite en remontant : l'inverse est rejoué (stock du magasin et du distributeur, solde), l'opération reste dans l'historique marquée « annulée » (colonnes `cancelled_at`, `cancelled_by`), audit. Une annulation qui rendrait un stock négatif est refusée. Le reçu d'un versement annulé se réimprime avec la mention « ANNULÉ ».

**Droits** (nouveaux, configurables comme les autres) :
- `distributors.view` — « Distributeurs : consulter » : super_admin, stock_manager.
- `distributors.manage` — « Distributeurs : confier, retours et versements » : super_admin, stock_manager.
- La fiche distributeur (créer, modifier, archiver, supprimer) relève de `catalog.settings`, dont le libellé devient « Catégories, fournisseurs et distributeurs : créer, modifier, supprimer ».
- Consulter et opérer exigent aussi que le magasin concerné soit dans le périmètre de la personne (on ne voit que les distributeurs ayant de la marchandise ou des opérations sur ses magasins, et tous ceux sans opération). Le bilan n'affiche les rubriques « Magasin central » et « Distributeurs » que si le périmètre du destinataire comprend un magasin (Super Admin : toujours).

**Écrans.**
- Paramètres → **Catégories, fournisseurs & distributeurs** : troisième carte « Distributeurs » (nom, contact, téléphone, adresse, remise %), mêmes gestes que les fournisseurs.
- Magasin → onglet **Distributeurs** : tableau (distributeur, remise, en main : unités et valeur, doit / avance) ; fiche d'un distributeur avec boutons **Confier**, **Retour d'invendus**, **Versement**, ce qu'il a en main par produit, et l'historique de ses opérations ; **Imprimer le reçu** sur un versement (reçu A4/ticket : distributeur, date, produits déclarés, montant dû, versé, solde restant, signature).
- **Bilan du jour** : rubrique « Distributeurs » — versements du jour (montant, nombre, par mode), ventes déclarées du jour (montant dû), total dû par l'ensemble des distributeurs, valeur confiée en main. Email et Excel inclus ; pas dans le message WhatsApp. Ces montants ne s'ajoutent jamais au chiffre d'affaires des boutiques.

## Mode démo (site de formation)

`demoApi` implémente tout : le jeu de données crée « Magasin central » avec du stock, les arrivages de démonstration y sont faits, et deux distributeurs fictifs avec quelques opérations. La version des données démo augmente pour migrer les navigateurs existants (règle actuelle `mmcg-demo-db`).

## Contraintes

- Laravel 12, tests PHPUnit sur SQLite en mémoire (les changements d'enum suivent le motif `->change()` des migrations 000600 et 000900).
- Frontend React + TS : `DataApi` a trois implémentations (laravel, supabase, demo) ; typecheck, tests Vitest et build doivent passer (CI).
- `frontend/src/lib/permissions.ts` et `backend/app/Support/Permissions.php` restent des copies exactes.
- Textes en français, montants en FCFA sans décimales à l'affichage.
- Hébergement LWS : une seule commande de mise à jour (`php artisan migrate --force`), sans perte de données.

## Laissé au constructeur

Nommage des composants et des routes API, découpage des fichiers, mise en page exacte des onglets et du reçu, ordre des colonnes, texte exact des messages de confirmation non cités ici.
