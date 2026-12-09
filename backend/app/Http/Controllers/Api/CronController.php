<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;

/**
 * Déclenchement par adresse web, pour les hébergements où la tâche planifiée appelle une URL :
 *   GET /api/cron/daily-summary?key=<MM_CRON_KEY>
 * Désactivé tant que MM_CRON_KEY (32 caractères minimum) n'est pas renseignée.
 */
class CronController extends Controller
{
    public function dailySummary(Request $request): JsonResponse
    {
        $key = (string) config('mm.cron_key');
        if (strlen($key) < 32 || ! hash_equals($key, (string) $request->query('key', ''))) {
            abort(404);
        }
        Artisan::call('mm:daily-summary');

        return response()->json(['status' => 'ok', 'message' => trim(Artisan::output())]);
    }
}
