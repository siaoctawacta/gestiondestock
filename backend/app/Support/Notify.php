<?php

namespace App\Support;

use App\Models\AppNotification;
use App\Models\User;
use App\Notifications\AlertMail;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Notification;

/** Alertes in-app (stock, arrivages, transferts, déclarations, écarts de caisse, bilan du jour) et emails associés. */
final class Notify
{
    /** null = tous les rôles (limités à leurs boutiques par le contrôleur des notifications). */
    public const ALL_ROLES = null;

    public const STOCK_ROLES = ['super_admin', 'store_admin', 'store_manager', 'stock_manager'];

    public const ADMIN_ROLES = ['super_admin', 'store_admin'];

    /** Destinataires des emails d'alerte de stock : la direction et l'encadrement des boutiques. */
    public const MAIL_ROLES = ['super_admin', 'store_admin', 'pole_chief'];

    /**
     * @param  array<string>|null  $roles  rôles qui voient la notification (null = tous)
     * @param  array<string>  $mailRoles  rôles qui la reçoivent aussi par email (si l'envoi est activé pour ce type)
     */
    public static function send(string $type, string $severity, string $title, string $message, ?string $storeId, ?array $roles, ?string $userId = null, array $mailRoles = [], ?string $link = null): void
    {
        AppNotification::create([
            'type' => $type,
            'severity' => $severity,
            'title' => $title,
            'message' => $message,
            'store_id' => $storeId,
            'target_roles' => $roles,
            'user_id' => $userId,
        ]);

        if ($mailRoles !== [] && in_array($type, (array) config('mm.alert_mail_types'), true)) {
            // Après validation de la transaction : pas d'email pour une opération annulée,
            // et une panne du serveur d'emails ne bloque jamais une vente ou une réception.
            DB::afterCommit(fn () => self::mail(self::recipients($mailRoles, $storeId), new AlertMail($title, $message, $severity, $link)));
        }
    }

    /**
     * Comptes actifs ayant l'un des rôles et la boutique dans leur périmètre.
     *
     * @param  array<string>  $roles
     * @return Collection<int, User>
     */
    public static function recipients(array $roles, ?string $storeId): Collection
    {
        return User::query()
            ->whereIn('role_id', $roles)
            ->where('is_active', true)
            ->whereNull('deleted_at')
            ->get()
            ->filter(fn (User $u) => $storeId === null || Permissions::inScope($u, $storeId))
            ->values();
    }

    /** Envoi tolérant aux pannes : un échec est journalisé, jamais remonté à l'utilisateur. */
    public static function mail(Collection $users, object $notification): void
    {
        if ($users->isEmpty()) {
            return;
        }
        try {
            Notification::send($users, $notification);
        } catch (\Throwable $e) {
            try {
                Log::warning('Envoi d\'email impossible : '.$e->getMessage());
            } catch (\Throwable) {
                // Journal inaccessible : l'opération de l'utilisateur ne doit pas échouer pour autant
            }
        }
    }
}
