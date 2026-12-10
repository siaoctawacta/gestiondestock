# Droits ouverts au Super Admin — conception courte

## Intention
Le client : « juste le super [admin] puisse attribuer des rôles et droits aux utilisateurs, donc tous les droits doivent être susceptibles d'être manipulés ou donnés par le super admin ». Aujourd'hui 7 droits sont verrouillés dans l'écran Rôles et droits ; le Super Admin doit pouvoir les donner ou les retirer, à un rôle ou à une personne.

## Décisions du client
- **« Tout sauf Rôles »** : seul « Rôles et droits » (`roles.manage`) reste réservé au Super Admin. Deviennent donnables : `users.manage`, `stores.edit`, `audit`, `settings.manage`. Deviennent retirables : `dashboard`, `products.view`.
- **Option 1 pour « Utilisateurs : créer, modifier, supprimer »** donné à un autre rôle que Super Admin : la personne modifie les comptes existants (nom, prénom, e-mail, téléphone, mot de passe, boutique, alertes WhatsApp), les active, désactive et supprime. Elle **ne crée pas** de compte et **ne change aucun rôle** (créer oblige à choisir un rôle). Elle **ne touche jamais** à un compte Super Admin.

## Approches
Une seule raisonnable : garder le modèle de droits actuel (rôles + ajouts/retraits par personne), réduire la liste réservée à `roles.manage`, vider la liste « toujours accordés », et ajouter les garde-fous ci-dessous côté serveur, démo et écrans. Refaire le modèle (droits fins par action) serait plus long sans rien apporter au besoin.

## Garde-fous (choix du concepteur)
- **Comptes** (pour qui a `users.manage` sans être Super Admin) :
  - création refusée : « Seul le Super Admin crée des comptes » ;
  - changement de rôle refusé : « Seul le Super Admin attribue les rôles » ; les droits par personne restent dans Rôles et droits (Super Admin) ;
  - compte Super Admin : modification, désactivation, suppression refusées : « Seul le Super Admin modifie un compte Super Admin » ;
  - périmètre : seulement les comptes dont la boutique est dans son périmètre (même règle que la liste des utilisateurs) ; boutique choisie dans son périmètre ; « Cet utilisateur est hors de votre périmètre » sinon ;
  - le test WhatsApp suit le même droit (inchangé).
- **Tableau de bord retiré** : la page d'accueil devient la première page permise dans l'ordre du menu ; sans aucune page, un message « Aucune page ne vous est ouverte : contactez le Super Admin ».
- **Notifications et Paramètres personnels** (profil, mot de passe) : toujours visibles, ne dépendent plus du droit Tableau de bord.
- **Catalogue retiré** : seule la page Catalogue disparaît ; la caisse, les stocks et les transferts continuent de lire les produits (le serveur ne contrôle pas `products.view` en lecture, inchangé).
- **Dernier Super Admin** : protections actuelles inchangées.
- Le Super Admin garde toujours tous les droits ; « Rôles et droits » reste son seul domaine réservé.
- Écran Rôles et droits : cadenas uniquement sur « Rôles et droits » ; le texte d'aide est mis à jour. Les droits déjà enregistrés ne changent pas (aucun droit n'est donné automatiquement).
- Mode démo : mêmes règles. Mode Supabase : inchangé (droits non réglables).

## Non-objectifs
- Pas de nouveaux droits fins (création de comptes déléguée, etc.).
- Pas de journal d'audit limité par boutique : qui reçoit « Journal d'audit » voit tout le journal.

## Reste au concepteur du plan
Emplacement exact des contrôles, messages d'erreur ci-dessus, tests serveur (SQLite + MariaDB), tests démo, Playwright (Admin boutique avec `users.manage` : modifie un compte de sa boutique, ne voit pas « Nouvel utilisateur », ne peut pas changer de rôle, ne touche pas au Super Admin ; caissier sans tableau de bord arrive sur la caisse), docs et PDF.
