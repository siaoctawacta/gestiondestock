<?php

$list = fn (string $key, string $default) => array_values(array_filter(array_map('trim', explode(',', (string) env($key, $default)))));

return [
    // Adresse publique du frontend (liens des emails, CORS). Exemple : https://stockpro.mmconsultingtg.com
    'frontend_url' => env('FRONTEND_URL', 'http://localhost:5173'),

    // Durée de validité d'une connexion (jeton), en jours
    'token_days' => (int) env('TOKEN_DAYS', 30),

    // Alertes envoyées aussi par email à la direction (Super Admin, Admin Boutique, Chef de Pôle).
    // Types possibles : out_of_stock (rupture), low_stock (stock faible), stock_in (arrivage, transfert reçu).
    // Laisser vide pour n'envoyer aucun email d'alerte.
    'alert_mail_types' => $list('MM_ALERT_MAIL_TYPES', 'out_of_stock,low_stock,stock_in'),

    // Bilan de fin de journée (commande mm:daily-summary)
    'daily_summary' => [
        // Heure d'envoi automatique (planificateur Laravel), fuseau de l'application
        'time' => env('MM_DAILY_SUMMARY_TIME', '21:00'),
        // Rôles destinataires : le Super Admin reçoit tout le réseau, les autres rôles leurs boutiques
        'roles' => $list('MM_DAILY_SUMMARY_ROLES', 'super_admin,store_admin'),
        // Envoi aussi par email (en plus de la notification dans l'application)
        'mail' => filter_var(env('MM_DAILY_SUMMARY_MAIL', true), FILTER_VALIDATE_BOOL),
    ],

    // Clé secrète de l'adresse de déclenchement /api/cron/daily-summary?key=… (tâche planifiée par URL).
    // Vide = adresse désactivée. 32 caractères minimum.
    'cron_key' => env('MM_CRON_KEY', ''),
];
