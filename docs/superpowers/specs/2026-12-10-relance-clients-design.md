# Meilleurs clients et relance des clients qui ne reviennent plus — conception

Date : 2026-12-10. Statut : validée par le client.

## Intention

Le client (MM Cosmétiques) veut savoir **qui sont ses meilleurs clients** et **qui ne revient plus**, puis **appeler ces derniers** et garder une trace de qui a été appelé. Aujourd'hui, aucune vue d'ensemble n'existe : la page Clients liste les clients (achats, total dépensé, dernier achat, points), sans classement ni repérage des départs, et le recontact se fait à la main, sans trace.

Qui fait quoi (décidé par le client) :
- **Les responsables appellent**, chacun les clients de **sa boutique**.
- Le Super Admin voit l'ensemble ; l'Admin boutique voit ses boutiques (son périmètre actuel).
- Un client est rattaché à **la boutique de son dernier achat** (toutes boutiques confondues) : un seul responsable l'appelle, jamais deux.

Ce qu'on veut voir réussir : chaque responsable ouvre sa liste, appelle, note le résultat en un clic ; on ne rappelle pas deux fois la même personne par erreur ; on voit combien de clients appelés sont revenus acheter.

## Objectifs

1. Onglet **« Meilleurs clients »** : classement des clients par montant dépensé net des retours sur une période.
2. Onglet **« À rappeler »** : clients qui ne reviennent plus, qui ont accepté d'être recontactés, rattachés à la boutique de l'utilisateur.
3. **Noter un appel** (résultat + note) depuis la liste ou la fiche ; historique des appels dans la fiche client.
4. Mesurer les **clients revenus après un appel**.
5. Carte **« N clients à rappeler »** au tableau de bord du responsable (et de l'admin), qui mène à l'onglet.

## Hors périmètre

- Envoi automatique de SMS / WhatsApp aux clients (le WhatsApp existant reste réservé aux alertes internes).
- Notification quotidienne « nouveaux clients à rappeler » (approche C, ajoutable plus tard sans rien défaire).
- Segmentation marketing, campagnes, promotions ciblées.
- Mode Supabase (ancien backend) : les onglets lisent ce qui existe, l'enregistrement d'un appel y est refusé avec un message clair, comme pour les retours.

## À éviter absolument

- Appeler un client qui **n'a pas donné son accord** ou qui a dit **ne plus vouloir être appelé** : il ne doit jamais apparaître dans « À rappeler ».
- Un même client dans la liste de **deux responsables**.
- Montrer à un responsable le téléphone d'un client sans en avoir le droit, ou des clients d'une autre boutique.
- Ralentir la page Clients au point qu'elle devienne inutilisable sur l'hébergement LWS (mutualisé).

## Approches considérées

- **A. Deux onglets de plus dans la page Clients** (`Tous | Meilleurs clients | À rappeler (N)`) + carte au tableau de bord. Réutilise périmètre, recherche, export, fiche client. Page un peu plus chargée. **Choisie par le client.**
- B. Une page « Relances » séparée dans le menu, meilleurs clients dans Rapports : plus centrée sur l'appel, mais une page de plus et la fiche client éclatée.
- C. A + notification quotidienne : reportée (voir hors périmètre).

## Définitions

### Boutique de rattachement
La boutique de la **dernière vente comptée** du client (statut `completed` ou `refunded`, toutes boutiques confondues). Un client sans vente n'est rattaché à aucune boutique et n'apparaît dans aucune des deux vues.

### Meilleurs clients
- Montant = somme des totaux de ses ventes comptées **dans la période**, **moins** les retours remboursés sur ces ventes (même règle que « Total dépensé » aujourd'hui).
- Période : par défaut **les 12 derniers mois** ; choix 3 mois / 6 mois / 12 mois / tout.
- Pour chaque client : rang, nom, téléphone (selon le droit), nombre d'achats sur la période, montant, panier moyen, dernier achat, boutique de rattachement, points.
- Périmètre : pour tous les rôles, les clients **rattachés** à une boutique du périmètre de l'utilisateur (Super Admin : toutes). Le filtre boutique (si l'utilisateur a plusieurs boutiques) garde les clients **rattachés** à cette boutique (choix du concepteur, cohérent avec « À rappeler »). Le montant compte toutes les ventes du client dans le périmètre de l'utilisateur.
- On affiche les 100 premiers ; l'export contient le classement entier.
- Clients effacés (données personnelles effacées) exclus.

### Clients qui ne reviennent plus (« À rappeler »)
Un client est **à rappeler** si toutes ces conditions sont vraies :
1. il a **au moins 2 achats comptés** (toutes boutiques) ;
2. son **dernier achat date de plus de N jours** (N = « délai avant relance », **60 jours** par défaut, réglable dans Réglages des ventes, entre 15 et 365) ;
3. il **accepte d'être recontacté** (`contact_consent = true`) et n'est pas effacé ;
4. il n'est **pas en pause** après un appel (voir ci-dessous).

Les clients qui remplissent 1 et 2 **sans accord** ne sont pas listés : ils sont seulement **comptés** (« dont N sans accord, non appelables ») pour mesurer la perte.

Ordre de la liste (choix du concepteur) :
1. « À rappeler » dont la date « rappeler le » est atteinte ou absente ;
2. « Pas de réponse » ;
3. tous les autres : jamais appelés, et clients dont la pause de 30 jours après « Joint » est finie sans nouvel achat.

À l'intérieur de chaque groupe, par montant dépensé décroissant (on appelle d'abord les clients qui comptent le plus).

## Noter un appel

Un appel enregistre : client, date et heure, auteur, boutique (celle de rattachement au moment de l'appel), **résultat**, note libre (facultative, 255 caractères).

Résultats et effet :
| Résultat | Effet sur la liste |
|---|---|
| Joint | Le client sort de « À rappeler » pendant **30 jours** (pause). |
| Pas de réponse | Il reste dans la liste, en tête. |
| À rappeler | Il reste dans la liste, en tête. Facultatif : une date « rappeler le » ; avant cette date il est en pause. |
| Ne souhaite plus être appelé | L'accord de recontact passe à **non** et un **refus** est enregistré (date et auteur) ; il sort de la liste (voir « Refus d'être appelé »). |

### Refus d'être appelé (choix (a) du client)

- Le refus est **définitif dans l'application** : `customers.do_not_call_at` et `do_not_call_by` sont renseignés.
- En caisse, quand le numéro d'un client qui a refusé est saisi, la case « Accepte d'être recontacté » est **décochée et bloquée**, avec le message « Ce client a demandé à ne plus être appelé ». Le serveur ignore de toute façon une demande d'accord sur une vente pour ce client.
- Seul un utilisateur avec **« Clients : modifier »** peut **lever le refus** depuis la fiche du client (bouton « Lever le refus », qui remet l'accord à oui) ; c'est noté au journal d'audit.
- La modification de la fiche (« Clients : modifier ») ne peut pas recocher l'accord tant que le refus n'est pas levé.

Un nouvel achat du client **efface la pause** : il n'est plus « à rappeler » puisqu'il est revenu, et le compteur repart de ce nouvel achat.

Droit : nouveau droit **`customers.contact` — « Clients : appeler »**, par défaut Super Admin, Admin boutique, Responsable. Le Chef de pôle voit les deux onglets sans pouvoir noter d'appel. Le Super Admin peut l'ajuster dans Rôles et droits. Noter un appel exige aussi que le client soit rattaché à une boutique du périmètre de l'utilisateur.

Accès (choix du concepteur) : la page Clients, ses onglets, la fiche et la carte du tableau de bord exigent **« Clients : consulter »**, comme aujourd'hui ; « Clients : appeler » s'ajoute pour noter un appel. Un utilisateur qui n'aurait que « Clients : appeler » ne voit pas la page (l'écran Rôles et droits le signale par un libellé « nécessite Clients : consulter »). Le téléphone est affiché en entier dans la page Clients, comme aujourd'hui.

Deux appelants pour un même client (choix du concepteur) : un Admin boutique et le Responsable d'une même boutique peuvent tous deux noter un appel. On ne l'interdit pas : la liste montre le dernier appel (résultat, date, auteur) et un client joint passe en pause, donc il ne sera pas rappelé par erreur. La règle « un seul responsable » est tenue par le rattachement à une seule boutique.

Audit : chaque appel est inscrit au journal (`CUSTOMER_CONTACT`), le retrait d'accord aussi.

## Mesurer l'effet des appels

Définitions exactes (choix du concepteur) :
- On regarde les **appels passés dans les 30 derniers jours**, dont la **boutique enregistrée sur l'appel** est dans le périmètre de l'utilisateur (filtre boutique possible).
- **Appels passés** : leur nombre. **Clients joints** : clients distincts avec au moins un appel « Joint » parmi eux.
- **Clients revenus** : clients distincts ayant un achat compté (toutes boutiques) **après** un de ces appels « Joint » ou « À rappeler » et **au plus 30 jours après** lui.
- **Montant** : total net des retours de ces achats, du premier appel concerné jusqu'à 30 jours après lui.

En haut de l'onglet « À rappeler » : appels passés, clients joints, clients revenus et leur montant ; clients à rappeler (appelables) et clients perdus sans accord.

## Écrans

### Page Clients
```
Clients                                             [Exporter ▾]
[ Tous | Meilleurs clients | À rappeler (12) ]
```
- **Tous** : la liste actuelle, inchangée.
- **Meilleurs clients** : sélecteur de période, filtre boutique (admins), tableau classé ; clic → fiche client.
- **À rappeler** : bandeau de chiffres (ci-dessus), liste ; chaque ligne a le téléphone cliquable (`tel:` sur mobile), le dernier achat (« il y a 74 jours »), le montant dépensé, le dernier appel (résultat, date, auteur) et un bouton **« Noter l'appel »** qui ouvre une petite fenêtre (résultat, date « rappeler le » si « À rappeler », note).
- Le compteur `(12)` de l'onglet est le nombre de clients appelables du périmètre.
- Tout reste lisible à 390 px de large sans défilement horizontal.

### Fiche client
Nouvelle section **« Appels »** : historique (date, auteur, boutique, résultat, note), et bouton « Noter l'appel » si le client est rattaché au périmètre de l'utilisateur et que celui-ci a le droit.

### Tableau de bord
Responsable (et Admin boutique / Super Admin) : carte **« N clients à rappeler »** (cliquable vers l'onglet), affichée seulement si l'utilisateur a « Clients : consulter ».

### Réglages des ventes
Dans la section Clients et fidélité : **« Délai avant relance (jours) »**, 60 par défaut, de 15 à 365.

## Données et serveur (Laravel)

- Nouvelle table `customer_contacts` : id, customer_id, store_id, user_id, result (`reached`, `no_answer`, `call_back`, `do_not_call`), call_back_on (date, null), note, created_at ; index (customer_id, created_at), (store_id, created_at).
- Réglage `customers.inactive_days` (60) dans `sales_settings`.
- Droit `customers.contact` (rôles par défaut ci-dessus) inséré par migration.
- Routes :
  - `GET /customers/top?period=12m&store_id=` ;
  - `GET /customers/to-call?store_id=` (liste + chiffres) ;
  - `POST /customers/{id}/contacts` ;
  - `GET /customers/{id}` renvoie aussi `contacts[]`.
- Calcul côté serveur en requêtes groupées (une requête pour le dernier achat par client, une pour les montants, une pour le dernier appel), pas une requête par client.
- Mode démo (frontend, localStorage) : mêmes règles, mêmes messages ; données de démonstration avec quelques clients inactifs et quelques appels.

## Ce qui est laissé au constructeur

- Le découpage exact des requêtes SQL et des composants.
- Les libellés courts des badges de résultat, tant qu'ils restent ceux du tableau ci-dessus.
- Le format de l'export (mêmes colonnes que l'écran).
