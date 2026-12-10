# Backend Laravel — MM Cosmétiques Stock Pro

API REST (Laravel 12, PHP 8.2+, MySQL/MariaDB) utilisée par le frontend en production quand `VITE_API_URL` est renseignée.
Pour la mise en ligne sur l'hébergement LWS, suivre le [guide de déploiement](../README.md#déploiement-sur-lws-laravel--mysql).

## Développement local

```bash
cd backend
composer install
cp .env.example .env          # puis : APP_ENV=local, APP_DEBUG=true, APP_URL=http://127.0.0.1:8000,
                              #        FRONTEND_URL=http://localhost:5173, DB_*, MAIL_MAILER=log
php artisan key:generate
php artisan migrate --seed    # rôles, 2 boutiques, 7 catégories
php artisan db:seed --class=DemoCatalogSeeder   # facultatif : 30 produits + stock de formation
php artisan mm:create-admin vous@mmconsultingtg.com --first=Prénom --last=Nom
php artisan serve             # http://127.0.0.1:8000/api/health
```

Côté frontend : `VITE_API_URL=http://127.0.0.1:8000` dans `frontend/.env`, puis `npm run dev`.

## Tests

```bash
php artisan test              # SQLite en mémoire (phpunit.xml)
DB_CONNECTION=mysql DB_DATABASE=mmstock_test php artisan test   # contre MySQL/MariaDB, comme la CI
```

Les 21 tests couvrent la connexion, l'isolement par boutique, les droits par rôle, les ventes (totaux recalculés, remise superviseur, survente refusée), les entrées et ajustements, les transferts, les déclarations, la suppression logique et l'immuabilité des journaux.

## Organisation

```
app/
  Http/Controllers/Api/   Auth, User, Store, Catalog, Stock, Transfer, Sale, DailyReport, Notification, Audit
  Services/               StockService, SaleService, TransferService, DailyReportService (transactions + verrous)
  Support/                Permissions (matrice des rôles), Audit, Notify, Counter (numéros TK-/TRF-), Present (JSON)
  Models/                 modèles Eloquent (UUID)
  Services/DailySummaryService   chiffres du bilan de fin de journée
  Notifications/          AlertMail, DailySummaryMail (+ resources/views/mail/daily-summary.blade.php), ResetPasswordLink
  Console/Commands/       mm:create-admin, mm:daily-summary
database/
  migrations/             schéma complet
  seeders/                RoleSeeder, ReferenceSeeder (data/reference.json), DemoCatalogSeeder
routes/api.php            toutes les routes, préfixe /api
```

`database/seeders/data/reference.json` est généré depuis le frontend (`npm run seed:sql` à la racine) : les boutiques et catégories restent identiques entre le mode démo et la production.

## Sécurité

- Authentification par jeton Sanctum (en-tête `Authorization: Bearer`), expiration après `TOKEN_DAYS` jours, tentatives de connexion limitées (10 par minute).
- Chaque requête vérifie les droits effectifs de l'utilisateur (`App\Support\Permissions` : droits du rôle dans `role_permissions`, plus ou moins ses droits individuels dans `user_permissions` ; valeurs par défaut identiques à `frontend/src/lib/permissions.ts`) et le périmètre de boutiques : un caissier ou un responsable ne voit et n'écrit que sur sa boutique.
- Totaux de vente recalculés sur le serveur depuis le catalogue ; remise > 15 % refusée sans validation d'un responsable.
- Mouvements de stock sous transaction avec verrou de ligne (`lockForUpdate`) : pas de stock négatif, transferts atomiques.
- `stock_movements` et `audit_logs` ne peuvent être ni modifiés ni supprimés.
- Seul le Super Admin crée, modifie ou supprime boutiques et comptes ; suppression logique (`deleted_at`).
- CORS limité aux adresses de `FRONTEND_URL`.

## Principales routes

| Domaine | Routes |
|---|---|
| Connexion | `POST /api/auth/login`, `logout`, `forgot-password`, `reset-password`, `verify-supervisor` ; `GET /api/auth/me` ; `PUT /api/auth/password`, `profile` |
| Administration | `/api/stores`, `/api/users` (+ `PATCH /users/{id}/active`), `/api/audit-logs` |
| Catalogue | `/api/categories`, `/api/suppliers`, `/api/products`, `POST /api/products/image` |
| Stock | `GET /api/inventory`, `PATCH /api/inventory/min-level`, `GET /api/movements`, `POST /api/stock/entries`, `POST /api/stock/adjustments` |
| Transferts | `GET/POST /api/transfers`, `POST /api/transfers/{id}/receive`, `cancel` |
| Ventes | `GET/POST /api/sales` |
| Déclarations | `GET/POST /api/daily-reports`, `GET /api/daily-reports/theoretical`, `POST /api/daily-reports/{id}/submit`, `validate`, `reject` |
| Rôles et droits | `GET /api/permissions`, `PUT /api/roles/{role}/permissions`, `POST /api/roles/{role}/permissions/reset`, `PUT /api/users/{id}/permissions` (Super Admin) |
| Alertes | `GET /api/notifications`, `POST /api/notifications/{id}/read`, `read-all` |
| Supervision | `GET /api/health` |
| Tâche planifiée | `GET /api/cron/daily-summary?key=…` (clé `MM_CRON_KEY` ≥ 32 caractères, sinon 404) |

## Alertes et bilan du soir

- `App\Support\Notify` crée la notification (table `app_notifications`, filtrée par rôle et boutique) et, pour les types de `MM_ALERT_MAIL_TYPES` (`out_of_stock,low_stock,stock_in`), envoie un email à Super Admin, Admin Boutique et Chef de Pôle de la boutique, **après** validation de la transaction. Un échec d'envoi est journalisé sans faire échouer l'opération.
- Ruptures et stocks faibles (`StockService`), entrées de stock et transferts réceptionnés (`TransferService`) sont notifiés à toute l'équipe de la boutique.
- `php artisan mm:daily-summary [--date=] [--force] [--no-mail] [--no-whatsapp]` : bilan du jour (CA, ventes, marge, comparaisons, boutiques, top produits et vendeurs, ruptures, réapprovisionnement à 7 jours de couverture, arrivages, pertes, transferts, déclarations) envoyé une seule fois par jour aux rôles `MM_DAILY_SUMMARY_ROLES`. Planifié dans `routes/console.php` à `MM_DAILY_SUMMARY_TIME` (21:00) pour `schedule:run`, ou appelé par l'adresse `/api/cron/daily-summary`. L'email porte le fichier Excel du bilan (`App\Services\DailySummaryExcel`, écrivain `App\Support\Xlsx` sans dépendance).

## WhatsApp

- `App\Support\WhatsApp` appelle l'API Cloud de Meta (modèles validés) : délais 3 s / 5 s, disjoncteur par requête, aucune exception remontée, jeton jamais journalisé. Actif si `WHATSAPP_TOKEN` et `WHATSAPP_PHONE_NUMBER_ID` sont renseignés.
- Destinataires : comptes actifs avec `users.whatsapp_notifications` (case réglée par le Super Admin), un téléphone valide et la boutique dans leur périmètre. Indépendant des réglages email.
- Ruptures : modèle `mm_rupture_stock`, envoyé après commit et après la réponse HTTP (`defer()`). Bilan : modèle `mm_bilan_jour` avec en-tête document (fichier Excel téléversé via `/media`), envoyé après les emails, un fichier par périmètre.
- `GET /api/whatsapp/status`, `POST /api/whatsapp/test` (Super Admin). Mise en place côté Meta : Guide technique, 8.8.
