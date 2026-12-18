# MM Cosmétiques — Stock Pro

ERP SaaS de gestion de stock, caisse POS multi-boutiques et business intelligence pour les boutiques MM Cosmétiques.

**Stack** : React 18 · TypeScript strict · Tailwind CSS · composants Shadcn UI (Radix) · Zustand · TanStack Query · API **Laravel 12** (PHP 8.2+) · **MySQL / MariaDB**.

## Organisation du dépôt

| Dossier | Contenu | Détails |
|---|---|---|
| [`frontend/`](frontend/) | Application React (interface, mode démo, exports) | [frontend/README.md](frontend/README.md) |
| [`backend/`](backend/) | **API Laravel + MySQL** : backend de production (hébergement LWS) | [backend/README.md](backend/README.md) |
| [`backend-supabase/`](backend-supabase/) | Variante Supabase du backend (PostgreSQL, RLS), conservée comme alternative | [backend-supabase/README.md](backend-supabase/README.md) |
| [`scripts/build-lws.sh`](scripts/build-lws.sh) | Fabrique `mm-stockpro.zip`, l'archive à téléverser sur LWS | voir le guide ci-dessous |
| [`scripts/build-formation.sh`](scripts/build-formation.sh) | Fabrique `mm-stockpro-formation.zip`, le site de formation (mode démo) | [Site de formation](#site-de-formation) |
| [`docs/`](docs/) | Documents livrés avec l'application (PDF) et leurs sources | [docs/README.md](docs/README.md) |

Mise en ligne : [Déploiement sur LWS (Laravel + MySQL)](#déploiement-sur-lws-laravel--mysql).

Documents livrés avec l'application (PDF, sources dans [`docs/`](docs/)) :

| Document | Public |
|---|---|
| [Guide technique](docs/MM-Cosmetiques-Stock-Pro_Guide-technique.pdf) | Responsable technique, prestataire |
| [Mise en ligne sur LWS, pas à pas](docs/MM-Cosmetiques-Stock-Pro_Mise-en-ligne-LWS.pdf) | Personne qui installe l’application sur LWS (14 étapes à cocher) |
| [Guide d'utilisation](docs/MM-Cosmetiques-Stock-Pro_Guide-utilisateur.pdf) | Toutes les équipes des boutiques |
| [Support de formation des utilisateurs](docs/MM-Cosmetiques-Stock-Pro_Support-de-formation.pdf) | Formateurs et participants |
| [Dossier de livraison et de recette](docs/MM-Cosmetiques-Stock-Pro_Dossier-de-livraison.pdf) | Direction, responsable technique |

Le frontend choisit son backend au moment du build : `VITE_API_URL` → API Laravel (`frontend/src/data/laravelApi.ts`) ; sinon `VITE_SUPABASE_URL` → Supabase ; sinon mode démo dans le navigateur.

## Démarrage rapide (mode démo)

```bash
cd frontend
npm install
npm run dev
```

(Depuis la racine, `npm run setup` puis `npm run dev` font la même chose.)

Sans variable de backend, l'application démarre en **mode démo** : les données (les 2 boutiques Agbalépédo et Cacaveli, 30 produits, 60 jours de ventes) sont générées localement dans le navigateur et les règles RLS sont émulées côté client. L'écran de connexion propose un accès rapide pour chacun des 6 rôles (mot de passe commun `demo1234`).

| Rôle | Email démo |
|---|---|
| Super Admin | admin@mmcg.tg |
| Admin Boutique | admin.boutique@mmcg.tg |
| Responsable Boutique | resp.agbalepedo@mmcg.tg |
| Chef de Pôle | pole@mmcg.tg |
| Caissier | caisse.agbalepedo@mmcg.tg |
| Gestionnaire Stock | stock@mmcg.tg |

Les données démo se réinitialisent depuis **Paramètres → Données de démonstration**.

## Déploiement sur LWS (Laravel + MySQL)

L'application s'installe sur l'hébergement mutualisé LWS (**LWS Panel**), dans le dossier du sous-domaine `stockpro.mmconsultingtg.com` :

| Adresse | Ce qui répond |
|---|---|
| `https://stockpro.mmconsultingtg.com` | l'application (écran de connexion, caisse, stocks…) |
| `https://stockpro.mmconsultingtg.com/api/…` | l'API Laravel, qui lit et écrit dans la base MySQL |

### Structure sur le serveur

Sur LWS, chaque domaine et sous-domaine a son dossier dans `htdocs/`, qui en est la racine web. L'application occupe tout le dossier du sous-domaine :

```
/home/                                   (« ~ » dans le terminal SSH)
└── htdocs/
    ├── index.php, wp-admin/, …          site WordPress de mmconsultingtg.com : ne pas toucher
    ├── mmcosmetiques.com/, …            autres sites : ne pas toucher
    └── stockpro.mmconsultingtg.com/     ← contenu de mm-stockpro.zip
        ├── .htaccess                    renvoie toutes les requêtes vers public/
        ├── .env                         configuration et mots de passe (créé à l'étape 5)
        ├── app/ bootstrap/ config/ database/ resources/ routes/ storage/ vendor/
        └── public/                      seul dossier servi sur le web
            ├── index.html, assets/      application React
            ├── index.php                entrée de l'API Laravel (/api/…)
            ├── .htaccess                /api → Laravel, le reste → application
            └── uploads/products/        images des produits
```

Le `.htaccess` à la racine fait passer chaque adresse par `public/` : `.env`, `vendor/`, `storage/` et le code ne sont **jamais** accessibles depuis Internet (vérifié : `/.env` → 403, `/composer.json` → application).

> **Ne déposez pas le code source GitHub** (`gestiondestock-main`) sur le serveur : il ne fonctionne pas tel quel (rien n'est compilé ni installé) et serait lisible par tout le monde. Seule l'archive `mm-stockpro.zip` est à téléverser.

### 1. Récupérer l'archive

GitHub → onglet **Actions** → **Archive LWS** → **Run workflow** (l'adresse proposée est déjà `https://stockpro.mmconsultingtg.com`). Après 2 à 3 minutes, en bas de la page de l'exécution (*Artifacts*), cliquez sur **mm-stockpro** : vous obtenez `mm-stockpro.zip`, à garder tel quel. La même exécution fournit aussi **mm-stockpro-formation** (site de formation) et **mm-stockpro-documentation** (les PDF à remettre avec l'application).

Elle contient l'API avec ses dépendances (`vendor/`, donc **pas de Composer sur le serveur**) et l'application déjà compilée pour `stockpro.mmconsultingtg.com`. Depuis un ordinateur avec PHP 8.2, Composer, Node 20+ et `zip`, `scripts/build-lws.sh https://stockpro.mmconsultingtg.com` produit la même archive dans `deploy/`.

### 2. Régler PHP et la base de données (LWS Panel)

1. **Version PHP** du site : **8.4** (version de la mise en service ; 8.2 au minimum), avec les extensions `pdo_mysql`, `mbstring`, `openssl`, `xml`, `ctype`, `fileinfo`, `bcmath`, `intl`, `zip`. Taille d'envoi maximale (`upload_max_filesize`, `post_max_size`) : 8 Mo au moins.
2. **Version PHP du terminal** : en haut du **Terminal SSH**, lien « *Si vous souhaitez changer la version PHP du terminal par défaut, cliquez ici* » → choisissez la même version. Vérifiez ensuite avec `php -v`.
3. **Base MySQL** : la base créée par l'installateur automatique de Laravel peut être réutilisée. Ses identifiants (`DB_HOST`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`) sont dans `htdocs/stockpro.mmconsultingtg.com/.env` : **notez-les avant l'étape 3**. Sinon, créez une base dans la rubrique MySQL de LWS Panel et notez le serveur, le nom, l'utilisateur et le mot de passe indiqués.

### 3. Remplacer le Laravel d'exemple

Le Laravel installé automatiquement par LWS n'est qu'un projet vide : il est remplacé par l'archive. Dans le **Terminal SSH** :

```bash
cd ~/htdocs
mv stockpro.mmconsultingtg.com stockpro-ancien    # mise de côté (à supprimer à la fin)
grep -A1 IfFile stockpro-ancien/.htaccess         # version de PHP écrite par LWS (php8.4…)
```

Puis dans le **Gestionnaire de fichiers** :

1. Ouvrez `htdocs`, cliquez sur **Charger** et envoyez `mm-stockpro.zip`.
2. Sélectionnez-le → **Extraire** : un dossier `mm-stockpro` apparaît dans `htdocs`.
3. Renommez `mm-stockpro` en **`stockpro.mmconsultingtg.com`** (ou dans le terminal : `cd ~/htdocs && mv mm-stockpro stockpro.mmconsultingtg.com`).
4. Supprimez `mm-stockpro.zip`.

Vérifiez que `htdocs/stockpro.mmconsultingtg.com/` contient bien `.htaccess`, `.env.example`, `app/`, `public/`, `vendor/`, et que `public/` contient `index.html`, `index.php` et `.htaccess` (affichez les fichiers cachés si besoin). Supprimez `default_index.html` (page « Félicitations » de LWS) s'il apparaît.

> **Gardez les `.htaccess` de l'archive.** LWS répond « ERROR 500 » sur toutes les pages si un `.htaccess` contient `Options` ou `Require`, ou s'il lui manque `RewriteBase` (constaté à la mise en service du 18/12/2026). Ceux de l'archive en tiennent compte et reprennent le bloc PHP 8.4 que LWS écrit (`<IfFile …/php8.4.socket>`). Si le `grep` ci-dessus montre une autre version, remplacez les deux `php8.4` du `.htaccess` racine par celle-ci.
>
> **Terminal LWS** : une commande à la fois, collée une seule fois ; `head`, `tail` et `base64` n'y existent pas (journaux : `php artisan mm:errors`).

### 4. Certificat SSL

Dans LWS Panel, rubrique SSL : activez le certificat (Let's Encrypt) pour `stockpro.mmconsultingtg.com`. Si la rubrique propose la redirection automatique vers HTTPS, activez-la : les `.htaccess` de l'application ne la font pas, pour rester compatibles avec LWS.

### 5. Configurer l'application (`.env`)

```bash
cd ~/htdocs/stockpro.mmconsultingtg.com
cp .env.example .env
```

Ouvrez `.env` (Gestionnaire de fichiers → **Modifier**) et renseignez :

```dotenv
APP_ENV=production
APP_DEBUG=false
APP_URL=https://stockpro.mmconsultingtg.com
FRONTEND_URL=https://stockpro.mmconsultingtg.com

DB_HOST=valeur-notée-à-l-étape-2
DB_DATABASE=valeur-notée-à-l-étape-2
DB_USERNAME=valeur-notée-à-l-étape-2
DB_PASSWORD=valeur-notée-à-l-étape-2

MAIL_HOST=mail.mmconsultingtg.com
MAIL_USERNAME=stockpro@mmconsultingtg.com
MAIL_PASSWORD=mot-de-passe-de-la-boîte
MAIL_FROM_ADDRESS=stockpro@mmconsultingtg.com
```

- `APP_URL` et `FRONTEND_URL` : même adresse, sans `/` à la fin.
- La boîte email sert aux liens « mot de passe oublié » : créez-la dans la rubrique Emails de LWS Panel (`stockpro@mmconsultingtg.com` est un exemple) et reprenez son serveur SMTP (port 465, SSL).
- `APP_DEBUG` doit rester à `false` : sinon une erreur afficherait vos mots de passe à l'écran.

### 6. Installer la base et le premier compte

Dans le **Terminal SSH** :

```bash
cd ~/htdocs/stockpro.mmconsultingtg.com
php -v                               # 8.2 ou plus, sinon voir l'étape 2
php artisan key:generate --force     # clé de chiffrement (une seule fois)
php artisan migrate:fresh --force    # PREMIÈRE INSTALLATION SEULEMENT : vide la base et crée toutes les tables
php artisan db:seed --force          # rôles + boutiques Agbalépédo et Cacaveli + catégories
php artisan mm:create-admin votre.email@mmconsultingtg.com --first="Prénom" --last="Nom"
php artisan optimize                 # à relancer après chaque modification du .env
chmod -R 755 storage bootstrap/cache public/uploads   # jamais 777
```

`mm:create-admin` demande le mot de passe du premier **Super Admin** (8 caractères minimum). Prénom et nom **entre guillemets** (sinon « Too many arguments » avec un nom composé). Les autres comptes se créent ensuite depuis l'écran **Utilisateurs** de l'application.

`migrate:fresh` supprime d'abord les tables d'exemple laissées par l'installateur LWS : certaines portent le même nom que celles de l'application (`users`…), et un simple `migrate` les garderait. Cette commande **efface toute la base** : ne la relancez jamais une fois l'application en service. Pour les mises à jour, c'est `php artisan migrate --force`.

Catalogue de formation (facultatif, à **ne pas** lancer sur une base réelle déjà remplie) : `php artisan db:seed --class=DemoCatalogSeeder --force` ajoute 30 produits et 50 unités de stock par boutique.

### 7. Vérifier, puis nettoyer

0. Depuis le terminal, sans cache du navigateur : `for u in / /pos /api/health /.env; do echo "$u $(curl -s -o /dev/null -w '%{http_code}' https://stockpro.mmconsultingtg.com$u)"; done` → `200`, `200`, `200`, `403`.
1. `https://stockpro.mmconsultingtg.com/api/health` → `{"status":"ok",…}`.
2. `https://stockpro.mmconsultingtg.com/.env` → refusé (403).
3. `https://stockpro.mmconsultingtg.com` → écran de connexion **sans** bandeau « Mode démo » ; connexion avec le Super Admin.
4. **Boutiques** : adresses et téléphones ; **Catalogue** : un produit avec image ; **Utilisateurs** : comptes du personnel.
5. **Mot de passe oublié** depuis l'écran de connexion : l'email arrive avec un lien vers `stockpro.mmconsultingtg.com/reset-password`.
6. **Bilan du soir** : générez une clé avec `php -r "echo bin2hex(random_bytes(24)), PHP_EOL;"`, mettez-la dans `.env` (`MM_CRON_KEY=…`), lancez `php artisan optimize`, puis créez dans LWS Panel une tâche planifiée (Cron) **chaque jour à 21 h 00** qui appelle `https://stockpro.mmconsultingtg.com/api/cron/daily-summary?key=<MM_CRON_KEY>` (ou, si le panneau exécute des commandes : `cd ~/htdocs/stockpro.mmconsultingtg.com && php artisan mm:daily-summary`). Ouvrir cette adresse dans un navigateur envoie le bilan tout de suite : réponse `{"status":"ok",…}`. Le bilan part par email avec son fichier Excel ; pour le recevoir aussi **sur WhatsApp**, suivre le Guide technique, section 8.8 (compte Meta Business, numéro, modèles, `WHATSAPP_TOKEN` et `WHATSAPP_PHONE_NUMBER_ID` dans `.env`).
7. Tout fonctionne : supprimez l'ancienne installation (et toute copie du `.env` laissée sur l'hébergement).
   ```bash
   cd ~/htdocs && rm -rf stockpro-ancien
   ```

| Symptôme | Cause probable |
|---|---|
| Page orange LWS « ERROR 500 » sur toutes les pages | `.htaccess` refusé par LWS (`Options`, `Require`, `RewriteBase` absent) : remettre ceux de l'archive |
| Erreur 500 sur `/api/…` seulement | `.env` incomplet ou clé manquante : `php artisan mm:errors` |
| Page LWS « Félicitations » | `default_index.html` resté dans le dossier, ou cache du navigateur (tester en navigation privée) |
| « Too many arguments to "mm:create-admin" » | prénom ou nom avec une espace : les mettre entre guillemets |
| Page d'accueil Laravel ou liste de fichiers | ancienne installation encore en place, ou `.htaccess` racine absent (fichier caché non extrait) |
| « Failed to fetch » à la connexion | archive construite pour une autre adresse, ou certificat SSL absent |
| Bandeau « Mode démo » | archive construite sans adresse : refaire l'étape 1 |
| `SQLSTATE[HY000] [1045]`, `[1044]` ou `[2002]` | identifiants ou serveur MySQL faux dans `.env` (`DB_HOST` compris) |
| `php artisan` : erreur de syntaxe ou version | PHP du terminal trop ancien : étape 2, point 2 |
| Images produits non affichées | droits d'écriture sur `public/uploads` (`chmod -R 755`) |
| Emails non reçus | identifiants SMTP ou dossier spam ; tester la boîte dans le Webmail |
| Modification du `.env` sans effet | relancer `php artisan optimize` |
| Pas de bilan le soir | tâche planifiée absente, ou clé différente de `MM_CRON_KEY` (l'adresse répond 404) |

### Mises à jour, sauvegardes, maintenance

| Opération | Comment |
|---|---|
| Mettre à jour l'application | Refaire l'étape 1. Dans `htdocs`, renommer `stockpro.mmconsultingtg.com` en `stockpro-ancien`, extraire le nouveau `mm-stockpro.zip` et renommer `mm-stockpro` en `stockpro.mmconsultingtg.com`. Y recopier depuis `stockpro-ancien` le fichier `.env` et le dossier `public/uploads`, puis `php artisan migrate --force && php artisan optimize && chmod -R 755 storage bootstrap/cache public/uploads`. Garder les `.htaccess` de la nouvelle archive. Supprimer `stockpro-ancien` une fois vérifié. `migrate --force` applique les migrations pas encore lancées, sans perte de données (par exemple `000400` à `001100` pour passer aux clients, aux retours, à la relance des clients, aux corrections de stock et au catalogue réservé au Super Admin). |
| Sauvegarde de la base | phpMyAdmin (rubrique MySQL de LWS Panel) → **Exporter**. Au moins une fois par semaine, à conserver **hors** de l'hébergement. |
| Sauvegarde des images | dossier `public/uploads` (Gestionnaire de fichiers → **Archiver**, puis **Télécharger**). |
| Restaurer | phpMyAdmin → **Importer** le fichier `.sql`. |
| Journaux d'erreurs | `php artisan mm:errors` (dernières erreurs, `--count=10` pour plus) ; fichiers dans `storage/logs/` (un par jour, 14 jours conservés). |
| Mettre l'API en maintenance | `php artisan down` puis `php artisan up`. |
| Renvoyer le bilan d'un jour | `php artisan mm:daily-summary --date=AAAA-MM-JJ --force` (`--no-mail` : sans email, `--no-whatsapp` : sans WhatsApp). |
| Compte Super Admin perdu | `php artisan mm:create-admin email@… --first="…" --last="…"` (crée ou réinitialise le compte). |

> **Autre hébergeur (cPanel, VPS)** : si la racine du sous-domaine peut pointer directement sur le dossier `public/`, faites-le ; le `.htaccess` racine est alors simplement ignoré. Les étapes 5 et 6 sont identiques.

### Site de formation

Les formations se font sur une copie de l'application en **mode démo**, sur un sous-domaine à part (par exemple `stockpro-formation.mmconsultingtg.com`) : données fictives propres à chaque navigateur, comptes de démonstration, rien ne peut atteindre la base de production. Ni PHP ni base de données ne sont nécessaires.

1. LWS Panel : créer le sous-domaine `stockpro-formation` et activer son certificat SSL.
2. Récupérer l'artifact **mm-stockpro-formation** (même workflow que l'étape 1) ou lancer `scripts/build-formation.sh`.
3. Dans `htdocs` : renommer le dossier créé par LWS, charger et extraire `mm-stockpro-formation.zip`, renommer `mm-stockpro-formation` en `stockpro-formation.mmconsultingtg.com`.

Le site n'est pas indexé par les moteurs de recherche (`robots.txt`, en-tête `noindex`). Détails : Guide technique, chapitre 9.

## Architecture

```
frontend/src/
  data/          api.ts (contrat) · laravelApi.ts (prod) · supabaseApi.ts (alternative) · demoApi.ts (démo) · logic.ts · seed.ts
  lib/           permissions (RBAC) · analytics (KPI) · export (PDF/Excel) · receipt (ticket 80 mm)
  store/         Zustand : session, panier POS, préférences UI
  hooks/         TanStack Query + actualisation automatique (20 s)
  components/    ui/ (Shadcn) · layout/ · common/
  pages/         un fichier par module
backend/                       API Laravel (voir backend/README.md)
  app/Http/Controllers/Api/    une classe par domaine
  app/Services/                ventes, stock, transferts, déclarations (transactions + verrous)
  app/Support/Permissions.php  matrice des rôles, identique au frontend
  database/migrations/         schéma MySQL
  tests/Feature/               tests de sécurité et de règles métier
backend-supabase/              variante Supabase (migrations, RLS, Edge Functions, pgTAP)
```

### Sécurité (Zero Trust)

- **Chaque requête est vérifiée par l'API** : jeton Sanctum valide, compte actif, droit du rôle (`app/Support/Permissions.php`) et périmètre de boutiques. Un caissier ou un responsable ne lit et n'écrit que sur sa boutique ; seuls `super_admin` et `stock_manager` ont une vue réseau.
- **Aucune écriture directe sur les données sensibles** (stock, mouvements, ventes, transferts, déclarations) : tout passe par des services qui contrôlent rôle et boutique.
- **Totaux de vente recalculés côté serveur** depuis le catalogue. Le client n'envoie que produits et quantités ; une remise au-delà du seuil (15 % à l'origine) exige le mot de passe d'un responsable ; plafond de remise, modes de paiement et opérateurs Mobile Money contrôlés par le serveur ; points de fidélité contrôlés dans la transaction de vente (ligne client verrouillée, solde jamais négatif) et réduction par points distincte de la remise ; retours contrôlés sous verrou de la vente (jamais plus que ce qui a été vendu ou payé, même avec deux retours simultanés).
- Mouvements de stock sous transaction avec verrou de ligne (`SELECT … FOR UPDATE`), transferts atomiques, `stock_movements` et `audit_logs` inaltérables.
- Journal d'audit sur produits, boutiques, utilisateurs, transferts, remises et déclarations.
- Seul le Super Admin ajoute, modifie ou supprime boutiques et utilisateurs et attribue les rôles.
- Suppression **logique** (`deleted_at`) : l'élément disparaît des listes et un compte supprimé ne peut plus se connecter, mais ventes, mouvements et déclarations restent rattachés. Une boutique ne peut être supprimée qu'une fois ses transferts en transit traités et ses utilisateurs réaffectés.
- Mots de passe hachés (bcrypt), connexions limitées à 10 tentatives par minute, CORS limité à l'adresse de l'application, `.env` hors du dossier public.

### Modules

| # | Module | Écran |
|---|---|---|
| 1 | Authentification, sessions, mot de passe oublié, garde de routes | `/login`, `/forgot-password`, `/reset-password` |
| 2 | Gestion des utilisateurs (création, rôles, désactivation, suppression, dernière connexion), droits réglables par rôle et par personne — seul « Rôles et droits » (`roles.manage`) est réservé au **Super Admin** ; tous les autres droits se donnent ou se retirent (dont tableau de bord et catalogue). Un non Super Admin qui reçoit `users.manage` modifie, active, désactive et supprime les comptes existants de son périmètre, sans créer de compte, sans changer de rôle, sans toucher un Super Admin ni un compte qui a des droits qu'il n'a pas. Sans tableau de bord, l'accueil est la première page permise. Aucune migration | `/users`, `/roles` |
| 3 | Réseau de boutiques (ajout, modification, suppression) — **Super Admin uniquement** | `/stores` |
| 4 | Catalogue (SKU auto, EAN13, QR code, marge, images) | `/products`, `/catalog-settings` |
| 5 | Stocks, lots & péremption, ajustements, transferts en 2 étapes, journal | `/products` (l'ancienne adresse `/inventory` y renvoie), `/transfers`, `/movements` |
| 6 | Caisse POS (scan, remises avec validation superviseur au-delà du seuil, espèces/Mobile Money/carte, ticket PDF) ; paramètres de la caisse réglés par le Super Admin (seuil et plafond de remise, modes, opérateurs Mobile Money, exceptions par boutique) | `/pos`, `/sales`, `/sales-settings` |
| 6 bis | Clients et fidélité : client saisi à la caisse (téléphone, nom, accord pour être recontacté), référence Mobile Money enregistrée et refusée si déjà utilisée pour le même opérateur, points de fidélité utilisés comme réduction (validation d'un responsable au-delà du seuil) ; informations demandées et règles des points réglées par le Super Admin ; fichier clients (liste, fiche, appel et WhatsApp seulement avec accord, export Excel, ajustement de points et effacement des données par le Super Admin). Migration `2026_12_10_000500_customers_loyalty` (`php artisan migrate --force`) ; rien de nouveau en mode Supabase | `/pos`, `/customers`, `/sales-settings` |
| 6 ter | Retours de produits et reprise des points : retour total ou partiel sur le ticket d'origine depuis l'historique des ventes (droit `returns.create`, « Faire un retour » : Super Admin, Admin Boutique, Responsable par défaut, accordable au caissier), produit remis en vente ou non revendable (perte), motif obligatoire, remboursement toujours en espèces au prorata de ce qui a été payé (calcul cumulé sans écart d'arrondi), ticket de retour `RT-…` à faire signer ; points utilisés rendus et points gagnés repris sans solde négatif ; le retour compte le jour où il est fait (bilan du jour, tableau de bord, rapports, montant théorique de la déclaration, retour après envoi signalé). Migration `2026_12_10_000600_sale_returns` (`php artisan migrate --force`) ; rien de nouveau en mode Supabase | `/sales`, `/daily-summary`, `/daily-reports` |
| 6 quater | Meilleurs clients et relance des clients : onglets **Meilleurs clients** (classement par montant net des retours sur 3, 6, 12 mois ou depuis le début, export Excel) et **À rappeler (N)** de la page Clients (`/customers?tab=top`, `/customers?tab=to-call`) ; client rattaché à la boutique de son dernier achat, chaque responsable appelle les clients de sa boutique ; à rappeler = au moins 2 achats, plus rien depuis 60 jours (délai `customers.inactive_days` réglable de 15 à 365 jours dans Caisse et paiements), accord donné, pas de refus ; **Noter l’appel** (droit `customers.contact`, « Clients : appeler » : Super Admin, Admin Boutique, Responsable par défaut) : Joint (pause 30 jours), Pas de réponse, À rappeler (date facultative), Ne souhaite plus être appelé (refus définitif, levé par « Clients : modifier ») ; chiffres des appels et des clients revenus acheter sous 30 jours ; carte « N clients à rappeler » au tableau de bord ; audit `CUSTOMER_CONTACT`, `CUSTOMER_DO_NOT_CALL`, `CUSTOMER_ALLOW_CONTACT`. Migration `2026_12_10_000700 et 000800_customer_contacts` (`php artisan migrate --force`) ; mode démo en version 12 (migration sans perte depuis la 11) ; en mode Supabase, listes vides et appels refusés | `/customers`, `/`, `/sales-settings` |
| 6 quinquies | Corrections de stock (droit `stock.correct`, « Stock : corriger les entrées et transferts », Super Admin par défaut) : corriger une entrée depuis **Mouvements** (quantité, produit, boutique, lot, péremption, référence), **Modifier** un transfert en route (articles, quantités, arrivée, sans mouvement), **Corriger** un transfert reçu (quantités jusqu'à 0, arrivée), « Tout à 0 » puis « Refaire un transfert » (note « Remplace TRF-… ») ; la ligne d'origine reste barrée, seul l'écart bouge le stock par des mouvements `correction` (table `stock_corrections` : avant / après, raison) ; refus si le stock est vendu ou réservé ; suppression d'un produit sans historique (`DELETE /api/products/{id}`) ; ligne « Corrections de stock : N (+X / −Y unités) » au bilan (écran, email, Excel ; pas WhatsApp) ; audit `CORRECT`. Migration `2026_12_10_000900_stock_corrections` (`php artisan migrate --force`) ; mode démo en version 13 (migration sans perte depuis la 12) ; en mode Supabase, boutons absents | `/movements`, `/transfers`, `/products`, `/daily-summary` |
| 6 sexies | Catalogue réservé au Super Admin : `products.edit` (« Catalogue : créer et modifier ») et nouveau `products.delete` (« Catalogue : supprimer ou retirer un produit ») au Super Admin seul par défaut, accordables à une personne (droits individuels) ou à un rôle ; un seul bouton **Supprimer** : `DELETE /api/products/{id}` répond `deleted` (jamais utilisé) ou `archived` (retiré du catalogue, historique gardé ; audit `ARCHIVE`). Migration `2026_12_10_001000_catalogue_super_admin` (retire `products.edit` à l'Admin Boutique et au Gestionnaire Stock ; droits individuels conservés) ; mode démo en version 14. **Après la mise à jour**, plus aucun Admin Boutique ni Gestionnaire Stock ne crée ou ne modifie de produit : le Super Admin redonne le droit aux personnes de confiance (Utilisateurs → la personne → Droits individuels) | `/products`, `/users`, `/roles` |
| 6 septies | Catégories et fournisseurs réservés au Super Admin : `catalog.settings` (« Catégories et fournisseurs : créer, modifier, supprimer ») au Super Admin seul par défaut, accordable à une personne ou à un rôle ; suppression toujours refusée si des produits les utilisent. Migration `2026_12_10_001100_categories_super_admin` (retire le droit à l'Admin Boutique et au Gestionnaire Stock ; droits individuels conservés) ; mode démo en version 15. Après la mise à jour, le Super Admin redonne ce droit aux personnes de confiance | `/catalog-settings`, `/users`, `/roles` |
| 6 octies | Écran **Produits** unique (catalogue + stock : chiffres du stock, onglets Tous / Stock faible / Ruptures, colonne Stock et état, icônes Entrée de stock, Ajuster, Modifier, Supprimer ; stock de départ à la création ; le menu Stocks disparaît). **Bip des opérations** : chaque entrée ou sortie de stock (`GET /stock-events`, interrogé toutes les 15 s) fait biper et afficher un message chez l'équipe de la boutique et la direction, sauf l'auteur ; réglage dans Paramètres → Son des opérations. **Repartir à zéro** (`POST /system/reset`, droit `system.reset` réservé au Super Admin) : mot de passe + « REPARTIR A ZERO » ; efface produits, stock et opérations, garde boutiques, comptes, catégories, fournisseurs, clients et audit. Aucune migration ; après mise à jour : `php artisan optimize` | `/products`, `/settings` |
| 6 nonies | **Suppression définitive** d'un produit archivé (icône corbeille « Supprimer définitivement », droit `products.delete`, confirmation par le nom) : fiche, stock, mouvements, transferts et corrections effacés ; ventes et retours passés conservés avec le nom du produit. `DELETE /api/products/{id}/purge`. Migration `2026_12_10_001200_product_purge` (puis `php artisan optimize`) | `/products` |
| 7 | Déclarations journalières (écart de caisse, Brouillon → Envoyé → Validé/Rejeté) | `/daily-reports` |
| 8 | Alertes (rupture, stock faible, arrivage, transfert, déclaration, écart > 2 %), emails à la direction et aux Chefs de Pôle, bilan de fin de journée à 21 h (email avec fichier Excel, WhatsApp) | cloche + `/notifications`, `/daily-summary` |
| 9 | Tableaux de bord par rôle | `/` |
| 10 | Rapports ventes / stock / marges / employés, export PDF & Excel | `/reports` |
| 11–12 | Schéma de base de données, contrôles d'accès, audit | `backend/database/`, `backend/app/` |

## Qualité

```bash
cd frontend && npm run typecheck && npm test && npm run build   # TypeScript strict, Vitest, build
cd backend && php artisan test                                   # API Laravel : sécurité et règles métier
cd backend-supabase && supabase test db                          # variante Supabase : tests pgTAP
```

La CI GitHub Actions (`.github/workflows/ci.yml`) exécute ces étapes à chaque push et pull request : jobs `frontend`, `backend` (PHP 8.2 + MySQL 8) et `backend-supabase`.
