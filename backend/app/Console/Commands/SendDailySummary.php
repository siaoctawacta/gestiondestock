<?php

namespace App\Console\Commands;

use App\Models\Store;
use App\Models\User;
use App\Notifications\DailySummaryMail;
use App\Services\DailySummaryService;
use App\Support\Notify;
use App\Support\Permissions;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;

/**
 * Bilan de fin de journée envoyé à la direction (notification dans l'application et email).
 *   php artisan mm:daily-summary                    bilan du jour
 *   php artisan mm:daily-summary --date=2026-12-08  bilan d'une autre journée
 *   php artisan mm:daily-summary --force            renvoyer un bilan déjà envoyé
 * Lancée automatiquement chaque soir (routes/console.php) ou par l'adresse /api/cron/daily-summary.
 */
class SendDailySummary extends Command
{
    protected $signature = 'mm:daily-summary {--date= : Journée (AAAA-MM-JJ), aujourd\'hui par défaut} {--force : Renvoyer même si le bilan a déjà été envoyé} {--no-mail : Notification dans l\'application uniquement}';

    protected $description = 'Envoie le bilan de la journée (ventes, stocks, ruptures, réapprovisionnement) à la direction';

    public function handle(DailySummaryService $service): int
    {
        try {
            $date = $this->option('date') ? Carbon::createFromFormat('Y-m-d', (string) $this->option('date'))->startOfDay() : now()->startOfDay();
        } catch (\Throwable) {
            $this->error('Date invalide : utilisez le format AAAA-MM-JJ.');

            return self::FAILURE;
        }
        $day = $date->toDateString();

        if (! $this->option('force') && ! Cache::add("mm:daily-summary:{$day}", now()->toIso8601String(), now()->addDays(3))) {
            $this->info("Bilan du {$day} déjà envoyé (--force pour le renvoyer).");

            return self::SUCCESS;
        }

        $roles = array_values(array_intersect((array) config('mm.daily_summary.roles'), Permissions::ROLES));
        $mail = (bool) config('mm.daily_summary.mail') && ! $this->option('no-mail');
        $link = "/daily-summary?date={$day}";
        $title = 'Bilan du '.$date->format('d/m/Y');

        // Rôles « réseau » (périmètre complet) : un bilan consolidé de toutes les boutiques
        $networkRoles = array_values(array_intersect($roles, ['super_admin', 'stock_manager']));
        $storeRoles = array_values(array_diff($roles, $networkRoles));
        $network = $service->build($date);
        if ($networkRoles !== []) {
            Notify::send('daily_summary', 'info', "{$title} — réseau", $service->headline($network), null, $networkRoles);
        }

        // Autres rôles : un bilan par boutique, visible par les comptes rattachés à cette boutique
        if ($storeRoles !== []) {
            foreach (Store::whereNull('deleted_at')->orderBy('name')->get() as $store) {
                $s = $service->build($date, [$store->id]);
                Notify::send('daily_summary', 'info', "{$title} — {$store->name}", $service->headline($s), $store->id, $storeRoles);
            }
        }

        $sent = 0;
        if ($mail) {
            $users = User::query()->whereIn('role_id', $roles)->where('is_active', true)->whereNull('deleted_at')->get();
            // Un email par périmètre : chacun reçoit les chiffres de ses boutiques
            foreach ($users->groupBy(fn (User $u) => json_encode(Permissions::storeScope($u))) as $scopeKey => $group) {
                $scope = json_decode($scopeKey, true);
                if (is_array($scope) && $scope === []) {
                    continue;
                }
                $summary = $scope === null ? $network : $service->build($date, $scope);
                Notify::mail($group, new DailySummaryMail($summary, $link));
                $sent += $group->count();
            }
        }

        $this->info("Bilan du {$day} envoyé : {$service->headline($network)}".($mail ? " Emails : {$sent}." : ''));

        return self::SUCCESS;
    }
}
