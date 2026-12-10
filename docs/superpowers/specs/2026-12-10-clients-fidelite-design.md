# Clients, fidélité et informations saisies à la caisse — conception

Date : 2026-12-10. Suite du lot « Caisse et paiements » (PR #13).

## Pourquoi

À la caisse, le personnel ne peut rien noter sur le client, et la référence Mobile Money tapée par le caissier est perdue (champ affiché mais jamais envoyé). La direction veut :

- **retrouver les achats d'un client** ;
- **le recontacter** elle-même (appel ou WhatsApp depuis son téléphone) ;
- **le fidéliser** avec des points convertis en réduction ;
- que **le Super Admin règle** ce que le caissier doit saisir et les règles des points, et puisse les changer plus tard.

## Objectifs

1. Un fichier clients, identifié par le téléphone, relié aux ventes.
2. À la caisse : téléphone, nom, référence Mobile Money, chacun réglé par le Super Admin sur **masqué / facultatif / obligatoire**.
3. Des points gagnés sur les achats et utilisés comme réduction, aux valeurs réglées par le Super Admin.
4. Une page Clients : liste, fiche avec l'historique d'achats, appel et WhatsApp en un clic, export Excel.
5. La référence Mobile Money enregistrée sur la vente, et la vente retrouvable par cette référence.

## Non-objectifs

- Aucun message envoyé par l'application (pas de campagne WhatsApp ou SMS).
- Pas de paliers de récompense ni de remises automatiques.
- Pas de retour ni d'annulation de vente : il n'y en a pas dans l'application, donc aucun reversement de points.
- Pas de compte client en ligne.
- Mode Supabase : aucune nouveauté. Les champs restent masqués et la page Clients n'apparaît pas.

## Anti-objectifs (échec même si « ça marche »)

- Des points utilisés en grande quantité sans qu'un responsable l'ait validé.
- Un caissier qui voit l'historique d'achats ou la liste des clients. À la caisse, il ne voit que le nom et le solde de points du client qu'il sert.
- Un client recontacté sans avoir donné son accord (loi togolaise n° 2019-014 sur les données personnelles).
- Des points qui peuvent devenir négatifs, ou être utilisés deux fois (deux caisses en même temps).
- Une caisse ralentie : chercher un client ne doit pas bloquer l'encaissement.

## Approches considérées

- **A. Fichier clients relié aux ventes.** Une fiche corrigée met à jour tout l'historique, et l'accord du client a sa place.
- **B. Nom et téléphone recopiés sur chaque vente.** Plus simple, mais les erreurs ne se corrigent pas, un client peut apparaître en double, et l'accord n'a pas de place stable.
- **C. A + points de fidélité.** ← **choisie par le client.**

Pour l'utilisation des points, trois options ont été présentées : réduction, paliers, ou simple affichage. Le client a choisi la **réduction** (1 point = une valeur en XOF), dont il veut régler les valeurs lui-même.

## Ce qui est décidé

### Le client

- **Identifiant : le téléphone.**
  - Il est enregistré sous forme normalisée : chiffres seuls, indicatif 228 ajouté à un numéro à 8 chiffres. C'est la même règle que `WhatsApp::normalize`.
  - Il est unique.
  - Un numéro invalide est refusé avec le message « Numéro de téléphone invalide ».
- **Nom** : facultatif sur la fiche, de 2 à 100 caractères.
- **Accord pour être recontacté** : une case cochée par le caissier ou le gestionnaire, avec la date de l'accord. Elle peut être retirée.
- **Solde de points** : un entier, jamais négatif.
- **Création** : à la caisse, avec la première vente où le numéro est saisi, ou depuis la page Clients.
- **Pas de suppression.** Le Super Admin peut **effacer les données personnelles** d'un client (droit de la loi 2019-014) :
  - nom vidé, téléphone remplacé par une valeur anonyme unique, accord retiré, points remis à 0 ;
  - ses ventes restent, sans nom ;
  - l'action est inscrite au journal d'audit.

### Les informations saisies à la caisse

Nouvelle section de la page « Caisse et paiements » : **Informations saisies à la caisse**. Chaque information a trois niveaux : masqué, facultatif ou obligatoire.

| Information | Défaut |
|---|---|
| Téléphone du client | facultatif |
| Nom du client | facultatif |
| Référence Mobile Money | facultatif |

Règles de cohérence (refus 422 sinon) :
- le nom ne peut pas être plus exigé que le téléphone : nom obligatoire ⇒ téléphone obligatoire ; téléphone masqué ⇒ nom masqué ;
- fidélité activée ⇒ téléphone non masqué.

Le **serveur applique les niveaux** : une vente sans une information obligatoire est refusée (« Téléphone du client obligatoire », « Référence Mobile Money obligatoire »…). La référence ne se demande que pour un paiement Mobile Money.

**Référence Mobile Money** : 4 à 40 caractères (lettres, chiffres, tirets, points). Elle est enregistrée sur le paiement.
- Une référence déjà utilisée **pour le même opérateur** est refusée : « Référence déjà utilisée sur le ticket TK-… ». C'est une protection contre la double saisie et la fraude.

### À la caisse

- Au-dessus du total, un bloc **Client** contient :
  - le champ téléphone. Après la saisie d'un numéro valide, l'application cherche le client. S'il existe, son nom et son solde de points s'affichent. Sinon, le champ nom apparaît (selon son niveau) ;
  - la case « Accepte d'être recontacté ».
- La recherche se fait au fil de la saisie, en arrière-plan. Si elle échoue (réseau), on peut quand même encaisser : le serveur crée ou retrouve le client à l'enregistrement de la vente.
- Utiliser des points : bouton **Utiliser des points**. Le caissier indique le nombre de points ; la réduction en XOF s'affiche.
- La référence Mobile Money se saisit dans la fenêtre d'encaissement, comme aujourd'hui, mais elle est désormais envoyée.

### Les points

Réglages, dans la section **Fidélité** de « Caisse et paiements » :

| Réglage | Défaut |
|---|---|
| Programme actif | non (le Super Admin l'active) |
| Montant pour gagner 1 point | 1 000 XOF |
| Valeur d'un point | 10 XOF |
| Minimum de points pour les utiliser | 100 |
| Validation d'un responsable au-delà de | 500 points (0 = toujours, vide = jamais) |

- **Gain**
  - Points gagnés = partie entière de (montant réellement payé ÷ montant pour 1 point).
  - Le montant réellement payé s'entend après la remise et après la réduction par points.
  - Les points sont crédités à la vente, seulement si le programme est actif et que la vente a un client.
- **Utilisation**
  - Le client doit avoir au moins le minimum ; il ne peut pas utiliser plus que son solde.
  - Réduction = points × valeur d'un point. Elle ne peut pas dépasser le total après remise : le serveur refuse au-delà.
  - La réduction par points **n'est pas une remise**. Elle ne compte ni pour le seuil de validation superviseur ni pour la remise maximale. Elle apparaît sur sa propre ligne (ticket, historique, rapports).
- **Garde-fou** (choisi par le client)
  - Au-delà du seuil de points réglé par le Super Admin, l'utilisation doit être validée par un responsable qui a le droit « Autoriser les remises au-delà du seuil » (`discount.approve`).
  - Même fenêtre et même principe que pour la remise : le responsable saisit lui-même ses identifiants.
  - Une seule validation couvre la vente, même si la remise et les points dépassent chacun leur seuil.
  - Le serveur refuse sans validation : « Plus de N points : validation d'un responsable requise ».
  - Si le caissier a lui-même `discount.approve`, il n'a pas besoin de validation, comme pour la remise.
  - Chaque utilisation au-delà du seuil est inscrite au journal d'audit, avec le caissier, le responsable et le client.
- **Calcul du serveur**
  - Total à payer = sous-total − remise − réduction par points.
  - La TVA est calculée sur ce montant, comme pour une remise.
- **Concurrence** : la ligne du client est verrouillée pendant la vente. Le solde est relu et contrôlé dans la transaction.
- **Changement des réglages** : il ne touche pas les points déjà acquis. Une nouvelle valeur du point s'applique aux utilisations suivantes.
- **Désactivation du programme** : les soldes sont conservés mais ne peuvent ni augmenter ni être utilisés.
- **Historique des points** (table dédiée) : gain, utilisation, ajustement manuel. Chaque ligne a sa vente, son auteur, sa date et son motif.
- **Ajustement manuel** : par le Super Admin, depuis la fiche client, avec un motif obligatoire (ex. geste commercial, correction). Le solde ne devient jamais négatif. L'ajustement est inscrit au journal d'audit.

### La page Clients

Menu **Ventes → Clients**.

- **Liste**
  - Colonnes : nom, téléphone, accord, nombre d'achats, total dépensé, dernier achat, points.
  - Recherche par nom ou numéro.
  - Filtres : « accepte d'être recontacté » ; boutique où le client a acheté.
- **Fiche**
  - Coordonnées, accord, solde et historique des points.
  - Liste de ses tickets, avec réimpression.
  - Boutons **Appeler** (`tel:`) et **WhatsApp** (`https://wa.me/<numéro>`). Ces boutons ne s'affichent que si le client a donné son accord.
- **Export Excel** : de la liste filtrée.

### Droits

Nouveaux droits, réglables dans « Rôles et droits » :

| Droit | Défaut | Contenu |
|---|---|---|
| `customers.view` « Clients : consulter » | Super Admin, Admin Boutique, Responsable Boutique, Chef de Pôle | liste, fiche, export |
| `customers.edit` « Clients : modifier » | Super Admin, Admin Boutique | corriger le nom ou le téléphone, l'accord |

- Ajustement de points et effacement des données : réservés au Super Admin (`settings.manage`).
- **Périmètre** : la liste montre les clients ayant acheté dans au moins une boutique du périmètre de la personne, et l'historique ne montre que ces boutiques. Le Super Admin et le Gestionnaire Stock voient tout le réseau.
- **Caissier** : il n'a aucun de ces droits. La recherche de la caisse (droit `pos`) ne renvoie que le nom, le solde de points et l'accord du numéro saisi.

### Ventes, ticket, rapports

- **Historique des ventes**
  - Nouvelle colonne Client.
  - La recherche couvre aussi le téléphone du client et la référence Mobile Money.
  - Le détail affiche le client, la référence et la réduction par points.
- **Ticket**
  - « Client : <nom> » et téléphone masqué (ex. 90 •• •• 12).
  - Ligne « Points utilisés (−X XOF) ».
  - « Points gagnés : N — solde : M ».
  - Référence Mobile Money.
- **Rapports et bilan du jour** : la réduction par points est comptée à part de la remise.

### Données

- `customers` : id uuid, phone (unique, 20), name (nullable, 100), contact_consent, consent_at, points (entier ≥ 0), created_store_id, created_by, timestamps, erased_at.
- `customer_points` : id, customer_id, sale_id (nullable), delta (signé), balance_after, reason (`earn`, `redeem`, `adjust`), note, user_id, created_at.
- `sales` : customer_id (nullable), points_used, points_discount (XOF), points_earned.
- `payments` : reference (nullable, 40).
  - Index (provider, reference) pour le contrôle des doublons. Le refus est fait par l'application, pas par une contrainte unique : les anciennes lignes sont nulles.
- Nouvelles clés de `settings` :
  - `fields.customer_phone`, `fields.customer_name`, `fields.mobile_money_reference` ;
  - `loyalty.enabled`, `loyalty.xof_per_point`, `loyalty.point_value`, `loyalty.min_redeem`, `loyalty.supervisor_points` (500, `null` = jamais).
- `GET /api/sales-settings` les renvoie aussi.

### API (Laravel)

- `GET /customers` : liste avec agrégats, filtres `q`, `consent`, `store_id`.
- `GET /customers/{id}` : fiche, ventes et historique des points.
- `GET /customers/lookup?phone=` : droit `pos`, réponse réduite.
- `POST /customers`, `PUT /customers/{id}` : `customers.edit`.
- `POST /customers/{id}/points` : ajustement, motif obligatoire.
- `POST /customers/{id}/erase` : effacement des données.
- `POST /sales` accepte en plus :
  - `customer` : { phone, name?, contact_consent? } ;
  - `points_used` ;
  - `payments.*.reference`.
- `PUT /sales-settings` accepte les nouveaux réglages, avec les règles de cohérence ci-dessus.

### Mode démo

Il fait tout, comme pour le lot précédent, avec des clients fictifs dans la graine de démonstration (quelques clients ayant des achats et des points).

### Documentation

- Guide utilisateur : caisse (client, points, référence), page Clients, réglages.
- Guide technique : tables, API, règles.
- Formation : exercice caissier et exercice Super Admin.
- Dossier de livraison : cas de recette, limites (pas de reversement de points faute de retours ; recontact manuel).

## Décisions prises après relecture (appels du concepteur, à vérifier par le client)

- **Client déjà connu, saisi à la caisse**
  - La caisse peut **donner** l'accord, jamais le retirer : une case laissée vide ne change rien.
  - Un nom tapé à la caisse ne fait que **compléter** un nom vide ; il ne remplace jamais un nom existant. La correction passe par la page Clients (`customers.edit`).
- **Historique des ventes pour qui n'a pas `customers.view`** (caissier)
  - Il voit le nom du client et le téléphone masqué sur ses propres tickets, et rien de plus.
  - La recherche par téléphone du client ne lui est pas proposée ; la recherche par référence Mobile Money reste possible.
  - Le serveur masque le téléphone dans la réponse pour ces comptes.
- **Périmètre des clients**
  - Un client est visible s'il a acheté dans une boutique du périmètre de la personne, **ou s'il a été créé dans l'une d'elles** (`created_store_id`).
  - `customers.edit` ne modifie qu'un client visible.
  - Un numéro déjà enregistré est refusé : « Ce numéro appartient déjà à un client ». Le message ne dit rien d'autre sur ce client.
- **Total ramené à 0 par les points**
  - C'est autorisé. La vente est enregistrée sans ligne de paiement, et la caisse affiche « Valider (réglé en points) » au lieu de la fenêtre d'encaissement.
  - Le contrôle « montant réglé = total » vaut toujours (0 = 0).
- **Référence Mobile Money**
  - Elle est comparée sans espaces et sans distinction de majuscules, sur tout le réseau et sans limite de durée, pour le même opérateur.

## Laissé au constructeur

- La mise en page exacte du bloc Client de la caisse et de la page Clients. Elles suivent le style existant, et restent lisibles à 390 px.
- Le délai de la recherche au fil de la saisie.
- La pagination de la liste des clients.
- Le nom des composants.
