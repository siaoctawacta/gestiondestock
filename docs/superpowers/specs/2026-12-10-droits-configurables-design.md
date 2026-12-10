# Droits configurables par rôle et par personne — conception

Date : 10 décembre 2026 · Statut : en attente de validation

## Intention

Aujourd'hui, ce que chaque rôle peut faire (22 droits) est figé dans le code, à l'identique dans
`backend/app/Support/Permissions.php` et `frontend/src/lib/permissions.ts`, et chaque compte a un seul rôle.

Le Super Admin veut décider lui-même :

1. **par rôle** : ce que tous les Caissiers, tous les Chefs de Pôle… peuvent ou ne peuvent pas faire ;
2. **par personne** : donner ou retirer des droits à quelques personnes précises, par exemple un caissier qui peut aussi
   consulter le stock et saisir les entrées de marchandise (combinaison Caissier + Gestionnaire Stock).

L'entreprise passe en production sur LWS (Laravel + MySQL) : c'est la cible. Le mode démo suit à l'identique pour le site de
formation.

## Objectifs

- Écran **Rôles et droits** (Super Admin) : tableau droits × rôles à cocher, avec retour aux valeurs par défaut.
- **Droits individuels** dans la fiche d'un utilisateur : droits hérités du rôle affichés, ajout ou retrait droit par droit,
  raccourci « Ajouter les droits d'un rôle ».
- L'API applique les droits effectifs à chaque requête ; l'application masque menus, pages et boutons en conséquence.
- « Mes habilitations » (Paramètres) affiche les droits effectifs et leur origine (rôle, ajouté, retiré).
- Toute modification de droits est inscrite au journal d'audit.

## Non-objectifs

- Pas de nouveaux droits plus fins que les 23 existants (pas de « voir les prix d'achat », etc.).
- Pas de rôles personnalisés (créer un 7ᵉ rôle) ni de second rôle par personne.
- Le périmètre de boutiques ne change pas : il reste fixé par la boutique principale + boutiques supplémentaires de la fiche
  (et « tout le réseau » pour Super Admin et Gestionnaire Stock, selon le rôle).
- Le tableau de bord, les notifications ciblées par rôle et le filtre « un caissier ne voit que ses ventes » restent liés au
  **rôle** de la personne, pas à ses droits individuels.
- La variante `backend-supabase` n'est pas mise à jour (elle garde la matrice fixe).

## Anti-objectifs (échec même si « ça marche »)

- Un Super Admin qui se retire l'accès à l'écran des droits ou aux comptes : impossible.
- Un droit accordé dans l'interface mais refusé par l'API (ou l'inverse) : l'API est la référence, l'interface suit.
- Une personne qui obtient l'accès à une boutique hors de sa fiche grâce à un droit individuel.

## Approches envisagées

| Approche | Pour | Contre | Décision |
|---|---|---|---|
| **A. Tableau par rôle + droits individuels (ajout / retrait)** | Couvre « autoriser / ne pas autoriser » au cas par cas ; combinaison de rôles en un clic | Un écran et un modèle de données de plus | **Retenue** par le client |
| B. Tableau par rôle + rôle secondaire | Simple à comprendre | Impossible de retirer un droit à une seule personne ; ambiguïté de périmètre (caissier + gestionnaire stock = tout le réseau ?) | Écartée |
| C. Droits individuels seulement | Le plus fin | Le client veut aussi régler un rôle entier | Écartée |

## Règles de calcul

```
droits effectifs(u) =
  si u.role = super_admin : tous les droits
  sinon : (droits du rôle ∪ droits ajoutés à u) − droits retirés à u − droits réservés
```

- **Droits réservés au Super Admin** (non cochables pour un autre rôle ni accordables à une personne) :
  `users.manage`, `stores.edit`, `audit`, et le nouveau droit `roles.manage` (écran Rôles et droits + droits individuels).
- La colonne Super Admin du tableau est toujours entièrement cochée et non modifiable.
- Un droit à la fois ajouté et retiré n'est pas possible : une personne a, pour chaque droit, l'état
  « hérité » (par défaut), « ajouté » ou « retiré ».
- Valeurs par défaut = la matrice actuelle du code. « Rétablir les valeurs par défaut » remet un rôle (ou tous) à cette matrice.
- Une personne ne stocke que ses **différences** avec son rôle : « ajouté » seulement pour un droit que le rôle n'a pas,
  « retiré » seulement pour un droit que le rôle a. « Ajouter les droits d'un rôle » n'ajoute que les droits manquants.
  Ainsi une modification ultérieure du tableau par rôle s'applique aussi à cette personne pour les droits hérités.
  *(choix du concepteur)*
- **Changement de rôle** d'une personne qui a des droits individuels : la fiche affiche « Ce compte a N droits
  personnalisés » avec une case **Conserver les droits individuels** (décochée par défaut) ; sans elle, ils sont effacés
  et l'effacement est inscrit au journal d'audit. Passage en Super Admin : toujours effacés. *(choix du concepteur)*
- `dashboard` et `products.view` restent accordés à tous les rôles (non décochables) : sans eux l'application n'a plus de page
  d'accueil ni de catalogue en lecture pour la caisse.

## Droits de consultation appliqués par l'API

Aujourd'hui certaines lectures ne sont filtrées que par boutique. Elles seront contrôlées ainsi *(choix du concepteur)* :

| Lecture | Autorisée si |
|---|---|
| `GET /inventory` | `inventory.view` **ou** `pos` (la caisse a besoin des quantités disponibles) |
| `GET /movements` | `inventory.view` |
| `GET /products`, `/categories`, `/suppliers` | toujours (`products.view` non décochable) |
| `GET /stores` | toujours (sélecteur de boutique, tickets) ; `stores.view` ne garde que l'écran Boutiques |
| `GET /sales` | `sales.view` (inchangé) |
| Rapports, Bilan du jour | `analytics` côté écran ; les données viennent des lectures ci-dessus |

## Données (MySQL)

Nouvelle migration (sans toucher aux tables existantes) :

- `role_permissions` : `role_id` (FK roles), `permission` (varchar 40), clé primaire (role_id, permission). Remplie par
  la migration avec la matrice par défaut. Absente pour `super_admin` (toujours tout).
- `user_permissions` : `user_id` (FK users, cascade), `permission`, `granted` (booléen : 1 = ajouté, 0 = retiré),
  clé primaire (user_id, permission).

La migration s'exécute avec `php artisan migrate --force` lors de la mise à jour (aucune perte de données).

## API (Laravel)

- `Permissions::can($user, $perm)` lit les droits effectifs (mis en cache pour la requête ; le cache applicatif est vidé
  à chaque modification de droits). La matrice du code devient `Permissions::DEFAULTS` (valeurs par défaut + liste des droits).
- `GET /api/auth/me` et la liste des utilisateurs renvoient en plus `permissions` (droits effectifs) et, pour le Super Admin,
  `permission_overrides` (`{perm: true|false}`).
- `GET /api/permissions` (`roles.manage`) : catalogue des droits (clé, libellé, groupe, réservé ou non), matrice actuelle
  par rôle, matrice par défaut.
- `PUT /api/roles/{role}/permissions` (`roles.manage`) : liste complète des droits du rôle ; refuse `super_admin`, les droits
  réservés et le retrait de `dashboard` / `products.view` (422 en français).
- `POST /api/roles/{role}/permissions/reset` (`roles.manage`) : valeurs par défaut.
- `PUT /api/users/{id}/permissions` (`roles.manage`) : `{perm: true|false}` ; refuse un Super Admin cible et les droits réservés.
- Audit : « Droits du rôle Caissier : + Stock : consulter, − Remises » ; « Droits de Awa K. : + Stock : entrées ».

## Application (React)

- `can(user, perm)` : utilise `user.permissions` quand il est fourni par l'API, sinon la matrice par défaut (mode Supabase).
  Les appels actuels `can(role, …)` passent à `can(user, …)`.
- Nouvelle page **Administration → Rôles et droits** (`/roles`, droit `roles.manage`) : tableau groupé
  (Ventes, Stock, Transferts, Déclarations, Pilotage, Administration), une colonne par rôle, cases à cocher, cases grisées
  pour les droits réservés et la colonne Super Admin, bouton Enregistrer par rôle, « Rétablir les valeurs par défaut ».
  Sur téléphone : un rôle à la fois (sélecteur) au lieu du tableau.
- **Fiche utilisateur** (Super Admin) : section « Droits individuels » — liste des droits avec état hérité / ajouté / retiré
  (trois positions), libellé de l'origine, menu « Ajouter les droits d'un rôle ».
- **Liste des utilisateurs** : pastille « droits personnalisés » sur les comptes qui ont des ajouts ou retraits.
- **Mes habilitations** : droits effectifs avec origine.
- Les droits d'un utilisateur connecté sont relus à chaque chargement de page et toutes les 5 minutes (requête `me`) ;
  l'API les applique immédiatement.

## Mode démo

Même modèle dans localStorage (tables `role_permissions` et `user_permissions` simulées), version de données 7 → 8.

## Tests

- API : droits par défaut inchangés (tests existants verts) ; ajout d'un droit à un caissier → accès à `/inventory` et aux
  entrées de stock dans sa boutique, refus hors de sa boutique ; retrait d'un droit → 403 ; décocher pour un rôle → 403 ;
  droits réservés et Super Admin non modifiables ; seul le Super Admin modifie ; audit écrit.
- Application : `can` avec droits effectifs ; mode démo identique ; écran Rôles et droits (rendu, enregistrement).

## Documentation

Guide d'utilisation (Administration : Rôles et droits, droits individuels), Guide technique (migration, nouvelles routes,
tables), Support de formation (module M7), cahier de recette (nouveaux cas), PDF régénérés.

## Laissé au constructeur

Présentation exacte des écrans dans le style existant ; libellés des groupes ; noms internes ; découpage des composants.
