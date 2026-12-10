# Corriger les entrées et les transferts — conception

## Intention
Le client : « la main au Super Admin [pour] la suppression, modification et ajout des stocks, catalogue et des transferts ». En pratique, les problèmes rencontrés sont **des erreurs de saisie d'entrées de marchandise et de transferts** (mauvaise quantité, mauvais article, mauvaise boutique). Aujourd'hui, une entrée fausse ne se corrige que par un ajustement inverse (deux lignes sans lien), un transfert en route ne se modifie pas, un transfert reçu ne se corrige pas du tout.

## Décision du client
**Corriger en gardant la trace** (choix A parmi : A corriger en gardant la trace, B modifier sur place, C supprimer). La ligne d'origine reste visible, marquée corrigée ; une ligne de correction explique l'écart ; le journal d'audit garde l'avant et l'après. Le client a validé la description (« c'est bon, je valide ») puis les deux précisions (boutique d'arrivée modifiable ; ligne à part dans le bilan) : « oui pour les deux, commence ».

## Objectifs
1. **Corriger une entrée** (mouvement `entry`) : nouvelle quantité, article, boutique, lot, péremption, référence ; raison obligatoire.
2. **Modifier un transfert en route** : articles, quantités (ajout, retrait, changement) et **boutique d'arrivée**, avant réception.
3. **Corriger un transfert reçu** : quantité réellement partie, article par article, et **boutique d'arrivée** ; les boutiques concernées sont ajustées ensemble.
4. **Supprimer un produit créé par erreur**, seulement s'il n'a jamais eu ni mouvement ni vente (sinon : archiver, comme aujourd'hui).

## Comportement
### Entrée corrigée
- Bouton « Corriger » sur une ligne d'entrée (page Mouvements, et liste des arrivages si elle existe à l'écran).
- Formulaire prérempli : article, boutique, quantité, lot (obligatoire, comme à la saisie), péremption, référence ; plus **raison** (obligatoire, 3 à 255 caractères).
- Effet sur le stock : on calcule l'écart par (boutique, article) entre l'ancienne entrée et la nouvelle. Exemple quantité 12 → 21 : +9 sur la même boutique/article. Changement d'article ou de boutique : −ancienne quantité sur l'ancien couple, +nouvelle quantité sur le nouveau.
- Chaque écart non nul devient un mouvement de type **`correction`** (nouveau type), avec la raison, lié à l'entrée corrigée. Les mouvements `correction` portent aussi lot, péremption et référence de la nouvelle saisie.
- L'entrée d'origine est **marquée** : `corrected_at`, `corrected_by`, et elle pointe vers la correction. Elle reste affichée, barrée, avec « corrigée par Prénom Nom le jj/mm hh:mm ». Une entrée déjà corrigée ne se corrige pas une deuxième fois : on corrige la dernière version, c.-à-d. qu'une correction remplace l'entrée comme « saisie en vigueur » (voir Reste au concepteur du plan : la représentation exacte).
- Refus si un retrait rend le stock négatif, en tenant compte des quantités réservées par des transferts en route : « Stock insuffisant pour corriger « Article » : N disponible(s) dans Boutique ».
- Les alertes de stock bas / rupture (et arrivage WhatsApp/email) suivent les mêmes règles qu'un mouvement normal ; une correction ne renvoie pas de message « arrivage ».

### Transfert en route modifié
- Bouton « Modifier » sur un transfert `in_transit`. On change les quantités, ajoute ou retire des articles (au moins un article reste). Raison obligatoire.
- La **boutique d'arrivée** peut changer (différente de celle de départ).
- Contrôle du disponible au départ comme à la création (stock − réservé par les autres transferts en route).
- Aucun mouvement de stock (rien n'a encore bougé) ; le transfert garde sa référence, l'historique des modifications est au journal d'audit et le transfert affiche « modifié ».

### Transfert reçu corrigé
- Bouton « Corriger » sur un transfert `received`. Pour chaque article : quantité réellement partie (0 à …), ajout d'un article oublié possible. Raison obligatoire.
- Écart par article : si moins est parti, on **rend** l'écart à la boutique de départ et on le **retire** à la boutique d'arrivée ; si plus est parti, l'inverse. Deux mouvements `correction` par article modifié, liés au transfert.
- **Boutique d'arrivée changée** : pour chaque article, on retire la quantité reçue de l'ancienne boutique d'arrivée et on ajoute la quantité (éventuellement corrigée) à la nouvelle ; mouvements `correction` sur les trois boutiques si besoin.
- Toutes les quantités peuvent être ramenées à 0 (rien n'est parti).
- Refus si une boutique passerait en stock négatif (même message, boutique nommée).
- Les quantités du transfert sont mises à jour ; le transfert affiche « corrigé par … le … » ; l'avant/après est au journal d'audit.
- Un transfert annulé ne se corrige pas.
- **Mauvaise boutique de départ** (validé par le client) : pas de changement de départ. En route : annuler puis refaire. Reçu : corriger toutes les quantités à 0 puis refaire un transfert ; le nouveau transfert peut indiquer « remplace TR-… » dans sa note (le formulaire de correction propose ce raccourci).

### Produit supprimé
- Bouton « Supprimer » dans la fiche produit, visible seulement si le produit n'a **aucun** mouvement de stock, aucune ligne de vente, aucune ligne de transfert. Sinon le bouton n'apparaît pas et le serveur refuse : « Ce produit a déjà un historique : archivez-le ».
- Suppression réelle (le produit et ses lignes de stock à 0 disparaissent). Journal d'audit.

### Chiffres et documents
- Une correction compte **le jour où elle est faite** (comme les retours) : bilan du jour, tableau de bord, rapports. Bilans, déclarations et exports déjà envoyés ou validés ne changent pas.
- **Bilan du jour** (validé par le client) : ligne à part « Corrections de stock : N (+X / −Y unités) » dans le bilan à l'écran, l'e-mail et le fichier Excel ; pas dans le message WhatsApp (modèle fixé chez Meta). Arrivages et pertes du jour inchangés.
- La page Mouvements montre les mouvements `correction` (libellé « Correction ») et le filtre par type les inclut.

## Droits
- Nouveau droit **`stock.correct`** « Stock : corriger les entrées et transferts », groupe Stock. Par défaut : **Super Admin seul**. Donnable / retirable par le Super Admin (règles du lot « droits ouverts »).
- Celui qui le reçoit sans être Super Admin corrige seulement dans son périmètre de boutiques : l'entrée (ancienne **et** nouvelle boutique) et, pour un transfert, la boutique de départ, l'ancienne **et** la nouvelle boutique d'arrivée doivent être dans son périmètre ; sinon « Cette boutique est hors de votre périmètre ».
- Supprimer un produit : droit existant `products.edit` **et** `stock.correct` (même famille « corriger une erreur ») — choix du concepteur.

## Contraintes
- Laravel 12 + MySQL (LWS) ; migration additive, sans perte, lancée par `php artisan migrate --force`. Le type `correction` s'ajoute à l'enum `stock_movements.type` (comme `return` au lot Retours) ; `down()` la retire.
- Mode démo : mêmes règles, migration de la base démo sans perte (DB_VERSION 12 → 13).
- Mode Supabase : inchangé ; les boutons de correction n'y apparaissent pas.
- Tout est en français ; messages d'erreur exacts ci-dessus.

## Non-objectifs
- Pas de suppression d'une entrée ou d'un transfert (seulement correction).
- Pas de correction des ventes, des retours ni des ajustements (ils ont déjà leurs propres outils).
- Pas de recalcul des bilans / déclarations passés.
- Pas de suivi de stock par lot (le stock reste par boutique et article ; le lot est une information de la ligne).

## Anti-objectifs
- Un stock qui devient négatif ou une quantité réservée « perdue ».
- Une correction sans trace (pas de raison, pas d'auteur, ligne d'origine qui disparaît).
- Un chiffre déjà déclaré qui change après coup.

## Approches
- **A. Corriger en gardant la trace** (retenue par le client) : ligne d'origine marquée, mouvements de correction liés, journal d'audit.
- B. Modifier sur place : liste propre mais les bilans envoyés ne correspondent plus aux mouvements.
- C. Supprimer puis ressaisir : simple mais on perd la trace de l'erreur.

## Reste au concepteur du plan
- Choix du concepteur : un transfert reçu peut être ramené à 0 ; un produit avec du stock > 0 ne se supprime pas ; une entrée se corrige plusieurs fois, en partant de la dernière version corrigée.
- Représentation : colonnes `corrected_at`, `corrected_by`, `correction_of` (sur `stock_movements`) et `corrected_at`, `corrected_by`, `edited_at` (sur `stock_transfers`), ou table dédiée ; comment chaîner une deuxième correction de la même entrée (proposition : la correction devient la saisie en vigueur, et c'est elle qu'on corrige ensuite, via une « entrée en vigueur » calculée).
- Emplacements exacts des boutons, forme des formulaires, libellés.
- Tests serveur (SQLite + MariaDB), démo, Playwright (Laravel et démo), docs et PDF.
